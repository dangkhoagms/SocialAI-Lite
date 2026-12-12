import { getDb, saveDb } from "./store.js";
import { addActivity } from "./activity.js";
import { nowIso } from "./util.js";
import { noteReadFailure } from "./pool.js";

/**
 * Per-account safety limits shared by campaigns, bulk engagement and the agent.
 * - caps per account per hour / per day (settings.accountHourlyCap / accountDailyCap)
 * - cool-down after Facebook shows a block/checkpoint (account.blockedUntil)
 * - one comment per post across every campaign and job (d.commentedUrls)
 */
export const DEFAULT_HOURLY = 6;
export const DEFAULT_DAILY = 25;
const COOLDOWN_MS = 24 * 3600_000;
const KEEP_MS = 30 * 86400_000;

function state() {
  const d = getDb();
  d.actionLog ||= [];
  d.commentedUrls ||= {};
  return d;
}

export function caps() {
  const s = getDb().settings;
  const n = (v, def) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.floor(Number(v)) : def);
  return { hourly: n(s.accountHourlyCap, DEFAULT_HOURLY), daily: n(s.accountDailyCap, DEFAULT_DAILY) };
}

export function postKey(url) {
  const u = String(url || "");
  const m = u.match(/\/(?:posts|permalink)\/(\d+)/) || u.match(/[?&](?:story_fbid|fbid)=(\d+)/);
  return m ? m[1] : u.split("?")[0].replace(/\/+$/, "");
}

/**
 * Còn bao nhiêu lượt được làm? Khác checkAccount (chỉ ném lỗi khi ĐÃ chạm trần),
 * hàm này cho biết TRƯỚC khi làm còn dư bao nhiêu — để cắt một lượt chạy dài
 * đúng bằng phần còn lại thay vì vượt trần rồi mới báo lỗi.
 */
function accCaps(accountId) {
  const base = caps();
  const a = getDb().accounts.find((x) => x.id === accountId);
  return { hourly: a?.hourlyCap || base.hourly, daily: a?.dailyCap || base.daily };
}

export function quota(accountId, opts = {}, now = Date.now()) {
  const base = accCaps(accountId);
  const hourly = Math.max(1, Math.floor(Number(opts.hourly) || base.hourly));
  const daily = Math.max(1, Math.floor(Number(opts.daily) || base.daily));
  const kind = opts.kind || null;
  const mine = state().actionLog.filter((x) => x.accountId === accountId && (!kind || x.kind === kind));
  const usedHour = mine.filter((x) => now - Date.parse(x.at) < 3600_000).length;
  const usedDay = mine.filter((x) => now - Date.parse(x.at) < 86400_000).length;
  const leftHour = Math.max(0, hourly - usedHour);
  const leftDay = Math.max(0, daily - usedDay);
  return { usedHour, usedDay, leftHour, leftDay, left: Math.min(leftHour, leftDay), hourly, daily };
}

/** Throws (with .limit=true) when the account may not act right now.
 *
 * opts.kind    chỉ đếm những lượt cùng loại (vd "dm" cho nhắn tin, "join" cho
 *              vào nhóm). Bỏ trống = đếm tất cả (hành vi cũ, giữ nguyên).
 * opts.hourly / opts.daily  hạn mức riêng cho loại này (mặc định lấy settings).
 */
export function checkAccount(accountId, now = Date.now(), opts = {}) {
  const d = state();
  const acc = d.accounts.find((a) => a.id === accountId);
  if (acc?.blockedUntil && Date.parse(acc.blockedUntil) > now) {
    throw Object.assign(new Error(`tài khoản đang tạm nghỉ tới ${new Date(acc.blockedUntil).toLocaleString("vi-VN")} vì Facebook vừa chặn`), { limit: true, blocked: true });
  }
  if (acc?.role === "read") throw Object.assign(new Error(`tài khoản ${acc.label} đặt "Chỉ đọc (radar)" — không dùng để đăng, bình luận hay nhắn tin`), { limit: true });
  const base = accCaps(accountId);
  const hourly = Math.max(1, Math.floor(Number(opts.hourly) || base.hourly));
  const daily = Math.max(1, Math.floor(Number(opts.daily) || base.daily));
  const kind = opts.kind || null;
  const mine = d.actionLog.filter((x) => x.accountId === accountId && (!kind || x.kind === kind));
  const lastHour = mine.filter((x) => now - Date.parse(x.at) < 3600_000).length;
  const lastDay = mine.filter((x) => now - Date.parse(x.at) < 86400_000).length;
  const label = kind ? `${kind} ` : "";
  if (lastDay >= daily) throw Object.assign(new Error(`tài khoản đã đủ ${daily} lượt ${label}trong 24 giờ`), { limit: true });
  if (lastHour >= hourly) throw Object.assign(new Error(`tài khoản đã đủ ${hourly} lượt ${label}trong 1 giờ`), { limit: true });
  return { lastHour, lastDay, hourly, daily };
}

export function alreadyCommented(url) {
  return !!state().commentedUrls[postKey(url)];
}

export function recordAction(accountId, url, { comment = false, kind = "action", log: detail = {} } = {}) {
  addActivity({ type: detail.type || (comment ? "comment" : kind), accountId, url: String(url || ""), ...detail });
  const d = state();
  const now = Date.now();
  d.actionLog.push({ accountId, url: String(url || ""), at: nowIso(), kind });
  d.actionLog = d.actionLog.filter((x) => now - Date.parse(x.at) < 2 * 86400_000);
  if (comment) d.commentedUrls[postKey(url)] = nowIso();
  for (const [k, at] of Object.entries(d.commentedUrls)) if (now - Date.parse(at) > KEEP_MS) delete d.commentedUrls[k];
  saveDb();
}

const BLOCK_RE = /checkpoint|tạm thời bị chặn|bị chặn|temporarily blocked|you can't use this feature|bạn không thể dùng tính năng|giới hạn tần suất|rate limit|spam/i;
export function isBlockError(err) {
  return BLOCK_RE.test(String(err?.message || err || ""));
}

/** Put the account to rest after a block. Returns true if it was a block. */
export function noteFailure(accountId, err) {
  // Bị chặn → nghỉ 24 giờ; bị đăng xuất / bắt xác thực → ngừng dùng tới khi bạn cập nhật phiên.
  return noteReadFailure(getDb().accounts.find((a) => a.id === accountId), err);
}

export function clearBlock(accountId) {
  const acc = getDb().accounts.find((a) => a.id === accountId);
  if (acc) { delete acc.blockedUntil; saveDb(); }
  return { ok: true };
}
