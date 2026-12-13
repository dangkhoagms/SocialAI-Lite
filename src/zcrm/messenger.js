/** Messenger (Facebook) dùng chung công cụ chat với Zalo: gửi ảnh thư viện / ảnh từ máy, hẹn giờ gửi.
 *  Khoá cuộc trò chuyện giống khung chat Messenger: "<accountId>|<threadId>".
 *  Gửi luôn là TRẢ LỜI tin cuối của khách trong cuộc đó (Messenger không cho nhắn trước). */
import fs from "node:fs";
import { getDb, saveDb } from "../store.js";
import { nowIso } from "../util.js";
import { addActivity } from "../activity.js";
import * as inbox from "../inbox.js";
import * as fbgraph from "../fbgraph.js";
import { splitKey } from "./core.js";
import { libraryPath } from "./content.js";

const MIME = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif" };
/** Loại ảnh theo vài byte đầu (không tin đuôi tên tệp). */
const sniff = (b) => (b[0] === 0xff && b[1] === 0xd8 ? "image/jpeg" : b[0] === 0x89 && b[1] === 0x50 ? "image/png" : b.toString("latin1", 0, 3) === "GIF" ? "image/gif" : b.toString("latin1", 8, 12) === "WEBP" ? "image/webp" : "");

/** Tin cuối của khách trong cuộc Messenger — đích để trả lời. */
export function messengerTarget(key) {
  const { accountId, threadId } = splitKey(key);
  const it = (getDb().inbox || [])
    .filter((x) => x.platform === "facebook" && x.kind === "message" && x.accountId === accountId && String(x.threadId) === threadId && !x.fromMe)
    .sort((a, b) => (a.at < b.at ? 1 : -1))[0];
  if (!it) throw new Error("chưa có tin nào của khách trong cuộc trò chuyện này");
  return it;
}

/** Ảnh lấy từ thư viện (imageIds) hoặc tải từ máy (files: [{name, data: dataURL/base64}]). */
function collectImages(imageIds = [], files = []) {
  const out = [];
  for (const iid of imageIds.slice(0, 10)) {
    const { file, it } = libraryPath(String(iid));
    out.push({ buf: fs.readFileSync(file), name: `${it.name || it.id}.${it.ext}`.replace(/\.(\w+)\.\1$/, ".$1"), mime: MIME[it.ext] || "image/jpeg" });
  }
  for (const f of files.slice(0, 10 - out.length)) {
    const m = String(f.data || "").match(/^data:(image\/[\w.+-]+);base64,(.*)$/);
    const buf = Buffer.from(m ? m[2] : String(f.data || ""), "base64");
    if (!buf.length) throw new Error(`ảnh rỗng: ${f.name || ""}`);
    if (buf.length > 20 * 1024 * 1024) throw new Error(`ảnh quá 20MB: ${f.name || ""}`);
    const mime = sniff(buf);
    if (!mime) throw new Error(`chỉ nhận ảnh JPG, PNG, WebP, GIF: ${f.name || ""}`);
    out.push({ buf, name: String(f.name || "anh.jpg").slice(0, 80), mime });
  }
  if (!out.length) throw new Error("chưa chọn ảnh nào");
  return out;
}

/** Gửi ảnh (rồi chữ, nếu có) cho khách Messenger. Chỉ Page nối bằng Graph API gửi được ảnh. */
export async function sendMessengerImages({ key, imageIds = [], files = [], text = "" } = {}) {
  const it = messengerTarget(key);
  if (it.via !== "graph") throw new Error("nick Facebook cá nhân chưa gửi được ảnh từ app — chỉ Page (Kết nối Fanpage) gửi được");
  text = String(text || "").trim();
  if (text) inbox.checkBanned(text);
  const imgs = collectImages(imageIds, files);
  let sent = 0;
  try { for (const img of imgs) { await fbgraph.sendReplyImage(it, img); sent++; } }
  catch (err) {
    addActivity({ type: "reply", status: "failed", accountId: it.accountId, platform: "facebook", target: it.author, text: `[${imgs.length} ảnh]`, note: "Page gửi ảnh Messenger", error: err.message });
    throw new Error(sent ? `đã gửi ${sent}/${imgs.length} ảnh, lỗi: ${err.message}` : err.message);
  }
  addActivity({ type: "reply", status: "ok", accountId: it.accountId, platform: "facebook", target: it.author, text: `[${sent} ảnh]`, note: "Page gửi ảnh Messenger" });
  if (text) return inbox.sendReply(it.id, text);
  it.status = "replied";
  it.reply = { text: `[${sent} ảnh]`, at: nowIso() };
  saveDb();
  return it;
}

/** Bộ hẹn giờ gọi: gửi một tin chữ đã hẹn vào cuộc Messenger. */
export async function sendMessengerText(key, text) {
  return inbox.sendReply(messengerTarget(key).id, text);
}
