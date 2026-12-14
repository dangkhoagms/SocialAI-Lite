/**
 * Thao tác trên từng tin trong khung chat Zalo: thả cảm xúc, ảnh sticker, lấy ảnh để copy,
 * tải thêm tin cũ (để xem thêm ảnh). Trả lời trích dẫn đi qua inbox.sendReply (quoteId).
 */
import { getDb } from "../store.js";
import * as inbox from "../inbox.js";
import { QUICK_REACTIONS, REACTION_EMOJI } from "../zalo-msg.js";
import { api, splitKey } from "./core.js";

const itemOf = (itemId) => {
  const it = getDb().inbox.find((x) => x.id === String(itemId || ""));
  if (!it || it.platform !== "zalo") throw new Error("không tìm thấy tin Zalo");
  return it;
};

/* ------------------------------- Cảm xúc ------------------------------- */
/** Thả (icon) hoặc gỡ (icon rỗng) cảm xúc vào một tin. */
export async function react(itemId, icon = "") {
  const it = itemOf(itemId);
  icon = String(icon || "");
  if (icon && !REACTION_EMOJI[icon]) throw new Error("cảm xúc không hợp lệ");
  const msgId = it.zq?.msgId || String(it.key || "").split(":").pop();
  if (!/^\d+$/.test(msgId)) throw new Error("tin này không thả cảm xúc được");
  const dest = { data: { msgId, cliMsgId: it.zq?.cliMsgId || msgId }, threadId: String(it.threadId), type: Number(it.threadType) === 1 ? 1 : 0 };
  await api(it.accountId).addReaction(icon, dest);
  return { reacts: inbox.setOwnReaction(it.id, icon) || {} };
}
export const reactionList = () => QUICK_REACTIONS.map((icon) => ({ icon, emoji: REACTION_EMOJI[icon] }));

/* ------------------------------- Sticker ------------------------------- */
// Mã sticker → địa chỉ ảnh (hỏi Zalo một lần, nhớ trong bộ nhớ).
const stickerUrls = new Map();
export async function stickerImage(accId, stickerId) {
  const sid = Number(stickerId);
  if (!sid) throw new Error("mã sticker không hợp lệ");
  let url = stickerUrls.get(sid);
  if (!url) {
    const det = (await api(accId).getStickersDetail(sid).catch(() => [])) || [];
    url = det[0]?.stickerWebpUrl || det[0]?.stickerUrl || "";
    if (!url) throw new Error("không lấy được ảnh sticker");
    stickerUrls.set(sid, url);
  }
  return { status: 302, headers: { location: url, "cache-control": "private, max-age=86400" }, body: "" };
}

/* --------------------------- Ảnh để copy --------------------------- */
// Trình duyệt không copy được ảnh từ máy chủ Zalo (khác nguồn) → app tải hộ. Chỉ nhận ảnh của Zalo.
const ZALO_HOSTS = [".zdn.vn", ".zadn.vn", ".zalo.me", ".zaloapp.com"];
export async function imageProxy(url) {
  let u;
  try { u = new URL(String(url || "")); } catch { throw new Error("địa chỉ ảnh không hợp lệ"); }
  const host = u.hostname.toLowerCase();
  if (u.protocol !== "https:" || !ZALO_HOSTS.some((h) => host.endsWith(h))) throw new Error("chỉ lấy được ảnh từ Zalo");
  const r = await fetch(u, { signal: AbortSignal.timeout(20_000), redirect: "error" });
  const type = r.headers.get("content-type") || "";
  if (!r.ok || !/^image\//.test(type)) throw new Error("không tải được ảnh");
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length > 20 * 1048576) throw new Error("ảnh quá lớn");
  return { status: 200, headers: { "content-type": type, "cache-control": "private, max-age=3600" }, body: buf };
}

/* ----------------------- Tải thêm tin cũ (xem thêm ảnh) ----------------------- */
/**
 * Lấy thêm một trang tin cũ của cuộc trò chuyện từ Zalo. cursor = { lastMsgId, isOld } của lần trước.
 * Nhóm: Zalo cho tải lại lịch sử. Chat riêng 1-1: Zalo thường không cho — khi đó báo để dùng
 * "Lấy lại tin chat riêng" (điện thoại gửi sang, tối đa 14 ngày).
 */
export async function moreHistory(key, cursor = {}) {
  const { accountId, threadId } = splitKey(key);
  const a = api(accountId);
  if (!a.getCloudMessage) throw new Error("bản zca-js này chưa hỗ trợ tải tin cũ");
  let r;
  try { r = await a.getCloudMessage(String(threadId), cursor.lastMsgId ? String(cursor.lastMsgId) : undefined, { isOld: Number(cursor.isOld) || 0 }); }
  catch (e) { return { added: 0, hasMore: false, unsupported: true, note: `Zalo không cho tải thêm tin cũ của cuộc này (${e.message})` }; }
  const msgs = r?.groupMsgs || [];
  const added = inbox.ingestZaloHistory(accountId, msgs);
  return { added, got: msgs.length, hasMore: !!r?.hasMore && !!r?.lastMsgId, cursor: { lastMsgId: r?.lastMsgId || "", isOld: Number(r?.isOld) || 0 } };
}
