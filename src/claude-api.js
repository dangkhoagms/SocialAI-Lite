/**
 * API Zalo cho Claude (skill zalo-xu-ly). Chỉ mở phần Zalo, phải có khoá X-API-KEY.
 * Khoá nằm ở data/claude-api.json (chỉ chủ máy đọc được). Mọi việc Claude làm ghi nhãn "Claude".
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { DATA_DIR, getDb, saveDb } from "./store.js";
import * as inbox from "./inbox.js";

const FILE = path.join(DATA_DIR, "claude-api.json");
export function apiKey() {
  try { const k = JSON.parse(fs.readFileSync(FILE, "utf8")).key; if (k) return k; } catch { /* tạo mới */ }
  const key = "sai_" + crypto.randomBytes(24).toString("hex");
  fs.writeFileSync(FILE, JSON.stringify({ key, createdAt: new Date().toISOString() }, null, 2), { mode: 0o600 });
  return key;
}
export function checkKey(req) {
  const got = Buffer.from(String(req.headers["x-api-key"] || "")), want = Buffer.from(apiKey());
  if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) throw Object.assign(new Error("thiếu hoặc sai X-API-KEY"), { status: 401 });
}

const zaloAccounts = () => (getDb().accounts || []).filter((a) => a.platform === "zalo");
const nameOf = (it) => getDb().zaloNames?.[`${Number(it.threadType) === 1 ? "g" : "u"}:${it.threadId}`]?.name || "";
const msg = (x) => ({ itemId: x.id, at: x.at || x.createdAt, author: x.fromMe ? "Tôi" : x.author || "", fromMe: !!x.fromMe, text: x.media && /^https?:\/\/\S+$/.test(String(x.text || "").trim()) ? "" : /^sendBubbleMessage$/.test(String(x.text || "").trim()) ? "[tin dạng thẻ, mở Zalo để xem]" : String(x.text || "").slice(0, 1500), media: x.media?.type || "", mediaUrl: x.media?.thumb || x.media?.url || "", status: x.status, reply: x.reply || null });

/** Lấy bù tin mới từ Zalo rồi trả về các cuộc còn tin chưa xử lý. */
export async function fresh(opts = {}) {
  const sync = {};
  for (const a of zaloAccounts()) {
    // Lần đầu sau khi nối lại có thể lâu: chờ tối đa 12 giây rồi trả kết quả, phần còn lại chạy tiếp ở nền.
    const job = inbox.zaloCatchUp(a.id).catch((e) => ({ error: e.message }));
    sync[a.id] = await Promise.race([job, new Promise((r) => setTimeout(() => r({ pending: true, added: 0 }), 12_000).unref())]);
  }
  return { ...overview(opts), sync };
}

/** Các cuộc trò chuyện còn tin chưa xử lý (status new), mới nhất trước. */
export function overview({ hours = 72, limit = 30 } = {}) {
  const since = Date.now() - Number(hours || 72) * 3600_000;
  const accs = zaloAccounts();
  const by = new Map();
  for (const it of getDb().inbox || []) {
    if (it.platform !== "zalo" || it.fromMe || it.status !== "new" || Date.parse(it.at || it.createdAt) < since) continue;
    const k = `${it.accountId}|${it.threadId}`;
    if (!by.has(k)) by.set(k, { accountId: it.accountId, threadId: String(it.threadId), group: Number(it.threadType) === 1, name: nameOf(it), unread: 0, messages: [] });
    const t = by.get(k);
    t.unread++;
    t.messages.push(msg(it));
  }
  const threads = [...by.values()].map((t) => { t.messages.sort((a, b) => String(a.at).localeCompare(String(b.at))); t.last = t.messages.at(-1).at; t.messages = t.messages.slice(-8); return t; })
    .sort((a, b) => String(b.last).localeCompare(String(a.last))).slice(0, Math.min(100, Number(limit) || 30));
  const live = Object.fromEntries(inbox.listInbox({ platform: "zalo", limit: 1 }).accounts.map((a) => [a.id, a]));
  return { accounts: accs.map((a) => ({ id: a.id, label: a.label || a.id, live: live[a.id]?.live || "", error: live[a.id]?.error || "" })), threads, totalThreads: by.size };
}

/** Toàn bộ tin đã lưu của một cuộc trò chuyện (cả tin của mình), cũ → mới. */
export function thread({ accountId, threadId, limit = 40 }) {
  if (!accountId || !threadId) throw new Error("cần accountId và threadId");
  const list = (getDb().inbox || []).filter((x) => x.platform === "zalo" && x.accountId === accountId && String(x.threadId) === String(threadId))
    .sort((a, b) => String(a.at || a.createdAt).localeCompare(String(b.at || b.createdAt)));
  if (!list.length) throw new Error("không có tin nào của cuộc trò chuyện này");
  return { accountId, threadId: String(threadId), group: Number(list[0].threadType) === 1, name: nameOf(list[0]), messages: list.slice(-Math.min(200, Number(limit) || 40)).map(msg) };
}

const zaloItem = (itemId) => {
  const it = (getDb().inbox || []).find((x) => x.id === itemId);
  if (!it || it.platform !== "zalo") throw Object.assign(new Error("không tìm thấy tin Zalo này"), { status: 404 });
  return it;
};
export async function reply(itemId, text) { zaloItem(itemId); return msg(await inbox.sendReply(itemId, text)); }
/** Gửi ảnh / tệp vào cuộc trò chuyện của tin itemId. body: { paths: ["/…/a.jpg"], text? } hoặc files: [{ path } | { name, data }]. */
export async function sendFile(itemId, body = {}) {
  zaloItem(itemId);
  const files = [...(body.paths || []).map((p) => ({ path: p })), ...(body.files || [])];
  return msg(await inbox.sendMediaReply(itemId, files, body.text || ""));
}
export function setStatus(itemId, status) {
  const it = zaloItem(itemId);
  if (!["new", "read", "replied", "ignored"].includes(status)) throw new Error("status chỉ nhận new, read, replied, ignored");
  it.status = status;
  saveDb();
  return msg(it);
}
export const markRead = (accountId, threadId) => inbox.markThreadRead(String(accountId || ""), String(threadId || ""));
export const history = (accountId, threadId) => inbox.zaloGroupHistory(String(accountId || ""), String(threadId || ""));
