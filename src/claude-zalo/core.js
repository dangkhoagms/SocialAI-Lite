/** Lõi dùng chung của API Zalo đầy đủ cho Claude: tìm tài khoản, cuộc trò chuyện, mã xác nhận, kiểm tra tệp. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { DATA_DIR, ROOT, getDb } from "../store.js";
import { needKey, splitKey, LIB_DIR } from "../zcrm/core.js";

export const fail = (msg, status = 400) => { throw Object.assign(new Error(msg), { status }); };
export const clip = (s, n = 200) => { const t = String(s ?? "").trim(); return t.length > n ? t.slice(0, n) + "…" : t; };
export const when = (x) => Date.parse(x.at || x.createdAt) || 0;
/** Bỏ dấu + chữ thường, để tìm tên không cần gõ dấu. */
export const fold = (s) => String(s ?? "").toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").replace(/đ/g, "d");

/* ------------------------------ Tài khoản ------------------------------ */
export const zaloAccounts = () => (getDb().accounts || []).filter((a) => a.platform === "zalo");
/** Tài khoản theo id hoặc một phần tên; bỏ trống được khi chỉ có một tài khoản. */
export function account(ref = "") {
  const all = zaloAccounts();
  if (!all.length) fail("chưa có tài khoản Zalo nào trong app — mở app, bấm Thêm tài khoản và quét mã QR");
  const names = all.map((a) => `${a.label || a.id} (${a.id})`).join(", ");
  if (!ref) return all.length === 1 ? all[0] : fail(`có ${all.length} tài khoản Zalo, nói rõ account: ${names}`);
  const exact = all.find((a) => a.id === ref);
  if (exact) return exact;
  const hit = all.filter((a) => fold(a.label).includes(fold(ref)));
  return hit.length === 1 ? hit[0] : fail(`${hit.length ? "nhiều tài khoản khớp" : "không có tài khoản Zalo"} "${ref}". Đang có: ${names}`);
}

/* -------------------------- Cuộc trò chuyện -------------------------- */
export const itemsOf = (accountId, threadId) => (getDb().inbox || [])
  .filter((x) => x.platform === "zalo" && x.accountId === accountId && String(x.threadId) === String(threadId))
  .sort((a, b) => when(a) - when(b));
export const nameOf = (threadId, group) => getDb().zaloNames?.[`${group ? "g" : "u"}:${threadId}`]?.name || "";

/** key "<accountId>|<threadId>" → cuộc trò chuyện đầy đủ. Tự nhận ra nhóm hay chat riêng. */
export function target(key, groupHint) {
  needKey(key);
  const { accountId, threadId } = splitKey(key);
  account(accountId);
  if (!/^\d{1,30}$/.test(threadId)) fail("mã cuộc trò chuyện Zalo không hợp lệ");
  const items = itemsOf(accountId, threadId);
  const contacts = getDb().zaloContacts?.[accountId] || {};
  const g = contacts.groups?.find((x) => x.id === threadId), f = contacts.friends?.find((x) => x.id === threadId);
  const group = items.length ? Number(items[0].threadType) === 1 : g ? true : f ? false : !!groupHint;
  const name = nameOf(threadId, group) || (group ? g?.name : f?.name) || items.findLast((x) => !x.fromMe)?.author || threadId;
  return { key, accountId, threadId, group, name, items };
}
export const describe = (t) => ({ to: t.name, type: t.group ? "nhóm" : "chat riêng", account: zaloAccounts().find((a) => a.id === t.accountId)?.label || t.accountId, key: t.key });
export function zaloItem(itemId) {
  const it = (getDb().inbox || []).find((x) => x.id === itemId);
  return it?.platform === "zalo" ? it : fail("không tìm thấy tin Zalo này", 404);
}

/* ---------------------------- Mã xác nhận ---------------------------- */
// Việc khách nhìn thấy / xoá dữ liệu: lần gọi đầu chỉ trả bản xem trước + mã. Gọi lại với đúng mã mới làm thật.
// Mã dùng một lần, hết hạn sau 30 phút, và chỉ đúng khi nội dung xem trước vẫn y như cũ.
const CODE_TTL = 30 * 60_000;
const codes = new Map();
const hashOf = (action, preview) => crypto.createHash("sha256").update(JSON.stringify([action, preview])).digest("hex");
export function issueCode(action, preview, now = Date.now()) {
  for (const [k, v] of codes) if (v.exp < now) codes.delete(k);
  const code = crypto.randomBytes(4).toString("hex");
  codes.set(code, { hash: hashOf(action, preview), exp: now + CODE_TTL });
  return code;
}
export function useCode(code, action, preview, now = Date.now()) {
  const c = codes.get(String(code || ""));
  codes.delete(String(code || ""));
  return !!c && c.exp >= now && c.hash === hashOf(action, preview);
}

/* -------------------------------- Tệp -------------------------------- */
const within = (dir, file) => { const r = path.relative(dir, file); return r === "" || (!r.startsWith("..") && !path.isAbsolute(r)); };
const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
/** Tệp trên máy để gửi đi. Chặn dữ liệu của app (cookie, khoá API), .env và thư mục khoá cá nhân. */
export function localFile(p) {
  const full = real(String(p || "").replace(/^~(?=[/\\])/, os.homedir()));
  let st; try { st = fs.statSync(full); } catch { fail(`không thấy tệp: ${p}`); }
  if (!st.isFile()) fail(`không phải tệp: ${p}`);
  const secretDirs = [DATA_DIR, path.join(ROOT, "data"), ...[".ssh", ".aws", ".gnupg"].map((d) => path.join(os.homedir(), d))].map(real);
  const inLibrary = within(real(LIB_DIR), full);
  if ((!inLibrary && secretDirs.some((d) => within(d, full))) || /^\.env(\.|$)/i.test(path.basename(full))) fail(`không gửi tệp này: có thể chứa khoá hoặc thông tin đăng nhập (${p})`, 403);
  return { path: full, name: path.basename(full), size: st.size, mtime: st.mtimeMs };
}
