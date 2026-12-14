/**
 * Zalo gửi đi và danh bạ: tên / ảnh cuộc trò chuyện, danh bạ bạn bè + nhóm, nhắn tới danh bạ,
 * gửi ảnh / tệp (kích thước ảnh, đính kèm zca-js).
 */
import { saveDb, log } from "../store.js";
import { addActivity, currentActor } from "../activity.js";
import { nowIso } from "../util.js";
import { zalo, db, st } from "./shared.js";
import { checkBanned, zaloStyled } from "../inbox.js";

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
