import fs from "node:fs";
import { addActivity } from "./activity.js";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getDb, saveDb, log } from "./store.js";
import { id, nowIso } from "./util.js";
import * as tasks from "./tasks.js";
import { readGroupFeed, engagePost, readPostComments, spin, jitter } from "./browser.js";
import { enqueueTask } from "./publisher.js";
import * as revid from "./revid.js";
import { agentSettings } from "./agent.js";
import { MEDIA_DIR } from "./revid.js";
import { checkAccount, alreadyCommented, recordAction, noteFailure } from "./guard.js";
import { getCareMode, enqueueAgentAction } from "./cham-soc.js";
import * as bridge from "./bridge.js";
import { styleBlock } from "./comment-style.js";
import * as cb from "./comment-brain.js";

/**
 * Chiến dịch chạy theo chế độ chăm sóc chung của app, không theo ô "Chạy thử":
 *  - tu-dong: bình luận thật (vẫn qua guard tài khoản + hạn mức bình luận/ngày)
 *  - duyet:   AI soạn rồi đưa vào hàng chờ duyệt, Duyệt mới đăng
 *  - tay:     theo ô Chạy thử của chiến dịch như trước
 */
export function campaignHow(c) {
  const mode = getCareMode();
  if (mode === "tu-dong") return "live";
  if (mode === "duyet") return "queue";
  return c.dryRun ? "dry" : "live";
}

const words = (t) => new Set(norm(t).split(/\W+/).filter((w) => w.length > 2));
function overlap(a, b) { const A = words(a), B = words(b); if (!A.size || !B.size) return 0; let n = 0; for (const w of A) if (B.has(w)) n++; return n / Math.min(A.size, B.size); }

export const DEFAULT_AI_PROMPT = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "comment-prompt.txt"), "utf8").trim();

/**
 * Keyword comment campaigns: every `intervalMin`, read the newest posts of each
 * group, and comment (spintax) on posts containing a keyword — once per post,
 * at most `dailyLimit` comments per day.
 *
 * campaign = { id, name, accountId, groups:[{id,name}], keywords[], comments[],
 *              intervalMin, dailyLimit, active, dryRun, lastRunAt, done:{postUrl:at}, history:[] }
 */
const MIN_INTERVAL = 10;
let timer = null;
const running = new Set();

function db() {
  const d = getDb();
  d.campaigns ||= [];
  return d;
}

/** AI được dặn trả "SKIP" khi không có gì đáng nói — không bao giờ đăng chữ đó. */
export const isSkip = (t) => /^\W*skip\W*$/i.test(String(t || "").trim());

const norm = (s) => String(s).toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/đ/g, "d");

function clean(input, prev = {}) {
  const pick = (k, def) => (input[k] !== undefined ? input[k] : prev[k] !== undefined ? prev[k] : def);
  const list = (v) => (Array.isArray(v) ? v : String(v || "").split("\n")).map((x) => String(x).trim()).filter(Boolean);
  const c = {
    name: String(pick("name", "")).trim() || "Chiến dịch",
    accountId: String(pick("accountId", "")),
    groups: (pick("groups", []) || []).map((g) => ({ id: String(g.id), name: String(g.name || "") })).filter((g) => g.id),
    keywords: list(pick("keywords", [])),
    comments: list(pick("comments", [])),
    intervalMin: Math.max(MIN_INTERVAL, Number(pick("intervalMin", 30)) || 30),
    dailyLimit: Math.min(50, Math.max(1, Number(pick("dailyLimit", 10)) || 10)),
    active: !!pick("active", false),
    dryRun: !!pick("dryRun", false),
    aiMode: !!pick("aiMode", false),
    aiPrompt: String(pick("aiPrompt", "") || "").trim() || DEFAULT_AI_PROMPT,
    model: String(pick("model", "") || "").trim(),
    actAs: (() => { const v = pick("actAs", [""]); const a = (Array.isArray(v) ? v : [v]).map((x) => String(x ?? "")); return a.length ? [...new Set(a)] : [""]; })(),
    images: list(pick("images", [])).filter((u) => /^\/media\//.test(u)),
    imageRate: Math.min(100, Math.max(0, Number(pick("imageRate", 0)) || 0)),
    // "server": cửa sổ Chrome riêng của app (Playwright, dùng cookie đã lưu).
    // "extension": extension SocialAI trong Chrome bạn đang dùng hằng ngày.
    // Viết theo phong cách của chủ tài khoản (Phong cách của tôi). Mặc định bật.
    useMyStyle: pick("useMyStyle", true) !== false,
    runner: ["server", "extension"].includes(pick("runner", "server")) ? pick("runner", "server") : "server",
    reaction: ["", "like", "love", "care", "haha", "wow"].includes(pick("reaction", "")) ? pick("reaction", "") : "",
  };
  if (!getDb().accounts.some((a) => a.id === c.accountId)) throw new Error("chưa chọn tài khoản");
  if (!c.groups.length) throw new Error("chưa chọn nhóm");
  if (!c.aiMode && !c.comments.length) throw new Error("chưa có nội dung bình luận");
  const goingLive = !c.dryRun && (prev.dryRun !== false || !prev.id);
  if (goingLive && input.confirmLive !== true) throw new Error("chạy thật cần xác nhận: hãy chạy thử trước, rồi bỏ ô Chạy thử và bấm xác nhận");
  return c;
}

export function listCampaigns() {
  return db().campaigns.map((c) => ({ ...c, done: undefined, doneCount: Object.keys(c.done || {}).length, running: running.has(c.id), how: campaignHow(c) }));
}
export function createCampaign(input) {
  const c = { id: id("camp"), ...clean(input), createdAt: nowIso(), lastRunAt: null, done: {}, history: [] };
  db().campaigns.push(c);
  saveDb();
  return c;
}
export function updateCampaign(cid, patch) {
  const c = db().campaigns.find((x) => x.id === cid);
  if (!c) throw new Error("không tìm thấy chiến dịch");
  Object.assign(c, clean(patch, c));
  saveDb();
  return c;
}
export function deleteCampaign(cid) {
  const d = db();
  d.campaigns = d.campaigns.filter((x) => x.id !== cid);
  saveDb();
  return { ok: true };
}

function todayCount(c) {
  const day = new Date().toDateString();
  return (c.history || []).filter((h) => (h.status === "ok" || h.status === "dry" || h.status === "queued") && new Date(h.at).toDateString() === day).length;
}

function record(c, entry) {
  const h = { at: nowIso(), ...entry };
  c.history = [h, ...(c.history || [])].slice(0, 200);
  saveDb();
  if (c.aiMode && h.text) cb.logEntry(c, h).catch((e) => log("error", `Não bình luận: không lưu được vào MongoDB: ${e.message}`));
}

/** AI đang chạy của chiến dịch (model của chiến dịch, không thì model chung) — dùng cho cả viết lẫn học. */
async function campaignAi(c) {
  const M = await import("./models.js");
  const chatModel = await M.resolveChat(c.model || agentSettings().model);
  return async (system, user) => (await revid.chat([{ role: "system", content: system }, { role: "user", content: String(user).slice(0, 12000) }], chatModel)).text;
}

/**
 * Não bình luận sau mỗi lượt chạy: đọc lại vài bài đã bình luận 1–4 ngày trước để đếm thích / trả lời
 * dưới bình luận của mình (chỉ khi phiên Facebook của app còn tốt), và mỗi tuần học lại sổ tay.
 */
async function brainAfterRun(c) {
  if (!c.aiMode) return;
  const account = getDb().accounts.find((a) => a.id === c.accountId);
  await cb.backfill().catch(() => {});
  if (account && account.status !== "bad") {
    for (const doc of await cb.dueChecks(c.id).catch(() => [])) {
      try {
        const list = await readPostComments(account, doc.url, { limit: 60, actAs: c.actAs?.[0] || "", headless: getDb().settings.browserHeadless !== false });
        await cb.saveStats(doc._id, cb.statsFor(list, doc.text));
      } catch (e) { await cb.saveStats(doc._id, { found: false, error: String(e.message).slice(0, 200) }).catch(() => {}); if (e.fatal) break; }
    }
  }
  if (cb.learnDue()) {
    try { await cb.learn(await campaignAi(c)); }
    catch (e) { log("error", `Não bình luận: chưa học được: ${e.message}`); }
  }
}

/**
 * Soạn nội dung bình luận cho một bài. Trả về null khi bỏ qua bài này (đã ghi
 * lịch sử lý do). Dùng chung cho cả chạy bằng app lẫn chạy qua extension.
 */
/** Gọi AI viết một bình luận cho bài `p` theo cấu hình chiến dịch. Không ghi gì. */
async function aiComment(c, p) {
  const input = [p.author && `Người đăng: ${p.author}`, p.text && `Nội dung: ${p.text}`, p.imgAlt && `Mô tả ảnh: ${p.imgAlt}`].filter(Boolean).join("\n");
  const recent = (c.history || []).filter((h) => h.text).slice(0, 8).map((h) => h.text);
  const sys = c.aiPrompt + (c.useMyStyle !== false ? styleBlock() : "") + cb.promptBlock() + (recent.length ? `\n\nCÁC BÌNH LUẬN GẦN ĐÂY (KHÔNG lặp lại cách mở đầu, ý hay câu CTA):\n- ${recent.join("\n- ")}` : "");
  const M = await import("./models.js");
  const chatModel = await M.resolveChat(c.model || agentSettings().model);
  let text;
  for (let k = 0; k < 2; k++) {
    const r = await revid.chat([{ role: "system", content: sys }, { role: "user", content: input.slice(0, 4000) }], chatModel);
    text = r.text.trim().replace(/^["“]|["”]$/g, "");
    if (!text) throw new Error("AI trả về rỗng");
    if (isSkip(text)) break;
    if (!recent.some((t) => overlap(t, text) > 0.6)) break;
  }
  return text;
}

/**
 * Xem thử: AI viết bình luận cho vài bài chiến dịch đã đọc gần đây (hoặc đoạn
 * bài bạn dán) — KHÔNG đăng, không ghi lịch sử, không đánh dấu bài.
 */
export async function previewComments(cid, { texts = [], limit = 3 } = {}) {
  const c = db().campaigns.find((x) => x.id === cid);
  if (!c) throw new Error("không tìm thấy chiến dịch");
  if (!c.aiMode) return { items: [{ post: "", comment: spin(c.comments[0] || "") }], note: "chiến dịch dùng mẫu cố định, không phải AI" };
  const given = (Array.isArray(texts) ? texts : [texts]).map((t) => String(t || "").trim()).filter(Boolean);
  const seen = new Set();
  const posts = given.length
    ? given.map((t) => ({ text: t }))
    : (c.history || []).filter((h) => h.snippet && !seen.has(h.snippet) && seen.add(h.snippet)).map((h) => ({ text: h.snippet, url: h.url, group: h.group }));
  if (!posts.length) throw new Error("chiến dịch chưa đọc bài nào — dán nội dung một bài để xem thử");
  const items = [];
  for (const p of posts.slice(0, Math.min(5, limit))) {
    try {
      const t = await aiComment(c, p);
      items.push({ post: p.text, url: p.url || "", group: p.group || "", comment: isSkip(t) ? "" : t, skipped: isSkip(t) });
    } catch (err) {
      items.push({ post: p.text, url: p.url || "", error: err.message });
    }
  }
  return { items, useMyStyle: c.useMyStyle !== false };
}

async function writeComment(c, g, p) {
  if (!c.aiMode) return spin(c.comments[Math.floor(Math.random() * c.comments.length)]);
  if (!String(p.text || p.imgAlt || "").trim()) { record(c, { status: "skip", group: g.name, url: p.url, note: "bài không có chữ hay mô tả ảnh" }); return null; }
  let text;
  try {
    text = await aiComment(c, p);
  } catch (err) { record(c, { status: "failed", group: g.name, url: p.url, error: `AI lỗi: ${err.message}` }); return null; }
  if (isSkip(text)) {
    // Không có gì hữu ích để nói: đánh dấu đã xem để lần sau không hỏi AI lại.
    c.done ||= {};
    c.done[p.url] = nowIso();
    record(c, { status: "skip", group: g.name, url: p.url, note: "AI thấy không có gì hữu ích để bình luận", snippet: String(p.text || "").slice(0, 120) });
    return null;
  }
  return text;
}

/* ------------------------- chạy qua extension Chrome ------------------------ */

// Đọc nhóm: extension phải mở/cuộn tab nên cho nhiều thời gian; extension hỏi việc mỗi 30 giây.
const EXT_FEED_MS = 4 * 60_000;
const EXT_COMMENT_MS = 3 * 60_000;

/** Giao một việc cho extension rồi chờ kết quả. Lỗi rõ ràng nếu extension không nhận. */
async function viaExtension(action, options, account, timeoutMs) {
  const task = bridge.enqueueScanTask({ action, options, accountId: account.id, accountLabel: account.label });
  const done = await bridge.waitForTask(task.id, timeoutMs);
  const r = done?.result || {};
  // Sai/chưa đăng nhập tài khoản trong Chrome: dừng cả lượt, các bài sau cũng sẽ sai.
  if (r.ok === false) throw Object.assign(new Error(r.error || "extension báo lỗi"), { wrongUser: /đăng nhập Facebook khác|chưa đăng nhập Facebook/.test(r.error || "") });
  return r;
}

/** Bình luận một bài bằng extension: kiểm tra đúng tài khoản Facebook trong Chrome rồi mới gõ. */
export async function commentViaExtension(account, url, text) {
  const r = await viaExtension("bump", { url, message: text, expectUser: String(account.cookies?.c_user || ""), raw: true, campaign: true }, account, EXT_COMMENT_MS);
  if (!r.sent) throw new Error(r.remaining ? `ô bình luận vẫn còn chữ — có thể chưa gửi được (${r.remaining.slice(0, 60)})` : "không xác nhận được bình luận đã gửi");
  return r;
}

async function runViaExtension(c, account) {
  if (!bridge.connection().connected) {
    record(c, { status: "skip", note: "extension SocialAI chưa kết nối — mở Chrome có cài extension và đăng nhập Facebook đúng tài khoản" });
    return;
  }
  if (c.aiMode && revid.needsKey()) throw new Error("chưa có OpenAI API key — vào Cài đặt nhập key để AI viết bình luận");
  const how = campaignHow(c);
  const dry = how === "dry";
  const auto = getCareMode() === "tu-dong";
  c.lastRunAt = nowIso();
  saveDb();
  const kws = c.keywords.map(norm);
  const expectUser = String(account.cookies?.c_user || "");
  for (const g of c.groups) {
    if (todayCount(c) >= c.dailyLimit) { record(c, { status: "skip", group: g.name, note: "đã đủ giới hạn hôm nay" }); return; }
    // Đọc bài: khi phiên cookie của app còn tốt thì app tự đọc bằng trình duyệt riêng
    // (đầy đủ hơn — tab nền của extension bị Chrome ngừng vẽ nên Facebook không nạp thêm bài).
    // Hết phiên thì nhờ extension đọc. Bình luận luôn do extension gõ trong Chrome của bạn.
    let posts, via = "extension", appError = "";
    if (account.status !== "bad") {
      try {
        posts = (await readGroupFeed(account, g.id, { limit: 15, headless: getDb().settings.browserHeadless !== false })).filter((p) => p.url);
        via = "app";
      } catch (err) { appError = err.message; posts = null; }
    }
    if (!posts?.length) {
      try {
        const r = await viaExtension("feed", { groupId: g.id, keywords: [], maxPosts: 15, scrollRounds: 3, campaign: true, expectUser }, account, EXT_FEED_MS);
        posts = (r.posts || []).map((p) => ({ url: p.postUrl, text: p.text || "", author: p.author || "" })).filter((p) => p.url);
        via = "extension";
      } catch (err) {
        record(c, { status: "failed", group: g.name, error: `đọc nhóm lỗi: ${err.message}${appError ? ` (app: ${appError})` : ""}` });
        if (err.wrongUser) return;
        continue;
      }
    }
    const hits = posts.filter((p) => !c.done?.[p.url] && (dry || !alreadyCommented(p.url)) && (!kws.length || kws.some((k) => norm(p.text).includes(k))));
    record(c, { status: "scan", group: g.name, note: `${via === "app" ? "app" : "extension"} đọc ${posts.length} bài, ${hits.length} bài khớp · bình luận qua extension` });
    for (const p of hits) {
      if (todayCount(c) >= c.dailyLimit) break;
      if (how === "live") {
        try {
          checkAccount(account.id);
          if (auto) (await import("./agent.js")).checkQuota("comments", 1, 0, account.id);
        } catch (err) { record(c, { status: "skip", group: g.name, note: err.message }); return; }
      }
      const text = await writeComment(c, g, p);
      if (text === null) continue;
      const snippet = String(p.text || "").slice(0, 120);
      c.done ||= {};
      if (how === "queue") {
        enqueueAgentAction("campaign_comment", { campaignId: c.id, accountId: account.id, url: p.url, text, actAs: "", image: "", reaction: "", group: g.name, snippet, runner: "extension" }, { goal: `Chiến dịch ${c.name}` });
        c.done[p.url] = nowIso();
        record(c, { status: "queued", group: g.name, url: p.url, text, snippet, note: "qua extension" });
        continue;
      }
      if (dry) { record(c, { status: "dry", group: g.name, url: p.url, text, snippet, note: "qua extension" }); continue; }
      await jitter(15_000, 40_000);
      try {
        await commentViaExtension(account, p.url, text);
        c.done[p.url] = nowIso(); recordAction(account.id, p.url, { comment: true, log: { by: "ai", target: g.name, text, note: `Chiến dịch: ${c.name} · qua extension` } });
        if (auto) (await import("./agent.js")).useQuota("comments", 1, 0, account.id);
        record(c, { status: "ok", group: g.name, url: p.url, text, snippet, note: "qua extension" });
      } catch (err) {
        // Có thể extension đã gõ xong nhưng báo về chậm/lỗi: thà bỏ bài này còn hơn bình luận hai lần.
        c.done[p.url] = nowIso();
        record(c, { status: "failed", group: g.name, url: p.url, error: `extension: ${err.message}` });
        if (err.wrongUser) return;
      }
    }
  }
}

async function runCampaign(c) {
  const account = getDb().accounts.find((a) => a.id === c.accountId);
  if (!account) {
    // Tài khoản bị xoá: tắt chiến dịch luôn, không thì vòng 60s báo lỗi mãi (loi.log 174 dòng).
    c.active = false;
    record(c, { status: "failed", error: "tài khoản đã bị xoá — đã tạm dừng chiến dịch, chọn tài khoản khác rồi bật lại" });
    log("warn", `Chiến dịch ${c.name}: tài khoản đã bị xoá, đã tạm dừng`);
    return;
  }
  if (c.aiMode && revid.needsKey()) throw new Error("chưa có OpenAI API key — vào Cài đặt nhập key để AI viết bình luận");
  // Qua extension: dùng phiên Facebook trong Chrome của bạn, không cần cookie lưu ở app còn sống.
  if (c.runner === "extension") return runViaExtension(c, account);
  // Hết phiên thì đọc nhóm/bình luận đều hỏng — dừng sớm, báo rõ thay vì lỗi lặt vặt mỗi 30 phút.
  if (account.status === "bad") {
    record(c, { status: "skip", note: `tài khoản ${account.label} đã hết phiên — cập nhật phiên rồi chiến dịch sẽ tự chạy lại` });
    return;
  }
  const how = campaignHow(c);
  const dry = how === "dry";
  const auto = getCareMode() === "tu-dong";
  c.lastRunAt = nowIso();
  saveDb();
  const kws = c.keywords.map(norm);
  for (const g of c.groups) {
    if (todayCount(c) >= c.dailyLimit) { record(c, { status: "skip", group: g.name, note: "đã đủ giới hạn hôm nay" }); return; }
    let posts;
    try {
      posts = await readGroupFeed(account, g.id, { limit: 15, actAs: c.actAs[0] || "", headless: getDb().settings.browserHeadless !== false });
    } catch (err) {
      record(c, { status: "failed", group: g.name, error: `đọc nhóm lỗi: ${err.message}` });
      if (err.fatal) return;
      continue;
    }
    const hits = posts.filter((p) => !c.done?.[p.url] && (dry || !alreadyCommented(p.url)) && (!kws.length || kws.some((k) => norm(p.text).includes(k))));
    record(c, { status: "scan", group: g.name, note: `đọc ${posts.length} bài, ${hits.length} bài khớp` });
    for (const p of hits) {
      if (todayCount(c) >= c.dailyLimit) break;
      if (how === "live") {
        try {
          checkAccount(account.id);
          if (auto) (await import("./agent.js")).checkQuota("comments", 1, 0, account.id);
        } catch (err) { record(c, { status: "skip", group: g.name, note: err.message }); return; }
      }
      const text = await writeComment(c, g, p);
      if (text === null) continue;
      const actAs = c.actAs[Math.floor(Math.random() * c.actAs.length)] || "";
      const img = c.images.length && Math.random() * 100 < c.imageRate ? c.images[Math.floor(Math.random() * c.images.length)] : "";
      const snippet = String(p.text || p.imgAlt || "").slice(0, 120);
      c.done ||= {};
      if (how === "queue") {
        enqueueAgentAction("campaign_comment", { campaignId: c.id, accountId: account.id, url: p.url, text, actAs, image: img, reaction: c.reaction || "", group: g.name, snippet }, { goal: `Chiến dịch ${c.name}` });
        c.done[p.url] = nowIso();
        record(c, { status: "queued", group: g.name, url: p.url, text, actAs, image: img, snippet });
        continue;
      }
      await jitter(15_000, 40_000);
      try {
        await engagePost(account, p.url, { comment: text, actAs, image: img ? path.join(MEDIA_DIR, path.basename(img)) : "", reaction: c.reaction || "", dryRun: dry, headless: getDb().settings.browserHeadless !== false });
        if (!dry) {
          c.done[p.url] = nowIso(); recordAction(account.id, p.url, { comment: true, log: { by: "ai", target: g.name, text, note: `Chiến dịch: ${c.name}` } });
          if (auto) (await import("./agent.js")).useQuota("comments", 1, 0, account.id);
        }
        record(c, { status: dry ? "dry" : "ok", group: g.name, url: p.url, text, actAs, image: img, snippet });
      } catch (err) {
        record(c, { status: "failed", group: g.name, url: p.url, error: err.message });
        if (noteFailure(account.id, err)) { c.active = false; saveDb(); log("warn", `Chiến dịch ${c.name}: Facebook chặn, đã tắt chiến dịch và cho tài khoản nghỉ 24 giờ`); return; }
        if (err.fatal) return;
      }
    }
  }
}

/** Đăng một bình luận chiến dịch đã được duyệt trong hàng chờ. */
export async function postCampaignComment(a = {}) {
  const account = getDb().accounts.find((x) => x.id === a.accountId);
  if (!account) throw new Error("tài khoản của chiến dịch không còn");
  if (!/^https:\/\/(www|m|web)\.facebook\.com\//.test(String(a.url || ""))) throw new Error("link bài không hợp lệ");
  if (!String(a.text || "").trim()) throw new Error("bình luận đang trống");
  if (isSkip(a.text)) throw new Error("AI đã bỏ qua bài này (SKIP) — hãy viết bình luận khác hoặc từ chối");
  checkAccount(account.id);
  if (alreadyCommented(a.url)) throw new Error("bài này đã được bình luận rồi");
  const img = a.image ? path.join(MEDIA_DIR, path.basename(a.image)) : "";
  const c = db().campaigns.find((x) => x.id === a.campaignId);
  if (a.runner === "extension" || c?.runner === "extension") {
    if (!bridge.connection().connected) throw new Error("extension SocialAI chưa kết nối — mở Chrome có cài extension rồi duyệt lại");
    try {
      await commentViaExtension(account, a.url, a.text);
    } catch (err) {
      if (c) record(c, { status: "failed", group: a.group, url: a.url, error: `extension: ${err.message}` });
      addActivity({ type: "comment", status: "failed", accountId: account.id, url: a.url, target: a.group, text: a.text, note: c ? `Chiến dịch: ${c.name} · qua extension` : "qua extension", error: err.message });
      throw err;
    }
    recordAction(account.id, a.url, { comment: true, log: { target: a.group, text: a.text, note: c ? `Chiến dịch: ${c.name} · qua extension` : "qua extension" } });
    if (c) { c.done ||= {}; c.done[a.url] = nowIso(); record(c, { status: "ok", group: a.group, url: a.url, text: a.text, snippet: a.snippet, note: "đã duyệt · qua extension" }); }
    return { ok: true, url: a.url, via: "extension" };
  }
  try {
    await engagePost(account, a.url, { comment: a.text, actAs: a.actAs || "", image: img, reaction: a.reaction || "", dryRun: false, headless: getDb().settings.browserHeadless !== false });
  } catch (err) {
    if (c) record(c, { status: "failed", group: a.group, url: a.url, error: err.message });
    addActivity({ type: "comment", status: "failed", accountId: account.id, url: a.url, target: a.group, text: a.text, note: c ? `Chiến dịch: ${c.name}` : "", error: err.message });
    noteFailure(account.id, err);
    throw err;
  }
  recordAction(account.id, a.url, { comment: true, log: { target: a.group, text: a.text, note: c ? `Chiến dịch: ${c.name}` : "" } });
  if (c) { c.done ||= {}; c.done[a.url] = nowIso(); record(c, { status: "ok", group: a.group, url: a.url, text: a.text, actAs: a.actAs, image: a.image, snippet: a.snippet, note: "đã duyệt" }); }
  return { ok: true, url: a.url };
}

export function runCampaignNow(cid) {
  const c = db().campaigns.find((x) => x.id === cid);
  if (!c) throw new Error("không tìm thấy chiến dịch");
  if (running.has(cid)) return { queued: true };
  running.add(cid);
  const job = () =>
    runCampaign(c)
      .catch((err) => { record(c, { status: "failed", error: err.message }); log("error", `Chiến dịch ${c.name}: ${err.message}`); })
      .then(() => brainAfterRun(c))
      .catch((err) => log("error", `Não bình luận ${c.name}: ${err.message}`))
      .finally(() => running.delete(cid));
  // Qua extension chỉ chờ Chrome của bạn làm việc — không chiếm hàng đợi trình duyệt của app.
  if (c.runner === "extension") job(); else enqueueTask(job);
  return { queued: true };
}

function tick() {
  const now = Date.now();
  for (const c of db().campaigns) {
    if (!c.active) continue;
    if (!c.lastRunAt || now - Date.parse(c.lastRunAt) >= c.intervalMin * 60_000) runCampaignNow(c.id);
  }
}

export function startCampaigns() {
  // Nhịp do src/tasks.js giữ (một vòng lặp duy nhất cho cả app). Đăng ký lại là
  // cập nhật chứ không sinh thêm interval, nên gọi 2 lần vẫn an toàn.
  tasks.registerTicker("campaigns", 60_000, tick);
}

/* ------------------------------- não bình luận ------------------------------- */
export const commentBrain = () => cb.view();
export async function learnCommentBrain() {
  const c = db().campaigns.find((x) => x.aiMode) || { aiMode: true };
  return cb.learn(await campaignAi(c));
}
export const removeCommentRule = (text) => cb.removeRule(text);
