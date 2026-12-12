import { getDb, saveDb, log } from "./store.js";
import { nowIso } from "./util.js";

/**
 * Nhóm tài khoản cho Facebook / Threads / Instagram.
 *
 * - Vai trò (account.role): "both" (mặc định) · "read" chỉ đọc cho radar · "act" chỉ đăng / trả lời.
 *   Tài khoản "read" không bao giờ được đăng, bình luận hay nhắn tin (guard.checkAccount chặn).
 * - Radar đọc bài bằng withReader(): chọn tài khoản ít dùng nhất, bỏ qua tài khoản đang nghỉ;
 *   tài khoản bị checkpoint / chặn / đăng xuất thì cho nghỉ và chuyển việc sang tài khoản khác.
 */
export const POOL_PLATFORMS = ["facebook", "threads", "instagram"];
export const ROLE_LABEL = { both: "Đọc + làm", read: "Chỉ đọc (radar)", act: "Chỉ làm (đăng, trả lời)" };
const REST_MS = 24 * 3600_000;

export const roleOf = (a) => (a?.role === "read" || a?.role === "act" ? a.role : "both");

export function loggedIn(a) {
  if (!a?.cookies) return false;
  if (a.platform === "threads" || a.platform === "instagram") return Boolean(a.cookies.sessionid);
  return Object.keys(a.cookies).length > 0;
}

/** Lý do tài khoản đang nghỉ ("" = sẵn sàng). */
export function restReason(a, now = Date.now()) {
  if (a?.blockedUntil && Date.parse(a.blockedUntil) > now) return `nghỉ tới ${new Date(a.blockedUntil).toLocaleString("vi-VN")}${a.restNote ? ` — ${a.restNote}` : ""}`;
  if (a?.status === "bad") return "bị đăng xuất — cần cập nhật phiên";
  return "";
}

/** Tài khoản đọc được của một nền tảng, ít dùng nhất đứng đầu. */
export function readers(platform, now = Date.now()) {
  return getDb().accounts
    .filter((a) => a.platform === platform && loggedIn(a) && roleOf(a) !== "act" && !restReason(a, now))
    .sort((x, y) => (Date.parse(x.lastReadAt || 0) || 0) - (Date.parse(y.lastReadAt || 0) || 0));
}

/** Tài khoản sẽ được dùng: tài khoản đã chọn nếu còn dùng được, không thì tài khoản ít dùng nhất. */
export function pickReader(platform, preferredId = "") {
  const list = readers(platform);
  return list.find((a) => a.id === preferredId) || list[0] || null;
}

const VERIFY_RE = /checkpoint|xác thực danh tính|xác minh|confirm your identity|bị khóa|locked/i;
const BLOCK_RE = /tạm thời bị chặn|bị chặn|temporarily blocked|you can't use this feature|bạn không thể dùng tính năng|giới hạn tần suất|rate limit|spam/i;
const LOGOUT_RE = /phiên đăng nhập đã hết|phiên (instagram|threads) đã hết|cần cập nhật cookie|yêu cầu đăng nhập|logged out|session expired/i;

/** Ghi nhận lỗi khi đọc. Trả về true nếu tài khoản phải nghỉ (nên thử tài khoản khác). */
export function noteReadFailure(acc, err) {
  if (!acc) return false;
  const msg = String(err?.message || err || "");
  if (VERIFY_RE.test(msg)) {
    // Cần người thật xác thực — không tự hết sau 24 giờ như khi bị chặn tạm.
    acc.status = "bad";
    acc.statusText = "Bị bắt xác thực — mở tài khoản này trên trình duyệt, xác thực xong rồi bấm Cập nhật phiên";
    acc.blockedUntil = new Date(Date.now() + 7 * 86400_000).toISOString();
    acc.restNote = "Facebook bắt xác thực — xác thực xong bấm Cho chạy lại";
  } else if (BLOCK_RE.test(msg)) {
    acc.blockedUntil = new Date(Date.now() + REST_MS).toISOString();
    acc.restNote = msg.slice(0, 120);
  } else if (LOGOUT_RE.test(msg)) {
    acc.status = "bad";
    acc.statusText = "Bị đăng xuất — đăng nhập lại tài khoản này rồi bấm Cập nhật phiên";
  } else return false;
  saveDb();
  log("warn", `Tài khoản ${acc.label} tạm nghỉ (${msg.slice(0, 80)}) — chuyển việc sang tài khoản khác`);
  return true;
}

/**
 * Chạy fn(account) bằng một tài khoản đọc. Lỗi checkpoint / chặn / đăng xuất → cho nghỉ
 * và thử tài khoản tiếp theo (tối đa 3). anonymous=true: không còn tài khoản thì đọc không đăng nhập.
 */
export async function withReader(platform, preferredId, fn, { anonymous = false, label = "" } = {}) {
  const list = readers(platform);
  const order = [...list.filter((a) => a.id === preferredId), ...list.filter((a) => a.id !== preferredId)].slice(0, 3);
  if (!order.length) {
    if (anonymous) return fn(null);
    const name = { facebook: "Facebook", threads: "Threads", instagram: "Instagram" }[platform] || platform;
    const all = getDb().accounts.filter((a) => a.platform === platform);
    throw new Error(all.length
      ? `không còn tài khoản ${name} nào đọc được — tài khoản đang nghỉ, bị đăng xuất hoặc đặt "Chỉ làm" (xem mục Tài khoản)`
      : `cần ít nhất một tài khoản ${name} đã đăng nhập — vào Tài khoản → Thêm tài khoản`);
  }
  let last;
  for (const acc of order) {
    acc.lastReadAt = nowIso();
    saveDb();
    try {
      return await fn(acc);
    } catch (err) {
      last = err;
      if (!noteReadFailure(acc, err)) throw err;
      if (label) log("info", `${label}: thử lại bằng tài khoản khác`);
    }
  }
  throw last;
}

/** Cho tài khoản chạy lại ngay (bỏ nghỉ). */
export function wake(accountId) {
  const a = getDb().accounts.find((x) => x.id === accountId);
  if (!a) throw new Error("không tìm thấy tài khoản");
  delete a.blockedUntil;
  delete a.restNote;
  saveDb();
  return { ok: true };
}

/** Đổi vai trò / hạn mức riêng của tài khoản (không đụng tới phiên đăng nhập). */
export function setPool(accountId, { role, dailyCap, hourlyCap } = {}) {
  const a = getDb().accounts.find((x) => x.id === accountId);
  if (!a) throw new Error("không tìm thấy tài khoản");
  if (role !== undefined) {
    if (!["both", "read", "act"].includes(role)) throw new Error("vai trò không hợp lệ");
    if (role === "both") delete a.role; else a.role = role;
  }
  const num = (v) => (v === "" || v === null ? null : Math.max(1, Math.min(500, Math.floor(Number(v)) || 0)));
  if (dailyCap !== undefined) { const n = num(dailyCap); if (n) a.dailyCap = n; else delete a.dailyCap; }
  if (hourlyCap !== undefined) { const n = num(hourlyCap); if (n) a.hourlyCap = n; else delete a.hourlyCap; }
  saveDb();
  return { id: a.id, role: roleOf(a), dailyCap: a.dailyCap || null, hourlyCap: a.hourlyCap || null };
}

/**
 * Một lần sau khi nâng cấp: nguồn radar đang gắn cứng tài khoản → "Tự xoay vòng" ("")
 * để việc đọc được chia đều cho mọi tài khoản.
 */
export function migratePool() {
  const d = getDb();
  if (d.settings.poolMigrated) return 0;
  let n = 0;
  const free = (x) => { if (x && x.accountId) { x.accountId = ""; n++; } };
  for (const s of d.cover?.sources || []) free(s);
  for (const t of d.market?.topics || []) free(t);
  for (const s of d.threadsRadar?.sources || []) free(s);
  for (const s of d.igRadar?.sources || []) free(s);
  d.settings.poolMigrated = nowIso();
  saveDb();
  return n;
}
