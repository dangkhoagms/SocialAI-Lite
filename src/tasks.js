/**
 * Hàng đợi công việc thống nhất + một vòng lặp nền duy nhất.
 *
 * ── Vì sao có tệp này ────────────────────────────────────────────────────────
 * Trước đây mỗi bộ phận tự giữ `setInterval` riêng: publisher 30 giây, marketing
 * 15 giây, campaigns 60 giây, inbox 60 giây, agent 60 giây, scheduler job 5 giây.
 * Sáu vòng lặp rời rạc nghĩa là sáu nguồn tranh chấp không ai điều phối:
 *
 *   • Hai bộ phận có thể cùng đụng một account trong cùng một giây (publisher
 *     đang đăng bài của kênh A, campaign cùng lúc bình luận bằng kênh A) mà
 *     không có khoá nào chặn — đây chính là kiểu hành vi làm Facebook gắn cờ.
 *   • Không có chỗ nào trả lời được "hệ thống đang có bao nhiêu việc, của ai,
 *     việc nào tới hạn" — muốn biết phải đọc 5 mảng dữ liệu khác nhau.
 *   • Muốn tạm dừng mọi tác vụ nền thì phải sửa 6 tệp.
 *
 * Tệp này gom lại thành hai thứ:
 *
 *   1. MỘT `setInterval` duy nhất (mặc định 10 giây) gọi mọi "ticker" đã đăng ký
 *      theo nhịp riêng của từng ticker (`everyMs`), nên nhịp cũ được giữ nguyên
 *      còn số timer giảm từ 6 xuống 1.
 *   2. MỘT hàng đợi công việc có thứ tự ưu tiên, có khoá theo account, và có
 *      ghi nhận AI NGƯỜI TẠO (`createdBy`) để phân biệt việc do người bấm, do AI
 *      tự quyết, và do lịch hẹn.
 *
 * ── Nguyên tắc thiết kế ──────────────────────────────────────────────────────
 *   • Không giả lập thành công: việc chạy hỏng thì ghi `status: "failed"` kèm
 *     `error` tiếng Việt; hết lượt thử thì `status: "dead"` và KHÔNG tự hồi sinh,
 *     để người vận hành nhìn thấy thay vì hệ thống thử lại vô hạn.
 *   • Không import ngược: tệp này KHÔNG import publisher/campaigns/agent… Các
 *     module đó tự đăng ký ticker và tự đăng ký handler (`registerHandler`), nhờ
 *     vậy không có vòng import tròn và tệp này test được một mình.
 *   • Khoá account là khoá TRONG BỘ NHỚ, không phải khoá trên đĩa: mục đích là
 *     ngăn hai việc chạy song song trong cùng tiến trình, không phải phân tán.
 */
import { getDb, saveDb, log } from "./store.js";
import { id, nowIso } from "./util.js";

/* ══════════════════════════ 1. Vòng lặp nền duy nhất ══════════════════════════ */

/** Nhịp gốc của vòng lặp. Mọi ticker đều là bội số của nhịp này. */
export const TICK_MS = 10_000;

/**
 * @type {Map<string, {everyMs:number, fn:Function, nextAt:number, running:boolean,
 *                     runs:number, fails:number, lastRunAt:string|null,
 *                     lastError:string|null, lastMs:number|null}>}
 */
const tickers = new Map();
let loopTimer = null;
let loopTicks = 0;
let loopStartedAt = null;

/** Tên ticker → mô tả tiếng Việt để /api/tasks/stats đọc được dễ hiểu. */
const TICKER_LABELS = {
  publisher: "Đăng bài theo lịch",
  campaigns: "Chiến dịch bình luận",
  marketing: "Radar khách + quét nhóm",
  inbox: "Quét hộp thư",
  agent: "Việc định kỳ của AI",
  jobs: "Job chạy theo khoảng thời gian",
  queue: "Bộ thực thi hàng đợi công việc",
};

/**
 * Đăng ký (hoặc thay thế) một ticker. Gọi lại cùng tên là cập nhật, không sinh
 * thêm vòng lặp — nhờ vậy các hàm `start*()` cũ vẫn idempotent như trước.
 *
 * @param {string} name        tên duy nhất
 * @param {number} everyMs     nhịp riêng, tối thiểu TICK_MS
 * @param {Function} fn        hàm được gọi; được phép async, lỗi không làm chết vòng lặp
 */
export function registerTicker(name, everyMs, fn) {
  if (typeof fn !== "function") throw new Error(`ticker "${name}": fn phải là hàm`);
  const period = Math.max(TICK_MS, Math.floor(Number(everyMs) || TICK_MS));
  const prev = tickers.get(name);
  tickers.set(name, {
    everyMs: period,
    fn,
    // Ticker mới đăng ký chạy ngay ở nhịp kế tiếp; ticker đăng ký lại giữ nguyên
    // hạn kế tiếp để không bị dồn dập khi một module gọi start*() hai lần.
    nextAt: prev ? prev.nextAt : 0,
    running: false,
    runs: prev?.runs || 0,
    fails: prev?.fails || 0,
    lastRunAt: prev?.lastRunAt || null,
    lastError: prev?.lastError || null,
    lastMs: prev?.lastMs || null,
  });
  return { name, everyMs: period };
}

export function unregisterTicker(name) {
  return tickers.delete(name);
}

/** Chạy từng ticker đã tới hạn. Không chờ ticker này xong mới tới ticker kia. */
function runDueTickers() {
  const now = Date.now();
  loopTicks += 1;
  for (const [name, t] of tickers) {
    if (now < t.nextAt) continue;
    // Ticker chậm hơn nhịp (đang chạy dở) thì bỏ nhịp này thay vì xếp chồng —
    // xếp chồng là cách nhanh nhất để một ticker chậm biến thành một cơn bão.
    if (t.running) {
      t.nextAt = now + t.everyMs;
      continue;
    }
    t.nextAt = now + t.everyMs;
    t.running = true;
    const startedAt = Date.now();
    const done = (ok, err) => {
      t.running = false;
      t.runs += 1;
      t.lastRunAt = nowIso();
      t.lastMs = Date.now() - startedAt;
      if (ok) t.lastError = null;
      else {
        t.fails += 1;
        t.lastError = err?.message || String(err);
      }
    };
    let out;
    try {
      out = t.fn();
    } catch (err) {
      done(false, err);
      log("error", `[tasks] ticker ${name} lỗi: ${err.message}`);
      continue;
    }
    if (out && typeof out.then === "function") {
      out.then(() => done(true), (err) => {
        done(false, err);
        log("error", `[tasks] ticker ${name} lỗi: ${err?.message || err}`);
      });
    } else {
      done(true);
    }
  }
}

/** Bật vòng lặp duy nhất. Idempotent. */
export function start({ tickMs = TICK_MS } = {}) {
  if (loopTimer) return { ok: true, already: true, tickMs: TICK_MS };
  loopStartedAt = nowIso();
  loopTicks = 0;
  loopTimer = setInterval(() => {
    try {
      runDueTickers();
    } catch (err) {
      // Không bao giờ để một lỗi bất ngờ giết vòng lặp: mất vòng lặp là mất toàn
      // bộ tác vụ nền của app mà không ai biết.
      log("error", `[tasks] vòng lặp nền lỗi: ${err.message}`);
    }
  }, Math.max(1000, Number(tickMs) || TICK_MS));
  loopTimer.unref?.();
  return { ok: true, tickMs: Math.max(1000, Number(tickMs) || TICK_MS) };
}

export function stop() {
  if (loopTimer) clearInterval(loopTimer);
  loopTimer = null;
  return { ok: true };
}

/** Chạy một lượt ngay lập tức, bỏ qua hạn — dùng cho test và cho nút "chạy ngay". */
export function tickNow() {
  const before = loopTicks;
  for (const t of tickers.values()) t.nextAt = 0;
  runDueTickers();
  return { ticks: loopTicks - before, tickers: tickers.size };
}

export function isRunning() {
  return Boolean(loopTimer);
}

export function tickerStats() {
  const rows = [];
  for (const [name, t] of tickers) {
    rows.push({
      name,
      label: TICKER_LABELS[name] || name,
      everyMs: t.everyMs,
      running: t.running,
      runs: t.runs,
      fails: t.fails,
      lastRunAt: t.lastRunAt,
      lastError: t.lastError,
      lastMs: t.lastMs,
      nextInMs: t.nextAt ? Math.max(0, t.nextAt - Date.now()) : 0,
    });
  }
  rows.sort((a, b) => a.name.localeCompare(b.name));
  return {
    loop: { running: isRunning(), startedAt: loopStartedAt, ticks: loopTicks, tickMs: TICK_MS },
    count: rows.length,
    failing: rows.filter((r) => r.lastError).length,
    rows,
  };
}

/* ═══════════════════════════ 2. Khoá theo từng account ═══════════════════════ */

/**
 * Account đang bị một việc chiếm. Khoá trong bộ nhớ là đủ vì app chạy một tiến
 * trình; nếu sau này chạy nhiều tiến trình thì phải chuyển sang khoá trên đĩa.
 * @type {Map<string, {taskId:string|null, what:string, since:string}>}
 */
const accountLocks = new Map();

export function lockAccount(accountId, { taskId = null, what = "" } = {}) {
  const key = String(accountId || "");
  if (!key) return { ok: false, reason: "thiếu accountId" };
  const held = accountLocks.get(key);
  if (held) {
    return {
      ok: false,
      reason: `kênh đang bận: ${held.what || held.taskId || "việc khác"} (từ ${held.since})`,
      heldBy: held,
    };
  }
  accountLocks.set(key, { taskId, what: String(what || ""), since: nowIso() });
  return { ok: true };
}

export function unlockAccount(accountId) {
  return accountLocks.delete(String(accountId || ""));
}

export function isAccountLocked(accountId) {
  return accountLocks.has(String(accountId || ""));
}

export function accountLockSnapshot() {
  return [...accountLocks.entries()].map(([accountId, v]) => ({ accountId, ...v }));
}

/**
 * Chạy `fn` trong khi giữ khoá của account; luôn mở khoá kể cả khi `fn` ném lỗi.
 * Trả `{ ok:false, reason }` (không chạy `fn`) nếu kênh đang bận — người gọi phải
 * xử lý như "tạm hoãn", không phải "thất bại".
 */
export async function withAccountLock(accountId, what, fn) {
  const got = lockAccount(accountId, { what });
  if (!got.ok) return { ok: false, skipped: true, reason: got.reason };
  try {
    const value = await fn();
    return { ok: true, value };
  } finally {
    unlockAccount(accountId);
  }
}

/* ═══════════════════════ 3. Hàng đợi công việc thống nhất ═══════════════════ */

/** Thứ tự ưu tiên: số nhỏ chạy trước. */
export const PRIORITY = {
  high: 0, // người bấm "chạy ngay" / việc đang tới hạn
  normal: 1, // mặc định
  low: 2, // việc nền có thể chờ
};

export const CREATED_BY = ["human", "ai", "schedule"];

/** Trạng thái sống → chết. `blocked` là tạm hoãn do hạn mức, sẽ quay lại `queued`. */
export const STATUSES = ["queued", "running", "blocked", "done", "failed", "dead", "cancelled"];
const LIVE_STATUSES = new Set(["queued", "running", "blocked"]);

/** Số lượt thử tối đa trước khi đánh `dead` (không hồi sinh). */
const DEFAULT_MAX_ATTEMPTS = 3;
/** Chờ bao lâu trước khi thử lại, tính theo số lượt đã thử. */
const RETRY_BACKOFF_MS = [0, 60_000, 5 * 60_000, 15 * 60_000];
/** Giữ bao nhiêu việc đã xong trong db trước khi cắt bớt (db.json không được phình). */
const KEEP_FINISHED = 500;

/**
 * Lấy kho hàng đợi, tạo lười để db.json cũ (chưa có khoá `tasks`) vẫn đọc được.
 * Không dùng `db.tasks ||= {}` ở nơi khác để tránh hai kiểu khởi tạo lệch nhau.
 */
function queue() {
  const d = getDb();
  if (!d.tasks || typeof d.tasks !== "object" || !Array.isArray(d.tasks.items)) {
    d.tasks = { items: [], seq: 0 };
  }
  return d.tasks;
}

function normalizePriority(p) {
  if (typeof p === "number" && Number.isFinite(p)) return Math.max(0, Math.min(9, Math.trunc(p)));
  if (typeof p === "string" && p in PRIORITY) return PRIORITY[p];
  return PRIORITY.normal;
}

function normalizeCreatedBy(v) {
  return CREATED_BY.includes(v) ? v : "human";
}

/**
 * Đưa một việc vào hàng đợi. Trả về bản ghi việc vừa tạo.
 *
 * @param {object} t
 * @param {string} t.kind        loại việc; phải có handler đăng ký mới chạy được
 * @param {string} t.what        mô tả tiếng Việt để người đọc hiểu (bắt buộc)
 * @param {"human"|"ai"|"schedule"} [t.createdBy="human"]
 * @param {number|string} [t.priority="normal"]
 * @param {string|null} [t.accountId]  nếu có, việc này giữ khoá kênh khi chạy
 * @param {string} [t.platform]
 * @param {object} [t.payload]   dữ liệu cho handler
 * @param {string|null} [t.notBefore]  ISO — không chạy trước mốc này
 * @param {string|null} [t.refOf]      id bản ghi gốc (postId, jobId, runId…)
 * @param {number} [t.maxAttempts]
 */
export function enqueue(t = {}) {
  const what = String(t.what || "").trim();
  if (!what) throw new Error("việc mới phải có mô tả (what)");
  const kind = String(t.kind || "").trim();
  if (!kind) throw new Error("việc mới phải có loại (kind)");

  const q = queue();
  q.seq = Number(q.seq || 0) + 1;
  const task = {
    id: id("task"),
    seq: q.seq,
    kind,
    what,
    createdBy: normalizeCreatedBy(t.createdBy),
    priority: normalizePriority(t.priority),
    accountId: t.accountId ? String(t.accountId) : null,
    platform: t.platform ? String(t.platform) : null,
    payload: t.payload && typeof t.payload === "object" ? t.payload : {},
    notBefore: t.notBefore || null,
    refOf: t.refOf || null,
    status: "queued",
    attempts: 0,
    maxAttempts: Math.max(1, Math.trunc(Number(t.maxAttempts) || DEFAULT_MAX_ATTEMPTS)),
    queuedAt: nowIso(),
    startedAt: null,
    finishedAt: null,
    result: null,
    error: null,
    blockedReason: null,
  };
  q.items.push(task);
  trimFinished(q);
  saveDb();
  return task;
}

/** Cắt bớt việc đã kết thúc, giữ KEEP_FINISHED bản ghi mới nhất. */
function trimFinished(q) {
  const finished = q.items.filter((x) => !LIVE_STATUSES.has(x.status));
  if (finished.length <= KEEP_FINISHED) return 0;
  const dropIds = new Set(finished.slice(0, finished.length - KEEP_FINISHED).map((x) => x.id));
  q.items = q.items.filter((x) => !dropIds.has(x.id));
  return dropIds.size;
}

export function getTask(taskId) {
  return queue().items.find((x) => x.id === String(taskId || "")) || null;
}

/**
 * Liệt kê việc, mới nhất trước. Mọi tham số lọc đều tuỳ chọn.
 * @param {{status?:string|string[], createdBy?:string, kind?:string,
 *          accountId?:string, live?:boolean, limit?:number}} opts
 */
export function listTasks({ status, createdBy, kind, accountId, live, limit = 100 } = {}) {
  let rows = queue().items.slice();
  if (live) rows = rows.filter((x) => LIVE_STATUSES.has(x.status));
  if (status) {
    const want = Array.isArray(status) ? status : [status];
    rows = rows.filter((x) => want.includes(x.status));
  }
  if (createdBy) rows = rows.filter((x) => x.createdBy === createdBy);
  if (kind) rows = rows.filter((x) => x.kind === kind);
  if (accountId) rows = rows.filter((x) => x.accountId === String(accountId));
  rows.reverse();
  return rows.slice(0, Math.max(1, Math.trunc(Number(limit) || 100)));
}

/** Đếm theo trạng thái / người tạo / loại — dùng cho thẻ số liệu trên UI. */
export function stats() {
  const items = queue().items;
  const byStatus = Object.fromEntries(STATUSES.map((s) => [s, 0]));
  const byCreatedBy = Object.fromEntries(CREATED_BY.map((s) => [s, 0]));
  const byKind = {};
  for (const x of items) {
    if (byStatus[x.status] !== undefined) byStatus[x.status] += 1;
    if (byCreatedBy[x.createdBy] !== undefined) byCreatedBy[x.createdBy] += 1;
    byKind[x.kind] = (byKind[x.kind] || 0) + 1;
  }
  const live = items.filter((x) => LIVE_STATUSES.has(x.status)).length;
  return {
    total: items.length,
    live,
    byStatus,
    byCreatedBy,
    byKind,
    lockedAccounts: accountLocks.size,
    at: nowIso(),
  };
}

/* ------------------------------ Bộ thực thi ------------------------------ */

/**
 * Handler theo loại việc. Module tự đăng ký, tệp này không import ngược.
 * @type {Map<string, Function>}
 */
const handlers = new Map();

/**
 * @param {string} kind
 * @param {(task:object)=>Promise<any>} fn  trả `{ ok:true, result }` hoặc ném lỗi
 */
export function registerHandler(kind, fn) {
  if (typeof fn !== "function") throw new Error(`handler "${kind}": fn phải là hàm`);
  handlers.set(String(kind), fn);
  return { kind: String(kind) };
}

export function handlerNames() {
  return [...handlers.keys()].sort();
}

/**
 * Chọn việc tiếp theo để chạy: ưu tiên số nhỏ, rồi tới hạn trước, rồi tạo trước.
 * Bỏ qua việc đang giữ account bận và việc chưa tới `notBefore`.
 * Trả `null` nếu không có việc nào chạy được.
 */
export function claimNext({ now = Date.now() } = {}) {
  const candidates = queue().items.filter((x) => {
    if (x.status !== "queued" && x.status !== "blocked") return false;
    if (x.notBefore && Date.parse(x.notBefore) > now) return false;
    if (x.accountId && accountLocks.has(x.accountId)) return false;
    return true;
  });
  if (!candidates.length) return null;
  candidates.sort(
    (a, b) =>
      a.priority - b.priority ||
      (Date.parse(a.notBefore || a.queuedAt) || 0) - (Date.parse(b.notBefore || b.queuedAt) || 0) ||
      a.seq - b.seq,
  );
  const task = candidates[0];
  task.status = "running";
  task.attempts += 1;
  task.startedAt = nowIso();
  task.blockedReason = null;
  if (task.accountId) lockAccount(task.accountId, { taskId: task.id, what: task.what });
  saveDb();
  return task;
}

/**
 * Ghi kết quả một việc. `ok:false` thì tính lượt thử lại (có giãn cách), hết lượt
 * thì `dead` — không tự hồi sinh để người vận hành thấy mà xử lý.
 */
export function finishTask(taskId, { ok, result = null, error = null, retryable = true } = {}) {
  const task = getTask(taskId);
  if (!task) return null;
  if (task.accountId) unlockAccount(task.accountId);
  task.finishedAt = nowIso();
  if (ok) {
    task.status = "done";
    task.result = result ?? null;
    task.error = null;
  } else {
    task.error = String(error || "lỗi không rõ");
    task.result = result ?? null;
    const canRetry = retryable && task.attempts < task.maxAttempts;
    if (canRetry) {
      const wait = RETRY_BACKOFF_MS[Math.min(task.attempts, RETRY_BACKOFF_MS.length - 1)];
      task.status = "queued";
      task.notBefore = new Date(Date.now() + wait).toISOString();
      task.finishedAt = null;
    } else {
      task.status = task.attempts >= task.maxAttempts ? "dead" : "failed";
    }
  }
  saveDb();
  return task;
}

/** Tạm hoãn một việc (hạn mức, kênh bận) — vẫn sống, sẽ được nhặt lại sau. */
export function blockTask(taskId, { reason, retryAfterMs = 60_000 } = {}) {
  const task = getTask(taskId);
  if (!task) return null;
  if (task.accountId) unlockAccount(task.accountId);
  task.status = "blocked";
  task.blockedReason = String(reason || "tạm hoãn");
  task.notBefore = new Date(Date.now() + Math.max(1000, Number(retryAfterMs) || 60_000)).toISOString();
  saveDb();
  return task;
}

/** Huỷ một việc. Việc đã kết thúc thì giữ nguyên (không ghi đè lịch sử). */
export function cancelTask(taskId, { reason = "người dùng huỷ" } = {}) {
  const task = getTask(taskId);
  if (!task) throw new Error("không tìm thấy việc");
  if (!LIVE_STATUSES.has(task.status)) {
    return { ok: false, reason: `việc đã kết thúc (${task.status}), không huỷ được`, task };
  }
  if (task.accountId) unlockAccount(task.accountId);
  task.status = "cancelled";
  task.error = String(reason);
  task.finishedAt = nowIso();
  saveDb();
  return { ok: true, task };
}

/**
 * Chạy tối đa `max` việc đang chờ. Đây là "worker" thật của hàng đợi: nhặt việc,
 * gọi handler, ghi kết quả. Gọi từ ticker `queue` mỗi nhịp.
 *
 * Việc không có handler KHÔNG bị đánh thất bại — nó được đánh `dead` kèm lý do
 * "chưa có bộ xử lý", vì đó là lỗi lập trình chứ không phải lỗi tạm thời.
 */
export async function drain({ max = 5 } = {}) {
  const ran = [];
  const budget = Math.max(1, Math.trunc(Number(max) || 1));
  for (let i = 0; i < budget; i += 1) {
    const task = claimNext();
    if (!task) break;
    const handler = handlers.get(task.kind);
    if (!handler) {
      if (task.accountId) unlockAccount(task.accountId);
      task.status = "dead";
      task.error = `chưa có bộ xử lý cho loại việc "${task.kind}"`;
      task.finishedAt = nowIso();
      saveDb();
      ran.push({ id: task.id, kind: task.kind, ok: false, error: task.error });
      continue;
    }
    try {
      const out = await handler(task);
      const ok = out?.ok !== false;
      const saved = finishTask(task.id, {
        ok,
        result: out?.result ?? out ?? null,
        error: out?.error ?? (ok ? null : "handler trả ok:false"),
        retryable: out?.retryable !== false,
      });
      ran.push({ id: task.id, kind: task.kind, ok, status: saved?.status });
    } catch (err) {
      const saved = finishTask(task.id, { ok: false, error: err.message, retryable: err.retryable !== false });
      ran.push({ id: task.id, kind: task.kind, ok: false, status: saved?.status, error: err.message });
      log("error", `[tasks] việc "${task.what}" lỗi: ${err.message}`);
    }
  }
  return { ran: ran.length, results: ran };
}

/** Xoá sạch hàng đợi (dùng cho test và cho nút "dọn hàng đợi"). */
export function clearQueue({ keepLive = false } = {}) {
  const q = queue();
  const before = q.items.length;
  q.items = keepLive ? q.items.filter((x) => LIVE_STATUSES.has(x.status)) : [];
  accountLocks.clear();
  saveDb();
  return { removed: before - q.items.length, left: q.items.length };
}
