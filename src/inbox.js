import { getDb, saveDb, log } from "./store.js";
import { isSale } from "./edition.js";
import { addActivity, currentActor } from "./activity.js";
import { id, nowIso } from "./util.js";
import * as tasks from "./tasks.js";
import { checkAccount, recordAction, noteFailure } from "./guard.js";
import * as fbgraph from "./fbgraph.js";
import { quotePayload } from "./zalo-msg.js";
import { MIN_GAP, MAX_GROUP, MAX_PER_GROUP, MAX_PRIVATE, zalo, zaloConnecting, db, st, nextGap } from "./inbox/shared.js";
import { connectZalo, zaloCatchUp, syncs } from "./inbox/zalo-live.js";
import { pollFacebook, replyFacebook, replyMessenger } from "./inbox/facebook.js";
import { scheduleAuto, suggestReply } from "./inbox/ai.js";
// Mặt tiền (Facade): nơi khác vẫn chỉ cần `import * as inbox from "./inbox.js"`.
export * from "./inbox/zalo-live.js";
export * from "./inbox/zalo-out.js";
export * from "./inbox/facebook.js";
export * from "./inbox/ai.js";

/**
 * Unified inbox: Zalo messages (zca-js) + Facebook Messenger threads + Facebook
 * comments on posts this app published. Volumes stay low: each account is polled at most every 10 min
 * (+0–5 min jitter); Zalo uses one websocket listener, reconnecting no faster.
 * Replies are only sent on an explicit click and count against the agent's
 * daily "comments" cap.
 */
let timer = null;
let busy = false;

/* ------------- Dùng chung với src/zcrm.js (thẻ, kết bạn, chiến dịch…) ------------- */
/** Kết nối zca-js đang mở của một tài khoản Zalo (null nếu chưa trực tuyến). */
export function zaloApi(accId) { return zalo.get(accId)?.api || null; }
export function zaloOwnId(accId) { return zalo.get(accId)?.ownId || ""; }
/** Từ khoá cấm (Cài đặt Zalo → Lọc từ khoá cấm): chặn mọi tin Zalo gửi đi có chứa từ đó. */
export function checkBanned(text) {
  const words = (getDb().zcrm?.banned || []).map((w) => String(w.word || "").trim()).filter(Boolean);
  const low = String(text || "").toLowerCase();
  const hit = words.find((w) => low.includes(w.toLowerCase()));
  if (hit) throw new Error(`Tin có từ khoá cấm "${hit}" — sửa lại rồi gửi (Cài đặt Zalo → Lọc từ khoá cấm)`);
}
/**
 * Định dạng chữ kiểu Zalo: **đậm**, __nghiêng__, ~~gạch~~, ++gạch chân++.
 * Không có dấu nào thì trả nguyên chuỗi; có thì trả { msg, styles } cho zca-js.
 */
const STYLE_MARKS = [["**", "b"], ["__", "i"], ["~~", "s"], ["++", "u"]];
export function zaloStyled(text) {
  let msg = String(text || "");
  if (!STYLE_MARKS.some(([m]) => msg.includes(m))) return msg;
  const styles = [];
  for (const [m, st] of STYLE_MARKS) {
    const re = new RegExp(`${m.replace(/[*+~]/g, "\\$&")}(\\S(?:[\\s\\S]*?\\S)?)${m.replace(/[*+~]/g, "\\$&")}`);
    let g;
    while ((g = re.exec(msg))) {
      const start = g.index;
      for (const x of styles) { if (x.start > start) x.start -= m.length * (x.start > start + m.length + g[1].length ? 2 : 1); }
      msg = msg.slice(0, start) + g[1] + msg.slice(start + g[0].length);
      styles.push({ start, len: g[1].length, st });
    }
  }
  return styles.length ? { msg, styles } : msg;
}

/* ----------------------- AI trong nhóm Zalo (chính sách) ----------------------- */
// doc    = chỉ đọc: AI không soạn, không gửi gì trong nhóm (mặc định)
// duyet  = AI soạn nháp cho tin nhóm, bạn duyệt mới gửi
// tu-dong = AI tự trả lời tin nhóm (chỉ khi chế độ chung cũng là "AI tự làm")
export const ZALO_GROUP_MODES = { doc: "Chỉ đọc", duyet: "AI soạn, tôi duyệt", "tu-dong": "AI tự trả lời" };
export const isZaloGroup = (it) => it?.platform === "zalo" && Number(it.threadType) === 1;
export function zaloGroupMode() { return isSale ? "doc" : db().settings.zaloGroupMode || "doc"; }
/* ------------- AI theo từng cuộc trò chuyện: "auto" | "off" | (trống = theo chung) ------------- */
export const threadKey = (accountId, threadId) => `${accountId}|${threadId}`;
export function threadAiMode(it) {
  const m = (db().settings.threadAi || {})[threadKey(it.accountId, it.threadId)] || "";
  return isSale && m === "auto" ? "" : m; // bản sale: AI không tự trả lời
}
export function setThreadAi(accountId, threadId, mode) {
  const d = db();
  d.settings.threadAi ||= {};
  if (isSale && mode === "auto") throw new Error("Bản sale không có AI tự trả lời: bạn tự nhắn khách");
  const k = threadKey(accountId, threadId);
  if (mode === "auto" || mode === "off") d.settings.threadAi[k] = mode; else delete d.settings.threadAi[k];
  saveDb();
  log("info", `AI cuộc trò chuyện ${threadId}: ${mode === "auto" ? "tự trả lời" : mode === "off" ? "tắt" : "theo cài đặt chung"}`);
  if (mode === "auto") scheduleAuto(accountId, threadId, 3000);
  return { mode: d.settings.threadAi[k] || "" };
}
/** Tin AI trả lời được: có chữ, không phải ảnh / cuộc gọi / tin của chính bạn. */
export const isText = (it) => !it.fromMe && !it.media && !/^sendBubbleMessage$|^\[tệp đính kèm\]$/.test(String(it.text || "").trim()) && !/^https?:\/\/\S+\.(zdn|zadn)\.vn\/\S+$/.test(String(it.text || "").trim());

/** AI có được đụng vào tin này không. purpose: "draft" (soạn nháp) | "auto" (tự gửi). */
export function aiAllowed(it, purpose = "draft") {
  if (!isText(it)) return false;
  const tm = it.threadId ? threadAiMode(it) : "";
  if (tm === "off") return false;
  if (tm === "auto") return true;
  if (!isZaloGroup(it)) return true;
  const m = zaloGroupMode();
  if (m === "doc") return false;
  return purpose === "auto" ? m === "tu-dong" : true;
}
export function zaloAiState() {
  const d = db();
  const z = d.inbox.filter((x) => x.platform === "zalo" && !x.fromMe);
  return {
    groupMode: zaloGroupMode(),
    modes: Object.entries(ZALO_GROUP_MODES).map(([id, label]) => ({ id, label })),
    counts: { private: z.filter((x) => !isZaloGroup(x)).length, group: z.filter(isZaloGroup).length, groupDrafts: z.filter((x) => isZaloGroup(x) && x.suggestion && x.status === "new").length },
  };
}
export function setZaloGroupMode(mode) {
  if (isSale) mode = "doc";
  if (!ZALO_GROUP_MODES[mode]) throw new Error("chế độ nhóm Zalo không hợp lệ");
  const d = db();
  d.settings.zaloGroupMode = mode;
  // Về "chỉ đọc" thì dọn luôn nháp AI đã soạn cho tin nhóm, để không lỡ tay gửi.
  let cleared = 0;
  if (mode === "doc") for (const it of d.inbox) if (isZaloGroup(it) && it.suggestion && it.status === "new") { it.suggestion = ""; cleared++; }
  saveDb();
  log("info", `AI trong nhóm Zalo: ${ZALO_GROUP_MODES[mode]}${cleared ? ` (dọn ${cleared} nháp tin nhóm)` : ""}`);
  return { ...zaloAiState(), cleared };
}

const isGroupItem = (it) => isZaloGroup(it);
/** Dọn hộp thư: chỉ bỏ tin NHÓM cũ. Tin khách nhắn riêng, bình luận và tin của bạn không bị tin nhóm đẩy mất. */
// Ảnh / video / tệp trong nhóm đếm riêng (để "Xem thêm ảnh" không bị dọn ngay vì nhóm nhiều tin chữ).
const MAX_MEDIA_PER_GROUP = 1000;
const isMediaItem = (x) => ["photo", "video", "file"].includes(x.media?.type);
export function trimInbox(items) {
  const groups = items.filter((x) => isGroupItem(x) && !x.fromMe);
  const rest = items.length - groups.length;
  // Chừa khoảng đệm để không phải dọn lại ở từng tin.
  const per = {};
  const slot = (x) => `${isMediaItem(x) ? "m" : "t"}|${x.accountId}|${x.threadId}`;
  const cap = (x) => (isMediaItem(x) ? MAX_MEDIA_PER_GROUP : MAX_PER_GROUP);
  let over = groups.filter((x) => !isMediaItem(x)).length > MAX_GROUP + 200 || rest > MAX_PRIVATE;
  for (const x of groups) { const k = slot(x); if ((per[k] = (per[k] || 0) + 1) > cap(x) + 50) over = true; }
  if (!over) return items;
  const when = (x) => Date.parse(x.at || x.createdAt) || 0;
  const drop = new Set();
  const count = {};
  let kept = 0;
  for (const x of [...groups].sort((a, b) => when(b) - when(a))) {
    const k = slot(x);
    count[k] = (count[k] || 0) + 1;
    if (count[k] > cap(x) || (!isMediaItem(x) && kept >= MAX_GROUP)) drop.add(x); else if (!isMediaItem(x)) kept++;
  }
  const own = items.filter((x) => !isGroupItem(x) || x.fromMe);
  if (own.length > MAX_PRIVATE) for (const x of own.sort((a, b) => when(b) - when(a)).slice(MAX_PRIVATE)) drop.add(x);
  return items.filter((x) => !drop.has(x));
}

/** Nguồn ngoài (Fanpage qua Graph API) đẩy tin vào hộp thư. quiet: module nguồn tự lo AI. */
export function addExternalItem(item, { quiet = false } = {}) {
  if (!quiet) return addItem(item);
  const d = db();
  if (d.inbox.some((x) => x.key === item.key)) return false;
  d.inbox.unshift({ id: id("inb"), status: "new", createdAt: nowIso(), ...item });
  const trimmed = trimInbox(d.inbox);
  if (trimmed !== d.inbox) d.inbox = trimmed;
  saveDb();
  if (!item.fromMe) import("./studio.js").then((m) => m.emit("inbox.new", { platform: item.platform, author: item.author, text: item.text })).catch(() => {});
  return true;
}

export function addItem(item) {
  const d = db();
  if (d.inbox.some((x) => x.key === item.key)) return false;
  d.inbox.unshift({ id: id("inb"), status: "new", createdAt: nowIso(), ...item });
  const trimmed = trimInbox(d.inbox);
  if (trimmed !== d.inbox) d.inbox = trimmed;
  saveDb();
  if (item.fromMe || item.catchup) return true; // tin của chính bạn / tin lấy bù: chỉ để hiện, AI không tự trả lời
  if (item.platform === "zalo" && threadAiMode(item) === "auto" && isText(item)) { scheduleAuto(item.accountId, item.threadId); return true; }
  if (d.brain?.chatbot?.autoSuggest && item.platform && d.inbox[0] && aiAllowed(d.inbox[0], "draft")) {
    const nid = d.inbox[0].id;
    setTimeout(() => suggestReply(nid).catch((e) => log("error", `Tự gợi ý: ${e.message}`)), 2000);
  }
  import("./studio.js").then((m) => m.emit("inbox.new", { platform: item.platform, author: item.author, text: item.text })).catch(() => {});
  return true;
}

export function listInbox({ platform, status, accountId, limit = 300 } = {}) {
  const d = db();
  const items = d.inbox.filter((x) => !fbgraph.isOffItem(x) && (!platform || x.platform === platform) && (!status || x.status === status) && (!accountId || x.accountId === accountId)).slice(0, Math.min(2000, Math.max(1, Number(limit) || 300)));
  const accounts = d.accounts.filter((a) => ["facebook", "zalo"].includes(a.platform)).map((a) => {
    const s = d.inboxState[a.id] || {};
    return { id: a.id, platform: a.platform, label: a.label || a.pagesCache?.profile?.name || a.id, lastPollAt: s.lastPollAt || null, nextAt: s.nextAt || null, error: s.error || "", live: zalo.get(a.id)?.status || "", ...(zalo.get(a.id)?.old ? { catchup: zalo.get(a.id).old } : {}), ...(a.platform === "zalo" && syncs.get(a.id) ? { sync: syncs.get(a.id) } : {}) };
  });
  try { accounts.push(...fbgraph.inboxAccounts()); } catch {}
  return { items, accounts, threadAi: d.settings.threadAi || {}, unread: d.inbox.filter((x) => x.status === "new" && !x.fromMe).length };
}


/** Đánh dấu đã xem cả một cuộc trò chuyện (trừ tin đã trả lời / bỏ qua). */
export function markThreadRead(accountId, threadId) {
  let n = 0;
  for (const it of db().inbox) if (it.accountId === accountId && String(it.threadId) === String(threadId) && it.status === "new") { it.status = "read"; n++; }
  if (n) saveDb();
  return { marked: n };
}

/** Đánh dấu đã đọc các tin khách gửi trong cuộc trò chuyện, tới thời điểm `at`. */
export function markReadBefore(accountId, threadId, at) {
  let n = 0;
  for (const it of db().inbox) if (it.accountId === accountId && String(it.threadId) === String(threadId) && it.status === "new" && !it.fromMe && (it.at || it.createdAt) <= at) { it.status = "read"; n++; }
  if (n) saveDb();
  return n;
}


export function updateItem(itemId, patch) {
  const it = db().inbox.find((x) => x.id === itemId);
  if (!it) throw new Error("không tìm thấy tin");
  if (patch.status && ["new", "read", "replied", "ignored"].includes(patch.status)) it.status = patch.status;
  saveDb();
  return it;
}



/* ------------------------------- polling ------------------------------- */

async function pollAccount(acc, { manual = false } = {}) {
  const s = st(acc.id);
  if (manual && s.lastPollAt && Date.now() - Date.parse(s.lastPollAt) < MIN_GAP) {
    throw new Error(`vừa quét lúc ${new Date(s.lastPollAt).toLocaleTimeString("vi-VN")} — mỗi tài khoản tối đa 10 phút/lần`);
  }
  if (acc.platform === "zalo") {
    if (zalo.has(acc.id)) return 0;
    if (zaloConnecting.has(acc.id)) { await zaloConnecting.get(acc.id).catch(() => {}); return 0; }
    const job = connectZalo(acc);
    zaloConnecting.set(acc.id, job);
    try { await job; } catch (e) { s.error = e.message; saveDb(); throw e; } finally { zaloConnecting.delete(acc.id); }
    return 0;
  }
  s.lastPollAt = nowIso();
  s.nextAt = new Date(Date.now() + nextGap()).toISOString();
  saveDb();
  try {
    const n = await pollFacebook(acc);
    s.error = "";
    saveDb();
    if (n) log("info", `Hộp thư: ${n} bình luận mới (${acc.label || acc.id})`);
    return n;
  } catch (e) {
    s.error = e.message;
    saveDb();
    throw e;
  }
}


export async function refreshAccount(accId) {
  if (fbgraph.pageIdOf(accId)) return { added: await fbgraph.pollPage(fbgraph.pageIdOf(accId)) };
  const acc = db().accounts.find((a) => a.id === accId);
  if (!acc) throw new Error("không tìm thấy tài khoản");
  if (busy) return { added: 0, note: "App đang tự quét hộp thư, tin mới sẽ tự hiện sau khoảng 1 phút." };
  const s0 = st(acc.id);
  if (acc.platform === "zalo" && zalo.get(acc.id)?.status === "trực tuyến") { const r = await zaloCatchUp(acc.id); return { added: r.added || 0, note: r.added ? "" : "Đã hỏi lại các nhóm Zalo, không có tin nào mới hơn. Tin chat riêng chỉ về khi app đang trực tuyến." }; }
  if (acc.platform !== "zalo" && s0.lastPollAt && Date.now() - Date.parse(s0.lastPollAt) < MIN_GAP) {
    const t = (x) => new Date(x).toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" });
    return { added: 0, note: `Vừa quét lúc ${t(s0.lastPollAt)}${s0.nextAt ? `, app tự quét tiếp lúc ${t(s0.nextAt)}` : ""}. Tin mới sẽ tự hiện, không cần bấm.` };
  }
  busy = true;
  try { return { added: await pollAccount(acc, { manual: true }) }; } finally { busy = false; }
}

async function tick() {
  if (busy) return;
  busy = true;
  try {
    const now = Date.now();
    for (const acc of db().accounts) {
      if (!["facebook", "zalo"].includes(acc.platform)) continue;
      if (acc.platform === "zalo" && !acc.cookies?.zpw_sek) {
        const s0 = st(acc.id), msg = "Zalo thiếu mã thiết bị (z_uuid) — mở chat.zalo.me trong Chrome có extension rồi bấm Đồng bộ lại";
        if (s0.error !== msg) { s0.error = msg; saveDb(); }
        continue;
      }
      if (acc.platform === "zalo" && zalo.has(acc.id)) {
        // Đang trực tuyến: cứ 10 phút hỏi bù một lần, phòng khi kết nối "im lặng" làm lỡ tin.
        const z = zalo.get(acc.id);
        if (z.status === "trực tuyến" && now - (z.catchAt || 0) > 10 * 60_000) zaloCatchUp(acc.id).catch(() => {});
        // Ghi lúc còn trực tuyến (5 phút/lần) để lần mở lại biết app đã tắt bao lâu.
        const s1 = st(acc.id);
        if (z.status === "trực tuyến" && now - (Date.parse(s1.liveAt || "") || 0) > 5 * 60_000) { s1.liveAt = nowIso(); saveDb(); }
        continue;
      }
      const s = st(acc.id);
      // Zalo là kết nối trực tiếp: mất kết nối (vd. app vừa khởi động lại) thì nối lại ngay; chỉ chờ khi lần trước lỗi.
      const zaloDown = acc.platform === "zalo" && !s.error;
      if (!zaloDown && s.nextAt && Date.parse(s.nextAt) > now) continue;
      await pollAccount(acc).catch((e) => log("error", `Hộp thư ${acc.label || acc.id}: ${e.message}`));
    }
  } finally { busy = false; }
}

export function startInbox() {
  // Lần đầu có chính sách nhóm Zalo: mặc định chỉ đọc và dọn nháp tin nhóm AI đã soạn trước đó.
  if (db().settings.zaloGroupMode === undefined) setZaloGroupMode("doc");
  // Nhịp do src/tasks.js giữ (một vòng lặp duy nhất cho cả app).
  tasks.registerTicker("inbox", 60_000, () => tick().catch(() => {}));
  // Lượt đầu lệch ngẫu nhiên để nhiều kênh không quét cùng một giây.
  setTimeout(() => tick().catch(() => {}), 30_000 + Math.random() * 30_000);
}


/** Gửi 1 tin tới khách của item (dùng chung cho trả lời + remarketing). */
export async function sendToItem(it, text, { quote = null } = {}) {
  if (it.platform === "zalo" || it.kind === "message") checkBanned(text);
  if (it.via === "graph") {
    try { await fbgraph.sendReply(it, text); }
    catch (err) { addActivity({ type: "reply", status: "failed", accountId: it.accountId, platform: it.platform, url: it.url, target: it.author, text, note: `Page · khách viết: ${String(it.text || "").slice(0, 150)}`, error: err.message }); throw err; }
    addActivity({ type: "reply", status: "ok", accountId: it.accountId, platform: it.platform, url: it.url, target: it.author, text, note: `Page trả lời ${it.kind === "comment" ? "bình luận" : "tin nhắn"}: ${String(it.text || "").slice(0, 150)}` });
    return;
  }
  const acc = db().accounts.find((a) => a.id === it.accountId);
  if (!acc) throw new Error("tài khoản đã bị xoá");
  // Trả lời tin nhắn KHÔNG tính vào hạn mức bình luận/ngày của Trợ lý AI.
  // Facebook: vẫn giữ hạn mức an toàn theo tài khoản (tránh bị khoá vì nhắn dồn).
  // Zalo: chat bình thường như trên điện thoại → không giới hạn số lượt.
  if (it.platform !== "zalo") checkAccount(acc.id, Date.now(), { kind: "dm" });
  try {
    if (it.platform === "zalo") {
      const z = zalo.get(acc.id);
      if (!z) throw new Error("Zalo chưa kết nối — bấm Làm mới trước");
      const styled = zaloStyled(text);
      const body = quote ? { ...(typeof styled === "string" ? { msg: styled } : styled), quote: quotePayload(quote, z.ownId) } : styled;
      await z.api.sendMessage(body, it.threadId, it.threadType);
    } else if (it.kind === "message") {
      await replyMessenger(acc, it, text);
    } else {
      await replyFacebook(acc, it, text);
    }
  } catch (err) {
    addActivity({ type: "reply", status: "failed", accountId: acc.id, platform: it.platform, url: it.url || it.postUrl, target: it.author, text, note: `Khách viết: ${String(it.text || "").slice(0, 150)}`, error: err.message });
    noteFailure(acc.id, err);
    throw err;
  }
  recordAction(acc.id, it.url || it.postUrl || `inbox:${it.id}`, { kind: "dm", log: { type: "reply", platform: it.platform, target: it.author, text, note: `${it.kind === "comment" ? "Bình luận" : "Tin nhắn"} của khách: ${String(it.text || "").slice(0, 150)}` } });
}

export async function sendReply(itemId, text, { quoteId = "" } = {}) {
  const it = db().inbox.find((x) => x.id === itemId);
  if (!it) throw new Error("không tìm thấy tin");
  text = String(text || "").trim();
  if (!text) throw new Error("nội dung trả lời đang trống");
  const acc = it.via === "graph" ? { id: it.accountId, label: fbgraph.inboxAccounts().find((a) => a.id === it.accountId)?.label || it.accountId } : db().accounts.find((a) => a.id === it.accountId);
  if (!acc) throw new Error("tài khoản đã bị xoá");
  // Trả lời trích dẫn: chỉ Zalo, tin được trích phải cùng cuộc trò chuyện.
  const quote = quoteId ? db().inbox.find((x) => x.id === quoteId && x.platform === "zalo" && x.accountId === it.accountId && String(x.threadId) === String(it.threadId)) : null;
  if (quoteId && !quote) throw new Error("không tìm thấy tin cần trả lời trích dẫn");
  await sendToItem(it, text, { quote });
  it.status = "replied";
  it.reply = { text, at: nowIso(), ...(currentActor() === "claude" ? { by: "claude" } : {}) };
  saveDb();
  log("info", `Hộp thư: đã trả lời ${it.author || ""} (${acc.label || acc.id})`);
  return it;
}
