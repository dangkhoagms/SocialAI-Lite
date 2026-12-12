import { protectBrowser } from "./network-policy.js";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { chromium } from "playwright-core";
import { DATA_DIR, getDb, saveDb } from "./store.js";
import {
  browserExecutable,
  realUserAgent,
  stealthScript,
  STEALTH_ARGS,
  profileDir,
  hasProfile,
  lockProfile,
  unlockProfile,
} from "./profiles.js";

/**
 * Real-browser driver for Facebook: loads an account's cookies into a fresh
 * Chromium context and clicks through the UI like a person. Used for things
 * the cookie/GraphQL path can't do without captured doc_ids (posting into
 * groups, profile, Pages; commenting; reading group feeds).
 */

function parseProxy(p) {
  if (!p) return undefined;
  try {
    const u = new URL(p.includes("://") ? p : `http://${p}`);
    return { server: `${u.protocol}//${u.host}`, username: decodeURIComponent(u.username) || undefined, password: decodeURIComponent(u.password) || undefined };
  } catch {
    return undefined;
  }
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const jitter = (min, max) => sleep(min + Math.random() * (max - min));

/**
 * Open a browser session for an account.
 *
 * If the account was captured by direct login it has a persistent profile; we
 * reopen that same profile so the fingerprint (UA, GPU, fonts, caches) is the
 * one that logged in. Otherwise we fall back to a throwaway context seeded with
 * the account's cookies.
 *
 * `actAs` = Page id to act as (sets i_user). `headless` defaults to true for
 * background jobs; the profile is still reused, only the window is invisible.
 */
export async function openSession(account, { actAs = "", headless = true } = {}) {
  if (!browserExecutable()) throw new Error("không tìm thấy Chrome/Chromium trên máy");

  const profileId = account?.extra?.profileId;
  const useProfile = profileId && hasProfile(profileId) && lockProfile(profileId);

  if (useProfile) {
    const context = await chromium
      .launchPersistentContext(profileDir(profileId), {
        headless,
        serviceWorkers: "block",
        executablePath: browserExecutable(),
        args: [...STEALTH_ARGS, "--start-maximized"],
        locale: "vi-VN",
        timezoneId: "Asia/Saigon",
        userAgent: headless ? account.userAgent || realUserAgent() : undefined,
        serviceWorkers: "block",
    viewport: null,
        proxy: parseProxy(account.proxy),
        ignoreDefaultArgs: ["--enable-automation"],
      })
      .catch(async (err) => {
        unlockProfile(profileId);
        throw err;
      });

    await protectBrowser(context);
    await context.addInitScript(stealthScript).catch(() => {});

    // The profile is the source of truth: Facebook rotates cookies there, so
    // pull the live jar back into the database instead of overwriting the
    // profile with a possibly stale copy.
    const live = await liveJar(context, COOKIE_DOMAINS[account.platform]);
    if (Object.keys(live).length) syncAccountCookies(account, live);

    const jar = { ...(account.cookies || {}) };
    if (actAs) jar.i_user = actAs;
    else delete jar.i_user;
    if (!Object.keys(live).length) await seedCookies(context, jar, COOKIE_DOMAINS[account.platform]).catch(() => {});
    else if (account.platform === "facebook") {
      await context.clearCookies({ name: "i_user" }).catch(() => {});
      if (actAs) await seedCookies(context, { i_user: actAs }, COOKIE_DOMAINS.facebook).catch(() => {});
    }
    const page = context.pages()[0] || (await context.newPage());
    page.setDefaultTimeout(25000);
    return wrapSession({ context, page, profileId, owned: true });
  }

  const browser = await chromium.launch({
    headless,
        serviceWorkers: "block",
    executablePath: browserExecutable(),
    args: STEALTH_ARGS,
    ignoreDefaultArgs: ["--enable-automation"],
  });
  const context = await browser.newContext({
    userAgent: account.userAgent || (headless ? realUserAgent() : undefined),
    locale: "vi-VN",
    timezoneId: "Asia/Saigon",
    serviceWorkers: "block",
    viewport: { width: 1280, height: 900 },
    proxy: parseProxy(account.proxy),
  });
  await protectBrowser(context);
    await context.addInitScript(stealthScript).catch(() => {});
  const jar = { ...(account.cookies || {}) };
  if (actAs) jar.i_user = actAs;
  else delete jar.i_user; // act as the person, not whatever Page was last selected
  await seedCookies(context, jar, COOKIE_DOMAINS[account.platform]);
  const page = await context.newPage();
  page.setDefaultTimeout(22000);
  return wrapSession({ context, page, browser, owned: false });
}

/** Read the platform's cookies out of an open context. */
async function liveJar(context, domain) {
  const cookies = await context.cookies().catch(() => []);
  const bare = String(domain || "").replace(/^\./, "");
  const jar = {};
  for (const c of cookies) {
    const dom = String(c.domain || "").replace(/^\./, "");
    if (bare && !(dom === bare || dom.endsWith(`.${bare}`))) continue;
    jar[c.name] = c.value;
  }
  return jar;
}

/** Persist the profile's live cookies so server-side checks stay in sync. */
function syncAccountCookies(account, jar) {
  try {
    const d = getDb();
    const row = d.accounts.find((a) => a.id === account.id);
    if (!row) return;
    const next = { ...jar };
    delete next.i_user; // acting-as-Page is per call (actAs), never stored
    if (account.extra?.loginMode === "profile" && row.cookies?.i_user) next.i_user = row.cookies.i_user;
    const changed = Object.keys(next).length !== Object.keys(row.cookies || {}).length ||
      Object.entries(next).some(([k, v]) => (row.cookies || {})[k] !== v);
    if (!changed) return;
    row.cookies = next;
    row.updatedAt = new Date().toISOString();
    saveDb();
    Object.assign(account, { cookies: next });
  } catch {}
}

const COOKIE_DOMAINS = { facebook: ".facebook.com", tiktok: ".tiktok.com", zalo: ".zalo.me", threads: ".threads.com", instagram: ".instagram.com" };

/** Load a cookie jar into a context, scoped to the account's platform domain. */
async function seedCookies(context, jar, domain = ".facebook.com") {
  const cookies = [];
  for (const [name, value] of Object.entries(jar)) {
    if (value === undefined || value === null) continue;
    cookies.push({
      name,
      value: String(value),
      domain,
      path: "/",
      secure: true,
      httpOnly: ["xs", "fr", "datr", "sb", "presence"].includes(name),
      sameSite: "None",
    });
  }
  if (cookies.length) await context.addCookies(cookies);
}

function wrapSession({ context, page, browser, profileId, owned }) {
  return {
    page,
    context,
    profileId: profileId || null,
    async close() {
      await context.close().catch(() => {});
      if (browser) await browser.close().catch(() => {});
      if (profileId) unlockProfile(profileId);
    },
    async shot(name) {
      const dir = path.join(DATA_DIR, "shots");
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, `${Date.now()}-${name}.png`);
      await page.screenshot({ path: file }).catch(() => {});
      return file;
    },
  };
}

async function assertLoggedIn(page) {
  const url = page.url();
  if (/\/(login|checkpoint)/.test(url)) throw Object.assign(new Error(url.includes("checkpoint") ? "tài khoản bị checkpoint — Facebook bắt xác thực" : "phiên đăng nhập đã hết, cần cập nhật cookie"), { fatal: true });
  // Facebook có thể đăng xuất ngay tại link cũ (không đổi URL): màn "Tiếp tục / Dùng trang cá nhân khác",
  // ô mật khẩu, hoặc trang xác minh danh tính.
  const seen = await page.evaluate(() => {
    const t = (document.body?.innerText || "").slice(0, 2500);
    if (/Xác nhận danh tính|Xác minh danh tính|Confirm your identity|Confirm it's you|Chúng tôi đã tạm khóa|We suspended your account|tài khoản của bạn đã bị khóa|Your account has been locked/i.test(t)) return "verify";
    if (/Dùng trang cá nhân khác|Use another profile/i.test(t) || (document.querySelector('input[name="pass"]') && !document.querySelector('[role="feed"], [role="main"] [contenteditable="true"]'))) return "logout";
    return "";
  }).catch(() => "");
  if (seen === "verify") throw Object.assign(new Error("tài khoản bị checkpoint — Facebook bắt xác thực danh tính"), { fatal: true });
  if (seen === "logout") throw Object.assign(new Error("phiên đăng nhập đã hết, cần cập nhật cookie (Facebook đã đăng xuất tài khoản)"), { fatal: true });
}

async function dismissPopups(page) {
  // Hộp "Yêu cầu thông báo đẩy" che mất ô viết bài → đóng lại.
  const push = page.locator('[role="alertdialog"], [role="dialog"]').filter({ hasNot: page.locator('[contenteditable="true"]') }).and(page.locator('[aria-label*="thông báo đẩy" i], [aria-label*="push notification" i]')).first();
  if (await push.isVisible().catch(() => false)) {
    const x = push.getByRole("button", { name: /^(Đóng|Close|Không phải bây giờ|Lúc khác|Not now)$/i }).first();
    if (await x.isVisible().catch(() => false)) await x.click({ timeout: 3000 }).catch(() => {});
    else await page.keyboard.press("Escape").catch(() => {});
    await push.waitFor({ state: "hidden", timeout: 3000 }).catch(() => {});
    if (await push.isVisible().catch(() => false)) await page.keyboard.press("Escape").catch(() => {});
  }
  for (const name of [/^(Không phải bây giờ|Not now)$/i]) {
    const b = page.getByRole("button", { name }).first();
    if (await b.isVisible().catch(() => false)) await b.click().catch(() => {});
  }
}

// Human-ish typing: chunks with small random pauses.
async function typeHuman(page, text) {
  for (const line of String(text).split("\n")) {
    if (line) await page.keyboard.type(line, { delay: 25 + Math.random() * 40 });
    await page.keyboard.press("Shift+Enter");
  }
  await page.keyboard.press("Backspace");
}

async function writeMediaFiles(media) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "revid-media-"));
  return media.map((m, i) => {
    const [, b64 = ""] = String(m.dataUrl).split(",");
    const ext = (m.type.split("/")[1] || "bin").replace(/[^a-z0-9]/gi, "");
    const file = path.join(dir, `${i}-${(m.name || "file").replace(/[^\w.-]/g, "_")}`.replace(/(\.[a-z0-9]+)?$/i, `.${ext}`));
    fs.writeFileSync(file, Buffer.from(b64, "base64"));
    return file;
  });
}

const COMPOSER_OPENERS = [
  /Bạn viết gì đi/i, /Bạn đang nghĩ gì/i, /Viết gì đó/i, /Write something/i, /What's on your mind/i, /Tạo bài viết công khai/i, /Create a public post/i,
];

/**
 * Create a post. where = { type: "profile"|"page"|"group", targetId }
 * Returns { ok, url?, dryRun? }. With dryRun the text is typed but Post isn't clicked.
 */
/**
 * Facebook refuses i_user for a Page until the person has switched to it once
 * (302 → /forced_account_switch). Do that switch in a real browser.
 */
export async function switchToPage(account, pageId, { headless = true } = {}) {
  const s = await openSession(account, { headless });
  try {
    const { page, context } = s;
    await page.goto(`https://www.facebook.com/profile.php?id=${pageId}`, { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(3000);
    const btn = page.getByRole("button", { name: /^(Chuyển ngay|Switch now|Chuyển)$/ }).first();
    if (!(await btn.count())) throw new Error("không thấy nút Chuyển trên trang của Page — tài khoản có quản lý Page này không?");
    await btn.click();
    for (let i = 0; i < 20; i++) {
      await page.waitForTimeout(1000);
      const ok = (await context.cookies()).some((c) => c.name === "i_user" && c.value === String(pageId));
      if (ok) return true;
      const confirm = page.getByRole("button", { name: /^(Chuyển|Switch)$/ }).last();
      if (i === 3 && (await confirm.count())) await confirm.click().catch(() => {});
    }
    throw new Error("đã bấm Chuyển nhưng Facebook chưa đổi sang Page");
  } finally { await s.close?.().catch(() => {}); }
}

export async function createPost(account, where, { text = "", media = [], link = "", background = 0, dryRun = false, headless = true } = {}) {
  const s = await openSession(account, { actAs: where.type === "page" ? where.targetId : "", headless });
  const { page } = s;
  try {
    const url = where.type === "group" ? `https://www.facebook.com/groups/${where.targetId}` : where.type === "page" ? `https://www.facebook.com/profile.php?id=${where.targetId}` : "https://www.facebook.com/me";
    await page.goto(url, { waitUntil: "domcontentloaded" });
    await assertLoggedIn(page);
    await jitter(2500, 4000);
    await dismissPopups(page);

    // Wait (up to ~25s) for the page to finish loading and show a composer opener.
    // Facebook đôi khi kẹt ở màn logo trắng → tải lại trang một lần rồi tìm tiếp.
    let opened = false;
    for (let tries = 0; tries < 50 && !opened; tries++) {
      if (tries === 25) { await page.reload({ waitUntil: "domcontentloaded" }).catch(() => {}); await jitter(2500, 4000); await dismissPopups(page); }
      await dismissPopups(page); // hộp che có thể hiện muộn, kiểm tra lại mỗi lượt
      for (const name of COMPOSER_OPENERS) {
        const tryClick = (el) => el.click({ timeout: 4000 }).then(() => true, () => false); // bị che → đóng hộp rồi thử lại
        const el = page.getByRole("button", { name }).first();
        if (await el.isVisible().catch(() => false)) { opened = await tryClick(el); break; }
        const span = page.getByText(name).first();
        if (await span.isVisible().catch(() => false)) { opened = await tryClick(span); break; }
      }
      if (!opened) { await sleep(1000); await assertLoggedIn(page); }
    }
    if (!opened) throw new Error(where.type === "group" ? "không thấy ô viết bài trong nhóm (có thể chưa được duyệt vào nhóm hoặc nhóm tắt đăng bài)" : "không thấy ô viết bài");

    const dialog = page.getByRole("dialog").filter({ has: page.locator('[contenteditable="true"]') }).last();
    await dialog.waitFor();
    const box = dialog.locator('[contenteditable="true"][role="textbox"]').first();
    await box.click();
    await jitter(400, 900);
    const body = link ? `${text}${text ? "\n" : ""}${link}` : text;
    if (body) await typeHuman(page, body);

    // Chữ trên nền màu: mở bảng "phông nền" rồi chọn nền số N (1–8) — chỉ khi không kèm ảnh.
    let bgApplied = false;
    if (background && !media.length) {
      await jitter(600, 1200);
      const show = dialog.getByRole("button", { name: /tùy chọn phông nền|background options/i }).first();
      if (await show.isVisible().catch(() => false)) {
        if (!/^(Ẩn|Hide)/i.test((await show.getAttribute("aria-label")) || "")) await show.click();
        await jitter(700, 1300);
        const swatch = dialog.getByRole("button", { name: new RegExp(`(phông nền|background) ${Number(background)}$`, "i") }).first();
        if (await swatch.isVisible().catch(() => false)) { await swatch.click(); bgApplied = true; await jitter(500, 1000); }
      }
      if (!bgApplied) throw new Error("không thấy bảng nền màu trong hộp soạn bài (nhóm này có thể tắt nền màu) — đổi loại bài sang Trạng thái rồi đăng lại");
    }

    if (media.length) {
      const files = await writeMediaFiles(media);
      let input = dialog.locator('input[type="file"]').first();
      if (!(await input.count())) {
        const photoBtn = dialog.getByRole("button", { name: /Ảnh\/video|Photo\/video/i }).first();
        if (await photoBtn.isVisible().catch(() => false)) await photoBtn.click();
        input = dialog.locator('input[type="file"]').first();
      }
      await input.setInputFiles(files);
      await jitter(3000, 5000 + media.length * 1500);
    } else if (link) {
      await jitter(2500, 4000); // let the link card load
    }

    const postBtn = dialog.getByRole("button", { name: /^(Đăng|Post|Tiếp|Next)$/i }).last();
    await postBtn.waitFor();
    if (dryRun) {
      const shot = await s.shot("dryrun-post");
      return { ok: true, dryRun: true, shot };
    }
    await postBtn.click();
    // Profile/Page composer: "Tiếp/Next" opens a "Post settings" screen with the real Post button.
    const anyDialog = page.getByRole("dialog");
    const finalBtn = anyDialog.getByRole("button", { name: /^(Đăng|Post)$/i }).last();
    if (await finalBtn.waitFor({ timeout: 6000 }).then(() => true, () => false)) {
      await jitter(600, 1200);
      await finalBtn.click().catch(() => {});
    }
    // Done when no composer/settings dialog is left (uploads can take a while).
    const composerOpen = () => page.getByRole("dialog").filter({ hasText: /Tạo bài viết|Create post|Cài đặt bài viết|Post settings/i }).first().isVisible().catch(() => false);
    const until = Date.now() + 90_000;
    while (Date.now() < until && (await composerOpen())) await sleep(1500);
    if (await composerOpen()) {
      const shot = await s.shot("post-stuck");
      throw Object.assign(new Error("bấm Đăng nhưng hộp soạn bài không đóng"), { shot });
    }
    await jitter(1500, 2500);
    const pending = await page.getByText(/đang chờ phê duyệt|pending approval|đang chờ quản trị viên/i).first().isVisible().catch(() => false);
    return { ok: true, pending, url };
  } catch (err) {
    if (!err.shot) err.shot = await s.shot("post-error");
    throw err;
  } finally {
    await s.close();
  }
}

/**
 * Reel (trang cá nhân hoặc Page): facebook.com/reels/create → tải 1 video → mô tả
 * → Tiếp → Đăng. Nhóm không có Reel.
 */
export async function createReel(account, where, { text = "", media = [], dryRun = false, headless = true } = {}) {
  if (where.type === "group") throw new Error("Facebook không cho đăng Reel vào nhóm — chọn trang cá nhân hoặc Page, hoặc đổi sang Chữ + video");
  const video = media.find((m) => /^video\//.test(m.type || ""));
  if (!video) throw new Error("Reel cần một tệp video");
  const s = await openSession(account, { actAs: where.type === "page" ? where.targetId : "", headless });
  const { page } = s;
  try {
    await page.goto("https://www.facebook.com/reels/create/", { waitUntil: "domcontentloaded" });
    await assertLoggedIn(page);
    await jitter(4000, 6000);
    await dismissPopups(page);
    const input = page.locator('input[type="file"][accept*="video"]').first();
    if (!(await input.waitFor({ state: "attached", timeout: 20000 }).then(() => true, () => false))) throw new Error("không mở được trang tạo Reel");
    await input.setInputFiles(await writeMediaFiles([video]));
    const box = page.locator('[contenteditable="true"][aria-label*="thước phim" i], [contenteditable="true"][aria-label*="reel" i]').first();
    if (!(await box.waitFor({ timeout: 90_000 }).then(() => true, () => false))) throw new Error("tải video lên Reel không xong (video quá dài hoặc sai định dạng?)");
    await jitter(2000, 3500);
    if (text) { await box.click(); await typeHuman(page, text); }
    const nx = page.getByRole("button", { name: /^(Tiếp|Next)$/ }).last();
    for (let i = 0; i < 3 && (await nx.isVisible().catch(() => false)); i++) { await nx.click(); await jitter(2500, 4000); }
    const postBtn = page.getByRole("button", { name: /^(Đăng|Post|Publish)$/ }).last();
    if (!(await postBtn.waitFor({ timeout: 30_000 }).then(() => true, () => false))) throw new Error("không thấy nút Đăng của Reel");
    if (dryRun) return { ok: true, dryRun: true, shot: await s.shot("dryrun-reel") };
    // Nút Đăng mờ khi video còn đang xử lý → chờ bật.
    for (let i = 0; i < 60 && (await postBtn.getAttribute("aria-disabled").catch(() => null)) === "true"; i++) await sleep(2000);
    await postBtn.click();
    const until = Date.now() + 120_000;
    while (Date.now() < until && /\/reels\/create/.test(page.url()) && (await postBtn.isVisible().catch(() => false))) await sleep(2000);
    if (/\/reels\/create/.test(page.url()) && (await postBtn.isVisible().catch(() => false))) {
      throw Object.assign(new Error("bấm Đăng Reel nhưng trang không chuyển"), { shot: await s.shot("reel-stuck") });
    }
    await jitter(1500, 2500);
    return { ok: true, url: page.url().includes("/reels/create") ? "" : page.url() };
  } catch (err) {
    if (!err.shot) err.shot = await s.shot("reel-error");
    throw err;
  } finally {
    await s.close();
  }
}

/**
 * Tin (Story) của trang cá nhân hoặc Page: facebook.com/stories/create → tải 1
 * ảnh/video → (thêm chữ) → Chia sẻ lên tin. Tin tự mất sau 24 giờ.
 */
export async function createStory(account, where, { text = "", media = [], dryRun = false, headless = true } = {}) {
  if (where.type === "group") throw new Error("Facebook không cho đăng Tin vào nhóm — chọn trang cá nhân hoặc Page");
  const file = media.find((m) => /^(image|video)\//.test(m.type || ""));
  if (!file) throw new Error("Tin cần một ảnh hoặc video");
  const s = await openSession(account, { actAs: where.type === "page" ? where.targetId : "", headless });
  const { page } = s;
  try {
    await page.goto("https://www.facebook.com/stories/create/", { waitUntil: "domcontentloaded" });
    await assertLoggedIn(page);
    await jitter(4000, 6000);
    await dismissPopups(page);
    const input = page.locator('input[type="file"]').first();
    if (!(await input.waitFor({ state: "attached", timeout: 20000 }).then(() => true, () => false))) throw new Error("không mở được trang tạo tin");
    await input.setInputFiles(await writeMediaFiles([file]));
    const share = page.getByRole("button", { name: /^(Chia sẻ lên tin|Share to story)$/i }).first();
    if (!(await share.waitFor({ timeout: 90_000 }).then(() => true, () => false))) throw new Error("tải tệp lên Tin không xong");
    await jitter(1500, 3000);
    const line = String(text || "").split("\n").map((x) => x.trim()).filter(Boolean).join(" ").slice(0, 200);
    if (line) {
      const add = page.getByText(/^(Thêm văn bản|Add text)$/i).first();
      if (await add.isVisible().catch(() => false)) {
        await add.click();
        await jitter(800, 1500);
        const ta = page.locator('textarea, [contenteditable="true"]').last();
        if (await ta.waitFor({ timeout: 8000 }).then(() => true, () => false)) { await ta.click(); await typeHuman(page, line); }
      }
    }
    if (dryRun) return { ok: true, dryRun: true, shot: await s.shot("dryrun-story") };
    await share.click();
    const until = Date.now() + 90_000;
    while (Date.now() < until && (await share.isVisible().catch(() => false))) await sleep(2000);
    if (await share.isVisible().catch(() => false)) throw Object.assign(new Error("bấm Chia sẻ lên tin nhưng chưa xong"), { shot: await s.shot("story-stuck") });
    await jitter(1500, 2500);
    return { ok: true, url: "" };
  } catch (err) {
    if (!err.shot) err.shot = await s.shot("story-error");
    throw err;
  } finally {
    await s.close();
  }
}

/** Comment on a post URL. */
export async function createComment(account, postUrl, { text = "", actAs = "", dryRun = false, headless = true } = {}) {
  const s = await openSession(account, { actAs, headless });
  const { page } = s;
  try {
    await page.goto(postUrl, { waitUntil: "domcontentloaded" });
    await assertLoggedIn(page);
    await jitter(2500, 4000);
    const box = page.locator('[contenteditable="true"][aria-label*="Bình luận" i], [contenteditable="true"][aria-label*="comment" i], [contenteditable="true"][aria-label*="Viết câu trả lời" i]').first();
    if (!(await box.waitFor({ timeout: 25000 }).then(() => true, () => false))) {
      const btn = page.getByRole("button", { name: /^(Bình luận|Comment|Viết bình luận)$/i }).first();
      if (await btn.isVisible().catch(() => false)) await btn.click();
      await box.waitFor({ timeout: 10000 }).catch(() => { throw new Error("không thấy ô bình luận (bài có thể đã tắt bình luận hoặc bị xoá)"); });
    }
    await box.scrollIntoViewIfNeeded().catch(() => {});
    await box.click();
    await jitter(300, 800);
    await typeHuman(page, text);
    if (dryRun) return { ok: true, dryRun: true, shot: await s.shot("dryrun-comment") };
    await page.keyboard.press("Enter");
    await jitter(2500, 4000);
    return { ok: true, url: postUrl };
  } catch (err) {
    if (!err.shot) err.shot = await s.shot("comment-error");
    throw err;
  } finally {
    await s.close();
  }
}

/** Read recent posts of a group: [{ url, text, author }]. */
export async function readGroupFeed(account, groupId, { limit = 15, headless = true, actAs = "", deep = null } = {}) {
  const s = await openSession(account, { headless, actAs });
  const { page } = s;
  try {
    await page.goto(`https://www.facebook.com/groups/${groupId}?sorting_setting=CHRONOLOGICAL`, { waitUntil: "domcontentloaded" });
    return await collectFeed(page, limit, "\\/groups\\/[^/]+\\/(posts|permalink)\\/\\d+", deep || {});
  } finally {
    await s.close();
  }
}

/** Link bài trên trang cá nhân / fanpage: /<tên>/posts/<id>, permalink.php?story_fbid=…,
 *  /<tên>/videos/<id>, /reel/<id>. Giữ query cho permalink.php vì id bài nằm ở đó. */
export const TIMELINE_POST_RE = "facebook\\.com\\/(?:(?!groups\\/)[^/?#]+\\/posts\\/[\\w]+|permalink\\.php\\?story_fbid=[\\w]+(?:&|&amp;)id=\\d+|story\\.php\\?story_fbid=[\\w]+(?:&|&amp;)id=\\d+|(?!groups\\/)[^/?#]+\\/videos\\/\\d+|reel\\/\\d+)";

/** Bài mới nhất trên trang cá nhân hoặc fanpage (đọc như người xem, không đăng gì). */
export async function readTimelinePosts(account, pageUrl, { limit = 5, headless = true, actAs = "" } = {}) {
  const s = await openSession(account, { headless, actAs });
  const { page } = s;
  try {
    await page.goto(pageUrl, { waitUntil: "domcontentloaded" });
    return await collectFeed(page, limit, TIMELINE_POST_RE);
  } finally {
    await s.close();
  }
}

export const GROUP_POST_RE = "\\/groups\\/[^/]+\\/(posts|permalink)\\/\\d+";

/**
 * Bộ lọc "Ngày đăng" của trang tìm kiếm Facebook (tham số filters=base64 JSON),
 * vd year=2026 → chỉ bài đăng trong năm 2026. Facebook không nhận thì vẫn trả kết quả thường.
 */
export function fbYearFilter(year) {
  const y = String(year);
  const args = JSON.stringify({ start_year: y, start_month: `${y}-1`, end_year: y, end_month: `${y}-12`, start_day: `${y}-1-1`, end_day: `${y}-12-31` });
  return Buffer.from(JSON.stringify({ "rp_creation_time:0": JSON.stringify({ name: "creation_time", args }) })).toString("base64");
}

/** Tìm bài trong một nhóm theo từ khoá (trang tìm kiếm của nhóm). deep = { year, rounds, since } để quét sâu. */
export async function searchGroupPosts(account, groupId, q, { limit = 10, headless = true, deep = null } = {}) {
  const s = await openSession(account, { headless });
  try {
    const f = deep?.year ? `&filters=${encodeURIComponent(fbYearFilter(deep.year))}` : "";
    await s.page.goto(`https://www.facebook.com/groups/${groupId}/search/?q=${encodeURIComponent(q)}${f}`, { waitUntil: "domcontentloaded" });
    return await collectFeed(s.page, limit, GROUP_POST_RE, deep || {});
  } finally {
    await s.close();
  }
}

/** Tìm bài trên toàn Facebook theo từ khoá (bài công khai + bài trong nhóm bạn đã vào). */
export async function searchAllPosts(account, q, { limit = 15, headless = true, deep = null } = {}) {
  const s = await openSession(account, { headless });
  try {
    const f = deep?.year ? `&filters=${encodeURIComponent(fbYearFilter(deep.year))}` : "";
    await s.page.goto(`https://www.facebook.com/search/posts/?q=${encodeURIComponent(q)}${f}`, { waitUntil: "domcontentloaded" });
    return await collectFeed(s.page, limit, `(?:${GROUP_POST_RE})|(?:${TIMELINE_POST_RE})`, deep || {});
  } finally {
    await s.close();
  }
}

/**
 * Đọc bài mới trên trang cá nhân / fanpage cho Radar bài viết.
 * Fanpage mới của Facebook không có [role=feed]/[role=article] và link bài chỉ được
 * gắn khi rê chuột vào dòng thời gian (thẻ a "?__cft__" không chữ) → rê vào từng bài.
 * Trả về [{ url, text, author, image }]. Chỉ đọc, không bấm thích / bình luận.
 */
/** Quét lùi (vd cả năm): đủ ≥3 bài cũ hơn `until` thì dừng — bỏ qua 1–2 bài ghim cũ ở đầu trang. */
function pastUntil(posts, until, key = (p) => p.postedAt || p.time) {
  if (!until) return false;
  const t = new Date(until).getTime();
  let n = 0;
  for (const p of posts) { const d = new Date(key(p) || NaN).getTime(); if (d < t && ++n >= 3) return true; }
  return false;
}

export async function readPagePosts(account, pageUrl, { limit = 10, headless = true, rounds = 10, until = null } = {}) {
  const s = await openSession(account, { headless });
  const { page } = s;
  const MSG = '[data-ad-rendering-role="story_message"], [data-ad-preview="message"], [data-ad-comet-preview="message"]';
  try {
    await page.goto(pageUrl, { waitUntil: "domcontentloaded" });
    await assertLoggedIn(page);
    await jitter(4000, 5500);
    await dismissPopups(page);
    const blocked = await page.evaluate(() => /không xem được nội dung này|content isn't available|This content isn't available/i.test(document.body.innerText.slice(0, 800)));
    if (blocked) throw new Error("Facebook báo không xem được trang này — kiểm tra lại link");
    const seen = new Map();
    let idle = 0;
    for (let round = 0; round < rounds && seen.size < limit && idle < (until ? 5 : 3); round++) {
      // Mở "Xem thêm" để đọc trọn bài dài.
      const opened = await page.evaluate((MSG) => {
        let n = 0;
        for (const b of document.querySelectorAll(`${MSG} div[role="button"]`)) if (/^(Xem thêm|See more)$/.test((b.innerText || "").trim())) { b.click(); n++; }
        return n;
      }, MSG).catch(() => 0);
      if (opened) await jitter(700, 1100);
      // Đánh số các bài mới + thẻ dòng thời gian của từng bài.
      const fresh = await page.evaluate((MSG) => {
        const ids = [];
        let k = Number(document.body.dataset.saiN || 0);
        for (const m of document.querySelectorAll(MSG)) {
          if (m.closest("[data-sai]") || m.closest('[aria-label^="Bình luận"], [aria-label^="Comment"]')) continue;
          let c = m;
          for (let i = 0; i < 14 && c.parentElement; i++) { c = c.parentElement; if (c.matches('[aria-posinset], [role="article"]') || c.querySelector('[data-ad-rendering-role="profile_name"]')) break; }
          if (c.hasAttribute("data-sai")) continue;
          c.setAttribute("data-sai", String(++k));
          const ts = [...c.querySelectorAll("a[href]")].find((a) => /^\?__cft__|^#$/.test(a.getAttribute("href") || "") && !(a.innerText || "").trim());
          if (ts) ts.setAttribute("data-sai-ts", String(k));
          ids.push(k);
        }
        document.body.dataset.saiN = String(k);
        return ids;
      }, MSG);
      const when = {};
      for (const k of fresh) {
        await page.hover(`[data-sai-ts="${k}"]`, { timeout: 2500 }).catch(() => {});
        await jitter(250, 450);
        // Rê chuột vào giờ đăng → Facebook hiện ngày giờ đầy đủ trong tooltip.
        when[k] = await page.evaluate(() => [...document.querySelectorAll('[role="tooltip"]')].map((x) => x.innerText).filter(Boolean).pop() || "").catch(() => "");
      }
      const batch = await page.evaluate(({ MSG, ids }) => {
        const POST = /facebook\.com\/(?:(?!groups\/)[^/?#]+\/posts\/[\w]+|permalink\.php\?story_fbid=[\w]+|story\.php\?story_fbid=[\w]+|(?!groups\/)[^/?#]+\/videos\/\d+|reel\/\d+|photo\/?\?fbid=\d+)/;
        const clean = (h) => (/permalink\.php|story\.php|photo\/?\?fbid/.test(h) ? h.replace(/[&?]__cft__.*$/, "").replace(/&set=.*$/, "") : h.split("?")[0].replace(/\/$/, ""));
        return ids.map((k) => {
          const c = document.querySelector(`[data-sai="${k}"]`);
          if (!c) return null;
          const m = c.querySelector(MSG);
          const ts = c.querySelector(`[data-sai-ts="${k}"]`);
          const hrefs = [ts?.href, ...[...c.querySelectorAll("a[href]")].map((a) => a.href)].filter(Boolean);
          const post = hrefs.find((h) => POST.test(h) && !/photo/.test(h)) || hrefs.find((h) => POST.test(h)) || "";
          const text = (m?.innerText || "").replace(/\n?(Xem thêm|See more)$/, "").trim().slice(0, 6000);
          const author = (c.querySelector('[data-ad-rendering-role="profile_name"]')?.innerText || "").split("\n").map((x) => x.trim()).find(Boolean) || "";
          const image = [...c.querySelectorAll("img")].find((i) => i.naturalWidth > 250 && /fbcdn/.test(i.src))?.src || "";
          // Lượt tương tác (cho Theo dõi đối thủ): nhãn nút Bình luận / Chia sẻ có kèm số; tổng cảm xúc nằm cạnh "Xem ai đã bày tỏ cảm xúc".
          let box = c;
          for (let i = 0; i < 6 && box.parentElement && !box.querySelector('[aria-label*="về bài viết của"], [aria-label*="Comment by"], [aria-label="Xem ai đã bày tỏ cảm xúc về tin này"]'); i++) box = box.parentElement;
          const labels = [...box.querySelectorAll("[aria-label]")].map((e) => e.getAttribute("aria-label") || "");
          const num = (re) => labels.map((l) => l.match(re)?.[1]).find(Boolean) || "";
          const comments = num(/^Bình luận về bài viết của .*, ([\d.,]+\s*(?:K|N|Tr)?) bình luận$/i) || num(/^Comment .*, ([\d.,]+\s*K?) comments?$/i);
          const shares = num(/^Chia sẻ bài viết của .*, ([\d.,]+\s*(?:K|N|Tr)?) lượt chia sẻ$/i) || num(/([\d.,]+\s*K?) shares?$/i);
          let reactions = "";
          let rx = box.querySelector('[aria-label="Xem ai đã bày tỏ cảm xúc về tin này"], [aria-label="See who reacted to this"]');
          for (let i = 0; i < 4 && rx && !reactions; i++) { reactions = ((rx.innerText || "").split("\n").map((x) => x.trim()).find((x) => /^[\d.,]+\s*(K|N|Tr)?$/.test(x)) || ""); rx = rx.parentElement; }
          return { url: post ? clean(post) : "", text, author, image, k, reactions, comments, shares };
        }).filter(Boolean);
      }, { MSG, ids: fresh });
      let added = 0;
      for (const p of batch) {
        const key = p.url || `text:${p.text.slice(0, 120)}`;
        if (!p.text || seen.has(key)) continue;
        const { k, reactions, comments, shares, ...rest } = p;
        seen.set(key, { ...rest, postedAt: parsePostTime(when[k]), reactions: igCount(reactions), comments: igCount(comments), shares: igCount(shares) });
        added++;
      }
      idle = added ? 0 : idle + 1;
      if (pastUntil(seen.values(), until)) break;
      await page.mouse.wheel(0, 2000);
      await jitter(1800, 2800);
    }
    return [...seen.values()].slice(0, limit);
  } finally {
    await s.close();
  }
}

/**
 * Giao diện Facebook mới (trang cá nhân / fanpage / kết quả tìm kiếm): bài không còn
 * nằm trong [role=feed] / [role=article], và link giờ đăng chỉ là "?__cft__…" — Facebook
 * điền link thật khi rê chuột vào. Nên: đi từ khối nội dung bài (story_message) lên khung
 * bài, rê chuột vào giờ đăng để lấy link; không được thì suy ra từ ảnh (set=pcb.<mã bài>).
 */
async function collectByMessage(page, linkRe) {
  const tagged = await page.evaluate(() => {
    const res = [];
    for (const m of document.querySelectorAll('[data-ad-rendering-role="story_message"]')) {
      if (m.dataset.saiDone) continue;
      if (m.closest('div[role="article"][aria-label^="Bình luận"], div[role="article"][aria-label^="Comment"]')) continue;
      let c = m, d = 0;
      while (c && d < 25 && !c.querySelector('[data-ad-rendering-role="profile_name"]')) { c = c.parentElement; d++; }
      if (!c) continue;
      m.dataset.saiDone = "1";
      window.__saiN = (window.__saiN || 0) + 1;
      const k = String(window.__saiN);
      const ts = [...c.querySelectorAll('a[role="link"]')].find((a) => {
        if (a.closest('[data-ad-rendering-role="story_message"], [data-ad-rendering-role="profile_name"]')) return false;
        const h = a.getAttribute("href") || "";
        return h.startsWith("?") || h === "#" || /\/(posts|permalink|videos|reel)\b|story_fbid|pfbid/.test(h);
      });
      if (ts) ts.dataset.saiTs = k;
      const pcb = [...c.querySelectorAll('a[href*="set=pcb."]')].map((a) => a.href.match(/set=pcb\.(\d+)/)?.[1]).find(Boolean) || "";
      res.push({
        k, pcb, hasTs: Boolean(ts),
        text: (m.innerText || "").replace(/\n?(Xem thêm|See more)$/, "").slice(0, 6000),
        author: (c.querySelector('[data-ad-rendering-role="profile_name"]')?.innerText || "").split("\n")[0].trim(),
        imgAlt: [...c.querySelectorAll("img[alt]")].map((i) => i.alt).filter((t) => t.length > 15 && !/ảnh đại diện|profile/i.test(t)).slice(0, 2).join(" | "),
        image: [...c.querySelectorAll("img")].find((i) => i.naturalWidth > 200)?.src || "",
        group: (c.querySelector('a[href*="/groups/"]')?.href.match(/\/groups\/([^/?]+)/) || [])[1] || "",
      });
    }
    return res;
  }).catch(() => []);
  const re = new RegExp(linkRe);
  const where = new URL(page.url());
  const out = [];
  for (const t of tagged) {
    let href = "", when = "";
    if (t.hasTs) {
      try {
        const a = page.locator(`a[data-sai-ts="${t.k}"]`).first();
        await a.hover({ timeout: 3000 });
        await page.waitForTimeout(450);
        href = await a.evaluate((el) => el.href);
        // Rê chuột vào giờ đăng → Facebook hiện ngày giờ đầy đủ trong tooltip.
        when = await page.evaluate(() => [...document.querySelectorAll('[role="tooltip"]')].map((x) => x.innerText).filter(Boolean).pop() || "").catch(() => "");
      } catch { /* giữ trống, thử cách dưới */ }
    }
    if (!re.test(href) && t.pcb) {
      const g = where.pathname.match(/^\/groups\/([^/]+)/)?.[1] || t.group;
      const owner = where.pathname.split("/").filter(Boolean)[0];
      if (g) href = `https://www.facebook.com/groups/${g}/posts/${t.pcb}/`;
      else if (owner && !/^(search|watch|profile\.php)$/.test(owner)) href = `https://www.facebook.com/${owner}/posts/${t.pcb}`;
      else if (where.pathname === "/profile.php") href = `https://www.facebook.com/permalink.php?story_fbid=${t.pcb}&id=${where.searchParams.get("id")}`;
    }
    if (!href || !re.test(href)) continue;
    const url = /permalink\.php|story\.php/.test(href) ? href.replace(/&__.*$/, "").replace(/&comment_id=.*$/, "") : href.split("?")[0].replace(/\/$/, "");
    out.push({ url, text: t.text, author: t.author, imgAlt: t.imgAlt, image: t.image, postedAt: parsePostTime(when) });
  }
  return out;
}

/** "Thứ Sáu, 21 tháng 11, 2025 lúc 10:05" / "Friday, November 21, 2025 at 10:05 AM" → ISO, không đọc được → "". */
export function parsePostTime(s) {
  s = String(s || "").replace(/\s+/g, " ").trim();
  if (!s) return "";
  const vi = s.match(/(\d{1,2}) tháng (\d{1,2}),? (\d{4})(?: lúc (\d{1,2}):(\d{2}))?/i);
  if (vi) {
    const d = new Date(+vi[3], +vi[2] - 1, +vi[1], +(vi[4] || 0), +(vi[5] || 0));
    return Number.isNaN(d.getTime()) ? "" : d.toISOString();
  }
  const t = Date.parse(s.replace(/^[A-Za-z]+, /, "").replace(" at ", " "));
  return Number.isNaN(t) ? "" : new Date(t).toISOString();
}

/**
 * rounds = số lần cuộn (mặc định 8 như cũ). Quét sâu (Radar nhóm "cả năm"): rounds lớn,
 * dừng sớm khi 4 lượt cuộn liền không có bài mới, hoặc khi gặp liên tiếp bài đăng trước `since`.
 */
async function collectFeed(page, limit, linkRe, { rounds = 8, since = null } = {}) {
  {
    await assertLoggedIn(page);
    await jitter(3000, 4500);
    await dismissPopups(page);
    const seen = new Map();
    const deep = rounds > 8;
    const sinceMs = since ? Date.parse(since) : NaN;
    let idle = 0, older = 0;
    for (let i = 0; i < rounds && seen.size < limit; i++) {
      // Bài dài bị cắt "… Xem thêm": mở ra để đọc trọn.
      const opened = await page.evaluate(() => {
        let n = 0;
        for (const b of document.querySelectorAll('[data-ad-rendering-role="story_message"] div[role="button"], [data-ad-preview="message"] div[role="button"], [role="feed"] div[role="button"], div[role="article"] div[role="button"]')) {
          if (/^(Xem thêm|See more)$/.test((b.innerText || "").trim()) && b.closest('[data-ad-rendering-role="story_message"], [data-ad-preview="message"], [data-ad-comet-preview="message"]')) { b.click(); n++; }
        }
        return n;
      }).catch(() => 0);
      if (opened) await jitter(600, 1000);
      const batch = await page.evaluate((reSrc) => {
        const re = new RegExp(reSrc);
        const out = [];
        for (const art of document.querySelectorAll('[role="feed"] > div, div[role="article"]')) {
          if (art.closest('div[role="article"][aria-label^="Bình luận"], div[role="article"][aria-label^="Comment"]')) continue;
          const a = [...art.querySelectorAll("a[href]")].map((x) => x.href).find((h) => re.test(h));
          if (!a) continue;
          const url = /permalink\.php|story\.php/.test(a) ? a.replace(/&__.*$/, "").replace(/&comment_id=.*$/, "") : a.split("?")[0].replace(/\/$/, "");
          const msg = art.querySelector('[data-ad-rendering-role="story_message"], [data-ad-preview="message"], [data-ad-comet-preview="message"]');
          const text = (msg?.innerText || "").replace(/\n?(Xem thêm|See more)$/, "").slice(0, 6000);
          const author = art.querySelector('[data-ad-rendering-role="profile_name"]')?.innerText || "";
          const imgAlt = [...art.querySelectorAll("img[alt]")].map((i) => i.alt).filter((t) => t.length > 15 && !/ảnh đại diện|profile/i.test(t)).slice(0, 2).join(" | ");
          const image = [...art.querySelectorAll("img")].find((i) => i.naturalWidth > 200)?.src || "";
          out.push({ url, text, author, imgAlt, image });
        }
        return out;
      }, linkRe);
      const before = seen.size;
      for (const p of batch) if (!seen.has(p.url)) seen.set(p.url, p);
      for (const p of await collectByMessage(page, linkRe)) {
        if (seen.has(p.url) && !seen.get(p.url).postedAt && p.postedAt) seen.get(p.url).postedAt = p.postedAt;
        if (!seen.has(p.url)) seen.set(p.url, p);
        if (!Number.isNaN(sinceMs) && p.postedAt) older = Date.parse(p.postedAt) < sinceMs ? older + 1 : 0;
      }
      if (deep) {
        idle = seen.size > before ? 0 : idle + 1;
        if (idle >= 4 || older >= 3) break; // hết bài, hoặc đã cuộn qua mốc thời gian cần lấy
        // Cuộn sâu: dọn bớt bài đã đọc khỏi trang để trình duyệt không nặng dần.
        if (i % 10 === 9) await page.evaluate(() => { const arts = [...document.querySelectorAll('[role="feed"] > div')]; for (const a of arts.slice(0, Math.max(0, arts.length - 15))) a.style.display = "none"; }).catch(() => {});
      }
      await page.mouse.wheel(0, 2200);
      await jitter(1500, 2500);
    }
    return [...seen.values()].slice(0, limit);
  }
}

/** Comments under one post (top level, as shown). */
export async function readPostComments(account, postUrl, { actAs = "", headless = true, limit = 40 } = {}) {
  const s = await openSession(account, { headless, actAs });
  const { page } = s;
  try {
    await page.goto(postUrl, { waitUntil: "domcontentloaded" });
    await assertLoggedIn(page);
    await jitter(3000, 4500);
    await dismissPopups(page);
    for (let i = 0; i < 3; i++) {
      const more = page.getByRole("button", { name: /(Xem thêm bình luận|View more comments|Xem các bình luận trước|Xem tất cả)/i }).first();
      if (!(await more.isVisible().catch(() => false))) break;
      await more.click().catch(() => {});
      await jitter(1500, 2500);
    }
    const items = await page.evaluate(() => [...document.querySelectorAll('div[role="article"][aria-label]')]
      .filter((a) => /^(Bình luận|Comment|Phản hồi|Reply)/i.test(a.getAttribute("aria-label")))
      .map((a) => {
        const label = a.getAttribute("aria-label");
        const author = label.replace(/^(Bình luận|Comment|Phản hồi|Reply)(\s+(của|dưới tên|bởi|by|from))?\s*/i, "")
          .replace(/\s+(\d+\s*(giây|phút|giờ|ngày|tuần|tháng|năm|[smhdwy])\b.*|vào .*|Vừa xong.*)$/i, "").trim();
        const own = [...a.querySelectorAll('div[dir="auto"]')].filter((d) => d.closest('[role="article"]') === a && !d.querySelector('div[dir="auto"]'));
        const text = [...new Set(own.map((d) => d.innerText.trim()).filter(Boolean))].join("\n");
        const img = [...a.querySelectorAll("img")].find((i) => i.closest('[role="article"]') === a && i.naturalWidth > 100)?.src || "";
        const link = [...a.querySelectorAll('a[href*="comment_id="]')].find((x) => x.closest('[role="article"]') === a)?.href || "";
        // Lượt thích + số trả lời của bình luận này (để não bình luận đo tương tác) — đọc được thì có, không thì null.
        const rx = [...a.querySelectorAll("[aria-label]")].map((x) => x.getAttribute("aria-label")).find((l) => /^\d[\d.,]*\s*(cảm xúc|reactions?)\b/i.test(l || ""));
        const box = a.parentElement?.parentElement || a.parentElement;
        const rp = box ? [...box.querySelectorAll('[role="button"], span')].map((x) => x.innerText || "").find((x) => /(\d+)\s*(phản hồi|repl(y|ies))/i.test(x)) : "";
        return { author, text, img, link, reply: /^(Phản hồi|Reply)/i.test(label),
          reactions: rx ? Number(rx.match(/^\d[\d.,]*/)[0].replace(/[.,]/g, "")) : null, replyCount: rp ? Number(rp.match(/(\d+)\s*(phản hồi|repl)/i)[1]) : null };
      }));
    const seen = new Set();
    return items.filter((c) => { const k = c.author + "|" + c.text; if (!c.text && !c.img || seen.has(k)) return false; seen.add(k); return true; }).slice(0, limit);
  } finally {
    await s.close();
  }
}

/** Expand {a|b|c} spintax. */
export function spin(text) {
  let s = String(text);
  const re = /\{([^{}]*)\}/;
  while (re.test(s)) s = s.replace(re, (_, body) => { const opts = body.split("|"); return opts[Math.floor(Math.random() * opts.length)]; });
  return s;
}

export const REACTIONS = { like: /^(Thích|Like)$/i, love: /^(Yêu thích|Love)$/i, care: /^(Thương thương|Care)$/i, haha: /^Haha$/i, wow: /^Wow$/i, sad: /^(Buồn|Sad)$/i, angry: /^(Phẫn nộ|Angry)$/i };

/**
 * Engage with one post in a single session: react and/or comment.
 * Returns { ok, reacted, already, commented, dryRun, shot? }.
 */
export async function engagePost(account, postUrl, { reaction = "", comment = "", image = "", actAs = "", dryRun = false, headless = true } = {}) {
  const s = await openSession(account, { actAs, headless });
  const { page } = s;
  const out = { ok: true, reacted: false, already: false, commented: false, dryRun };
  try {
    await page.goto(postUrl, { waitUntil: "domcontentloaded" });
    await assertLoggedIn(page);
    // Wait for the post's action bar.
    const likeBtn = page.getByRole("button", { name: /^(Thích|Like|Gỡ Thích|Remove Like|Bỏ thích|Thay đổi cảm xúc.*|Change .*reaction.*)$/i }).first();
    if (!(await likeBtn.waitFor({ timeout: 25000 }).then(() => true, () => false))) throw new Error("không mở được bài viết (bài bị xoá, riêng tư hoặc link sai)");
    await jitter(1500, 3000);

    if (reaction) {
      const label = (await likeBtn.getAttribute("aria-label")) || "";
      if (/Gỡ|Remove|Bỏ|Thay đổi|Change/i.test(label)) out.already = true;
      else if (!dryRun) {
        await likeBtn.scrollIntoViewIfNeeded().catch(() => {});
        if (reaction === "like") await likeBtn.click();
        else {
          await likeBtn.hover();
          await jitter(1200, 1800);
          const pick = page.getByRole("button", { name: REACTIONS[reaction] || REACTIONS.like }).last();
          await pick.click({ timeout: 6000 });
        }
        out.reacted = true;
        await jitter(1200, 2200);
      }
    }

    if (comment) {
      const box = page.locator('[contenteditable="true"][aria-label*="Bình luận" i], [contenteditable="true"][aria-label*="comment" i], [contenteditable="true"][aria-label*="Viết câu trả lời" i]').first();
      if (!(await box.waitFor({ timeout: 15000 }).then(() => true, () => false))) throw new Error("không thấy ô bình luận (bài có thể đã tắt bình luận)");
      await box.scrollIntoViewIfNeeded().catch(() => {});
      await box.click();
      await jitter(300, 800);
      await typeHuman(page, comment);
      if (image) {
        const form = box.locator("xpath=ancestor::form[1]");
        let inp = form.locator('input[type="file"]').first();
        if (!(await inp.count())) inp = page.locator('input[type="file"][accept*="image"]').last();
        if (!(await inp.count())) throw new Error("không thấy nút đính ảnh trong ô bình luận");
        await inp.setInputFiles(image);
        await jitter(4000, 6500);
        out.image = true;
      }
      if (!dryRun) {
        await page.keyboard.press("Enter");
        await jitter(2500, 4000);
        const blocked = await page.getByText(/tạm thời bị chặn|temporarily blocked|can't use this feature|không thể dùng tính năng này|đã bị hạn chế/i).first().isVisible().catch(() => false);
        if (blocked) throw new Error("Facebook tạm thời bị chặn bình luận");
        out.commented = true;
      }
    }
    if (dryRun) out.shot = await s.shot("dryrun-engage");
    return out;
  } catch (err) {
    if (!err.shot) err.shot = await s.shot("engage-error");
    throw err;
  } finally {
    await s.close();
  }
}


const COMMENT_BOX = '[contenteditable="true"][aria-label*="Bình luận" i], [contenteditable="true"][aria-label*="comment" i], [contenteditable="true"][aria-label*="Viết câu trả lời" i], [contenteditable="true"][aria-label*="Phản hồi" i], [contenteditable="true"][aria-label*="reply" i]';
const POST_LINK_RE = /\/groups\/[^/]+\/(posts|permalink)\/\d+/;

/** Links of my own posts in a group, newest first (from "Nội dung của bạn"). */
export async function findMyGroupPosts(account, groupId, { headless = true, pending = false, limit = 10 } = {}) {
  const s = await openSession(account, { headless });
  const { page } = s;
  try {
    await page.goto(`https://www.facebook.com/groups/${groupId}/${pending ? "my_pending_content" : "my_posted_content"}`, { waitUntil: "domcontentloaded" });
    await assertLoggedIn(page);
    await jitter(3500, 5000);
    await dismissPopups(page);
    const out = await page.evaluate((reSrc) => {
      const re = new RegExp(reSrc);
      const seen = new Set(), list = [];
      for (const a of document.querySelectorAll("a[href]")) {
        if (!re.test(a.href)) continue;
        const url = a.href.split("?")[0].replace(/\/$/, "");
        if (seen.has(url)) continue;
        seen.add(url);
        const art = a.closest('div[role="article"]') || a.closest('[role="feed"] > div');
        const msg = art?.querySelector('[data-ad-rendering-role="story_message"], [data-ad-preview="message"], [dir="auto"]');
        list.push({ url, text: (msg?.innerText || "").slice(0, 300) });
      }
      const empty = /chưa có|no posts|không có bài viết|nothing to show/i.test(document.body.innerText.slice(0, 20000));
      return { list, empty };
    }, POST_LINK_RE.source);
    return { posts: out.list.slice(0, limit), empty: out.empty && !out.list.length };
  } finally {
    await s.close();
  }
}

/**
 * Does this group hold posts for admin approval? Looks at my pending posts and the
 * "đang chờ phê duyệt" banner. Returns "required" | "unknown" (we never claim
 * "instant" without having posted there).
 */
export async function checkGroupApproval(account, groupId, { headless = true } = {}) {
  const s = await openSession(account, { headless });
  const { page } = s;
  try {
    await page.goto(`https://www.facebook.com/groups/${groupId}`, { waitUntil: "domcontentloaded" });
    await assertLoggedIn(page);
    await jitter(3500, 5000);
    await dismissPopups(page);
    const banner = await page.getByText(/đang chờ (quản trị viên )?phê duyệt|pending approval|chờ duyệt/i).first().isVisible().catch(() => false);
    if (banner) return { approval: "required", why: "nhóm đang giữ bài của bạn chờ duyệt" };
    const rule = await page.getByText(/(bài viết|posts?) (phải|cần|must|need).{0,40}(phê duyệt|duyệt|approv)/i).first().isVisible().catch(() => false);
    if (rule) return { approval: "required", why: "nội quy nhóm ghi bài phải được duyệt" };
    return { approval: "unknown", why: "chưa thấy dấu hiệu duyệt bài" };
  } finally {
    await s.close();
  }
}

/** Reply under one comment (commentUrl contains comment_id=). */
export async function replyToComment(account, commentUrl, text, { dryRun = false, headless = true, actAs = "" } = {}) {
  const s = await openSession(account, { headless, actAs });
  const { page } = s;
  try {
    await page.goto(commentUrl, { waitUntil: "domcontentloaded" });
    await assertLoggedIn(page);
    await jitter(3500, 5000);
    await dismissPopups(page);
    const cid = (String(commentUrl).match(/comment_id=(\d+)/) || [])[1] || "";
    let art = cid ? page.locator(`div[role="article"]:has(a[href*="comment_id=${cid}"])`).last() : null;
    if (!art || !(await art.count())) throw new Error("không tìm thấy bình luận (có thể đã bị xoá)");
    const replyBtn = art.getByRole("button", { name: /^(Phản hồi|Trả lời|Reply)$/i }).first();
    if (!(await replyBtn.isVisible().catch(() => false))) throw new Error("không thấy nút Phản hồi dưới bình luận");
    await replyBtn.click();
    await jitter(800, 1500);
    const box = page.locator(COMMENT_BOX).last();
    await box.waitFor({ timeout: 10000 }).catch(() => { throw new Error("không mở được ô trả lời"); });
    await box.click();
    await typeHuman(page, text);
    if (dryRun) return { ok: true, dryRun: true, shot: await s.shot("dryrun-reply") };
    await page.keyboard.press("Enter");
    await jitter(2500, 4000);
    const blocked = await page.getByText(/tạm thời bị chặn|temporarily blocked|can't use this feature|không thể dùng tính năng này/i).first().isVisible().catch(() => false);
    if (blocked) throw new Error("Facebook tạm thời bị chặn bình luận");
    return { ok: true };
  } catch (err) {
    if (!err.shot) err.shot = await s.shot("reply-error");
    throw err;
  } finally {
    await s.close();
  }
}

/**
 * Bump my own post: optionally delete my previous bump comment (matched by its
 * text), then add a new comment. Returns { ok, deleted, commented, shot? }.
 */
export async function bumpPost(account, postUrl, { text, deleteText = "", dryRun = false, headless = true } = {}) {
  const s = await openSession(account, { headless });
  const { page } = s;
  const out = { ok: true, deleted: false, found: false, commented: false, dryRun };
  try {
    await page.goto(postUrl, { waitUntil: "domcontentloaded" });
    await assertLoggedIn(page);
    await jitter(3500, 5000);
    await dismissPopups(page);
    if (deleteText) {
      const snippet = String(deleteText).trim().slice(0, 40);
      const art = page.locator('div[role="article"][aria-label]').filter({ hasText: snippet }).first();
      if (await art.isVisible().catch(() => false)) {
        out.found = true;
        if (!dryRun) {
          await art.hover();
          await jitter(600, 1200);
          const menu = art.getByRole("button", { name: /(Chỉnh sửa hoặc xóa|Chỉnh sửa hoặc xoá|Edit or delete|Hành động với bình luận|Comment actions|Xem thêm tùy chọn)/i }).first();
          await menu.click({ timeout: 6000 });
          await jitter(500, 1000);
          await page.getByRole("menuitem", { name: /^(Xóa|Xoá|Delete)/i }).first().click({ timeout: 6000 });
          await jitter(500, 1000);
          await page.getByRole("dialog").getByRole("button", { name: /^(Xóa|Xoá|Delete)$/i }).last().click({ timeout: 6000 });
          await jitter(1500, 2500);
          out.deleted = true;
        }
      }
    }
    const box = page.locator(COMMENT_BOX).first();
    if (!(await box.waitFor({ timeout: 20000 }).then(() => true, () => false))) throw new Error("không thấy ô bình luận (bài có thể đã tắt bình luận hoặc bị xoá)");
    await box.scrollIntoViewIfNeeded().catch(() => {});
    await box.click();
    await jitter(300, 800);
    await typeHuman(page, text);
    if (dryRun) { out.shot = await s.shot("dryrun-bump"); return out; }
    await page.keyboard.press("Enter");
    await jitter(2500, 4000);
    const blocked = await page.getByText(/tạm thời bị chặn|temporarily blocked|can't use this feature|không thể dùng tính năng này/i).first().isVisible().catch(() => false);
    if (blocked) throw new Error("Facebook tạm thời bị chặn bình luận");
    out.commented = true;
    return out;
  } catch (err) {
    if (!err.shot) err.shot = await s.shot("bump-error");
    throw err;
  } finally {
    await s.close();
  }
}

/** Search Facebook groups by keyword: [{ id, name, url, meta }]. */
export async function searchGroups(account, q, { headless = true, limit = 30 } = {}) {
  const s = await openSession(account, { headless });
  const { page } = s;
  try {
    await page.goto(`https://www.facebook.com/search/groups/?q=${encodeURIComponent(q)}`, { waitUntil: "domcontentloaded" });
    await assertLoggedIn(page);
    await jitter(3500, 5000);
    await dismissPopups(page);
    const seen = new Map();
    for (let i = 0; i < 5 && seen.size < limit; i++) {
      const batch = await page.evaluate(() => {
        const out = [];
        for (const a of document.querySelectorAll('[role="feed"] a[href*="/groups/"], [role="main"] a[href*="/groups/"]')) {
          const m = a.href.match(/\/groups\/([^/?#]+)\/?(\?|$|#)/);
          if (!m || ["feed", "discover", "joins", "create"].includes(m[1])) continue;
          const name = (a.innerText || "").trim();
          if (!name || name.length < 3) continue;
          const card = a.closest('[role="article"]') || a.parentElement?.parentElement?.parentElement?.parentElement;
          const meta = (card?.innerText || "").replace(name, "").split("\n").map((x) => x.trim()).filter((x) => /thành viên|members|bài viết|posts|Công khai|Riêng tư|Public|Private/i.test(x)).slice(0, 2).join(" · ");
          out.push({ id: m[1], name, url: `https://www.facebook.com/groups/${m[1]}`, meta });
        }
        return out;
      });
      for (const g of batch) if (!seen.has(g.id)) seen.set(g.id, g);
      await page.mouse.wheel(0, 2200);
      await jitter(1500, 2500);
    }
    return [...seen.values()].slice(0, limit);
  } finally {
    await s.close();
  }
}

/**
 * Tìm Fanpage (cửa hàng, doanh nghiệp) theo từ khoá: [{ id, name, url, info: [dòng mô tả ngắn] }].
 * Chỉ đọc trang kết quả tìm kiếm, không bấm theo dõi / thích.
 */
export async function searchPages(account, q, { headless = true, limit = 30 } = {}) {
  const s = await openSession(account, { headless });
  const { page } = s;
  try {
    await page.goto(`https://www.facebook.com/search/pages/?q=${encodeURIComponent(q)}`, { waitUntil: "domcontentloaded" });
    await assertLoggedIn(page);
    await jitter(3500, 5000);
    await dismissPopups(page);
    const seen = new Map();
    for (let i = 0; i < 8 && seen.size < limit; i++) {
      const batch = await page.evaluate(() => {
        const SKIP = /^(search|groups|watch|marketplace|gaming|events|friends|messages|notifications|reel|stories|hashtag|photo|photos|videos|settings|help|policies|privacy|bookmarks|pages|business|ads|login|home\.php|story\.php|permalink\.php|l\.php)$/i;
        const out = [];
        for (const a of document.querySelectorAll('[role="feed"] a[href], [role="main"] a[href]')) {
          let u;
          try { u = new URL(a.href); } catch { continue; }
          if (!/(^|\.)facebook\.com$/.test(u.hostname)) continue;
          const seg = u.pathname.replace(/^\/+|\/+$/g, "").split("/");
          let pid = "";
          if (seg[0] === "profile.php") pid = u.searchParams.get("id") || "";
          else if (seg.length === 1 && seg[0] && !SKIP.test(seg[0])) pid = seg[0];
          else if (seg[0] === "people" && seg[2]) pid = seg[2];
          if (!pid) continue;
          const name = (a.innerText || "").trim().split("\n")[0];
          if (!name || name.length < 2 || /^(Thích|Like|Theo dõi|Follow|Nhắn tin|Message)$/i.test(name)) continue;
          // Thẻ kết quả: leo lên tới khối có nhiều dòng chữ (danh mục, người theo dõi, địa chỉ…).
          let card = a;
          for (let k = 0; k < 8 && card.parentElement; k++) { card = card.parentElement; if ((card.innerText || "").split("\n").length >= 3) break; }
          const info = (card.innerText || "").split("\n").map((x) => x.trim()).filter((x) => x && x !== name && !/^(Thích|Like|Theo dõi|Follow|Nhắn tin|Message|Đã thích|Liked|·)$/i.test(x)).slice(0, 4);
          const url = seg[0] === "profile.php" ? `https://www.facebook.com/profile.php?id=${pid}` : `https://www.facebook.com/${pid}`;
          out.push({ id: pid, name, url, info });
        }
        return out;
      });
      for (const p of batch) if (!seen.has(p.id)) seen.set(p.id, p);
      await page.mouse.wheel(0, 2400);
      await jitter(1500, 2600);
    }
    return [...seen.values()].slice(0, limit);
  } finally {
    await s.close();
  }
}

/**
 * Trạng thái nút tham gia nhóm, đọc từ nhãn các nút trên trang nhóm.
 * Tách riêng để kiểm thử không cần trình duyệt.
 */
export function joinStateFromLabels(labels = []) {
  const t = labels.map((x) => String(x || "").trim()).filter(Boolean);
  if (t.some((x) => /^(Đã tham gia|Joined)$/i.test(x))) return "joined";
  if (t.some((x) => /^(Hủy yêu cầu|Huỷ yêu cầu|Cancel request|Đã gửi yêu cầu|Requested)\b/i.test(x))) return "pending";
  if (t.some((x) => /^(Tham gia nhóm|Join group|Tham gia|Join)$/i.test(x))) return "open";
  return "unknown";
}

const JOIN_BTN = /^(Tham gia nhóm|Join group|Tham gia|Join)$/i;
const QA_DIALOG = /câu hỏi|questions|trả lời|answer|quy tắc|rules/i;
const QA_SUBMIT = /^(Gửi|Submit|Gửi câu trả lời|Submit answers|Gửi yêu cầu)$/i;

/**
 * Đọc hộp câu hỏi thành viên. Chạy trong trang (page/dialog.evaluate), không đoán
 * class của Facebook: chỉ dựa vào role/aria, nhãn và chữ đứng TRƯỚC mỗi ô.
 * Trả [{ i, type: text|radio|checkbox|rules, question, options[], required }].
 * Mỗi ô được gắn data-dkg-q="i" (và data-dkg-opt="j" cho lựa chọn) để điền lại đúng chỗ.
 *
 * Bài học từ Facebook thật (27/11/2026): ô chữ là contenteditable có chữ gợi ý
 * "Viết câu trả lời…", checkbox là <input> thật có value "on" và chữ nhãn nằm ngoài
 * input — nên không bao giờ lấy value/placeholder làm câu hỏi hay tên lựa chọn.
 */
export function readQuestionFormInPage(root) {
  const doc = root.ownerDocument;
  const clean = (s) => String(s || "").replace(/\s+/g, " ").trim();
  const firstLine = (s) => String(s || "").split("\n").map(clean).find(Boolean) || "";
  const GENERIC = /^(viết|write|nhập|enter|câu trả lời|your answer|answer|trả lời|on|off)\b|^(gửi|submit|huỷ|hủy|cancel|đóng|close|bắt buộc|required|không bắt buộc|optional|\*|\d+\s*\/\s*\d+)$/i;
  const isRules = (s) => /quy tắc|nội quy|rules|đồng ý|agree/i.test(s);
  const used = new Set(); // chữ đã thuộc về lựa chọn/câu hỏi trước → không lấy lại
  const byIds = (ids) => clean(String(ids || "").split(/\s+/).map((x) => doc.getElementById(x)?.innerText || "").join(" "));

  // Chữ gần nhất đứng trước `anchor` trong cùng khối (leo dần lên tối đa 8 tầng).
  const textBefore = (anchor, skip = []) => {
    let n = anchor;
    for (let k = 0; k < 8 && n && n !== root; k++) {
      n = n.parentElement;
      if (!n) break;
      const w = doc.createTreeWalker(n, NodeFilter.SHOW_TEXT);
      let last = "";
      for (let t = w.nextNode(); t; t = w.nextNode()) {
        if (anchor.contains(t)) break;
        if (!(t.compareDocumentPosition(anchor) & Node.DOCUMENT_POSITION_FOLLOWING)) break;
        const s = clean(t.textContent);
        if (!s || GENERIC.test(s) || skip.includes(s) || used.has(s)) continue;
        if (t.parentElement?.closest("[data-dkg-q], [data-dkg-txt], [aria-hidden='true']")) continue;
        last = s;
      }
      if (last) return last;
    }
    return "";
  };

  const sel = { radio: '[role="radio"], input[type="radio"]', checkbox: '[role="checkbox"], input[type="checkbox"]' };
  // Tên một lựa chọn: aria-label → nhãn gắn → chữ của chính nó → khối nhỏ quanh nó (chỉ chứa nó).
  const optText = (o, kind) => {
    const a = clean(o.getAttribute("aria-label"));
    if (a && !GENERIC.test(a)) return a;
    const lb = byIds(o.getAttribute("aria-labelledby"));
    if (lb && !GENERIC.test(lb)) return lb;
    if (o.id) { const l = root.querySelector(`label[for="${CSS.escape(o.id)}"]`); if (l && firstLine(l.innerText)) { l.setAttribute("data-dkg-txt", ""); return firstLine(l.innerText); } }
    const lab = o.closest("label");
    if (lab && firstLine(lab.innerText)) { lab.setAttribute("data-dkg-txt", ""); return firstLine(lab.innerText); }
    if (o.tagName !== "INPUT") { const t = firstLine(o.innerText); if (t && !GENERIC.test(t)) return t; }
    let p = o.parentElement;
    for (let k = 0; k < 4 && p && p !== root; k++, p = p.parentElement) {
      if (p.querySelectorAll(sel[kind]).length > 1) break;
      const t = firstLine(p.innerText);
      if (t && !GENERIC.test(t)) { p.setAttribute("data-dkg-txt", ""); return t; }
    }
    return "";
  };

  const out = [];
  const seen = new Set();
  const all = [...root.querySelectorAll('textarea, input[type="text"], input:not([type]), [contenteditable="true"], [role="textbox"], [role="radio"], input[type="radio"], [role="checkbox"], input[type="checkbox"]')];
  for (const el of all) {
    if (seen.has(el)) continue;
    if (el.parentElement?.closest('[contenteditable="true"], [role="textbox"]')) continue; // phần tử con của ô soạn
    const role = el.getAttribute("role") || "";
    const kind = role === "radio" || el.type === "radio" ? "radio" : role === "checkbox" || el.type === "checkbox" ? "checkbox" : "text";
    const i = out.length;
    if (kind === "text") {
      seen.add(el);
      el.setAttribute("data-dkg-q", String(i));
      const label = el.id && root.querySelector(`label[for="${CSS.escape(el.id)}"]`);
      const aria = clean(el.getAttribute("aria-label"));
      const lb = byIds(el.getAttribute("aria-labelledby"));
      const placeholder = clean(el.getAttribute("placeholder") || el.getAttribute("aria-placeholder"));
      const q = [clean(label?.innerText), lb, aria].find((x) => x && !GENERIC.test(x)) || textBefore(el, [placeholder, aria]);
      if (q) used.add(q);
      out.push({ i, type: "text", question: q, options: [], required: el.required || el.getAttribute("aria-required") === "true" });
      continue;
    }
    // Lựa chọn: gom theo nhóm (radiogroup, hoặc tổ tiên chung gần nhất có ≥2 lựa chọn cùng loại).
    let group = el.closest('[role="radiogroup"], [role="group"], fieldset');
    if (!group || group === root) {
      group = el.parentElement;
      for (let k = 0; k < 5 && group && group !== root && group.querySelectorAll(sel[kind]).length < 2; k++) group = group.parentElement;
    }
    let opts = [...(group || el.parentElement).querySelectorAll(sel[kind])].filter((o) => !seen.has(o));
    if (!opts.includes(el)) opts = [el];
    const names = opts.map((o) => optText(o, kind));
    opts.forEach((o, j) => { seen.add(o); o.setAttribute("data-dkg-q", String(i)); o.setAttribute("data-dkg-opt", String(j)); });
    if (kind === "checkbox" && opts.length === 1 && isRules(`${names[0]} ${textBefore(el)}`)) {
      names.forEach((x) => x && used.add(x));
      out.push({ i, type: "rules", question: names[0] || "Đồng ý với quy tắc nhóm", options: [], required: true });
      continue;
    }
    const legend = group?.querySelector("legend");
    const q = [clean(group?.getAttribute("aria-label")), byIds(group?.getAttribute("aria-labelledby")), clean(legend?.innerText)].find((x) => x && !GENERIC.test(x)) || textBefore(opts[0], names);
    names.forEach((x) => x && used.add(x));
    if (q) used.add(q);
    out.push({ i, type: kind, question: q, options: names, required: false });
  }
  return out;
}

/** Câu hỏi đọc ra có dùng được không (không trống, không phải chữ gợi ý/"on"). */
export function questionReadable(q) {
  const bad = (s) => !String(s || "").trim() || /^(viết|write|nhập|enter|câu trả lời|your answer|answer|trả lời|on|off)\b/i.test(String(s).trim());
  if (q.type === "rules") return true;
  if (bad(q.question)) return false;
  if ((q.type === "radio" || q.type === "checkbox") && (!q.options.length || q.options.some(bad))) return false;
  return true;
}

/** Điền câu trả lời đã duyệt vào hộp câu hỏi (cùng thứ tự với readQuestionForm). */
export async function fillQuestionForm(page, dialog, form, answers = []) {
  for (const q of form) {
    const a = answers[q.i];
    if (q.type === "text") {
      const v = String(a ?? "").trim();
      if (!v) continue;
      const box = dialog.locator(`[data-dkg-q="${q.i}"]`).first();
      await box.click();
      await page.keyboard.press(process.platform === "darwin" ? "Meta+A" : "Control+A").catch(() => {});
      await page.keyboard.press("Backspace").catch(() => {});
      await box.pressSequentially(v, { delay: 25 });
      await jitter(300, 700);
    } else if (q.type === "radio") {
      const j = q.options.findIndex((o) => o === a);
      if (j >= 0) { await dialog.locator(`[data-dkg-q="${q.i}"][data-dkg-opt="${j}"]`).first().click(); await jitter(250, 500); }
    } else if (q.type === "checkbox") {
      const want = new Set(Array.isArray(a) ? a : [a]);
      for (const [j, o] of q.options.entries()) {
        const box = dialog.locator(`[data-dkg-q="${q.i}"][data-dkg-opt="${j}"]`).first();
        const on = await box.evaluate((e) => e.getAttribute("aria-checked") === "true" || e.checked === true);
        if (want.has(o) !== on) { await box.click(); await jitter(200, 400); }
      }
    } else if (q.type === "rules" && a !== false) {
      const box = dialog.locator(`[data-dkg-q="${q.i}"]`).first();
      const on = await box.evaluate((e) => e.getAttribute("aria-checked") === "true" || e.checked === true);
      if (!on) { await box.click(); await jitter(250, 500); }
    }
  }
}

/** Lưu khung HTML (bỏ script/style/ảnh) của hộp câu hỏi + kết quả đọc vào data/shots để chẩn đoán. */
async function saveFormSnapshot(dialog, form) {
  const html = await dialog.evaluate((el) => {
    const c = el.cloneNode(true);
    c.querySelectorAll("script, style, svg, img, video").forEach((x) => x.remove());
    return c.outerHTML.slice(0, 400_000);
  });
  const dir = path.join(DATA_DIR, "shots");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${Date.now()}-join-form.html`), `<!-- form: ${JSON.stringify(form).replace(/--/g, "- -")} -->\n${html}`);
}

/** Câu hỏi đòi thông tin riêng (SĐT, email, Zalo…): không bao giờ để AI tự điền rồi gửi. */
export function isSensitiveQuestion(q) {
  return /(số điện thoại|sđt|sdt|điện thoại|phone|zalo|email|e-mail|gmail|địa chỉ nhà|cccd|cmnd|căn cước|số tài khoản|password|mật khẩu)/i.test(String(q || ""));
}

/**
 * Chờ Facebook xử lý xong cú bấm Tham gia: nút đang quay → đợi tới khi thành
 * joined/pending, hoặc hiện hộp câu hỏi (tối đa ~15 giây). Trước đây chỉ đợi 2.5–4s
 * nên hay báo "chưa thấy xác nhận" trong khi nút vẫn đang tải.
 */
async function waitJoinSettled(page, labels, ms = 15000) {
  const until = Date.now() + ms;
  const dialog = page.getByRole("dialog").filter({ hasText: QA_DIALOG }).first();
  for (;;) {
    if (await dialog.isVisible().catch(() => false)) return { dialog };
    const st = joinStateFromLabels(await labels());
    if (st === "joined" || st === "pending") return { state: st };
    if (Date.now() > until) return { state: st };
    await sleep(600);
  }
}

/**
 * Tham gia một nhóm. Trả { state: joined | pending | questions | open(dryRun), form? }.
 * Nhóm có câu hỏi thành viên: không có `answers` thì đọc câu hỏi, đóng hộp và trả
 * { state: "questions", form } để AI soạn và người duyệt; có `answers` (đã duyệt)
 * thì điền đúng từng ô rồi bấm Gửi.
 */
export async function joinGroup(account, groupUrl, { dryRun = false, headless = true, answers = null, actAs = "" } = {}) {
  const url = /^https?:\/\//.test(String(groupUrl)) ? String(groupUrl) : `https://www.facebook.com/groups/${groupUrl}`;
  // actAs = id trang: chuyển sang danh tính trang rồi mới bấm "Tham gia nhóm" (nhóm phải cho phép trang tham gia).
  const s = await openSession(account, { headless, actAs });
  const { page } = s;
  const labels = async () => page.locator('[role="button"], button').evaluateAll((els) => els.slice(0, 200).map((e) => (e.getAttribute("aria-label") || e.innerText || "").trim().split("\n")[0]));
  try {
    await page.goto(url, { waitUntil: "domcontentloaded" });
    await assertLoggedIn(page);
    await jitter(3500, 5000);
    await dismissPopups(page);
    const before = joinStateFromLabels(await labels());
    if (before === "joined" || before === "pending") return { state: before, already: true };
    if (before === "unknown") {
      const err = new Error("không thấy nút Tham gia nhóm (link sai, nhóm bị ẩn hoặc tài khoản bị chặn)");
      err.shot = await s.shot("join-khong-thay-nut");
      throw err;
    }
    if (dryRun) return { state: "open", dryRun: true };
    const btn = page.getByRole("button", { name: JOIN_BTN }).first();
    await btn.scrollIntoViewIfNeeded().catch(() => {});
    await btn.click({ timeout: 8000 });
    await jitter(1500, 2500);
    const blocked = await page.getByText(/tạm thời bị chặn|temporarily blocked|can't use this feature|không thể dùng tính năng này|đã bị hạn chế/i).first().isVisible().catch(() => false);
    if (blocked) { const err = new Error("Facebook tạm thời chặn tham gia nhóm"); err.shot = await s.shot("join-bi-chan"); throw err; }

    const settled = await waitJoinSettled(page, labels);
    if (settled.state === "joined" || settled.state === "pending") return { state: settled.state };
    if (settled.dialog) {
      const dialog = settled.dialog;
      await jitter(800, 1500);
      const form = await dialog.evaluate(readQuestionFormInPage);
      await saveFormSnapshot(dialog, form).catch(() => {});
      const send = dialog.getByRole("button", { name: QA_SUBMIT }).first();
      if (!answers) {
        // Hộp không có câu hỏi nào (chỉ xác nhận) và cho gửi → gửi như bấm Tham gia.
        if (!form.length && await send.isEnabled().catch(() => false)) {
          await send.click().catch(() => {});
          const st = await waitJoinSettled(page, labels, 10000);
          if (st.state === "joined" || st.state === "pending") return { state: st.state };
        }
        await page.keyboard.press("Escape").catch(() => {});
        return { state: "questions", form };
      }
      await fillQuestionForm(page, dialog, form, answers);
      await jitter(800, 1500);
      if (!(await send.isEnabled().catch(() => false))) {
        const err = new Error("đã điền câu trả lời nhưng nút Gửi vẫn khoá (còn câu bắt buộc chưa trả lời hoặc câu hỏi đã đổi)");
        err.shot = await s.shot("join-cau-hoi-chua-du");
        throw err;
      }
      await send.click();
      const st = await waitJoinSettled(page, labels, 12000);
      if (st.state === "joined" || st.state === "pending") return { state: st.state, answered: true, form };
      const err = new Error("đã gửi câu trả lời nhưng chưa thấy Facebook xác nhận");
      err.shot = await s.shot("join-gui-cau-hoi");
      throw err;
    }
    const err = new Error("đã bấm Tham gia và chờ 15 giây nhưng chưa thấy xác nhận");
    err.shot = await s.shot("join-chua-xac-nhan");
    throw err;
  } finally {
    await s.close();
  }
}

/* ================================ Threads ================================ */

/**
 * Đọc bài Threads (chỉ đọc, như người xem bình thường) từ trang tìm kiếm
 * (threads.com/search?q=…, theo hashtag/từ khoá) hoặc trang cá nhân (threads.com/@ten).
 * account = tài khoản Threads đã đăng nhập (xem được nhiều bài hơn); null = xem ẩn danh
 * (Threads chỉ cho xem vài bài trên trang cá nhân khi chưa đăng nhập).
 *
 * DOM thật (11/2026): mỗi bài là [data-pressable-container="true"]; link bài là thẻ <a>
 * chứa <time datetime> trỏ /@ten/post/MÃ; chữ bài nằm trong các span[dir=auto] không
 * thuộc link / nút (nút "Dịch", số lượt thích… đều là [role=button]).
 */
export async function readThreadsPosts(account, pageUrl, { limit = 15, headless = true, rounds = 12, until = null } = {}) {
  const s = await openSession(account?.cookies && Object.keys(account.cookies).length ? account : { id: "", platform: "threads", cookies: {} }, { headless });
  const { page } = s;
  try {
    await page.goto(pageUrl, { waitUntil: "domcontentloaded" });
    if (/\/login/.test(page.url())) throw new Error("Threads yêu cầu đăng nhập để xem trang này — thêm tài khoản Threads ở mục Tài khoản");
    await page.waitForSelector('[data-pressable-container="true"]', { timeout: 20000 }).catch(() => {});
    await jitter(1500, 2500);
    const seen = new Map();
    let idle = 0;
    for (let round = 0; round < rounds && seen.size < limit && idle < (until ? 5 : 3); round++) {
      const batch = await page.evaluate(() => {
        const out = [];
        for (const c of document.querySelectorAll('[data-pressable-container="true"]')) {
          const own = (el) => el.closest('[data-pressable-container="true"]') === c;
          const link = [...c.querySelectorAll('a[href*="/post/"]')].find((a) => own(a) && a.querySelector("time"));
          if (!link) continue;
          const m = (link.getAttribute("href") || "").match(/^\/(@[\w.]+)\/post\/([\w-]+)/);
          if (!m) continue;
          const parts = [];
          for (const sp of c.querySelectorAll('span[dir="auto"]')) {
            if (!own(sp) || sp.closest("a, [role=button], button") || sp.parentElement?.closest('span[dir="auto"]') || sp.querySelector("time")) continue;
            const cl = sp.cloneNode(true);
            cl.querySelectorAll("[role=button], button").forEach((b) => b.remove());
            const t = (cl.innerText || cl.textContent || "").trim();
            if (t) parts.push(t);
          }
          const text = parts.join("\n").trim().slice(0, 6000);
          const img = [...c.querySelectorAll("img")].find((i) => own(i) && !/^(Ảnh đại diện|profile picture)/i.test(i.alt || "") && (i.naturalWidth || i.width) >= 300 && /(fbcdn\.net|cdninstagram\.com)\//.test(i.src));
          // Số lượt: nút [role=button] có biểu tượng tên "Thích" / "Bình luận" / "Đăng lại" / "Chia sẻ" kèm số bên cạnh.
          const cnt = (re) => { const b = [...c.querySelectorAll('[role="button"]')].find((x) => own(x) && [...x.querySelectorAll("svg title, svg[aria-label]")].some((t) => re.test(t.textContent || t.getAttribute("aria-label") || ""))); return (b?.innerText || "").trim().split("\n").pop() || ""; };
          out.push({ url: `https://www.threads.com/${m[1]}/post/${m[2]}`, author: m[1].slice(1), text, image: img?.src || "", time: link.querySelector("time")?.getAttribute("datetime") || "", likesTxt: cnt(/^(Thích|Like)$/i), commentsTxt: cnt(/^(Bình luận|Reply|Comment)$/i), sharesTxt: cnt(/^(Đăng lại|Repost)$/i) });
        }
        return out;
      });
      let added = 0;
      for (const { likesTxt, commentsTxt, sharesTxt, ...p } of batch) {
        if (!p.text || seen.has(p.url)) continue;
        Object.assign(p, { likes: igCount(likesTxt) ?? 0, comments: igCount(commentsTxt) ?? 0, shares: igCount(sharesTxt) ?? 0 });
        seen.set(p.url, p);
        added++;
      }
      idle = added ? 0 : idle + 1;
      if (pastUntil(seen.values(), until)) break;
      // Hết bài cho khách xem (chưa đăng nhập) → dừng, không cuộn vô ích.
      const wall = await page.getByText(/Hãy đăng nhập để xem thêm|Log in to see more/i).first().isVisible().catch(() => false);
      if (wall) break;
      await page.mouse.wheel(0, 1800);
      await jitter(1600, 2600);
    }
    return [...seen.values()].slice(0, limit);
  } finally {
    await s.close();
  }
}

/** Threads giới hạn mỗi bài 500 ký tự. */
export const THREADS_MAX = 500;

/**
 * Đăng một bài lên Threads bằng tài khoản đã đăng nhập. dryRun = mở hộp soạn,
 * gõ chữ (và gắn ảnh), chụp màn hình rồi đóng — KHÔNG bấm Đăng.
 */
export async function createThreadsPost(account, { text = "", media = [], dryRun = false, headless = true } = {}) {
  if ([...String(text)].length > THREADS_MAX) throw new Error(`bài Threads tối đa ${THREADS_MAX} ký tự (đang ${[...String(text)].length})`);
  if (!account?.cookies?.sessionid) throw Object.assign(new Error("tài khoản Threads chưa đăng nhập — vào Tài khoản, bấm Đăng nhập lại"), { fatal: true });
  const s = await openSession(account, { headless });
  const { page } = s;
  try {
    await page.goto("https://www.threads.com/", { waitUntil: "domcontentloaded" });
    await jitter(3000, 4500);
    // Chưa đăng nhập: Threads chuyển sang /login hoặc hiện hộp "Tiếp tục bằng Instagram".
    const loggedOut = async () => /\/login/.test(page.url()) || (await page.getByText(/^(Tiếp tục bằng Instagram|Continue with Instagram)$/i).first().isVisible().catch(() => false));
    if (await loggedOut()) throw Object.assign(new Error("phiên Threads đã hết hoặc chưa đăng nhập — vào Tài khoản, bấm Đăng nhập lại"), { fatal: true });
    // Ô "Có gì mới?" trên đầu bảng tin, hoặc nút "Tạo" ở thanh bên.
    const OPENERS = [/^Có gì mới\??$/i, /^What'?s new\??$/i, /^Bắt đầu thread/i, /^Start a thread/i];
    let opened = false;
    for (let tries = 0; tries < 20 && !opened; tries++) {
      for (const name of OPENERS) {
        const el = page.getByText(name).first();
        if (await el.isVisible().catch(() => false)) { await el.click(); opened = true; break; }
      }
      if (!opened) {
        const create = page.locator('a[href="/create"], :is([role="link"], [role="button"], a):has(svg[aria-label="Tạo"], svg[aria-label="Create"]), :is([role="link"], [role="button"], a):has(svg title:text-matches("^(Tạo|Create)$"))').first();
        if (await create.isVisible().catch(() => false)) { await create.click(); opened = true; break; }
        if (tries === 3 && (await loggedOut())) {
          throw Object.assign(new Error("Threads đang ở trạng thái chưa đăng nhập — cần đăng nhập lại"), { fatal: true });
        }
        await sleep(1000);
      }
    }
    if (!opened) throw new Error("không thấy ô viết bài trên Threads");
    const dialog = page.getByRole("dialog").filter({ has: page.locator('[contenteditable="true"]') }).last();
    await dialog.waitFor({ timeout: 15000 });
    const box = dialog.locator('[contenteditable="true"]').first();
    await box.click();
    await jitter(400, 900);
    if (text) await typeHuman(page, text);
    if (media.length) {
      const files = await writeMediaFiles(media.slice(0, 10));
      let input = dialog.locator('input[type="file"]').first();
      if (!(await input.count())) input = page.locator('input[type="file"]').first();
      if (await input.count()) await input.setInputFiles(files);
      else {
        const [chooser] = await Promise.all([
          page.waitForEvent("filechooser", { timeout: 8000 }),
          dialog.locator('[aria-label*="phương tiện" i], [aria-label*="media" i], svg[aria-label*="Đính kèm" i], svg[aria-label*="Attach" i]').first().click(),
        ]);
        await chooser.setFiles(files);
      }
      await jitter(2500, 4000 + media.length * 1000);
    }
    const typed = (await box.innerText().catch(() => "")).replace(/\s+/g, " ").trim();
    const want = String(text).replace(/\s+/g, " ").trim();
    if (want && !typed.includes(want.slice(0, 30))) throw new Error("gõ chữ vào hộp soạn Threads không thành công");
    const postBtn = dialog.locator('[role="button"], button').filter({ hasText: /^(Đăng|Post)$/i }).last();
    await postBtn.waitFor({ timeout: 10000 });
    if (dryRun) {
      const shot = await s.shot("dryrun-threads");
      return { ok: true, dryRun: true, shot };
    }
    await postBtn.click();
    // Xong khi hộp soạn đóng; Threads hiện thông báo "Đã đăng" kèm link "Xem".
    const until = Date.now() + 90_000;
    while (Date.now() < until && (await dialog.isVisible().catch(() => false))) await sleep(1500);
    if (await dialog.isVisible().catch(() => false)) {
      const shot = await s.shot("threads-stuck");
      throw Object.assign(new Error("bấm Đăng nhưng hộp soạn Threads không đóng"), { shot });
    }
    await jitter(1500, 2500);
    const href = await page.locator('a[href*="/post/"]').filter({ hasText: /^(Xem|View)$/i }).first().getAttribute("href", { timeout: 4000 }).catch(() => "");
    return { ok: true, url: href ? new URL(href, "https://www.threads.com").href : "" };
  } catch (err) {
    if (!err.shot) err.shot = await s.shot("threads-error");
    throw err;
  } finally {
    await s.close();
  }
}


/* =============================== Instagram =============================== */

/** "1,2K" / "3.605" / "121 N" / "2 Tr" → số. */
export function igCount(v) {
  const m = String(v || "").trim().match(/^([\d.,]+)\s*([KkMm]|N|Tr|nghìn|triệu)?/);
  if (!m) return null;
  let n = m[1];
  const unit = m[2] || "";
  if (unit) n = Number(n.replace(",", ".")); // 1,2K / 1.2K
  else n = Number(n.replace(/[.,](?=\d{3}\b)/g, "")); // 3.605 / 3,605
  if (!Number.isFinite(n)) return null;
  return Math.round(n * (/^[Kk]$|^N$|nghìn/.test(unit) ? 1e3 : /^[Mm]$|^Tr$|triệu/.test(unit) ? 1e6 : 1));
}

/**
 * Đọc thẻ og:description của một bài Instagram:
 *   "4 likes, 0 comments - tentk trên April 2, 2026: "chữ bài…""
 *   "1.234 lượt thích, 56 bình luận - tentk vào 2 tháng 4, 2026: "…""
 */
export function parseIgMeta(desc = "") {
  const d = String(desc || "");
  const likes = igCount(d.match(/([\d.,]+\s*(?:[KkMm]|N|Tr)?)\s*(?:likes?|lượt thích)/i)?.[1]);
  const comments = igCount(d.match(/([\d.,]+\s*(?:[KkMm]|N|Tr)?)\s*(?:comments?|bình luận)/i)?.[1]);
  const author = d.match(/(?:^| - )([\w.]+) (?:trên|on|vào) /)?.[1] || "";
  const q = d.indexOf(': "');
  let text = q >= 0 ? d.slice(q + 3) : "";
  text = text.replace(/"\s*$/, "").trim();
  return { likes, comments, author, text };
}

/**
 * Đọc bài Instagram (chỉ đọc) từ trang hashtag (instagram.com/explore/tags/…), trang cá nhân
 * (instagram.com/tentk/) hoặc tìm theo từ khoá (cần đăng nhập). account = tài khoản Instagram
 * đã đăng nhập; null = xem ẩn danh (Instagram chỉ cho xem ~10 reel phổ biến của hashtag, không xem được trang cá nhân).
 *
 * DOM thật (11/2026): lưới bài là các thẻ a[href] tới /p/MÃ/ hoặc /reel/MÃ/ (ẩn danh: /tentk/reel/MÃ/).
 * Chữ bài, tác giả, số like/bình luận lấy từ thẻ og:description của trang từng bài; ngày đăng từ time[datetime].
 */
export async function readInstagramPosts(account, pageUrl, { limit = 12, headless = true, rounds = 8, until = null } = {}) {
  const s = await openSession(account?.cookies && Object.keys(account.cookies).length ? account : { id: "", platform: "instagram", cookies: {} }, { headless });
  const { page } = s;
  try {
    await page.goto(pageUrl, { waitUntil: "domcontentloaded" });
    await jitter(3500, 5000);
    if (/\/accounts\/login/.test(page.url())) throw new Error(account ? "phiên Instagram đã hết — đăng nhập lại Instagram" : "Instagram yêu cầu đăng nhập để xem nguồn này — thêm tài khoản Instagram ở mục Tài khoản");
    const codes = new Map();
    for (let round = 0; round < rounds && codes.size < limit; round++) {
      const found = await page.evaluate(() => [...document.querySelectorAll("a[href]")].map((a) => a.getAttribute("href")).map((h) => h && h.match(/^\/(?:[\w.]+\/)?(p|reel)\/([\w-]+)/)).filter(Boolean).map((m) => [m[2], m[1]]));
      const before = codes.size;
      for (const [code, type] of found) if (!codes.has(code)) codes.set(code, type);
      if (round > 1 && codes.size === before) break;
      await page.mouse.wheel(0, 2200);
      await jitter(1500, 2500);
    }
    const out = [];
    for (const [code, type] of [...codes].slice(0, limit)) {
      try {
        await page.goto(`https://www.instagram.com/${type}/${code}/`, { waitUntil: "domcontentloaded" });
        await jitter(1800, 3000);
        const meta = await page.evaluate(() => ({
          desc: document.querySelector('meta[property="og:description"]')?.content || "",
          image: document.querySelector('meta[property="og:image"]')?.content || "",
          time: document.querySelector("time[datetime]")?.getAttribute("datetime") || "",
          ogUrl: document.querySelector('meta[property="og:url"]')?.content || "",
        }));
        const m = parseIgMeta(meta.desc);
        if (!m.author) m.author = meta.ogUrl.match(/instagram\.com\/([\w.]+)\/(?:p|reel)\//)?.[1] || "";
        if (!m.text) continue;
        out.push({ url: `https://www.instagram.com/${type}/${code}/`, type, author: m.author, text: m.text.slice(0, 6000), image: meta.image, time: meta.time, likes: m.likes, comments: m.comments });
        if (pastUntil(out, until)) break;
      } catch { /* bài lỗi thì bỏ qua, đọc bài sau */ }
    }
    return out;
  } finally {
    await s.close();
  }
}
