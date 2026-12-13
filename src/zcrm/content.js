/** Nội dung soạn sẵn: tin nhắn mẫu, thư viện ảnh (data/zlib/), từ khoá cấm. */
import fs from "node:fs";
import path from "node:path";
import { saveDb } from "../store.js";
import { id, nowIso } from "../util.js";
import * as inbox from "../inbox.js";
import { z, clean, LIB_DIR } from "./core.js";

/* ================================ Tin nhắn mẫu ================================ */

function tplInput(b) {
  const text = String(b.text || "").trim().slice(0, 4000);
  const title = clean(b.title, 80);
  if (!title) throw new Error("tên mẫu đang trống");
  if (!text && !(b.imageIds || []).length) throw new Error("nội dung mẫu đang trống");
  const key = clean(b.key, 30).replace(/^\//, "").replace(/\s+/g, "-").toLowerCase();
  const imageIds = (Array.isArray(b.imageIds) ? b.imageIds : []).map(String).filter((x) => z().library.some((l) => l.id === x)).slice(0, 10);
  return { title, key, text, imageIds };
}
export function listTemplates() { return z().templates; }
export function saveTemplate(b = {}) {
  const c = z();
  const v = tplInput(b);
  if (v.key && c.templates.some((t) => t.key === v.key && t.id !== b.id)) throw new Error(`phím tắt "/${v.key}" đã dùng cho mẫu khác`);
  let t = b.id && c.templates.find((x) => x.id === b.id);
  if (t) Object.assign(t, v, { updatedAt: nowIso() });
  else c.templates.push((t = { id: id("tpl"), ...v, createdAt: nowIso(), used: 0 }));
  saveDb();
  return t;
}
export function deleteTemplate(tid) { const c = z(); c.templates = c.templates.filter((x) => x.id !== tid); saveDb(); return { ok: true }; }
export function useTemplate(tid) { const t = z().templates.find((x) => x.id === tid); if (t) { t.used = (t.used || 0) + 1; saveDb(); } return { ok: true }; }
/* ================================ Thư viện ảnh ================================ */

const IMG_EXT = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif" };
export function listLibrary() { return z().library; }
/** files = [{ name, data: base64 | dataURL }], folder tuỳ chọn. */
export function addLibrary(files = [], folder = "") {
  if (!Array.isArray(files) || !files.length) throw new Error("chưa chọn ảnh nào");
  fs.mkdirSync(LIB_DIR, { recursive: true, mode: 0o700 });
  const c = z(), out = [];
  for (const f of files.slice(0, 30)) {
    const name = String(f.name || "anh.jpg").replace(/[\\/]/g, "_").slice(0, 120);
    const ext = name.split(".").pop().toLowerCase();
    if (!IMG_EXT[ext]) throw new Error(`chỉ nhận ảnh JPG, PNG, WebP, GIF: ${name}`);
    const buf = Buffer.from(String(f.data || "").replace(/^data:[^,]*,/, ""), "base64");
    if (!buf.length) throw new Error(`ảnh rỗng: ${name}`);
    if (buf.length > 20 * 1048576) throw new Error(`ảnh quá 20MB: ${name}`);
    if (!inbox.imageSize(buf)) throw new Error(`không đọc được ảnh: ${name}`);
    const it = { id: id("img"), name, ext, size: buf.length, folder: clean(folder, 60), at: nowIso() };
    fs.writeFileSync(path.join(LIB_DIR, `${it.id}.${ext}`), buf, { mode: 0o600 });
    c.library.unshift(it); out.push(it);
  }
  saveDb();
  return out;
}
export function libraryPath(imgId) {
  const it = z().library.find((x) => x.id === imgId);
  if (!it) throw new Error("không tìm thấy ảnh");
  return { file: path.join(LIB_DIR, `${it.id}.${it.ext}`), it };
}
export function libraryFile(imgId) {
  const { file, it } = libraryPath(imgId);
  return { status: 200, headers: { "content-type": IMG_EXT[it.ext], "cache-control": "private, max-age=86400" }, body: fs.readFileSync(file) };
}
export function updateLibrary(imgId, b = {}) {
  const it = z().library.find((x) => x.id === imgId);
  if (!it) throw new Error("không tìm thấy ảnh");
  if (b.name !== undefined) it.name = clean(b.name, 120) || it.name;
  if (b.folder !== undefined) it.folder = clean(b.folder, 60);
  saveDb();
  return it;
}
export function deleteLibrary(imgId) {
  const c = z();
  const it = c.library.find((x) => x.id === imgId);
  if (!it) throw new Error("không tìm thấy ảnh");
  try { fs.unlinkSync(path.join(LIB_DIR, `${it.id}.${it.ext}`)); } catch { /* đã mất */ }
  c.library = c.library.filter((x) => x.id !== imgId);
  for (const t of c.templates) t.imageIds = (t.imageIds || []).filter((x) => x !== imgId);
  saveDb();
  return { ok: true };
}
/* ================================ Từ khoá cấm ================================ */

export function listBanned() { return z().banned; }
export function addBanned(words = []) {
  const c = z();
  const list = (Array.isArray(words) ? words : String(words).split(/[\n,]/)).map((w) => clean(w, 80)).filter(Boolean);
  if (!list.length) throw new Error("chưa nhập từ khoá");
  for (const w of list) if (!c.banned.some((b) => b.word.toLowerCase() === w.toLowerCase())) c.banned.push({ id: id("bw"), word: w, at: nowIso() });
  saveDb();
  return c.banned;
}
export function deleteBanned(bid) { const c = z(); c.banned = c.banned.filter((b) => b.id !== bid); saveDb(); return c.banned; }
