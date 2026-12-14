import { protectBrowser } from "./network-policy.js";
import fs from "node:fs";
import path from "node:path";
// playwright-core (~40 MB RAM) chỉ nạp khi thật sự mở trình duyệt, không nạp lúc app khởi động.
const chromiumLib = async () => (await import("playwright-core")).chromium;
import { getDb, saveDb, log } from "./store.js";
import { getPacks } from "./ops.js";
import { createAccount, getAccount, updateAccount, checkAccount, refreshSession } from "./accounts.js";
import { id, nowIso } from "./util.js";
import { profileDir, ensureProfile, launchOptions, applyStealth, lockProfile, unlockProfile } from "./profiles.js";

/**
 * Direct login (method 2): open a real Chrome window with a dedicated,
 * persistent profile for that channel, let the user sign in however they like
 * (email/password, saved password, 2FA, QR, Google, phone…), then capture the
 * resulting cookies and save them as an account.
 *
 * Nothing about the password is ever read or stored — we only wait until the
 * login cookies appear in the profile, which is exactly what a person's own
 * browser would end up with.
 */

const SESSIONS = new Map();
const MAX_MS = 10 * 60_000; // 10 minutes to finish logging in
const POLL_MS = 1500;

/**
 * Cookies that prove "signed in". These are the definitive auth cookie pairs;
 * auxiliary ones (fr / presence / tt_csrf…) can lag a few seconds behind and
 * must not keep the user waiting.
 */
const CORE_COOKIES = {
  facebook: ["c_user", "xs"],
  zalo: ["zpsid"],
};

function coreCookiesFor(platform) {
  if (CORE_COOKIES[platform]) return CORE_COOKIES[platform];
  const packs = getPacks({ customOps: getDb().customOps });
  return (packs[platform]?.requiredCookies || []).slice(0, 2);
}

const KEEP_FINISHED_MS = 60 * 60_000;

/** Drop finished sessions after an hour so the list does not grow forever. */
function prune() {
  const now = Date.now();
  for (const [sid, s] of SESSIONS) {
    const finished = ["done", "error", "timeout", "cancelled", "closed"].includes(s.status);
    if (finished && now - new Date(s.startedAt).getTime() > KEEP_FINISHED_MS) SESSIONS.delete(sid);
  }
}

export function listLoginSessions() {
  prune();
  return [...SESSIONS.values()].map((s) => ({
    id: s.id,
    platform: s.platform,
    label: s.label,
    status: s.status,
    message: s.message,
    accountId: s.accountId || null,
    profileId: s.profileId,
    startedAt: s.startedAt,
    cookiesFound: s.cookiesFound,
  }));
}

export function getLoginSession(sessionId) {
  const s = SESSIONS.get(sessionId);
  if (!s) return null;
  const { browser, context, ...rest } = s;
  return rest;
}

export async function cancelLoginSession(sessionId) {
  const s = SESSIONS.get(sessionId);
  if (!s) throw new Error("không tìm thấy phiên đăng nhập");
  s.cancelled = true;
  s.status = "cancelled";
  s.message = "Đã huỷ";
  return { id: s.id, status: s.status };
}

/**
 * Start a login session. Returns immediately; the browser opens in the
 * background and the session object is updated as the user signs in.
 */
export async function startLoginSession({ platform, label = "", proxy = "", accountId = "" }) {
  // Đăng nhập lại cho kênh có sẵn: giữ nền tảng, proxy, tên và profile của kênh đó.
  const target = accountId ? getAccount(accountId) : null;
  if (accountId && !target) throw new Error("không tìm thấy account");
  if (target) {
    platform = target.platform;
    label = target.label;
    proxy = target.proxy || "";
  }
  const packs = getPacks({ customOps: getDb().customOps });
  const pack = packs[platform];
  if (!pack) throw new Error(`platform không hỗ trợ: ${platform}`);
  if (target) {
    const busy = [...SESSIONS.values()].find((s) => s.accountId === target.id && s.relogin && ["opening", "waiting"].includes(s.status));
    if (busy) return { id: busy.id, status: busy.status, message: "Cửa sổ đăng nhập lại cho kênh này đang mở." };
  }

  const sessionId = id("login");
  const profileId = target?.extra?.profileId || `pf_${platform}_${Date.now().toString(36)}`;
  if (!lockProfile(profileId)) throw new Error("profile của kênh đang được dùng (đang đăng bài/quét?) — thử lại sau");

  const session = {
    id: sessionId,
    platform,
    label: label || pack.label || platform,
    proxy,
    profileId,
    status: "opening",
    message: "Đang mở cửa sổ Chrome…",
    startedAt: nowIso(),
    cookiesFound: 0,
    cancelled: false,
    context: null,
    browser: null,
    accountId: target?.id || null,
    relogin: Boolean(target),
    // Cookie đăng nhập của phiên đã chết: profile có thể vẫn còn giữ chúng,
    // nên phải chờ tới khi chúng ĐỔI chứ không chỉ "có mặt".
    staleCore: target ? Object.fromEntries(coreCookiesFor(platform).map((k) => [k, target.cookies?.[k] || ""])) : null,
  };
  SESSIONS.set(sessionId, session);

  // Fire and forget — the HTTP request returns right away.
  runLogin(session, pack).catch((err) => {
    session.status = "error";
    session.message = err.message;
    log("warn", `Đăng nhập trực tiếp thất bại: ${err.message}`, { platform });
  });

  return { id: session.id, status: session.status, message: target ? `Đã mở cửa sổ Chrome để đăng nhập lại ${target.label}.` : "Đã mở cửa sổ Chrome. Hãy đăng nhập trong cửa sổ đó." };
}

async function runLogin(session, pack) {
  try {
    await runLoginInner(session, pack);
  } finally {
    await session.context?.close().catch(() => {});
    session.context = null;
    unlockProfile(session.profileId);
  }
}

async function runLoginInner(session, pack) {
  const { platform, profileId, proxy } = session;
  ensureProfile(profileId);
  const dir = profileDir(profileId);

  const context = await (await chromiumLib()).launchPersistentContext(dir, {
    ...launchOptions({ headless: false, proxy: parseProxy(proxy) }),
    serviceWorkers: "block",
    viewport: null,
    args: [...launchOptions({ headless: false }).args, "--start-maximized"],
  });
  await protectBrowser(context);
  session.context = context;
  await applyStealth(context);

  const page = context.pages()[0] || (await context.newPage());
  page.setDefaultTimeout(30000);
  session.status = "waiting";
  session.message = "Đang chờ đăng nhập… hãy đăng nhập trong cửa sổ Chrome vừa mở.";
  await page.goto(pack.loginUrl, { waitUntil: "domcontentloaded" }).catch(() => {});

  // Test hook: simulate an already-completed login so the capture/save path can
  // be verified without real credentials. Never set in normal operation.
  if (process.env.LOGIN_TEST_COOKIES) {
    const domain = pack.cookieDomain || ".facebook.com";
    const cookies = process.env.LOGIN_TEST_COOKIES.split(";")
      .map((kv) => kv.trim().split("="))
      .filter(([k, v]) => k && v !== undefined)
      .map(([k, ...rest]) => ({ name: k, value: rest.join("="), domain, path: "/", secure: true }));
    await context.addCookies(cookies).catch(() => {});
  }

  const required = coreCookiesFor(platform);
  const deadline = Date.now() + MAX_MS;
  let userAgent = "";

  while (Date.now() < deadline) {
    if (session.cancelled) return;
    if (context.pages().length === 0) {
      // User closed the window before finishing.
      session.status = "closed";
      session.message = "Cửa sổ đã đóng trước khi đăng nhập xong.";
      return;
    }

    const cookies = await context.cookies().catch(() => []);
    let jar = jarFrom(cookies, pack.cookieDomain);
    session.cookiesFound = Object.keys(jar).length;
    const missing = required.filter((c) => !jar[c]);
    const stillStale = session.staleCore && missing.length === 0 && required.every((c) => jar[c] === session.staleCore[c]);

    if (stillStale) {
      session.message = "Cửa sổ vẫn đang giữ phiên cũ đã hết hạn — hãy đăng xuất rồi đăng nhập lại trong cửa sổ đó.";
      await new Promise((r) => setTimeout(r, POLL_MS));
      continue;
    }

    if (required.length === 0 || missing.length === 0) {
      // Core auth cookies are here. Give the page a moment to set the
      // auxiliary cookies too, so the saved jar matches a real browser.
      let prev = Object.keys(jar).length;
      for (let w = 0; w < 5; w++) {
        await new Promise((r) => setTimeout(r, 800));
        const again = jarFrom(await context.cookies().catch(() => []), pack.cookieDomain);
        const size = Object.keys(again).length;
        jar = again;
        if (size <= prev) break; // stopped growing — it's settled
        prev = size;
      }
      const names = Object.keys(jar);
      session.cookiesFound = names.length;

      // Logged in. Keep the profile's own UA so later runs match this window.
      const p = context.pages()[0];
      userAgent = await p.evaluate(() => navigator.userAgent).catch(() => "");

      // Zalo: thư viện chat cần imei (localStorage z_uuid) + cookie zpw_sek của chat.zalo.me.
      const extra = { profileId, loginMode: "profile" };
      if (platform === "zalo") {
        try {
          if (!/chat\.zalo\.me/.test(p.url())) await p.goto("https://chat.zalo.me/", { waitUntil: "domcontentloaded", timeout: 30000 });
          for (let w = 0; w < 20 && !extra.imei; w++) {
            extra.imei = await p.evaluate(() => localStorage.getItem("z_uuid") || "").catch(() => "");
            if (!extra.imei) await new Promise((r) => setTimeout(r, 1000));
          }
          const all = jarFrom(await context.cookies().catch(() => []), pack.cookieDomain);
          for (const [k, v] of Object.entries(all)) jar[k] = v;
        } catch {}
        if (!extra.imei) delete extra.imei;
      }
      const names2 = Object.keys(jar);

      if (session.relogin) {
        const current = getAccount(session.accountId);
        if (!current) throw new Error("kênh đã bị xoá trong lúc đăng nhập");
        let r;
        try {
          r = await refreshSession(current.id, { cookies: jar, userAgent, source: "relogin", extra: extra.imei ? { imei: extra.imei } : undefined });
        } catch (err) {
          session.status = "error";
          session.message = err.message;
          return;
        }
        // Profile mới tạo cho kênh trước đây dán cookie → gắn vào để lần sau dùng lại.
        if (!current.extra?.profileId) {
          current.extra = { ...(current.extra || {}), profileId, loginMode: "profile" };
          saveDb();
        }
        session.status = "done";
        session.result = r;
        session.message = r.ok
          ? `Đã cập nhật phiên cho ${current.label} — đăng nhập còn hiệu lực.`
          : `Đã lưu phiên mới cho ${current.label} nhưng kiểm tra chưa đạt: ${r.error}`;
        log(r.ok ? "info" : "warn", `Đăng nhập lại ${current.label}: ${r.ok ? "OK" : r.error}`, { accountId: current.id });
        await new Promise((r2) => setTimeout(r2, 1200));
        return;
      }

      const account = createAccount({
        platform,
        label: session.label,
        cookies: names2.map((k) => `${k}=${jar[k]}`).join("; "),
        proxy,
        userAgent,
        note: "Đăng nhập trực tiếp bằng Chrome (profile bền)",
        extra,
      });

      session.accountId = account.id;
      // Refresh the status badge in the background; a failure here must not
      // turn a successful login into an error.
      checkAccount(account.id).catch(() => {});
      session.status = "done";
      session.message = `Đã đăng nhập và lưu kênh ${session.label}.`;
      log("info", `Đăng nhập trực tiếp OK: ${session.label} (${platform}) — ${names.length} cookie`, { accountId: account.id });

      // Give the profile a moment to flush cookies/localStorage to disk.
      await new Promise((r) => setTimeout(r, 1200));
      return;
    }

    session.message = `Đang chờ đăng nhập… (${required.length - missing.length}/${required.length} cookie)`;
    await new Promise((r) => setTimeout(r, POLL_MS));
  }

  session.status = "timeout";
  session.message = `Hết thời gian chờ (${Math.round(MAX_MS / 60000)} phút) mà chưa thấy cookie đăng nhập.`;
}

/** Keep cookies belonging to the platform's domain. */
function jarFrom(cookies, cookieDomain) {
  const bare = String(cookieDomain || "").replace(/^\./, "");
  const jar = {};
  for (const c of cookies) {
    const dom = String(c.domain || "").replace(/^\./, "");
    if (bare && !(dom === bare || dom.endsWith(`.${bare}`))) continue;
    jar[c.name] = c.value;
  }
  return jar;
}

function parseProxy(p) {
  if (!p) return undefined;
  try {
    const u = new URL(p.includes("://") ? p : `http://${p}`);
    return { server: `${u.protocol}//${u.host}`, username: decodeURIComponent(u.username) || undefined, password: decodeURIComponent(u.password) || undefined };
  } catch {
    return undefined;
  }
}