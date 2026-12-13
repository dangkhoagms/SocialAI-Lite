/** Quan hệ trên Zalo: tìm theo SĐT, lời mời kết bạn, biệt danh, ghim, tắt thông báo, tạo nhóm, chặn. */
import { getDb, saveDb } from "../store.js";
import { nowIso } from "../util.js";
import { addActivity } from "../activity.js";
import * as inbox from "../inbox.js";
import { z, clean, splitKey, api, needUid, tType, addLog } from "./core.js";

/* ========================= Kết bạn / tìm theo số điện thoại ========================= */

export function normPhone(p) {
  let s = String(p || "").replace(/[^\d+]/g, "").replace(/^\+/, "");
  if (s.startsWith("0")) s = `84${s.slice(1)}`;
  if (!/^\d{9,13}$/.test(s)) throw new Error("số điện thoại không hợp lệ");
  return s;
}
async function relation(a, uid) {
  try {
    const r = await a.getFriendRequestStatus(uid);
    return { isFriend: !!r.is_friend, sent: !!r.is_requested, received: !!r.is_requesting };
  } catch { return { isFriend: false, sent: false, received: false }; }
}
/** Tìm người dùng Zalo theo số điện thoại (Zalo giới hạn số lần tìm mỗi ngày). */
export async function findByPhone(accId, phone) {
  const a = api(accId);
  const p = normPhone(phone);
  let u;
  try { u = await a.findUser(p); }
  catch (e) { throw new Error(/limit|quá|exceed|221|216/i.test(e.message) ? "Zalo đang chặn tìm theo số (quá số lần trong ngày) — thử lại sau" : `Không tìm thấy: ${e.message}`); }
  if (!u?.uid) throw new Error("Số này chưa có Zalo hoặc người đó tắt cho tìm bằng số điện thoại");
  const rel = await relation(a, String(u.uid));
  addLog(accId, "tim-sdt", u.display_name || u.zalo_name || p, `Tìm theo số ${p}`);
  saveDb();
  return { uid: String(u.uid), name: u.display_name || u.zalo_name || "", zaloName: u.zalo_name || "", avatar: u.avatar || "", cover: u.cover || "", status: u.status || "", gender: u.gender, phone: p, ...rel };
}
export async function friendStatus(accId, uid) {
  const r = await relation(api(accId), needUid(uid));
  const c = z(), k = `${accId}|${uid}`;
  if (!r.sent && c.requests[k]) { delete c.requests[k]; saveDb(); }
  return { ...r, request: c.requests[k] || null };
}
export async function sendFriendRequest(accId, uid, msg = "", name = "") {
  needUid(uid);
  msg = clean(msg, 150) || "Xin chào, mình kết bạn để tiện trao đổi nhé!";
  inbox.checkBanned(msg);
  await api(accId).sendFriendRequest(msg, uid);
  const c = z();
  c.requests[`${accId}|${uid}`] = { at: nowIso(), msg, name: clean(name, 80) };
  addLog(accId, "ket-ban", name || uid, msg);
  addActivity({ type: "dm", status: "ok", accountId: accId, platform: "zalo", target: name || uid, text: msg, note: "Gửi lời mời kết bạn" });
  saveDb();
  return { ok: true, sent: true };
}
export async function undoFriendRequest(accId, uid, name = "") {
  needUid(uid);
  await api(accId).undoFriendRequest(uid);
  const c = z();
  delete c.requests[`${accId}|${uid}`];
  addLog(accId, "thu-hoi", name || uid, "Thu hồi lời mời kết bạn");
  saveDb();
  return { ok: true, sent: false };
}
export async function acceptFriend(accId, uid, name = "") {
  needUid(uid);
  await api(accId).acceptFriendRequest(uid);
  addLog(accId, "dong-y", name || uid, "Đồng ý kết bạn");
  saveDb();
  return { ok: true };
}
/** Lời mời kết bạn: đã gửi (chờ đồng ý) và đã nhận. */
export async function friendRequests(accId) {
  const a = api(accId);
  const sent = Object.values((await a.getSentFriendRequest().catch(() => ({}))) || {}).map((x) => ({ uid: String(x.userId), name: x.displayName || x.zaloName || "", avatar: x.avatar || "", msg: x.fReqInfo?.message || "", at: x.fReqInfo?.time ? new Date(Number(x.fReqInfo.time) * (x.fReqInfo.time < 1e12 ? 1000 : 1)).toISOString() : null }));
  const rec = await a.getFriendRecommendations().catch(() => null);
  const received = (rec?.recommItems || []).map((x) => x.dataInfo).filter((x) => x && Number(x.recommType) === 2).map((x) => ({ uid: String(x.userId), name: x.displayName || x.zaloName || "", avatar: x.avatar || "", phone: x.phoneNumber || "", msg: x.recommInfo?.message || "", at: x.recommTime ? new Date(Number(x.recommTime)).toISOString() : null }));
  return { sent, received };
}
/* ======================== Biệt danh / ghim / tắt thông báo / nhóm ======================== */

export async function setAlias(accId, uid, alias = "") {
  needUid(uid);
  alias = clean(alias, 60);
  const a = api(accId);
  if (alias) await a.changeFriendAlias(alias, uid); else await a.removeFriendAlias(uid);
  const d = getDb();
  const f = d.zaloContacts?.[accId]?.friends?.find((x) => x.id === uid);
  if (f) { f.alias = alias; f.name = alias || f.zaloName || f.name; }
  const nm = d.zaloNames?.[`u:${uid}`];
  if (nm) nm.name = alias || f?.zaloName || nm.name;
  addLog(accId, "biet-danh", f?.zaloName || uid, alias ? `Đặt biệt danh: ${alias}` : "Xoá biệt danh");
  saveDb();
  return { ok: true, alias, name: alias || f?.zaloName || nm?.name || "" };
}
export async function setPin(key, group, on) {
  const { accountId, threadId } = splitKey(key);
  await api(accountId).setPinnedConversations(!!on, threadId, tType(group));
  const c = z();
  if (on) c.pins[key] = nowIso(); else delete c.pins[key];
  saveDb();
  return { pinned: !!on };
}
/** duration: giây (3600, 14400) hoặc -1 = đến khi bật lại. */
export async function setMute(key, group, on, duration = -1) {
  const { accountId, threadId } = splitKey(key);
  const dur = [3600, 14400, -1].includes(Number(duration)) ? Number(duration) : -1;
  await api(accountId).setMute(on ? { action: 1, duration: dur } : { action: 3 }, threadId, tType(group));
  const c = z();
  if (on) c.mutes[key] = { at: nowIso(), until: dur > 0 ? new Date(Date.now() + dur * 1000).toISOString() : null }; else delete c.mutes[key];
  saveDb();
  return { muted: !!on };
}
export async function createGroup(accId, name, members = []) {
  const ids = [...new Set((members || []).map(String))].filter((x) => /^\d{1,30}$/.test(x)).slice(0, 100);
  if (!ids.length) throw new Error("chọn ít nhất một thành viên");
  const r = await api(accId).createGroup({ name: clean(name, 80) || undefined, members: ids });
  addLog(accId, "tao-nhom", name || r?.groupId, `Tạo nhóm ${ids.length + 1} người`);
  saveDb();
  return { groupId: String(r?.groupId || ""), ok: (r?.sucessMembers || []).length, failed: (r?.errorMembers || []).length };
}
export async function blockUser(accId, uid, on = true, name = "") {
  needUid(uid);
  const a = api(accId);
  if (on) await a.blockUser(uid); else await a.unblockUser(uid);
  addLog(accId, on ? "chan" : "bo-chan", name || uid, on ? "Chặn tin nhắn" : "Bỏ chặn");
  saveDb();
  return { blocked: !!on };
}
/** Cuộc trò chuyện đang ẩn trên Zalo (mục "Liên hệ ẩn"). */
export async function hiddenThreads(accId) {
  const r = await api(accId).getHiddenConversations().catch(() => null);
  return (r?.threads || []).map((t) => ({ id: String(t.thread_id), group: !!t.is_group }));
}
