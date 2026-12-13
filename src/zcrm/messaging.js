/** Gửi kiểu đặc biệt: sticker, danh thiếp, mã QR, hẹn giờ gửi. */
import { saveDb } from "../store.js";
import { id, nowIso } from "../util.js";
import { addActivity } from "../activity.js";
import * as inbox from "../inbox.js";
import { z, clean, needKey, splitKey, api, needUid, tType } from "./core.js";
import { sendMessengerText } from "./messenger.js";

/* ============================ Sticker / danh thiếp / QR ============================ */

export async function searchStickers(accId, keyword) {
  const a = api(accId);
  const q = clean(keyword, 40) || "hi";
  const basic = (await a.searchSticker(q, 24).catch(() => [])) || [];
  const ids = basic.map((s) => s.sticker_id).filter(Boolean).slice(0, 24);
  if (!ids.length) return [];
  const det = (await a.getStickersDetail(ids).catch(() => [])) || [];
  return det.map((s) => ({ id: s.id, cateId: s.cateId, type: s.type, url: s.stickerWebpUrl || s.stickerUrl || "", text: s.text || "" })).filter((s) => s.url);
}
export async function sendSticker(key, group, sticker = {}) {
  const { accountId, threadId } = splitKey(key);
  const st = { id: Number(sticker.id), cateId: Number(sticker.cateId), type: Number(sticker.type) || 7 };
  if (!st.id || !st.cateId) throw new Error("sticker không hợp lệ");
  await api(accountId).sendSticker(st, threadId, tType(group));
  addActivity({ type: "reply", status: "ok", accountId, platform: "zalo", target: threadId, text: "[Sticker]", note: "Gửi sticker" });
  return { ok: true };
}
/** Gửi danh thiếp (của một bạn trong danh bạ hoặc của chính tài khoản). */
export async function sendCard(key, group, userId, phone = "") {
  const { accountId, threadId } = splitKey(key);
  const uid = userId === "me" ? inbox.zaloOwnId(accountId) : needUid(userId);
  if (!uid) throw new Error("chưa biết mã Zalo của tài khoản — bấm làm mới");
  await api(accountId).sendCard({ userId: uid, ...(phone ? { phoneNumber: String(phone).replace(/[^\d]/g, "") } : {}) }, threadId, tType(group));
  addActivity({ type: "reply", status: "ok", accountId, platform: "zalo", target: threadId, text: "[Danh thiếp]", note: "Gửi danh thiếp" });
  return { ok: true };
}
/** Ảnh mã QR kết bạn của tài khoản (trả URL ảnh của Zalo). */
export async function myQr(accId) {
  const own = inbox.zaloOwnId(accId);
  if (!own) throw new Error("chưa biết mã Zalo của tài khoản — bấm làm mới");
  const r = await api(accId).getQR(own);
  const url = r?.[own] || Object.values(r || {})[0];
  if (!url) throw new Error("Zalo không trả mã QR");
  return { url };
}
/** Gửi mã QR kết bạn của tài khoản vào cuộc trò chuyện (tải ảnh rồi gửi như ảnh thường). */
export async function sendMyQr(key, group) {
  const { accountId, threadId } = splitKey(key);
  const { url } = await myQr(accountId);
  const host = new URL(url).hostname;
  if (!/(^|\.)(zadn\.vn|zdn\.vn|zalo\.me|zaloapp\.com)$/.test(host)) throw new Error("địa chỉ ảnh QR lạ, không tải");
  const res = await fetch(url);
  if (!res.ok) throw new Error(`không tải được ảnh QR (HTTP ${res.status})`);
  const buf = Buffer.from(await res.arrayBuffer());
  const ext = buf[0] === 0x89 ? "png" : "jpg";
  return inbox.sendZaloMedia(accountId, threadId, tType(group), [{ name: `ma-qr.${ext}`, data: buf.toString("base64") }], "", { target: threadId, note: "Gửi mã QR kết bạn" });
}
/* ================================== Hẹn giờ gửi ================================== */

export function listScheduled(key = "") { return z().scheduled.filter((x) => !key || x.key === key); }
export function scheduleMessage(b = {}) {
  const key = needKey(b.key);
  const text = String(b.text || "").trim().slice(0, 4000);
  if (!text) throw new Error("tin hẹn giờ đang trống");
  inbox.checkBanned(text);
  const at = Date.parse(b.at);
  if (!at || at < Date.now() + 30_000) throw new Error("chọn thời điểm sau ít nhất 1 phút");
  if (at > Date.now() + 60 * 864e5) throw new Error("chỉ hẹn trong vòng 60 ngày");
  const c = z();
  const platform = b.platform === "facebook" ? "facebook" : "zalo";
  const s = { id: id("hg"), key, platform, group: !!b.group, name: clean(b.name, 80), text, at: new Date(at).toISOString(), status: "cho", createdAt: nowIso() };
  c.scheduled.push(s);
  saveDb();
  return s;
}
export function cancelScheduled(sid) { const c = z(); const s = c.scheduled.find((x) => x.id === sid); if (s && s.status === "cho") s.status = "huy"; saveDb(); return { ok: true }; }
export async function runScheduled() {
  const c = z();
  const due = c.scheduled.filter((x) => x.status === "cho" && Date.parse(x.at) <= Date.now());
  for (const s of due) {
    if (s.platform === "facebook") {
      try { await sendMessengerText(s.key, s.text); s.status = "da-gui"; s.sentAt = nowIso(); }
      catch (e) { s.status = "loi"; s.error = e.message; }
      continue;
    }
    const { accountId, threadId } = splitKey(s.key);
    if (!inbox.zaloApi(accountId)) { if (Date.now() - Date.parse(s.at) > 6 * 3600_000) { s.status = "loi"; s.error = "Zalo không trực tuyến lúc hẹn"; } continue; }
    try { await inbox.sendZaloTo(accountId, threadId, s.group, s.text); s.status = "da-gui"; s.sentAt = nowIso(); }
    catch (e) { s.status = "loi"; s.error = e.message; }
  }
  // Giữ 500 mục gần nhất đã xong.
  const done = c.scheduled.filter((x) => x.status !== "cho");
  if (done.length > 500) c.scheduled = c.scheduled.filter((x) => x.status === "cho" || done.slice(-500).includes(x));
  if (due.length) saveDb();
}
