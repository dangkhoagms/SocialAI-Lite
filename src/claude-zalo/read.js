/** Phần ĐỌC của API Zalo cho Claude: tài khoản, hộp thư, một cuộc trò chuyện, tìm người, tìm tin, xem ảnh. */
import { getDb, saveDb } from "../store.js";
import { nowIso } from "../util.js";
import { fresh } from "../claude-api.js";
import * as inbox from "../inbox.js";
import * as zcrm from "../zcrm/index.js";
import { account, zaloAccounts, target, itemsOf, nameOf, zaloItem, clip, when, fold, fail } from "./core.js";

/* ------------------------------- Dạng gọn ------------------------------- */
const LINK = /^https?:\/\/\S+$/;
function plain(x) {
  const t = String(x.text || "").trim();
  if (x.media && (LINK.test(t) || t === "sendBubbleMessage")) return "";
  return t === "sendBubbleMessage" ? "[tin dạng thẻ, mở Zalo để xem]" : t;
}
export const message = (x, n = 1500) => ({
  itemId: x.id, at: x.at || x.createdAt, who: x.fromMe ? "Tôi" : x.author || "?", text: clip(plain(x), n), status: x.fromMe ? "" : x.status,
  ...(x.media ? { media: x.media.type, ...(x.media.name ? { file: x.media.name } : {}), ...(["file", "video"].includes(x.media.type) ? { url: x.media.url } : {}) } : {}),
  ...(x.quote ? { quote: clip(x.quote.text || x.quote.msg || "[tin được trích]", 120) } : {}),
  ...(x.reacts && Object.keys(x.reacts).length ? { reacts: x.reacts } : {}),
});
const isNew = (x) => !x.fromMe && x.status === "new";

/* ------------------------------- Tài khoản ------------------------------- */
export function accounts() {
  const live = new Map(inbox.listInbox({ platform: "zalo", limit: 1 }).accounts.map((a) => [a.id, a]));
  return zcrm.syncOverview().map((a) => ({
    id: a.id, label: a.label, live: live.get(a.id)?.live || "chưa kết nối", error: live.get(a.id)?.error || a.error || "", phone: a.phone,
    friends: a.friends, groups: a.groups, lastSync: a.lastAt, phoneSync: inbox.zaloSyncState(a.id),
  }));
}

/* ------------------------------- Hộp thư ------------------------------- */
const DEFAULT_SKIP = ["Zalo OA Notification", "zStyle – Phong cách Zalo", "Zing MP3"];
function memo() { const d = getDb(); d.claudeZalo ||= { at: null, skip: [...DEFAULT_SKIP] }; return d.claudeZalo; }
/** Nhóm mà các tin chưa đọc chỉ có ảnh, link hoặc tin rao dài. */
const isNoise = (t) => t.group && t.items.every((x) => !plain(x) || /https?:\/\//i.test(x.text) || plain(x).length > 300);

/** Cuộc còn tin chưa xử lý, chia: mới từ lần đọc trước / còn treo / nhóm chỉ rao / bỏ qua. */
export async function overview({ hours = 72, msgs = 3, full = false, peek = false, sync = true } = {}) {
  const m = memo(), startedAt = nowIso();
  const got = sync ? (await fresh({ limit: 1 })).sync : {};
  const since = Date.now() - (Number(hours) || 72) * 3600_000, mark = full ? 0 : Date.parse(m.at || 0) || 0;
  const by = new Map();
  for (const x of getDb().inbox || []) {
    if (x.platform !== "zalo" || !isNew(x) || when(x) < since) continue;
    const key = `${x.accountId}|${x.threadId}`;
    if (!by.has(key)) { const group = Number(x.threadType) === 1; by.set(key, { key, group, name: nameOf(x.threadId, group) || x.author || String(x.threadId), items: [] }); }
    by.get(key).items.push(x);
  }
  const out = { fresh: [], pending: [], noise: [], skipped: [] };
  const threads = [...by.values()];
  for (const t of threads) t.items.sort((a, b) => when(a) - when(b));
  threads.sort((a, b) => when(b.items.at(-1)) - when(a.items.at(-1)));
  const n = Math.min(20, Math.max(1, Number(msgs) || 3));
  const brief = (t) => ({ name: t.name, key: t.key, group: t.group, unread: t.items.length });
  for (const t of threads) {
    if (m.skip.includes(t.name)) out.skipped.push(brief(t));
    else if (isNoise(t)) out.noise.push(brief(t));
    // Theo giờ app NHẬN tin: tin lấy bù có giờ gửi cũ vẫn được coi là mới.
    else if (t.items.some((x) => (Date.parse(x.createdAt) || when(x)) > mark)) out.fresh.push({ ...brief(t), messages: t.items.slice(-n).map((x) => message(x, 300)) });
    else out.pending.push({ ...brief(t), last: message(t.items.at(-1), 100) });
  }
  const previous = m.at;
  if (!peek) { m.at = startedAt; saveDb(); }
  return { accounts: accounts().map(({ id, label, live, error }) => ({ id, label, live, error, ...(got[id]?.pending ? { note: "đang lấy bù tin, có thể còn thiếu" } : got[id]?.error ? { note: got[id].error } : {}) })), previous, ...out };
}
export function skipList({ add = [], remove = [] } = {}) {
  const m = memo();
  m.skip = [...new Set([...m.skip, ...add.map(String)])].filter((x) => !remove.includes(x));
  saveDb();
  return { skip: m.skip };
}

/* ------------------------------- Tìm người ------------------------------- */
/** Mọi người / nhóm đã biết: danh bạ Zalo, sổ liên hệ app, và ai từng nhắn. */
function people(accId = "") {
  const d = getDb(), out = new Map();
  const put = (accountId, id, v) => {
    if (!id || (accId && accountId !== accId)) return;
    const key = `${accountId}|${id}`, old = out.get(key);
    out.set(key, old ? { ...old, phone: old.phone || v.phone || "", last: old.last || v.last } : { key, phone: "", ...v });
  };
  for (const a of zaloAccounts()) {
    const c = d.zaloContacts?.[a.id] || {};
    for (const f of c.friends || []) put(a.id, f.id, { name: f.name, phone: f.phone, group: false, alt: f.zaloName });
    for (const g of c.groups || []) put(a.id, g.id, { name: g.name, group: true, members: g.members });
  }
  for (const c of d.zcrm?.contacts || []) if (c.zaloId && c.accountId) put(c.accountId, c.zaloId, { name: c.name, phone: c.phone, group: false, note: c.note });
  const last = new Map();
  for (const x of d.inbox || []) if (x.platform === "zalo") { const k = `${x.accountId}|${x.threadId}`, o = last.get(k); if (!o || when(x) > when(o.x)) last.set(k, { x, author: (!x.fromMe && x.author) || o?.author }); else if (!o.author && !x.fromMe) o.author = x.author; }
  for (const { x, author } of last.values()) { const group = Number(x.threadType) === 1; put(x.accountId, String(x.threadId), { name: nameOf(x.threadId, group) || author || String(x.threadId), group, last: x.at || x.createdAt }); }
  return [...out.values()];
}
const words = (s) => s.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
/** Khớp đúng dấu theo từ → bỏ dấu theo từ → một phần chuỗi ("lan" ra "Lan Nguyễn", không ra "Lân"). */
export function matchPeople(q, list) {
  const s = String(q || "").trim();
  if (!s) return list;
  const digits = s.replace(/\D/g, "");
  if (digits.length >= 6 && /^[\d\s.+()-]+$/.test(s)) { const tail = digits.slice(-9); return list.filter((p) => p.phone?.replace(/\D/g, "").endsWith(tail) || p.key.endsWith(`|${digits}`)); }
  const names = (p) => [p.name, p.alt].filter(Boolean);
  for (const norm of [(x) => x.toLowerCase().normalize("NFC"), fold]) {
    const exact = list.filter((p) => names(p).some((n) => norm(n).trim() === norm(s)));
    if (exact.length) return exact;
    const need = words(norm(s));
    const hit = need.length ? list.filter((p) => names(p).some((n) => { const w = words(norm(n)); return need.every((x) => w.includes(x)); })) : [];
    if (hit.length) return hit;
  }
  return list.filter((p) => names(p).some((n) => fold(n).includes(fold(s))));
}
export function find({ q = "", account: ref = "", kind = "all", limit = 20 } = {}) {
  const list = matchPeople(q, people(ref ? account(ref).id : "")).filter((p) => kind === "all" || (kind === "group") === p.group)
    .sort((a, b) => String(b.last || "").localeCompare(String(a.last || "")) || a.name.localeCompare(b.name, "vi"));
  return { total: list.length, items: list.slice(0, Math.min(200, Number(limit) || 20)) };
}

/* --------------------------- Một cuộc trò chuyện --------------------------- */
export function thread({ key = "", name = "", account: ref = "", limit = 20 } = {}) {
  if (!key) {
    if (!name) fail("cần key hoặc name");
    const r = find({ q: name, account: ref, limit: 15 });
    if (!r.total) fail(`không thấy ai tên "${name}" — thử tên khác, hoặc đồng bộ danh bạ (zalo_sync)`);
    if (r.total > 1) return { choose: r.items, total: r.total };
    key = r.items[0].key;
  }
  const t = target(key), c = zcrm.chatState(), extra = zcrm.threadExtra(key);
  return {
    key, name: t.name, group: t.group, total: t.items.length, unread: t.items.filter(isNew).length,
    tags: extra.tags.map((id) => c.tags.find((x) => x.id === id)?.name).filter(Boolean),
    pinned: !!c.pins[key], muted: !!c.mutes[key], ai: (getDb().settings.threadAi || {})[key] || "mặc định",
    notes: extra.notes, orders: extra.orders.map((o) => ({ ...o, status: `${o.status} (${zcrm.ORDER_STATUS[o.status] || ""})` })),
    scheduled: zcrm.listScheduled(key).filter((s) => s.status === "cho").map(({ id, at, text }) => ({ id, at, text })),
    messages: t.items.slice(-Math.min(200, Number(limit) || 20)).map((x) => message(x)),
  };
}
/** Tìm chữ trong các tin đã lưu. */
export function search({ q = "", key = "", account: ref = "", days = 0, limit = 30 } = {}) {
  const need = fold(q).trim();
  if (need.length < 2) fail("từ cần tìm quá ngắn");
  const accId = ref ? account(ref).id : "", since = Number(days) ? Date.now() - Number(days) * 864e5 : 0;
  const list = (getDb().inbox || []).filter((x) => x.platform === "zalo" && (!key || key === `${x.accountId}|${x.threadId}`) && (!accId || x.accountId === accId) && when(x) >= since && fold(plain(x)).includes(need)).sort((a, b) => when(b) - when(a));
  return { total: list.length, items: list.slice(0, Math.min(100, Number(limit) || 30)).map((x) => ({ thread: nameOf(x.threadId, Number(x.threadType) === 1) || x.author || "", key: `${x.accountId}|${x.threadId}`, ...message(x, 300) })) };
}
/** Tải thêm tin cũ từ Zalo. Chat riêng thường không cho: khi đó dùng đồng bộ qua điện thoại. */
export async function history({ key, pages = 1 } = {}) {
  const t = target(key);
  let added = 0, r = {}, cursor = {};
  for (let i = 0; i < Math.min(5, Math.max(1, Number(pages) || 1)); i++) {
    r = await zcrm.moreHistory(key, cursor);
    added += r.added || 0;
    if (!r.hasMore) break;
    cursor = r.cursor;
  }
  return { name: t.name, added, stored: itemsOf(t.accountId, t.threadId).length, hasMore: !!r.hasMore, note: r.note || "" };
}

/* --------------------------------- Ảnh --------------------------------- */
const MAX_IMG = 3.5 * 1048576; // Claude nhận ảnh tối đa 5MB sau khi mã hoá base64
export async function image({ itemId } = {}) {
  const m = zaloItem(itemId).media;
  if (!["photo", "video"].includes(m?.type)) fail("tin này không có ảnh");
  const urls = [...new Set([m.type === "photo" ? m.url : "", m.thumb])].filter(Boolean);
  let err;
  for (const u of urls) {
    try {
      const r = await zcrm.imageProxy(u), mime = r.headers["content-type"].split(";")[0];
      if (r.body.length <= MAX_IMG && /^image\/(jpeg|png|gif|webp)$/.test(mime)) return { mime, data: r.body.toString("base64") };
      err = new Error("ảnh quá lớn hoặc định dạng lạ");
    } catch (e) { err = e; }
  }
  throw err || new Error("tin này không có ảnh xem trước");
}
