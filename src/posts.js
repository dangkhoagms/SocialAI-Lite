import { getDb, saveDb, log } from "./store.js";
import { id, nowIso } from "./util.js";

/**
 * Scheduled posts and comments (the calendar's data).
 *
 * kind:    "post" (new post on a profile/group) | "comment" (reply on a post URL)
 * targets: [{ accountId, groupId?, groupName? }] — one entry per place to publish
 * status:  "draft" | "review" (AI soạn, chờ người duyệt) | "scheduled" | "published" | "failed"
 *
 * Publishing is done by publisher.js (real browser), which fills post.results.
 */
const KINDS = new Set(["post", "comment"]);
const FORMATS = new Set(["status", "photo", "video", "link", "background", "reel", "story"]);
const STATUSES = new Set(["draft", "review", "scheduled", "publishing", "published", "partial", "failed"]);
const MAX_MEDIA_BYTES = 40 * 1024 * 1024;

function db() {
  const d = getDb();
  d.posts ||= [];
  return d;
}

function clean(input, prev = {}) {
  const kind = input.kind ?? prev.kind ?? "post";
  if (!KINDS.has(kind)) throw new Error("kind không hợp lệ");
  const content = String(input.content ?? prev.content ?? "").trim();
  const media = Array.isArray(input.media) ? input.media : prev.media || [];
  if (!content && !media.length && !input.link && !prev.link) throw new Error("bài viết đang trống");
  const size = media.reduce((n, m) => n + String(m.dataUrl || "").length * 0.75, 0);
  if (size > MAX_MEDIA_BYTES) throw new Error("ảnh đính kèm quá lớn (tối đa ~40MB tổng)");

  const TYPES = new Set(["profile", "page", "group", "instagram", "threads"]);
  const targets = (Array.isArray(input.targets) ? input.targets : prev.targets || []).map((t) => {
    const type = TYPES.has(t.type) ? t.type : t.groupId ? "group" : "profile";
    return {
      accountId: String(t.accountId || ""),
      type,
      targetId: String(t.targetId || t.groupId || ""),
      targetName: String(t.targetName || t.groupName || ""),
      picture: String(t.picture || ""),
      // kept for older readers
      groupId: type === "group" ? String(t.targetId || t.groupId || "") : "",
      groupName: type === "group" ? String(t.targetName || t.groupName || "") : "",
    };
  });
  if (!targets.length || targets.some((t) => !t.accountId)) throw new Error("chưa chọn kênh để đăng");
  const accounts = new Set(getDb().accounts.map((a) => a.id));
  if (targets.some((t) => !accounts.has(t.accountId))) throw new Error("kênh không tồn tại");
  const plat = new Map(getDb().accounts.map((a) => [a.id, a.platform]));
  // Bài hỏng cũ vẫn sửa được ghi chú; chỉ chặn khi tạo mới hoặc chọn lại nơi đăng.
  if (!prev.id || input.targets) for (const t of targets) {
    if (t.type === "instagram" || !["facebook", "threads"].includes(plat.get(t.accountId))) throw new Error(`Chưa đăng được lên ${t.type === "instagram" ? "instagram" : plat.get(t.accountId)} — hãy chọn kênh Facebook hoặc Threads`);
  }
  // Tài khoản Threads chỉ có một nơi đăng: chính tài khoản đó.
  const thAcc = new Set(getDb().accounts.filter((a) => a.platform === "threads").map((a) => a.id));
  for (const t of targets) if (thAcc.has(t.accountId)) Object.assign(t, { type: "threads", targetId: "", groupId: "", groupName: "" });
  if (targets.some((t) => t.type === "threads" && !thAcc.has(t.accountId))) throw new Error("nơi đăng Threads phải là tài khoản Threads");

  const format = input.format ?? prev.format ?? (media.length ? "photo" : "status");
  if (!FORMATS.has(format)) throw new Error("loại bài không hợp lệ");
  const link = String(input.link ?? prev.link ?? "").trim();
  if (format === "link" && !/^https?:\/\//.test(link)) throw new Error("bài dạng liên kết cần một link http(s)");
  if (["photo", "reel", "story", "video"].includes(format) && !media.length) throw new Error("loại bài này cần ít nhất một ảnh/video");
  const background = format === "background" ? Math.min(8, Math.max(1, parseInt(input.background ?? prev.background ?? 1, 10) || 1)) : 0;
  if (format === "background") {
    if (media.length) throw new Error("bài chữ nền màu không kèm ảnh/video được (Facebook không cho)");
    if (!content.trim()) throw new Error("bài chữ nền màu cần có nội dung");
    if (content.length > 130) throw new Error(`chữ nền màu chỉ nhận tối đa 130 ký tự (đang ${content.length}) — Facebook tự bỏ nền nếu dài hơn`);
  }
  // Threads: chỉ chữ hoặc chữ + ảnh, tối đa 500 ký tự.
  if (targets.some((t) => t.type === "threads")) {
    if (kind !== "post") throw new Error("Threads chỉ hỗ trợ đăng bài mới");
    if (!["status", "photo"].includes(format)) throw new Error("Threads chỉ đăng được bài chữ hoặc chữ + ảnh");
    if ([...content].length > 500) throw new Error(`bài Threads tối đa 500 ký tự (đang ${[...content].length})`);
  }
  const postUrl = String(input.postUrl ?? prev.postUrl ?? "").trim();
  if (kind === "comment" && !/^https:\/\/(www|m|web)\.facebook\.com\//.test(postUrl)) {
    throw new Error("bình luận cần link bài viết Facebook");
  }

  const scheduledAt = input.scheduledAt ?? prev.scheduledAt ?? null;
  if (scheduledAt && Number.isNaN(Date.parse(scheduledAt))) throw new Error("giờ hẹn không hợp lệ");
  let status = input.status ?? prev.status ?? (scheduledAt ? "scheduled" : "draft");
  if (!STATUSES.has(status)) throw new Error("status không hợp lệ");
  if (status === "scheduled" && !scheduledAt) throw new Error("chưa chọn giờ hẹn");

  return {
    kind,
    format: kind === "comment" ? "status" : format,
    link: format === "link" ? link : "",
    background: kind === "comment" ? 0 : background,
    content,
    media: media.map((m) => ({ name: String(m.name || "anh"), type: String(m.type || ""), dataUrl: String(m.dataUrl || "") })),
    targets,
    postUrl: kind === "comment" ? postUrl : "",
    scheduledAt: scheduledAt ? new Date(scheduledAt).toISOString() : null,
    status,
    source: input.source ?? prev.source ?? "user",
  };
}

export function listPosts({ from, to } = {}) {
  const lo = from ? Date.parse(from) : -Infinity;
  const hi = to ? Date.parse(to) : Infinity;
  return db()
    .posts.filter((p) => {
      if (!p.scheduledAt) return true;
      const t = Date.parse(p.scheduledAt);
      return t >= lo && t < hi;
    })
    .sort((a, b) => String(a.scheduledAt || "").localeCompare(String(b.scheduledAt || "")));
}

export function createPost(input) {
  const post = { id: id("post"), ...clean(input), createdAt: nowIso(), updatedAt: nowIso() };
  db().posts.push(post);
  saveDb();
  log("info", `${post.kind === "comment" ? "Bình luận" : "Bài viết"} mới (${post.status}) cho ${post.targets.length} nơi`);
  return post;
}

export function updatePost(postId, patch) {
  const d = db();
  const post = d.posts.find((p) => p.id === postId);
  if (!post) throw new Error("không tìm thấy bài viết");
  if (post.status === "publishing") throw new Error("bài đang được đăng, đợi xong rồi sửa");
  const next = clean(patch, post);
  // Re-scheduling an edited post starts its results over.
  if (next.status === "scheduled" && patch.content !== undefined) { delete post.results; delete post.retryOnly; }
  Object.assign(post, next, { updatedAt: nowIso() });
  saveDb();
  return post;
}

export function deletePost(postId) {
  const d = db();
  const before = d.posts.length;
  d.posts = d.posts.filter((p) => p.id !== postId);
  if (d.posts.length === before) throw new Error("không tìm thấy bài viết");
  saveDb();
  return { ok: true };
}
