import { getDb, saveDb, log } from "./store.js";
import { addActivity, asActor } from "./activity.js";
import { nowIso } from "./util.js";
import * as tasks from "./tasks.js";
import { createPost as browserPost, createReel, createStory, createComment, createThreadsPost, jitter } from "./browser.js";
import { checkAccount, recordAction, noteFailure } from "./guard.js";

/**
 * Publishes due posts. One browser job at a time (FB dislikes parallel sessions
 * on one account), random gap between targets. Each target keeps its own result
 * so a failed group can be retried without re-posting to the others.
 *
 * post.results[tKey] = { status: "ok"|"pending"|"failed"|"running", at, error?, url?, shot? }
 * post.status: scheduled → publishing → published | partial | failed
 */
const TICK_MS = 30_000;
let busy = false;
let timer = null;

export const tKey = (t) => `${t.accountId}:${t.type}:${t.targetId}`;

function headless() {
  return getDb().settings.browserHeadless !== false;
}

async function publishTarget(post, t) {
  const account = getDb().accounts.find((a) => a.id === t.accountId);
  if (!account) throw new Error("tài khoản đã bị xoá");
  if (account.platform === "threads" || t.type === "threads") return publishThreads(post, t, account);
  if (account.platform !== "facebook") throw new Error(`chưa hỗ trợ đăng lên ${account.platform}`);
  // Hạn mức an toàn dùng chung với chiến dịch / chăm khách / trợ lý AI.
  // Kiểm tra TRƯỚC khi mở trình duyệt để không tốn một phiên vô ích.
  checkAccount(account.id);
  const kind = post.kind === "comment" ? "comment" : "post";
  let r;
  try {
    if (post.kind === "comment") {
      r = await createComment(account, post.postUrl, { text: post.content, actAs: t.type === "page" ? t.targetId : "", headless: headless() });
    } else {
      if (t.type === "instagram") throw new Error("chưa hỗ trợ Instagram");
      const where = { type: t.type, targetId: t.targetId };
      if (post.format === "reel") r = await createReel(account, where, { text: post.content, media: post.media, headless: headless() });
      else if (post.format === "story") r = await createStory(account, where, { text: post.content, media: post.media, headless: headless() });
      else r = await browserPost(account, { type: t.type, targetId: t.targetId }, { text: post.content, media: post.media, link: post.link, background: post.format === "background" ? post.background || 1 : 0, headless: headless() });
    }
  } catch (err) {
    addActivity({ type: kind, status: "failed", accountId: account.id, url: post.postUrl, target: t.targetName || t.groupName || t.type, text: post.content, error: err.message });
    // Facebook vừa chặn/checkpoint → cho tài khoản nghỉ 24 giờ.
    noteFailure(account.id, err);
    throw err;
  }
  // Ghi nhận lượt đã dùng (bài chờ duyệt thì chưa tính — chưa thực sự đăng).
  if (!r?.pending) {
    recordAction(account.id, r?.url || post.postUrl || `${t.type}:${t.targetId}`, { comment: post.kind === "comment", kind, log: { type: kind, target: t.targetName || t.groupName || t.type, text: post.content, ...(post.source && post.source !== "user" ? { by: "ai", note: `Nguồn: ${post.source}` } : {}) } });
  } else {
    addActivity({ type: kind, status: "pending", accountId: account.id, url: post.postUrl, target: t.targetName || t.groupName || t.type, text: post.content, note: "Bài đã gửi, đang chờ admin nhóm duyệt" });
  }
  return r;
}

/** Threads: cùng hạn mức an toàn + Lịch sử hoạt động như bài Facebook. */
async function publishThreads(post, t, account) {
  if (account.platform !== "threads") throw new Error("bài Threads phải chọn tài khoản Threads");
  checkAccount(account.id);
  let r;
  try {
    r = await createThreadsPost(account, { text: post.content, media: post.media, headless: headless() });
  } catch (err) {
    addActivity({ type: "post", status: "failed", accountId: account.id, target: "Threads", text: post.content, error: err.message });
    noteFailure(account.id, err);
    throw err;
  }
  recordAction(account.id, r?.url || `threads:${account.id}`, { kind: "post", log: { type: "post", target: "Threads", text: post.content, ...(post.source && post.source !== "user" ? { by: "ai", note: `Nguồn: ${post.source === "cover" ? "Radar Threads" : post.source}` } : {}) } });
  return r;
}

/** Run one post. `onlyFailed` = retry targets that didn't succeed. */
export async function publishPost(postId, { onlyFailed = false } = {}) {
  const post = getDb().posts.find((p) => p.id === postId);
  if (!post) throw new Error("không tìm thấy bài viết");
  post.results ||= {};
  post.status = "publishing";
  saveDb();
  const todo = post.targets.filter((t) => !onlyFailed || !["ok", "pending"].includes(post.results[tKey(t)]?.status));
  for (const [i, t] of todo.entries()) {
    const k = tKey(t);
    post.results[k] = { status: "running", at: nowIso() };
    saveDb();
    try {
      const r = await publishTarget(post, t);
      post.results[k] = { status: r.pending ? "pending" : "ok", at: nowIso(), url: r.url || "" };
      log("info", `Đã đăng lên ${t.targetName || t.type}${r.pending ? " (chờ duyệt)" : ""}`);
    } catch (err) {
      const skip = err.limit === true;
      post.results[k] = {
        status: skip ? "skipped" : "failed",
        at: nowIso(),
        error: err.message,
        shot: err.shot ? String(err.shot).split("/data/")[1] || "" : "",
      };
      log(skip ? "warn" : "error", `${skip ? "Tạm hoãn" : "Đăng lên"} ${t.targetName || t.type}: ${err.message}`);
    }
    saveDb();
    if (i < todo.length - 1) await jitter(20_000, 45_000);
  }
  const rs = post.targets.map((t) => post.results[tKey(t)]?.status);
  const good = rs.filter((s) => s === "ok" || s === "pending").length;
  const skipped = rs.filter((s) => s === "skipped").length;
  if (skipped > 0 && good === 0) {
    // Tất cả đều bị hoãn vì hạn mức an toàn → để bài quay lại hàng chờ,
    // tự đăng khi tài khoản có lượt trở lại (không đánh dấu là lỗi).
    post.status = "scheduled";
    post.note = "Tạm hoãn: tài khoản đã chạm hạn mức an toàn trong giờ/ngày. Bài sẽ tự đăng lại khi có lượt.";
    post.retryAfter = new Date(Date.now() + 10 * 60_000).toISOString();
    saveDb();
    log("warn", `Tạm hoãn đăng "${(post.content || "").slice(0, 40)}" — chạm hạn mức an toàn của tài khoản`);
    return post;
  }
  post.status = good === rs.length ? "published" : good ? "partial" : "failed";
  post.note = skipped ? `Tạm hoãn ${skipped}/${rs.length} nơi vì chạm hạn mức an toàn.` : "";
  delete post.retryAfter;
  post.publishedAt = nowIso();
  saveDb();
  return post;
}

const queue = [];
function enqueue(fn) {
  queue.push(fn);
  drain();
}
async function drain() {
  if (busy) return;
  busy = true;
  try {
    while (queue.length) await queue.shift()().catch((e) => log("error", `Hàng chờ: ${e.message}`));
  } finally {
    busy = false;
  }
}

const queued = new Set();
export function queuePost(postId, opts) {
  if (queued.has(postId)) return { queued: true };
  queued.add(postId);
  enqueue(() => publishPost(postId, opts).finally(() => queued.delete(postId)));
  return { queued: true };
}
export const enqueueTask = enqueue;
export const queueState = () => ({ busy, waiting: queue.length });

export function tick() { return asActor("lich", tickInner); }
function tickInner() {
  const now = Date.now();
  for (const p of getDb().posts || []) {
    if (p.status !== "scheduled" || !p.scheduledAt) continue;
    if (Date.parse(p.scheduledAt) > now) continue;
    if (p.retryAfter && Date.parse(p.retryAfter) > now) continue; // đang chờ hạn mức hồi
    queuePost(p.id, { onlyFailed: !!p.retryOnly });
  }
}

export function startPublisher() {
  // Anything stuck mid-publish after a restart goes back to the queue as retry.
  for (const p of getDb().posts || []) if (p.status === "publishing") { p.status = "scheduled"; p.retryOnly = true; }
  saveDb();
  // Nhịp do src/tasks.js giữ (một vòng lặp duy nhất cho cả app).
  tasks.registerTicker("publisher", TICK_MS, tick);
  // Đăng sớm một lượt để bài quá hạn không phải chờ hết nhịp đầu.
  setTimeout(tick, 3000);
}
