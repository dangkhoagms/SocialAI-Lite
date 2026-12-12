/**
 * API Fanpage cho Claude (skill fanpage-xu-ly). Dùng chung khoá X-API-KEY với API Zalo
 * (data/claude-api.json). Chỉ mở phần Fanpage qua Graph API (src/fbgraph.js); không lộ token.
 * Đọc / soạn nháp: an toàn. Gửi trả lời, duyệt đăng bài: skill phải hỏi user trước.
 */
import { getDb, saveDb } from "./store.js";
import * as fbg from "./fbgraph.js";
import * as inbox from "./inbox.js";

const TZ = "Asia/Ho_Chi_Minh";
const vn = (iso) => (iso ? new Date(iso).toLocaleString("vi-VN", { timeZone: TZ, hour: "2-digit", minute: "2-digit", day: "2-digit", month: "2-digit" }) : "");
const fold = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/đ/g, "d").replace(/Đ/g, "D").toLowerCase().trim();

/** pageId hoặc tên Page (khớp không dấu, chứa) → id. */
export function resolvePage(ref) {
  const pages = fbg.store().pages;
  const r = String(ref || "").trim();
  if (!r) throw new Error("thiếu Page (pageId hoặc tên Page)");
  const byId = pages.find((p) => p.id === r);
  if (byId) return byId;
  const hits = pages.filter((p) => fold(p.name).includes(fold(r)));
  if (hits.length === 1) return hits[0];
  if (!hits.length) throw Object.assign(new Error(`không có Page nào tên "${r}". Có: ${pages.map((p) => p.name).join(", ") || "(chưa kết nối Page)"}`), { status: 404 });
  throw new Error(`"${r}" khớp nhiều Page: ${hits.map((p) => p.name).join(", ")} — ghi rõ hơn`);
}
const pageIds = (b) => [...(b.pageIds || []), ...(b.pages || []), ...(b.page ? [b.page] : [])].map((x) => resolvePage(x).id);
const pageName = (pid) => fbg.store().pages.find((p) => p.id === pid)?.name || pid;

const graphItems = () => (getDb().inbox || []).filter((x) => x.via === "graph");
const msg = (x) => ({
  itemId: x.id, at: x.at, atVN: vn(x.at), author: x.fromMe ? "Page" : x.author || "", fromMe: !!x.fromMe, kind: x.kind,
  text: String(x.text || "").slice(0, 1500), media: x.media?.type || "", status: x.status, suggestion: x.suggestion || "", reply: x.reply || null,
});

/** Tổng quan: Page, bình luận/tin nhắn chưa xử lý (gom theo cuộc), bài chờ duyệt, lịch sắp đăng, nhắc nick cá nhân. */
export function overview({ hours = 72, limit = 30 } = {}) {
  const since = Date.now() - Number(hours || 72) * 3600_000;
  const g = fbg.store();
  const by = new Map();
  for (const it of graphItems()) {
    if (it.fromMe || it.status !== "new" || Date.parse(it.at) < since || fbg.isOffItem(it)) continue;
    const k = `${it.pageId}|${it.kind}|${it.threadId}`;
    if (!by.has(k)) by.set(k, { pageId: it.pageId, page: pageName(it.pageId), kind: it.kind, threadId: it.threadId, name: it.kind === "message" ? it.chatTitle || it.author : it.author, url: it.url || "", postText: it.postText || "", unread: 0, messages: [] });
    const t = by.get(k);
    t.unread++;
    t.messages.push(msg(it));
  }
  const threads = [...by.values()].map((t) => { t.messages.sort((a, b) => String(a.at).localeCompare(String(b.at))); t.last = t.messages.at(-1).at; t.messages = t.messages.slice(-6); return t; })
    .sort((a, b) => String(b.last).localeCompare(String(a.last))).slice(0, Math.min(100, Number(limit) || 30));
  const now = Date.now();
  return {
    pages: g.pages.map((p) => ({ id: p.id, name: p.name, enabled: p.enabled !== false, mode: p.mode || "duyet", modeLabel: fbg.PAGE_MODES[p.mode || "duyet"], followers: p.fanCount, lastPoll: p.pollAt || null, error: p.error || p.pollError || "" })),
    threads, totalThreads: by.size,
    review: g.posts.filter((x) => x.status === "review").map(postView),
    upcoming: g.posts.filter((x) => ["approved", "scheduled"].includes(x.status) && x.scheduledAt && Date.parse(x.scheduledAt) > now).sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt)).slice(0, 10).map(postView),
    failed: g.posts.filter((x) => ["failed", "partial"].includes(x.status)).slice(0, 10).map(postView),
    personalDue: g.personal.filter((x) => x.status === "draft" && x.remindAt && Date.parse(x.remindAt) <= now).map((x) => ({ id: x.id, remindAt: x.remindAt, text: x.text })),
  };
}

/** Quét ngay mọi Page đang bật rồi trả tổng quan. */
export async function fresh(opts = {}) {
  const sync = {};
  for (const p of fbg.store().pages.filter((x) => x.enabled !== false && x.token)) {
    sync[p.name] = await fbg.pollPage(p.id).then((n) => ({ added: n }), (e) => ({ error: e.message }));
  }
  return { ...overview(opts), sync };
}

export function thread({ itemId, pageId, threadId, limit = 40 }) {
  let list;
  if (itemId) {
    const it = graphItems().find((x) => x.id === itemId);
    if (!it) throw Object.assign(new Error("không tìm thấy tin Fanpage này"), { status: 404 });
    ({ pageId, threadId } = it);
  }
  if (!pageId || !threadId) throw new Error("cần itemId, hoặc pageId + threadId");
  list = graphItems().filter((x) => x.pageId === String(pageId) && String(x.threadId) === String(threadId)).sort((a, b) => String(a.at).localeCompare(String(b.at)));
  if (!list.length) throw new Error("không có tin nào của cuộc này");
  const f = list[0];
  return { pageId, page: pageName(pageId), kind: f.kind, threadId, url: f.url || "", postText: f.postText || "", messages: list.slice(-Math.min(200, Number(limit) || 40)).flatMap((x) => [msg(x), ...(x.reply ? [{ at: x.reply.at, atVN: vn(x.reply.at), author: "Page", fromMe: true, text: x.reply.text }] : [])]) };
}

const graphItem = (itemId) => {
  const it = graphItems().find((x) => x.id === itemId);
  if (!it) throw Object.assign(new Error("không tìm thấy tin Fanpage này"), { status: 404 });
  return it;
};
export async function reply(itemId, text) { graphItem(itemId); return msg(await inbox.sendReply(itemId, text)); }
export async function suggest(itemId) { graphItem(itemId); return msg(await inbox.suggestReply(itemId)); }
export function setStatus(itemId, status) {
  const it = graphItem(itemId);
  if (!["new", "read", "replied", "ignored"].includes(status)) throw new Error("status chỉ nhận new, read, replied, ignored");
  it.status = status;
  saveDb();
  return msg(it);
}

/* --------------------------------- bài viết --------------------------------- */

function postView(x) {
  return { id: x.id, status: x.status, pages: x.pageIds.map(pageName), scheduledAt: x.scheduledAt, scheduledVN: vn(x.scheduledAt), format: x.format, media: (x.media || []).length, text: String(x.text || "").slice(0, 2000), error: x.error || "",
    links: Object.entries(x.results || {}).filter(([, r]) => r.url).map(([pid, r]) => ({ page: pageName(pid), url: r.url, status: r.status })) };
}
export function listPosts({ status = "" } = {}) {
  return fbg.store().posts.filter((x) => !status || x.status === status).slice(0, 50).map(postView);
}
/** AI viết bài → nháp CHỜ DUYỆT (chưa đăng). */
export async function draft(b = {}) {
  return postView(await fbg.draftPost({ topic: b.topic, pageIds: pageIds(b), scheduledAt: b.scheduledAt || null, extra: b.extra || "", format: b.format || "post", status: "review" }));
}
/** Claude tự viết nội dung → nháp CHỜ DUYỆT. Ảnh/video: chỉ link https. */
export function create(b = {}) {
  return postView(fbg.createPost({ text: b.text, link: b.link, media: b.media, format: b.format, pageIds: pageIds(b), scheduledAt: b.scheduledAt || null, firstComment: b.firstComment, topic: b.topic, status: "review" }));
}
export function edit(postId, b = {}) {
  const patch = { ...b };
  if (b.pages || b.page || b.pageIds) patch.pageIds = pageIds(b);
  delete patch.pages; delete patch.page;
  return postView(fbg.updatePost(postId, patch));
}
/** Duyệt = cho phép đăng (ngay hoặc đúng giờ hẹn). Skill phải hỏi user trước. */
export const approve = (postId, text) => postView(fbg.approvePost(postId, { text }));
export const remove = (postId) => fbg.deletePost(postId);
export const retry = (postId) => postView(fbg.retryPost(postId));

/* --------------------------------- số liệu --------------------------------- */

function insightView(pid, ins) {
  if (!ins) return { page: pageName(pid), empty: true };
  return {
    page: pageName(pid), at: ins.at,
    metrics: Object.fromEntries(Object.values(ins.metrics || {}).map((m) => [m.label, m.total])),
    topHours: ins.topHours || [], bestDays: (ins.days || []).filter((d) => d.posts).sort((a, b) => b.avg - a.avg).slice(0, 2).map((d) => ["CN", "T2", "T3", "T4", "T5", "T6", "T7"][d.day]),
    posts: ins.posts?.length || 0,
    top: [...(ins.posts || [])].sort((a, b) => b.score - a.score).slice(0, 5).map((p) => ({ score: p.score, reactions: p.reactions, comments: p.comments, shares: p.shares, reach: p.reach, at: p.at, url: p.url, text: p.message.slice(0, 160) })),
    insight: ins.insight || "", ideas: ins.suggestions || [], errors: ins.errors || [],
  };
}
export async function insights(ref, { refresh = false } = {}) {
  const p = resolvePage(ref);
  const ins = refresh ? await fbg.refreshInsights(p.id) : fbg.store().insights[p.id];
  return insightView(p.id, ins);
}
export async function ideas(ref) { const p = resolvePage(ref); return insightView(p.id, await fbg.suggestNext(p.id)); }
export async function ideaDraft(ref, ideaId) { const p = resolvePage(ref); return postView(await fbg.ideaToDraft(p.id, ideaId)); }

/* ------------------------------- nick cá nhân ------------------------------- */

export async function personal(b = {}) {
  if (b.topic) return fbg.draftPost({ topic: b.topic, personal: true, scheduledAt: b.remindAt || null, extra: b.extra || "" });
  return fbg.addPersonal({ text: b.text, remindAt: b.remindAt || null });
}
export const personalDone = (pid) => fbg.updatePersonal(pid, { status: "done" });

/* -------------------------------- cài đặt Page -------------------------------- */
export function setPage(ref, b = {}) {
  const p = resolvePage(ref);
  const patch = {};
  if (b.mode !== undefined) patch.mode = b.mode;
  if (b.voice !== undefined) patch.voice = b.voice;
  if (b.enabled !== undefined) patch.enabled = b.enabled;
  return fbg.updatePage(p.id, patch);
}

/* ------------------------- tăng tương tác + bộ não ------------------------- */

/** Bản đề xuất tăng tương tác. refresh=true: lấy lại số liệu và cho AI viết lại; không có bản cũ thì tự viết. */
export async function growth(ref, { refresh = false } = {}) {
  const p = resolvePage(ref);
  const r = !refresh && fbg.getGrowth(p.id);
  return r || fbg.growthReport(p.id, { refresh });
}
export async function growthRun(ref, actionId) { const p = resolvePage(ref); return fbg.runGrowthAction(p.id, actionId); }

/** Trạng thái bộ não của mọi Page. */
export function brain() {
  return fbg.store().pages.map((p) => ({ page: p.name, id: p.id, mode: p.mode || "duyet", ...fbg.state().pages.find((x) => x.id === p.id).brain }));
}
/** Bật/tắt và chỉnh bộ não. autoPublish=true: bài đăng không chờ duyệt (skill phải hỏi user). */
export function setBrain(ref, b = {}) { const p = resolvePage(ref); const { page, ...patch } = b; return fbg.setBrain(p.id, patch).brain; }
export async function runBrain(ref) { const p = resolvePage(ref); return fbg.runBrain(p.id, { force: true }); }

/* ------------------------------- truyện dài kỳ ------------------------------- */
const st = () => import("./fbstory.js");
const brief = (s) => ({ id: s.id, title: s.title, page: s.page, status: s.status, genre: s.genre, episodes: s.episodes, written: s.eps.filter((e) => e.text).length, perWeek: s.perWeek, hour: s.hour, interactive: s.interactive, auto: s.auto, video: s.video,
  logline: s.bible?.logline, eps: s.eps.map((e) => ({ n: e.n, title: e.title, at: e.at, postStatus: e.postStatus, url: e.url, votes: e.votes, choice: e.choice, summary: e.summary, video: e.video, youtube: e.yt ? { status: e.yt.status, long: e.yt.long?.url || e.yt.long?.status || "", short: e.yt.short?.url || e.yt.short?.status || "" } : null, approved: !!e.approved })), next: s.outline.find((o) => !s.eps.some((e) => e.n === o.n && e.text)) || null, log: (s.log || []).slice(0, 5) });
export async function seriesList() { return (await st()).listSeries().map(brief); }
export async function seriesGet(sid) { return (await st()).getSeries(sid); }
export async function seriesCreate(b = {}) { const m = await st(); return brief(m.seriesView(await m.createSeries({ ...b, pageId: b.page || b.pageId ? resolvePage(b.page || b.pageId).id : "" }))); }
export async function seriesUpdate(sid, b = {}) { const m = await st(); return brief(m.seriesView(m.updateSeries(sid, b))); }
export async function seriesApprove(sid, n) { const m = await st(); return brief(await m.approveEpisode(sid, n)); }
export async function seriesWrite(sid) { const m = await st(); await m.writeEpisode(sid); return brief(m.getSeries(sid)); }
