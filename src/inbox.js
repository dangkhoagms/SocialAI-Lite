import { getDb, saveDb, log } from "./store.js";
import { isSale } from "./edition.js";
import { addActivity, asActor, currentActor } from "./activity.js";
import { id, nowIso } from "./util.js";
import * as tasks from "./tasks.js";
import { openSession, createComment, jitter } from "./browser.js";
import * as revid from "./revid.js";
import { agentSettings, checkQuota, useQuota } from "./agent.js";
import { checkAccount, recordAction, noteFailure } from "./guard.js";
import * as fbgraph from "./fbgraph.js";

/**
 * Unified inbox: Zalo messages (zca-js) + Facebook Messenger threads + Facebook
 * comments on posts this app published. Volumes stay low: each account is polled at most every 10 min
 * (+0–5 min jitter); Zalo uses one websocket listener, reconnecting no faster.
 * Replies are only sent on an explicit click and count against the agent's
 * daily "comments" cap.
 */
const MIN_GAP = 10 * 60_000;
const JITTER = 5 * 60_000;
const MAX_GROUP = 3000; // tổng tin nhóm giữ lại
const MAX_PER_GROUP = 300; // mỗi nhóm
const MAX_PRIVATE = 20000; // tin riêng + bình luận: gần như không bao giờ xoá
let timer = null;
let busy = false;
const zalo = new Map(); // accountId -> { api, status, error }
// Đang đăng nhập dở: chặn lần kết nối thứ hai chạy song song (hai kết nối cùng phiên thì Zalo đá một cái, mã 3000).
const zaloConnecting = new Map(); // accountId -> Promise

function db() {
  const d = getDb();
  d.inbox ||= [];
  d.inboxState ||= {};
  return d;
}
const st = (accId) => (db().inboxState[accId] ||= {});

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
const threadKey = (accountId, threadId) => `${accountId}|${threadId}`;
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
const isText = (it) => !it.fromMe && !it.media && !/^sendBubbleMessage$|^\[tệp đính kèm\]$/.test(String(it.text || "").trim()) && !/^https?:\/\/\S+\.(zdn|zadn)\.vn\/\S+$/.test(String(it.text || "").trim());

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
const nextGap = () => MIN_GAP + Math.random() * JITTER;

const isGroupItem = (it) => isZaloGroup(it);
/** Dọn hộp thư: chỉ bỏ tin NHÓM cũ. Tin khách nhắn riêng, bình luận và tin của bạn không bị tin nhóm đẩy mất. */
export function trimInbox(items) {
  const groups = items.filter((x) => isGroupItem(x) && !x.fromMe);
  const rest = items.length - groups.length;
  // Chừa khoảng đệm để không phải dọn lại ở từng tin.
  const per = {};
  let over = groups.length > MAX_GROUP + 200 || rest > MAX_PRIVATE;
  for (const x of groups) { const k = `${x.accountId}|${x.threadId}`; if ((per[k] = (per[k] || 0) + 1) > MAX_PER_GROUP + 50) over = true; }
  if (!over) return items;
  const when = (x) => Date.parse(x.at || x.createdAt) || 0;
  const drop = new Set();
  const count = {};
  let kept = 0;
  for (const x of [...groups].sort((a, b) => when(b) - when(a))) {
    const k = `${x.accountId}|${x.threadId}`;
    count[k] = (count[k] || 0) + 1;
    if (count[k] > MAX_PER_GROUP || kept >= MAX_GROUP) drop.add(x); else kept++;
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

function addItem(item) {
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

/**
 * Tải lịch sử gần nhất của một nhóm Zalo (gồm cả tin bạn gửi). Zalo chỉ cho tải
 * lịch sử nhóm; chat 1-1 thì chỉ có tin nhận/gửi từ lúc tool đang kết nối.
 * Tối đa 1 lần / 2 phút / nhóm.
 */
const histAt = new Map();
export async function zaloGroupHistory(accountId, threadId) {
  const z = zalo.get(accountId);
  if (!z) return { added: 0, note: "Zalo chưa kết nối" };
  const k = `${accountId}:${threadId}`;
  if (Date.now() - (histAt.get(k) || 0) < 120_000) return { added: 0 };
  histAt.set(k, Date.now());
  const acc = db().accounts.find((a) => a.id === accountId);
  const before = db().inbox.length;
  const r = z.api.getCloudMessage ? await z.api.getCloudMessage(String(threadId)) : await z.api.getGroupChatHistory(String(threadId), 50);
  for (const m of r?.groupMsgs || []) onZaloMessage(acc, m);
  return { added: db().inbox.length - before };
}

/** Đánh dấu đã xem cả một cuộc trò chuyện (trừ tin đã trả lời / bỏ qua). */
export function markThreadRead(accountId, threadId) {
  let n = 0;
  for (const it of db().inbox) if (it.accountId === accountId && String(it.threadId) === String(threadId) && it.status === "new") { it.status = "read"; n++; }
  if (n) saveDb();
  return { marked: n };
}

/** Đánh dấu đã đọc các tin khách gửi trong cuộc trò chuyện, tới thời điểm `at`. */
function markReadBefore(accountId, threadId, at) {
  let n = 0;
  for (const it of db().inbox) if (it.accountId === accountId && String(it.threadId) === String(threadId) && it.status === "new" && !it.fromMe && (it.at || it.createdAt) <= at) { it.status = "read"; n++; }
  if (n) saveDb();
  return n;
}

/**
 * Tên + ảnh của các cuộc trò chuyện Zalo (nhóm: tên nhóm; 1-1: tên khách).
 * Lấy qua zca-js rồi lưu đệm 1 ngày trong db.zaloNames.
 */
export async function zaloThreadInfo(accountId, ids = []) {
  const d = db();
  d.zaloNames ||= {};
  const fresh = (k) => d.zaloNames[k] && Date.now() - Date.parse(d.zaloNames[k].at) < 864e5;
  const z = zalo.get(accountId);
  const groups = [], users = [];
  for (const x of ids.slice(0, 200)) {
    const key = `${x.group ? "g" : "u"}:${x.id}`;
    if (fresh(key) || !z) continue;
    (x.group ? groups : users).push(String(x.id));
  }
  if (z && groups.length) {
    try {
      const r = await z.api.getGroupInfo(groups);
      for (const [gid, g] of Object.entries(r?.gridInfoMap || {})) d.zaloNames[`g:${gid}`] = { name: g.name || "", avatar: g.avt || g.fullAvt || "", members: g.totalMember || 0, at: nowIso() };
    } catch (e) { log("error", `Zalo: lấy tên nhóm lỗi: ${e.message}`); }
  }
  for (const uid of users) {
    try {
      const r = await z.api.getUserInfo(uid);
      const p = r?.changed_profiles?.[uid] || Object.values(r?.changed_profiles || {})[0];
      if (p) d.zaloNames[`u:${uid}`] = { name: p.displayName || p.zaloName || "", avatar: p.avatar || "", at: nowIso() };
    } catch { /* bỏ qua: hiện tên người gửi */ }
  }
  saveDb();
  const out = {};
  for (const x of ids) { const v = d.zaloNames[`${x.group ? "g" : "u"}:${x.id}`]; if (v) out[x.id] = { name: v.name, avatar: v.avatar, members: v.members || 0 }; }
  return out;
}

/* ------------------------------ Danh bạ Zalo ------------------------------ */

/** Danh bạ đã lưu của một tài khoản Zalo: { friends, groups, at } (rỗng nếu chưa đồng bộ). */
export function zaloContacts(accId) {
  const c = (db().zaloContacts || {})[accId];
  return c || { friends: [], groups: [], at: null };
}

/**
 * Đồng bộ danh bạ Zalo: toàn bộ bạn bè (kèm tên gợi nhớ, số điện thoại nếu Zalo trả)
 * và toàn bộ nhóm. Lưu vào db.zaloContacts[accId], đồng thời làm đệm tên cho hộp thư.
 */
const contactBusy = new Set();
export async function syncZaloContacts(accId) {
  const z = zalo.get(accId);
  if (!z) throw new Error("Zalo chưa kết nối — bấm Làm mới trước");
  if (contactBusy.has(accId)) throw new Error("đang đồng bộ danh bạ, chờ chút");
  contactBusy.add(accId);
  try {
    const d = db();
    d.zaloNames ||= {};
    const at = nowIso();
    // Tên gợi nhớ (bạn tự đặt cho từng người), lấy theo trang 100.
    const alias = {};
    for (let page = 1; page <= 50; page++) {
      const r = await z.api.getAliasList(100, page).catch(() => null);
      const items = r?.items || [];
      for (const x of items) alias[String(x.userId)] = x.alias;
      if (items.length < 100) break;
    }
    const raw = await z.api.getAllFriends();
    const friends = (Array.isArray(raw) ? raw : []).filter((u) => u?.userId).map((u) => ({
      id: String(u.userId), name: alias[String(u.userId)] || u.displayName || u.zaloName || "", zaloName: u.zaloName || "",
      alias: alias[String(u.userId)] || "", phone: u.phoneNumber || "", avatar: u.avatar || "",
    }));
    for (const f of friends) d.zaloNames[`u:${f.id}`] = { name: f.name, avatar: f.avatar, at };
    // Nhóm: getAllGroups chỉ trả mã nhóm → lấy tên/ảnh/số thành viên theo lô 50.
    const gids = Object.keys((await z.api.getAllGroups())?.gridVerMap || {});
    const groups = [];
    for (let i = 0; i < gids.length; i += 50) {
      try {
        const r = await z.api.getGroupInfo(gids.slice(i, i + 50));
        for (const [gid, g] of Object.entries(r?.gridInfoMap || {})) {
          const v = { id: gid, name: g.name || "", avatar: g.avt || g.fullAvt || "", members: g.totalMember || 0 };
          groups.push(v);
          d.zaloNames[`g:${gid}`] = { name: v.name, avatar: v.avatar, members: v.members, at };
        }
      } catch (e) { log("error", `Zalo: lấy thông tin nhóm lỗi: ${e.message}`); }
    }
    const byName = (a, b) => a.name.localeCompare(b.name, "vi");
    friends.sort(byName); groups.sort(byName);
    (d.zaloContacts ||= {})[accId] = { friends, groups, at };
    saveDb();
    const acc = d.accounts.find((a) => a.id === accId);
    log("info", `Zalo: đồng bộ danh bạ ${friends.length} bạn, ${groups.length} nhóm (${acc?.label || accId})`);
    return { friends: friends.length, groups: groups.length, at };
  } finally { contactBusy.delete(accId); }
}

/** Nhắn tới một bạn / nhóm trong danh bạ (chưa có tin nào trong hộp thư). */
export async function sendZaloTo(accId, threadId, group, text) {
  text = String(text || "").trim();
  if (!text) throw new Error("tin nhắn đang trống");
  if (!/^\d{1,30}$/.test(String(threadId || ""))) throw new Error("mã người nhận không hợp lệ");
  const z = zalo.get(accId);
  if (!z) throw new Error("Zalo chưa kết nối — bấm Làm mới trước");
  const name = db().zaloNames?.[`${group ? "g" : "u"}:${threadId}`]?.name || String(threadId);
  checkBanned(text);
  try { await z.api.sendMessage(zaloStyled(text), String(threadId), group ? 1 : 0); }
  catch (err) { addActivity({ type: "reply", status: "failed", accountId: accId, platform: "zalo", target: name, text, note: "Nhắn từ danh bạ", error: err.message }); throw err; }
  addActivity({ type: "reply", status: "ok", accountId: accId, platform: "zalo", target: name, text, note: "Nhắn từ danh bạ" });
  return { ok: true };
}

/** Rộng/cao của ảnh PNG, JPEG, WebP, GIF đọc từ phần đầu tệp (zca-js cần khi gửi ảnh). */
export function imageSize(b) {
  try {
    if (b.length > 24 && b.readUInt32BE(0) === 0x89504e47) return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
    if (b.length > 10 && b.toString("latin1", 0, 3) === "GIF") return { width: b.readUInt16LE(6), height: b.readUInt16LE(8) };
    if (b.length > 30 && b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WEBP") {
      const k = b.toString("latin1", 12, 16);
      if (k === "VP8X") return { width: 1 + b.readUIntLE(24, 3), height: 1 + b.readUIntLE(27, 3) };
      if (k === "VP8L") { const v = b.readUInt32LE(21); return { width: 1 + (v & 0x3fff), height: 1 + ((v >> 14) & 0x3fff) }; }
      if (k === "VP8 ") return { width: b.readUInt16LE(26) & 0x3fff, height: b.readUInt16LE(28) & 0x3fff };
    }
    if (b[0] === 0xff && b[1] === 0xd8) {
      let i = 2;
      while (i + 9 < b.length) {
        if (b[i] !== 0xff) { i++; continue; }
        const m = b[i + 1];
        if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) return { width: b.readUInt16BE(i + 7), height: b.readUInt16BE(i + 5) };
        if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; }
        i += 2 + b.readUInt16BE(i + 2);
      }
    }
  } catch { /* không đọc được: để zalo tự xử lý */ }
  return null;
}

const ZALO_MAX_FILES = 10;
const ZALO_MAX_BYTES = 50 * 1024 * 1024;
/** Chuyển { path } (tệp trên máy) hoặc { name, data: base64 | dataURL } thành nguồn đính kèm của zca-js. */
export async function zaloAttachment(f) {
  const fs = await import("node:fs/promises");
  const path = await import("node:path");
  let data, filename;
  if (f?.path) {
    const p = path.resolve(String(f.path).replace(/^~(?=\/)/, process.env.HOME || "~"));
    const st = await fs.stat(p).catch(() => null);
    if (!st?.isFile()) throw new Error(`không thấy tệp: ${f.path}`);
    if (st.size > ZALO_MAX_BYTES) throw new Error(`tệp quá lớn (tối đa 50MB): ${path.basename(p)}`);
    data = await fs.readFile(p);
    filename = f.name || path.basename(p);
  } else if (f?.data) {
    data = Buffer.from(String(f.data).replace(/^data:[^,]*,/, ""), "base64");
    filename = String(f.name || "tep").replace(/[\\/]/g, "_");
  } else throw new Error("mỗi tệp cần path hoặc data");
  if (!data.length) throw new Error(`tệp rỗng: ${filename}`);
  if (data.length > ZALO_MAX_BYTES) throw new Error(`tệp quá lớn (tối đa 50MB): ${filename}`);
  if (!/\.[A-Za-z0-9]{1,8}$/.test(filename)) throw new Error(`tên tệp cần có đuôi (.jpg, .pdf…): ${filename}`);
  const ext = filename.split(".").pop().toLowerCase();
  const img = ["jpg", "jpeg", "png", "webp", "gif"].includes(ext);
  const size = img ? imageSize(data) : null;
  if (img && !size) throw new Error(`không đọc được kích thước ảnh: ${filename}`);
  return { data, filename, metadata: { totalSize: data.length, ...(size || {}) } };
}
const mediaLabel = (files) => files.map((f) => (/\.(jpe?g|png|webp|gif)$/i.test(f.filename) ? "[ảnh] " : "[file] ") + f.filename).join(", ");

/** Gửi ảnh / tệp (kèm chữ nếu có) vào một cuộc trò chuyện Zalo. */
export async function sendZaloMedia(accId, threadId, threadType, files, text = "", { target = "", note = "Gửi tệp" } = {}) {
  if (!Array.isArray(files) || !files.length) throw new Error("chưa chọn ảnh hoặc tệp nào");
  if (files.length > ZALO_MAX_FILES) throw new Error(`gửi tối đa ${ZALO_MAX_FILES} tệp mỗi lần`);
  if (!/^\d{1,30}$/.test(String(threadId || ""))) throw new Error("mã người nhận không hợp lệ");
  const z = zalo.get(accId);
  if (!z) throw new Error("Zalo chưa kết nối — bấm Làm mới trước");
  const attachments = [];
  for (const f of files) attachments.push(await zaloAttachment(f));
  text = String(text || "").trim();
  checkBanned(text);
  const label = mediaLabel(attachments);
  const logText = text ? `${text}\n${label}` : label;
  try { await z.api.sendMessage({ msg: text, attachments }, String(threadId), Number(threadType) === 1 ? 1 : 0); }
  catch (err) { addActivity({ type: "reply", status: "failed", accountId: accId, platform: "zalo", target, text: logText, note, error: err.message }); throw err; }
  addActivity({ type: "reply", status: "ok", accountId: accId, platform: "zalo", target, text: logText, note });
  log("info", `Zalo: đã gửi ${attachments.length} tệp tới ${target || threadId}`);
  return { ok: true, sent: attachments.map((a) => a.filename), text: logText };
}

/** Gửi ảnh / tệp trả lời một tin trong hộp thư Zalo. */
export async function sendMediaReply(itemId, files, text = "") {
  const it = db().inbox.find((x) => x.id === itemId);
  if (!it) throw new Error("không tìm thấy tin");
  if (it.platform !== "zalo") throw new Error("gửi ảnh/tệp hiện chỉ hỗ trợ Zalo");
  const r = await sendZaloMedia(it.accountId, it.threadId, it.threadType, files, text, { target: it.author || "", note: `Gửi tệp · khách viết: ${String(it.text || "").slice(0, 150)}` });
  it.status = "replied";
  it.reply = { text: r.text, at: nowIso(), ...(currentActor() === "claude" ? { by: "claude" } : {}) };
  saveDb();
  return it;
}

/** Gửi ảnh / tệp tới một bạn / nhóm trong danh bạ. */
export async function sendZaloMediaTo(accId, threadId, group, files, text = "") {
  const name = db().zaloNames?.[`${group ? "g" : "u"}:${threadId}`]?.name || String(threadId);
  return sendZaloMedia(accId, threadId, group ? 1 : 0, files, text, { target: name, note: "Gửi tệp từ danh bạ" });
}

export function updateItem(itemId, patch) {
  const it = db().inbox.find((x) => x.id === itemId);
  if (!it) throw new Error("không tìm thấy tin");
  if (patch.status && ["new", "read", "replied", "ignored"].includes(patch.status)) it.status = patch.status;
  saveDb();
  return it;
}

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

async function pollFacebook(acc) {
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

/* -------------------------------- Zalo -------------------------------- */

function zaloText(c) {
  if (typeof c === "string") return c;
  return c?.title || c?.description || c?.href || "[tệp đính kèm]";
}

/** Ảnh / cuộc gọi / tệp: lưu loại để khung chat hiện đúng như Zalo. */
function zaloMedia(d) {
  const c = d.content, t = String(d.msgType || "");
  if (/photo|image/.test(t) && c?.href) return { msgType: t, media: { type: "photo", url: c.href, thumb: c.thumb || c.href } };
  if (/call/.test(t) || /call/i.test(String(c?.action || "")) || c?.title === "sendBubbleMessage") return { msgType: t, media: { type: "call", missed: /miss/i.test(JSON.stringify(c || "")) } };
  if (/video/.test(t) && c?.href) return { msgType: t, media: { type: "video", url: c.href, thumb: c.thumb || "" } };
  if (/file|doc/.test(t) && c?.href) return { msgType: t, media: { type: "file", url: c.href, name: c.title || "Tệp" } };
  if (/sticker/.test(t)) return { msgType: t, media: { type: "sticker" } };
  return t ? { msgType: t } : {};
}

function onZaloMessage(acc, m, catchup = false) {
  const d = m.data || {};
  // Tin lấy bù: bỏ tin quá 3 ngày (đã dọn hoặc đã cũ); tin quá 1 ngày coi như đã đọc; không cho AI tự trả lời.
  const age = d.ts ? Date.now() - Number(d.ts) : 0;
  if (catchup && age > 3 * 864e5) return;
  const extra = catchup ? { catchup: true, ...(age > 864e5 ? { status: "read" } : {}) } : {};
  // Lịch sử tải về ghi uid thật của bạn thay vì "0" → so với uid của tài khoản.
  const own = zalo.get(acc.id)?.ownId;
  if (m.isSelf || (own && String(d.uidFrom) === own)) {
    // Tin bạn tự gửi (từ điện thoại, Zalo PC hoặc từ tool) → hiện bên phải khung chat.
    addItem({
      key: `zl:${acc.id}:${d.msgId}`, platform: "zalo", accountId: acc.id, kind: "message", fromMe: true, status: "read",
      threadId: m.threadId, threadType: m.type ?? 0, author: "Bạn", text: zaloText(d.content).slice(0, 2000), ...zaloMedia(d),
      at: d.ts ? new Date(Number(d.ts)).toISOString() : nowIso(),
    });
    // Bạn đã nhắn trong cuộc này (kể cả từ điện thoại / Zalo PC) → các tin khách gửi trước đó coi như đã đọc.
    markReadBefore(acc.id, m.threadId, d.ts ? new Date(Number(d.ts)).toISOString() : nowIso());
    return;
  }
  addItem({
    ...extra, key: `zl:${acc.id}:${d.msgId}`, platform: "zalo", accountId: acc.id, kind: "message",
    threadId: m.threadId, threadType: m.type ?? 0, author: d.dName || d.uidFrom, authorId: d.uidFrom || "", ...zaloMedia(d), text: zaloText(d.content).slice(0, 2000),
    at: d.ts ? new Date(Number(d.ts)).toISOString() : nowIso(),
  });
}

async function connectZalo(acc) {
  const s = st(acc.id);
  s.lastPollAt = nowIso();
  s.nextAt = new Date(Date.now() + nextGap()).toISOString();
  const imei = acc.extra?.imei || acc.extra?.z_uuid;
  if (!imei) throw new Error("Zalo thiếu mã thiết bị (z_uuid) — mở chat.zalo.me trong Chrome có extension rồi bấm Đồng bộ lại, hoặc Đăng nhập lại trong cửa sổ riêng");
  if (!acc.cookies?.zpw_sek) throw new Error("cookie Zalo thiếu zpw_sek — đồng bộ lại từ chat.zalo.me");
  const { Zalo } = await import("zca-js");
  const cookie = Object.entries(acc.cookies).map(([name, value]) => ({ domain: ".zalo.me", path: "/", name, value: String(value), secure: true, httpOnly: false, hostOnly: false, session: true, sameSite: "no_restriction", storeId: "0", expirationDate: 0 }));
  const api = await new Zalo({ selfListen: true, logging: false }).login({ imei, cookie, userAgent: acc.userAgent || "Mozilla/5.0" });
  const entry = { api, status: "đang kết nối", ownId: "" };
  try { entry.ownId = String(api.getOwnId() || ""); } catch {}
  if (entry.ownId) {
    // Sửa tin của chính bạn từng bị lưu nhầm là tin khách.
    let fixed = 0;
    for (const it of db().inbox) if (it.accountId === acc.id && !it.fromMe && it.authorId === entry.ownId) { Object.assign(it, { fromMe: true, status: "read", author: "Bạn", suggestion: "" }); fixed++; }
    if (fixed) saveDb();
  }
  const prev = zalo.get(acc.id);
  zalo.set(acc.id, entry);
  if (prev && prev !== entry) { try { prev.api.listener.stop(); } catch {} }
  api.listener.on("connected", () => {
    entry.status = "trực tuyến"; entry.oldPages = {};
    try { api.listener.requestOldMessages(0); api.listener.requestOldMessages(1); } catch {}
    autoSyncAfterGap(acc, entry);
  });
  api.listener.on("message", (m) => onZaloMessage(acc, m));
  api.listener.on("old_messages", (list, type) => {
    const before = db().inbox.length;
    list.forEach((m) => onZaloMessage(acc, m));
    const added = db().inbox.length - before;
    const last = list.reduce((t, m) => Math.max(t, Number(m.data?.ts) || 0), 0);
    const k = type === 1 ? "group" : "user";
    const pages = (entry.oldPages ||= {});
    pages[k] = (pages[k] || 0) + 1;
    entry.old = { ...(entry.old || {}), [k]: { got: list.length, added, pages: pages[k], last: last ? new Date(last).toISOString() : null, at: nowIso() } };
    // Zalo trả tin lỡ theo từng lô. Cả lô đều là tin mới → có thể còn tin cũ hơn chưa về
    // (server tắt lâu): xin tiếp lô trước tin cũ nhất. Gặp tin đã có thì dừng. Tối đa 30 lô.
    if (list.length && added >= list.length && pages[k] < 30) {
      const oldest = list.reduce((a, m) => (Number(m.data?.ts) || Infinity) < (Number(a.data?.ts) || Infinity) ? m : a, list[0]);
      const lastId = oldest?.data?.msgId;
      if (lastId) setTimeout(() => { try { if (zalo.get(acc.id) === entry) api.listener.requestOldMessages(type, String(lastId)); } catch {} }, 800);
    } else if (pages[k] > 1 && (added || pages[k] >= 30)) log("info", `Zalo: lấy bù tin ${k === "group" ? "nhóm" : "chat riêng"} sau khi nối lại (${pages[k]} lô, ${acc.label || acc.id})`);
  });
  // Lỗi hoặc bị ngắt (vd. mở Zalo Web ở nơi khác): bỏ kết nối cũ để vòng quét nối lại và lấy bù tin đã lỡ.
  // Chỉ gỡ khỏi bảng nếu đây vẫn là kết nối hiện hành: kết nối cũ bị thay thế mà xoá nhầm kết nối mới
  // thì vòng quét nối thêm kết nối nữa, các kết nối đá nhau liên tục (báo nhầm "mở ở nơi khác").
  const current = () => zalo.get(acc.id) === entry;
  api.listener.on("error", (e) => { entry.status = "lỗi"; try { api.listener.stop(); } catch {} if (!current()) return; st(acc.id).error = String(e?.message || e).slice(0, 200); zalo.delete(acc.id); });
  api.listener.on("closed", (code) => {
    entry.status = "ngắt";
    if (!current()) return;
    zalo.delete(acc.id);
    if (Number(code) === 3000) {
      st(acc.id).error = "Phiên Zalo Web này vừa được mở ở chỗ khác (thường là tab chat.zalo.me trong Chrome đang dùng chung phiên với app) nên app bị ngắt; app sẽ tự nối lại";
      log("error", `Zalo ${acc.label || acc.id}: bị ngắt vì phiên được mở ở chỗ khác (mã 3000)`);
      saveDb();
    }
  });
  api.listener.start({ retryOnClose: false });
  s.error = "";
  saveDb();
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

/**
 * Lấy bù tin nhóm Zalo đã lỡ (khi kết nối chập chờn). Zalo cho tải tin gần nhất của từng nhóm,
 * nên hỏi lần lượt các nhóm có tin trong 14 ngày qua (tối đa 12 nhóm, mới nhất trước).
 * Chat riêng 1-1 Zalo không cho tải lại kiểu này: chỉ nhận được khi app đang trực tuyến.
 */
export async function zaloCatchUp(accId) {
  const z = zalo.get(accId);
  if (!z || z.status !== "trực tuyến") return { live: z?.status || "chưa kết nối", added: 0 };
  z.catchAt = Date.now();
  // Tin chat riêng 1-1 lỡ khi kết nối "im lặng": hỏi lại Zalo (kết quả về qua sự kiện old_messages).
  try { (z.oldPages ||= {}).user = 0; z.api.listener.requestOldMessages(0); } catch {}
  const acc = db().accounts.find((a) => a.id === accId);
  const since = Date.now() - 14 * 864e5, seen = new Map();
  for (const it of db().inbox) if (it.accountId === accId && it.platform === "zalo" && Number(it.threadType) === 1 && Date.parse(it.at || it.createdAt) > since) seen.set(String(it.threadId), Math.max(seen.get(String(it.threadId)) || 0, Date.parse(it.at || it.createdAt)));
  const groups = [...seen].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([g]) => g);
  const t0 = nowIso();
  let failed = 0;
  for (const g of groups) {
    try {
      const r = await z.api.getCloudMessage(g);
      // Nhóm đã đủ số tin giữ lại: không kéo về tin cũ hơn tin cũ nhất đang giữ (sẽ bị dọn ngay).
      const mine = db().inbox.filter((x) => x.accountId === accId && String(x.threadId) === g && !x.fromMe);
      const floor = mine.length >= MAX_PER_GROUP ? Math.min(...mine.map((x) => Date.parse(x.at || x.createdAt) || 0)) : 0;
      for (const m of r?.groupMsgs || []) if (Number(m.data?.ts) > floor) onZaloMessage(acc, m, true);
    } catch { failed++; }
    await new Promise((r) => setTimeout(r, 400));
  }
  const added = db().inbox.filter((x) => x.accountId === accId && x.createdAt >= t0).length;
  if (added) log("info", `Zalo: lấy bù ${added} tin nhóm (${acc?.label || accId})`);
  return { live: z.status, groups: groups.length, failed, added };
}

/**
 * Lấy lại tin chat riêng 1-1 đã lỡ bằng tính năng đồng bộ của Zalo: điện thoại hiện hộp hỏi,
 * người dùng bấm đồng ý thì điện thoại gửi tin N ngày qua sang. Chạy nền; xem tiến độ ở zaloSyncState.
 */
const syncs = new Map();
const SYNC_TEXT = { 1: "Điện thoại đang hoạt động", 2: "Điện thoại đang rảnh", 3: "Mở Zalo trên điện thoại và bấm đồng ý", 4: "Đã đồng ý, đang nhận tin", 5: "Đang nhận tin", 6: "Bạn đã từ chối trên điện thoại", 7: "Bạn đã huỷ trên điện thoại", 8: "Điện thoại đang bận", 9: "Điện thoại hết bộ nhớ" };
export const zaloSyncState = (accId) => syncs.get(accId) || { status: "idle" };
function syncedContent(raw) {
  const t = String(raw ?? "");
  if (!/^\s*[[{]/.test(t)) return t;
  try { return JSON.parse(t); } catch { return t; }
}
/** App vừa trực tuyến lại sau một lúc tắt / mất mạng: tự xin điện thoại gửi bù tin chat riêng
 *  của quãng đó (Zalo bắt điện thoại đồng ý, không lấy bù được cách nào khác). */
const AUTO_SYNC_GAP = 10 * 60_000;
function autoSyncAfterGap(acc, entry) {
  const s = st(acc.id), now = Date.now();
  const liveAt = Date.parse(s.liveAt || "") || 0;
  s.liveAt = nowIso();
  saveDb();
  if (!liveAt || now - liveAt < AUTO_SYNC_GAP) return;
  if (db().settings.zaloAutoSync === false) return;
  // Không hỏi dồn dập khi kết nối chập chờn: tối đa 1 lần / 30 phút.
  if (now - (Date.parse(s.autoSyncAt || "") || 0) < 30 * 60_000) return;
  s.autoSyncAt = nowIso();
  const mins = Math.round((now - liveAt) / 60_000);
  setTimeout(() => {
    if (zalo.get(acc.id) !== entry || entry.status !== "trực tuyến") return;
    try {
      // Lấy từ trước lúc tắt 10 phút cho chắc; tin đã có sẽ được bỏ qua.
      startZaloSync(acc.id, 7, { from: liveAt - 10 * 60_000, auto: true });
      log("info", `Zalo ${acc.label || acc.id}: app vừa tắt ~${mins} phút, đã tự xin điện thoại gửi bù tin chat riêng`);
    } catch (e) { log("error", `Zalo: tự đồng bộ chat riêng lỗi: ${e.message}`); }
  }, 8000);
}

export function startZaloSync(accId, days = 7, { from: fromAt, auto = false } = {}) {
  const z = zalo.get(accId);
  if (!z || z.status !== "trực tuyến") throw new Error("Zalo chưa trực tuyến. Bấm làm mới để kết nối rồi thử lại.");
  if (!z.api.syncMessages) throw new Error("bản zca-js này chưa hỗ trợ đồng bộ tin");
  const cur = syncs.get(accId);
  if (cur && ["waiting", "running"].includes(cur.status)) return cur;
  const acc = db().accounts.find((a) => a.id === accId);
  const st0 = { status: "waiting", text: "Đang gửi yêu cầu tới điện thoại…", added: 0, at: nowIso() };
  syncs.set(accId, st0);
  const from = Math.max(Number(fromAt) || 0, Date.now() - Math.min(14, Math.max(1, Number(days) || 7)) * 864e5);
  if (auto) st0.text = "App vừa mở lại: mở Zalo trên điện thoại và bấm đồng ý để lấy tin chat riêng lúc app tắt";
  (async () => {
    const r = await z.api.syncMessages({ from, deviceName: "SocialAI", onProgress: (p) => {
      if (p.type === "device_status") { st0.text = SYNC_TEXT[p.status] || `Trạng thái ${p.status}`; if (p.status >= 4 && p.status <= 5) st0.status = "running"; }
      if (p.type === "conversations") { st0.status = "running"; st0.text = `Đã nhận danh sách ${p.total} cuộc trò chuyện`; }
      if (p.type === "messages") { st0.status = "running"; st0.text = `Đang nhận tin: ${p.conversations}/${p.totalConversations} cuộc, ${p.messages} tin`; }
    } });
    const own = z.ownId, names = db().zaloNames || {};
    const t0 = nowIso();
    let convs = 0;
    for (const c of r.conversations || []) {
      if (Number(c.type) !== 0 || !c.threadId) continue; // nhóm đã có cách lấy bù riêng
      convs++;
      const who = names[`u:${c.threadId}`]?.name || db().inbox.find((x) => x.accountId === accId && String(x.threadId) === String(c.threadId) && !x.fromMe)?.author || "";
      for (const m of c.messages || []) {
        if (!m.ts || m.ts < from) continue;
        const content = syncedContent(m.content), mine = own && String(m.uidFrom) === String(own);
        const d = { content, msgType: typeof content === "object" && content?.thumb ? "chat.photo" : "", ts: m.ts };
        const key = `zl:${accId}:${m.msgId && m.msgId !== "0" ? m.msgId : "cli" + m.cliMsgId}`;
        // Tin đã có (nhận lúc đang trực tuyến) thì bỏ qua: cùng mã tin, hoặc cùng giờ + cùng nội dung.
        const text = zaloText(content).slice(0, 2000);
        if (db().inbox.some((x) => x.key === key || (x.accountId === accId && String(x.threadId) === String(c.threadId) && Math.abs(Date.parse(x.at) - m.ts) < 2000 && x.text === text))) continue;
        const old = Date.now() - m.ts > 864e5;
        addItem({ key, platform: "zalo", accountId: accId, kind: "message", threadId: String(c.threadId), threadType: 0, catchup: true,
          ...(mine ? { fromMe: true, status: "read", author: "Bạn" } : { author: who || String(m.uidFrom || ""), authorId: String(m.uidFrom || ""), ...(old || c.respondedByMe ? { status: "read" } : {}) }),
          text, ...zaloMedia(d), at: new Date(m.ts).toISOString() });
      }
    }
    st0.added = db().inbox.filter((x) => x.accountId === accId && x.createdAt >= t0).length;
    st0.status = "done";
    st0.text = `Xong: ${convs} cuộc chat riêng, thêm ${st0.added} tin còn thiếu${r.errors?.length ? ` (${r.errors.length} phần điện thoại không gửi được)` : ""}`;
    log("info", `Zalo: đồng bộ chat riêng ${acc?.label || accId}: thêm ${st0.added} tin`);
  })().catch((e) => { st0.status = "error"; st0.text = /reject|từ chối/i.test(e.message) ? "Bạn đã từ chối trên điện thoại" : /timeout|time out/i.test(e.message) ? "Hết 2 phút mà chưa bấm đồng ý trên điện thoại" : `Lỗi: ${e.message}`; log("error", `Zalo: đồng bộ chat riêng lỗi: ${e.message}`); })
    .finally(() => { st0.doneAt = nowIso(); });
  return st0;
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

/* ------------------------------ AI + reply ------------------------------ */

/**
 * Phong cách + xưng hô của chính chủ tài khoản, học từ tin họ đã tự nhắn:
 *  - Xưng hô: lấy từ tin của họ TRONG cuộc trò chuyện này (a/em, anh/chị, mình/bạn…).
 *  - Giọng văn: thêm mẫu từ các cuộc trò chuyện khác (độ dài, viết tắt, emoji, dấu câu).
 */
function styleGuide(it) {
  const mineText = (x) => (x.fromMe && !x.media && x.text && !/^https?:\/\//.test(x.text) && x.text !== "sendBubbleMessage" ? x.text : "");
  const all = db().inbox.filter((x) => x.accountId === it.accountId);
  const here = all.filter((x) => String(x.threadId) === String(it.threadId));
  const hereMine = [...here.map(mineText), ...here.filter((x) => x.reply).map((x) => x.reply.text)].filter(Boolean).slice(-12);
  const otherMine = all.filter((x) => String(x.threadId) !== String(it.threadId)).map(mineText).filter(Boolean).slice(0, 25);
  let g = `
CÁCH VIẾT: bắt chước đúng phong cách của chủ tài khoản qua các tin mẫu bên dưới — độ dài câu, kiểu viết tắt (vd "a", "e", "k", "dc"), có/không viết hoa đầu câu, có/không dấu chấm, emoji, mức thân mật. Nhắn ngắn như chat thật, thường 1 câu, không văn mẫu, không chào hỏi dài dòng, không ký tên.`;
  g += `
XƯNG HÔ: giữ ĐÚNG cách xưng hô chủ tài khoản đang dùng với người này${hereMine.length ? " (xem các tin của họ trong cuộc trò chuyện này)" : ""}. Nếu chưa có, suy ra từ cách người kia gọi chủ tài khoản (vd khách gọi "anh" thì chủ xưng "anh"/"a" và gọi khách là "em"/"e"; khách gọi "em" thì chủ xưng "em" và gọi "anh/chị"). ${isZaloGroup(it) ? "Đây là nhóm: gọi đúng tên/vai người đang hỏi." : ""}`;
  if (hereMine.length) g += `\nTin chủ tài khoản đã nhắn CHO NGƯỜI NÀY (theo đúng xưng hô này):\n${hereMine.map((t) => "- " + t.slice(0, 200)).join("\n")}`;
  if (otherMine.length) g += `\nTin mẫu khác của chủ tài khoản (để học giọng văn, KHÔNG lấy xưng hô từ đây):\n${otherMine.map((t) => "- " + t.slice(0, 160)).join("\n")}`;
  return g;
}

/** 12 tin gần nhất của cuộc trò chuyện → hội thoại cho AI (tin của bạn = assistant). */
function threadContext(it) {
  if (!it.threadId) return [{ role: "user", content: `${it.author || "Khách"}: ${it.text}` }];
  const list = db().inbox.filter((x) => x.accountId === it.accountId && String(x.threadId) === String(it.threadId) && Date.parse(x.at) <= Date.parse(it.at) + 1000);
  const msgs = [];
  for (const x of list) {
    const txt = x.media ? `[${{ photo: "ảnh", call: "cuộc gọi", video: "video", file: "tệp", sticker: "sticker" }[x.media.type] || "tệp"}]` : x.text;
    msgs.push({ at: x.at, role: x.fromMe ? "assistant" : "user", content: x.fromMe ? txt : `${x.author || "Khách"}: ${txt}` });
    if (x.reply) msgs.push({ at: x.reply.at, role: "assistant", content: x.reply.text });
  }
  msgs.sort((a, b) => (a.at < b.at ? -1 : 1));
  const out = msgs.slice(-12).map(({ role, content }) => ({ role, content }));
  if (!out.length || out[out.length - 1].role !== "user") out.push({ role: "user", content: `${it.author || "Khách"}: ${it.text}` });
  return out;
}

/* -------- Tự trả lời theo từng cuộc trò chuyện (chế độ "auto") --------
 * Chờ 20 giây sau tin cuối của khách (khách hay nhắn nhiều tin liền), rồi AI
 * trả lời một lần cho cả cụm. Bỏ qua nếu bạn đã tự trả lời trong lúc chờ.
 * Mỗi cuộc trò chuyện tối đa 1 lần / phút; vẫn tính vào hạn mức nhắn tin/ngày. */
const autoTimers = new Map();
const autoLast = new Map();
function scheduleAuto(accountId, threadId, delay = 20_000) {
  const k = threadKey(accountId, threadId);
  clearTimeout(autoTimers.get(k));
  autoTimers.set(k, setTimeout(() => { autoTimers.delete(k); asActor("ai", () => autoReply(accountId, threadId)).catch((e) => log("error", `AI tự trả lời: ${e.message}`)); }, delay));
}
async function autoReply(accountId, threadId) {
  const k = threadKey(accountId, threadId);
  const list = db().inbox.filter((x) => x.accountId === accountId && String(x.threadId) === String(threadId)).sort((a, b) => (a.at < b.at ? -1 : 1));
  const last = list[list.length - 1];
  if (!last || threadAiMode(last) !== "auto") return;
  if (last.fromMe || last.reply || last.status !== "new" || !isText(last)) return; // bạn đã trả lời / không có gì để trả lời
  if (Date.now() - Date.parse(last.at) > 30 * 60_000) return; // tin cũ (đồng bộ lại sau khi mất kết nối) → không trả lời muộn
  if (Date.now() - (autoLast.get(k) || 0) < 60_000) { scheduleAuto(accountId, threadId, 60_000); return; }
  autoLast.set(k, Date.now());
  const it = await suggestReply(last.id);
  if (!it.suggestion) return;
  // Trong lúc AI soạn, bạn có thể đã nhắn → không gửi chồng.
  const newer = db().inbox.some((x) => x.accountId === accountId && String(x.threadId) === String(threadId) && x.fromMe && x.at > last.at);
  if (newer) return;
  await sendReply(last.id, it.suggestion);
  markThreadRead(accountId, threadId);
}

export async function suggestReply(itemId) {
  const it = db().inbox.find((x) => x.id === itemId);
  if (!it) throw new Error("không tìm thấy tin");
  checkQuota(null, 0, 1);
  const brief = (await import("./javis.js")).context();
  const M = await import("./models.js");
  const chatModel = await M.resolveChat(agentSettings().model);
  const { text, credits } = await revid.chat([
    { role: "system", content: `Bạn trả lời ${it.via === "graph" ? `${it.kind === "comment" ? "bình luận" : "tin nhắn Messenger"} gửi tới Fanpage, với tư cách Page (xưng "shop"/"mình" theo giọng Page, lịch sự, thân thiện)${it.postText ? `. Bài viết khách bình luận: "${it.postText}"` : ""}. Bỏ qua phần "bắt chước chủ tài khoản" nếu không có mẫu. Bạn` : ""}${it.kind === "comment" ? "bình luận Facebook" : it.platform === "zalo" ? "tin nhắn Zalo" : "tin nhắn Messenger"} thay cho chủ tài khoản, như thể chính họ đang gõ. Tiếng Việt, không bịa thông tin giá/cam kết. Chỉ trả về nội dung câu trả lời.${fbgraph.replyRules(it)}${styleGuide(it)}${brief ? "\nThông tin doanh nghiệp: " + brief : ""}` },
    ...threadContext(it),
  ], chatModel);
  useQuota(null, 0, credits);
  it.suggestion = String(text).trim().replace(/^"|"$/g, "");
  saveDb();
  return it;
}

/** Gửi 1 tin tới khách của item (dùng chung cho trả lời + remarketing). */
export async function sendToItem(it, text) {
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
      await z.api.sendMessage(zaloStyled(text), it.threadId, it.threadType);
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

export async function sendReply(itemId, text) {
  const it = db().inbox.find((x) => x.id === itemId);
  if (!it) throw new Error("không tìm thấy tin");
  text = String(text || "").trim();
  if (!text) throw new Error("nội dung trả lời đang trống");
  const acc = it.via === "graph" ? { id: it.accountId, label: fbgraph.inboxAccounts().find((a) => a.id === it.accountId)?.label || it.accountId } : db().accounts.find((a) => a.id === it.accountId);
  if (!acc) throw new Error("tài khoản đã bị xoá");
  await sendToItem(it, text);
  it.status = "replied";
  it.reply = { text, at: nowIso(), ...(currentActor() === "claude" ? { by: "claude" } : {}) };
  saveDb();
  log("info", `Hộp thư: đã trả lời ${it.author || ""} (${acc.label || acc.id})`);
  return it;
}
