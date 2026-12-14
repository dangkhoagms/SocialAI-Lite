/** Facebook cá nhân: quét Messenger + bình luận dưới bài app đã đăng, trả lời bằng trình duyệt. */
import { log } from "../store.js";
import { id, nowIso } from "../util.js";
import { openSession, createComment, jitter } from "../browser.js";
import { db } from "./shared.js";
import { addItem } from "../inbox.js";

/* ------------------------------ Facebook ------------------------------ */

function fbPostUrls(accId) {
  const urls = new Set();
  for (const p of db().posts || []) {
    for (const [k, r] of Object.entries(p.results || {})) {
      if (k.startsWith(accId + ":") && r?.status === "ok" && r.url) urls.add(r.url);
    }
  }
  return [...urls].slice(-10); // newest 10 at most
}

/**
 * Tin nhắn Messenger: đọc danh sách đoạn chat ở facebook.com/messages (dòng xem
 * trước chứa trọn tin cuối). Bỏ tin của chính mình ("Bạn: …") và đoạn mã hoá đầu
 * cuối chưa nhập PIN (chỉ hiện câu thông báo). Chỉ lấy tin trong vòng 1 ngày để
 * lượt quét đầu không đổ cả lịch sử cũ vào hộp thư.
 */
const E2EE_NOTE = /mã hóa đầu cuối|mã hoá đầu cuối|end-to-end encrypted/i;
const RECENT = /^(vừa xong|just now|\d+\s*(phút|giờ|m|h|min|mins|hr|hrs)\b)/i;
export function parseThreadRow(href, raw) {
  const tid = (href.match(/\/messages\/(?:e2ee\/)?t\/(\d+)/) || [])[1];
  if (!tid) return null;
  const parts = String(raw || "").split(/\n+/).map((x) => x.trim()).filter((x) => x && x !== "·" && !/^(Đang hoạt động|Active now)$/i.test(x));
  if (parts.length < 2) return null;
  const time = [...parts].reverse().find((x) => RECENT.test(x) || /^\d+\s*(ngày|tuần|năm|d|w|y)\b/i.test(x)) || "";
  const name = parts[0];
  const text = parts.slice(1).filter((x) => x !== time && !/^(Chưa đọc|Unread)$/i.test(x)).join("\n").trim();
  if (!text || /^(Bạn|You):/i.test(text) || E2EE_NOTE.test(text)) return null;
  if (!RECENT.test(time)) return null;
  return { tid, e2ee: /\/e2ee\//.test(href), name, text: text.slice(0, 2000) };
}

async function pollMessenger(acc, s) {
  await s.page.goto("https://www.facebook.com/messages/t/", { waitUntil: "domcontentloaded" });
  if (/\/(login|checkpoint)/.test(s.page.url())) throw new Error("phiên Facebook hết hạn");
  await jitter(6000, 9000);
  const rows = await s.page.evaluate(() => [...document.querySelectorAll('a[href*="/messages/t/"], a[href*="/messages/e2ee/t/"]')].map((a) => ({ href: a.getAttribute("href") || "", raw: a.innerText || "" })));
  let added = 0;
  for (const r of rows.slice(0, 30)) {
    const m = parseThreadRow(r.href, r.raw);
    if (!m) continue;
    const key = `fbm:${acc.id}:${m.tid}:${Buffer.from(m.text).toString("base64").slice(0, 60)}`;
    if (addItem({ key, platform: "facebook", accountId: acc.id, kind: "message", threadId: m.tid, e2ee: m.e2ee, author: m.name, text: m.text, url: `https://www.facebook.com/messages/${m.e2ee ? "e2ee/" : ""}t/${m.tid}/`, at: nowIso() })) added++;
  }
  return added;
}

export async function pollFacebook(acc) {
  const urls = fbPostUrls(acc.id);
  const self = acc.cookies?.c_user || "";
  const s = await openSession(acc, { headless: true });
  let added = 0;
  try {
    try { added += await pollMessenger(acc, s); } catch (e) { if (/hết hạn/.test(e.message)) throw e; log("error", `Messenger ${acc.label || acc.id}: ${e.message}`); }
    for (const url of urls) {
      await s.page.goto(url, { waitUntil: "domcontentloaded" });
      if (/\/(login|checkpoint)/.test(s.page.url())) throw new Error("phiên Facebook hết hạn");
      await jitter(3000, 5000);
      for (let i = 0; i < 3; i++) { await s.page.mouse.wheel(0, 1200).catch(() => {}); await jitter(1200, 2200); }
      const rows = await s.page.evaluate(() => {
        const out = [];
        for (const el of document.querySelectorAll('div[role="article"][aria-label]')) {
          const label = el.getAttribute("aria-label") || "";
          if (!/^(Bình luận|Phản hồi|Comment|Reply)/i.test(label)) continue;
          const as = [...el.querySelectorAll("a[href]")];
          const link = as.find((a) => /comment_id=\d+/.test(a.href)) || as.find((a) => /comment_id=/.test(a.href));
          const author = as.find((a) => /comment_id=/.test(a.href) && !/comment_id=\d+/.test(a.href) && a.textContent.trim())?.textContent.trim() || label.replace(/^(Bình luận|Phản hồi|Comment|Reply)\s*(dưới tên|của|by)?\s*/i, "").split(/\s+(vào|lúc|\d)/)[0];
          const authorHref = as[0]?.href || "";
          const text = [...el.querySelectorAll('div[dir="auto"]')].map((d) => d.textContent.trim()).filter(Boolean).join("\n");
          if (!text) continue;
          out.push({ label, author, authorHref, text: text.slice(0, 2000), href: link?.href || "" });
        }
        return out;
      });
      for (const r of rows) {
        if (self && new RegExp(`[?&]id=${self}(&|$)|/${self}(/|\\?|$)`).test(r.authorHref)) continue;
        const cid = (r.href.match(/comment_id=(\d+)/) || [])[1];
        const key = `fb:${acc.id}:${cid || Buffer.from(r.author + "|" + r.text).toString("base64").slice(0, 60)}`;
        if (addItem({ key, platform: "facebook", accountId: acc.id, kind: "comment", author: r.author, text: r.text, url: r.href || url, postUrl: url, at: nowIso() })) added++;
      }
    }
  } finally {
    await s.close();
  }
  return added;
}

/** Reply under the comment ("Trả lời"); falls back to a top-level comment. */
export async function replyFacebook(acc, it, text, { dryRun = false } = {}) {
  const s = await openSession(acc, { headless: true });
  const { page } = s;
  try {
    await page.goto(it.url || it.postUrl, { waitUntil: "domcontentloaded" });
    if (/\/(login|checkpoint)/.test(page.url())) throw new Error("phiên Facebook hết hạn");
    await jitter(3000, 5000);
    const art = page.locator('div[role="article"][aria-label]').filter({ hasText: it.text.split("\n")[0].slice(0, 60) }).first();
    let box = null;
    if (await art.isVisible().catch(() => false)) {
      const btn = art.getByRole("button", { name: /^(Trả lời|Phản hồi|Reply)$/i }).first();
      if (await btn.isVisible().catch(() => false)) {
        await btn.click();
        await jitter(800, 1500);
        const b = page.locator('[contenteditable="true"][aria-label*="Trả lời" i], [contenteditable="true"][aria-label*="Reply" i]').first();
        if (await b.waitFor({ timeout: 8000 }).then(() => true, () => false)) box = b;
      }
    }
    if (!box) { await s.close(); return createComment(acc, it.url || it.postUrl, { text, dryRun }); }
    await box.click();
    for (const line of text.split("\n")) if (line) await page.keyboard.type(line, { delay: 25 + Math.random() * 40 });
    if (dryRun) return { ok: true, dryRun: true, shot: await s.shot("dryrun-inbox-reply") };
    await page.keyboard.press("Enter");
    await jitter(2500, 4000);
    return { ok: true };
  } finally {
    await s.close();
  }
}

/** Gửi tin vào đúng đoạn chat Messenger của khách. */
export async function replyMessenger(acc, it, text, { dryRun = false } = {}) {
  const s = await openSession(acc, { headless: true });
  const { page } = s;
  try {
    await page.goto(it.url || `https://www.facebook.com/messages/t/${it.threadId}/`, { waitUntil: "domcontentloaded" });
    if (/\/(login|checkpoint)/.test(page.url())) throw new Error("phiên Facebook hết hạn");
    await jitter(5000, 8000);
    const box = page.locator('[role="main"] [contenteditable="true"][role="textbox"], [contenteditable="true"][aria-label*="Tin nhắn" i], [contenteditable="true"][aria-label*="Message" i]').last();
    if (!(await box.waitFor({ timeout: 15000 }).then(() => true, () => false))) {
      const pin = await page.getByText(/Nhập mã PIN|Enter your PIN/i).first().isVisible().catch(() => false);
      throw Object.assign(new Error(pin ? "đoạn chat này mã hoá đầu cuối, Facebook đòi mã PIN — trả lời trên điện thoại" : "không thấy ô nhập tin nhắn"), { shot: await s.shot("messenger-no-box") });
    }
    await box.click();
    const lines = text.split("\n");
    for (let i = 0; i < lines.length; i++) {
      if (lines[i]) await page.keyboard.type(lines[i], { delay: 25 + Math.random() * 40 });
      if (i < lines.length - 1) await page.keyboard.press("Shift+Enter");
    }
    if (dryRun) return { ok: true, dryRun: true, shot: await s.shot("dryrun-messenger") };
    await page.keyboard.press("Enter");
    await jitter(2500, 4000);
    return { ok: true };
  } finally {
    await s.close();
  }
}
