import { isSale } from "./edition.js";
import crypto from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import fs from "node:fs";
import path from "node:path";
import { getDb, saveDb, log } from "./store.js";
import { id, nowIso, maskSecret } from "./util.js";
import { MEDIA_DIR } from "./revid.js";
import * as fin from "./niche-finance.js";
import * as hv from "./hookvideo.js";
import * as mem from "./brain-memory.js";

/**
 * Fanpage qua Graph API chính thức của Meta — nhiều Page, một chỗ.
 *
 *  - Kết nối: Meta App của bạn (App ID + App Secret) → đăng nhập Facebook (OAuth) hoặc dán
 *    User Access Token → đổi sang token dài hạn (60 ngày) → /me/accounts lấy mọi Page bạn
 *    quản lý kèm Page token (token Page lấy từ user token dài hạn thì không hết hạn).
 *  - Đăng bài: AI soạn theo chủ đề/lịch → bạn duyệt → đăng lên một hay nhiều Page. Hẹn giờ
 *    từ 11 phút tới 29 ngày thì giao cho Facebook tự đăng (app tắt vẫn đăng); gần hơn thì app
 *    tự đăng khi tới giờ. Hỗ trợ chữ/link, ảnh (1 hoặc nhiều), video, Reels.
 *  - Hộp thư: bình luận + Messenger của Page về chung Hộp thư (platform "facebook", via
 *    "graph"). Mỗi Page chọn: chỉ đọc / AI soạn tôi duyệt / tự trả lời câu hỏi thường gặp /
 *    AI tự trả lời.
 *  - Số liệu: chỉ số Page 28 ngày, tương tác từng bài, giờ đăng hiệu quả, AI gợi ý bài tiếp.
 *  - Nick cá nhân: Facebook không có API đăng lên trang cá nhân → AI soạn nháp + nhắc giờ,
 *    bạn tự bấm đăng.
 *
 * Token không bao giờ được trả về trình duyệt. Mọi request kèm appsecret_proof khi có secret.
 */

export const GRAPH_VERSION = "v23.0";
const GRAPH = "https://graph.facebook.com";
const GRAPH_VIDEO = "https://graph-video.facebook.com";
export const SCOPES = [
  "pages_show_list", "pages_read_engagement", "pages_manage_posts", "pages_read_user_content",
  "pages_manage_engagement", "pages_messaging", "read_insights", "business_management",
];
export const PAGE_MODES = { doc: "Chỉ đọc", duyet: "AI soạn, tôi duyệt", faq: "Tự trả lời câu hỏi thường gặp", "tu-dong": "AI tự trả lời" };
const TZ = "Asia/Ho_Chi_Minh";
const MIN_NATIVE = 11 * 60_000;           // Facebook nhận hẹn giờ từ 10 phút trở lên
const MAX_NATIVE = 29 * 24 * 3600_000;    // và tối đa 30 ngày
const POLL_MS = 3 * 60_000;
const AUTO_PER_HOUR = 30;

/* --------------------------------- dữ liệu --------------------------------- */

export function store() {
  const d = getDb();
  d.fbGraph ||= {};
  const g = d.fbGraph;
  g.app ||= { appId: "", appSecret: "" };
  g.connections ||= [];
  g.pages ||= [];
  g.faq ||= [];
  g.posts ||= [];
  g.plans ||= [];
  g.insights ||= {};
  g.personal ||= [];
  return g;
}
const page = (pid) => store().pages.find((p) => p.id === String(pid));
export const getPage = page;
/** Tin của Page đã tắt: ẩn khỏi Hộp thư, Chờ duyệt và API cho Claude. */
export function isOffItem(it) { if (it?.via !== "graph") return false; const p = page(it.pageId); return !p || p.enabled === false; }
export const accountIdOf = (pid) => `fbp_${pid}`;
export const pageIdOf = (accId) => (String(accId || "").startsWith("fbp_") ? String(accId).slice(4) : "");

/* ------------------------------- Graph client ------------------------------- */

function proof(token) {
  const s = store().app.appSecret;
  return s && token ? crypto.createHmac("sha256", s).update(token).digest("hex") : "";
}

export class GraphError extends Error {
  constructor(msg, { code, sub, status } = {}) { super(msg); this.code = code; this.sub = sub; this.status = status; }
}

const FRIENDLY = {
  190: "token hết hạn hoặc bị thu hồi — kết nối lại Facebook",
  10: "thiếu quyền — kết nối lại và cấp đủ quyền cho app",
  200: "thiếu quyền — kết nối lại và cấp đủ quyền cho app",
  4: "đang giới hạn số lượt gọi, thử lại sau ít phút",
  17: "đang giới hạn số lượt gọi, thử lại sau ít phút",
  32: "Page đang bị giới hạn số lượt gọi, thử lại sau",
  368: "tạm chặn hành động này vì nghi spam",
  551: "người này không nhận tin nhắn từ Page",
};

/** Gọi Graph API. params → query (GET/DELETE) hoặc body form (POST). form: FormData cho upload file. */
export async function graph(method, p, { token, params = {}, form, host = GRAPH } = {}) {
  const url = new URL(`${host}/${GRAPH_VERSION}/${String(p).replace(/^\//, "")}`);
  const auth = {};
  if (token) { auth.access_token = token; const ap = proof(token); if (ap) auth.appsecret_proof = ap; }
  let body;
  if (method === "GET" || method === "DELETE") {
    for (const [k, v] of Object.entries({ ...params, ...auth })) if (v !== undefined && v !== null) url.searchParams.set(k, typeof v === "object" ? JSON.stringify(v) : String(v));
  } else if (form) {
    for (const [k, v] of Object.entries({ ...params, ...auth })) if (v !== undefined && v !== null) form.append(k, typeof v === "object" ? JSON.stringify(v) : String(v));
    body = form;
  } else {
    const f = new URLSearchParams();
    for (const [k, v] of Object.entries({ ...params, ...auth })) if (v !== undefined && v !== null) f.set(k, typeof v === "object" ? JSON.stringify(v) : String(v));
    body = f;
  }
  const r = await fetch(url, { method, body, redirect: "error", signal: AbortSignal.timeout(form ? 300_000 : 30_000) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) {
    const e = j.error || {};
    const msg = e.error_user_msg || FRIENDLY[e.code] || e.message || `HTTP ${r.status}`;
    throw new GraphError(`Facebook: ${msg}`, { code: e.code, sub: e.error_subcode, status: r.status });
  }
  return j;
}

/** GET có phân trang: gom tối đa `max` phần tử. */
async function graphAll(p, { token, params, max = 200 }) {
  let res = await graph("GET", p, { token, params: { limit: 100, ...params } });
  const out = [...(res.data || [])];
  while (res.paging?.next && out.length < max) {
    const next = new URL(res.paging.next);
    const after = next.searchParams.get("after");
    if (!after) break;
    res = await graph("GET", p, { token, params: { limit: 100, ...params, after } });
    out.push(...(res.data || []));
  }
  return out.slice(0, max);
}

/* --------------------------------- Kết nối --------------------------------- */

export function setApp({ appId, appSecret } = {}) {
  const g = store();
  if (appId !== undefined) {
    appId = String(appId).trim();
    if (appId && !/^\d{5,20}$/.test(appId)) throw new Error("App ID là một dãy số (xem ở developers.facebook.com → App của bạn)");
    g.app.appId = appId;
  }
  if (appSecret !== undefined && String(appSecret) !== maskSecret(g.app.appSecret) && !String(appSecret).includes("…")) {
    appSecret = String(appSecret).trim();
    if (appSecret && !/^[0-9a-f]{32}$/i.test(appSecret)) throw new Error("App Secret là chuỗi 32 ký tự (Cài đặt ứng dụng → Thông tin cơ bản)");
    g.app.appSecret = appSecret;
  }
  saveDb();
  log("info", "Fanpage API: đã lưu cấu hình Meta App");
  return state();
}

export const redirectUri = (port = getDb().settings.port || 8789) => `http://localhost:${port}/api/fbgraph/oauth/callback`;

const oauthStates = new Map(); // state -> at
export function oauthStart() {
  const { appId, appSecret } = store().app;
  if (!appId || !appSecret) throw new Error("nhập App ID và App Secret trước");
  for (const [k, at] of oauthStates) if (Date.now() - at > 15 * 60_000) oauthStates.delete(k);
  const st = crypto.randomBytes(16).toString("hex");
  oauthStates.set(st, Date.now());
  const u = new URL(`https://www.facebook.com/${GRAPH_VERSION}/dialog/oauth`);
  u.searchParams.set("client_id", appId);
  u.searchParams.set("redirect_uri", redirectUri());
  u.searchParams.set("state", st);
  u.searchParams.set("response_type", "code");
  u.searchParams.set("scope", SCOPES.join(","));
  return { url: u.toString(), redirectUri: redirectUri() };
}

export async function oauthCallback(query) {
  const st = query.get("state") || "";
  if (!oauthStates.has(st)) throw new Error("phiên đăng nhập hết hạn hoặc không hợp lệ — bấm Kết nối lại");
  oauthStates.delete(st);
  if (query.get("error")) throw new Error(query.get("error_description") || "bạn đã huỷ đăng nhập Facebook");
  const code = query.get("code");
  if (!code) throw new Error("Facebook không trả mã đăng nhập");
  const { appId, appSecret } = store().app;
  const short = await graph("GET", "oauth/access_token", { params: { client_id: appId, client_secret: appSecret, redirect_uri: redirectUri(), code } });
  return connectWithToken(short.access_token);
}

/** Dán User Access Token (vd từ Graph API Explorer) hoặc token từ OAuth. */
export async function connectWithToken(token) {
  token = String(token || "").trim();
  if (!/^EA[A-Za-z0-9]{20,}$/.test(token)) throw new Error("token không đúng dạng (bắt đầu bằng EA…)");
  const g = store();
  let expiresAt = null;
  if (g.app.appId && g.app.appSecret) {
    try {
      const long = await graph("GET", "oauth/access_token", { params: { grant_type: "fb_exchange_token", client_id: g.app.appId, client_secret: g.app.appSecret, fb_exchange_token: token } });
      token = long.access_token;
      expiresAt = long.expires_in ? new Date(Date.now() + long.expires_in * 1000).toISOString() : null;
    } catch (e) { log("error", `Fanpage API: không đổi được token dài hạn: ${e.message}`); }
  } else {
    expiresAt = new Date(Date.now() + 3600_000).toISOString(); // token ngắn hạn ~1 giờ
  }
  const me = await graph("GET", "me", { token, params: { fields: "id,name" } });
  let conn = g.connections.find((c) => c.fbUserId === me.id);
  if (!conn) { conn = { id: id("fbc"), fbUserId: me.id, connectedAt: nowIso() }; g.connections.push(conn); }
  Object.assign(conn, { name: me.name, token, expiresAt, error: "", updatedAt: nowIso() });
  saveDb();
  const pages = await syncPages(conn.id);
  log("info", `Fanpage API: ${me.name} đã kết nối, ${pages.length} Page`);
  return { connection: publicConn(conn), pages: pages.length };
}

export async function syncPages(connId) {
  const g = store();
  const conn = g.connections.find((c) => c.id === connId);
  if (!conn) throw new Error("không tìm thấy kết nối");
  let list;
  try {
    list = await graphAll("me/accounts", { token: conn.token, params: { fields: "id,name,category,access_token,tasks,link,fan_count,followers_count,picture{url}" }, max: 500 });
  } catch (e) { conn.error = e.message; saveDb(); throw e; }
  conn.error = ""; conn.syncedAt = nowIso();
  for (const it of list) {
    let p = page(it.id);
    if (!p) { p = { id: String(it.id), enabled: true, mode: "duyet", addedAt: nowIso(), inboxSince: new Date(Date.now() - 48 * 3600_000).toISOString() }; g.pages.push(p); }
    Object.assign(p, {
      name: it.name, category: it.category || "", link: it.link || `https://facebook.com/${it.id}`,
      picture: it.picture?.data?.url || "", fanCount: it.followers_count ?? it.fan_count ?? null,
      token: it.access_token, tasks: it.tasks || [], connectionId: conn.id, error: "", syncedAt: nowIso(),
    });
  }
  // Page không còn trong danh sách của kết nối này → mất quyền.
  for (const p of g.pages) if (p.connectionId === conn.id && !list.some((x) => String(x.id) === p.id)) p.error = "tài khoản Facebook không còn quản lý Page này";
  saveDb();
  return list;
}

export function removeConnection(connId) {
  const g = store();
  const conn = g.connections.find((c) => c.id === connId);
  if (!conn) throw new Error("không tìm thấy kết nối");
  g.connections = g.connections.filter((c) => c.id !== connId);
  const gone = new Set(g.pages.filter((p) => p.connectionId === connId).map((p) => p.id));
  g.pages = g.pages.filter((p) => !gone.has(p.id));
  saveDb();
  log("info", `Fanpage API: đã gỡ kết nối ${conn.name} (${gone.size} Page)`);
  return state();
}

export function updatePage(pid, patch = {}) {
  const p = page(pid);
  if (!p) throw new Error("không tìm thấy Page");
  if (patch.enabled !== undefined) { p.enabled = !!patch.enabled; if (!p.enabled && p.brain) p.brain.enabled = false; }
  if (patch.mode !== undefined && !isSale) { if (!PAGE_MODES[patch.mode]) throw new Error("chế độ không hợp lệ"); p.mode = patch.mode; }
  if (patch.voice !== undefined) p.voice = String(patch.voice).slice(0, 600);
  if (patch.purpose !== undefined) { p.purpose = String(patch.purpose).trim().slice(0, 600); p.purposeAuto = !!patch.purposeAuto && !!p.purpose; }
  saveDb();
  return publicPage(p);
}

export async function checkPage(pid) {
  const p = page(pid);
  if (!p) throw new Error("không tìm thấy Page");
  try {
    const r = await graph("GET", p.id, { token: p.token, params: { fields: "id,name,followers_count,fan_count" } });
    p.name = r.name; p.fanCount = r.followers_count ?? r.fan_count ?? p.fanCount; p.error = ""; p.checkedAt = nowIso();
  } catch (e) { p.error = e.message; }
  saveDb();
  return publicPage(p);
}

/* ------------------------------ hiển thị (không token) ------------------------------ */

function publicConn(c) {
  return { id: c.id, name: c.name, fbUserId: c.fbUserId, expiresAt: c.expiresAt, connectedAt: c.connectedAt, syncedAt: c.syncedAt || null, error: c.error || "" };
}
function publicPage(p) {
  return { id: p.id, name: p.name, category: p.category, link: p.link, picture: p.picture, fanCount: p.fanCount, enabled: p.enabled !== false, mode: isSale ? "doc" : p.mode || "duyet", voice: p.voice || "", purpose: p.purpose || "", purposeAuto: !!p.purposeAuto,
    connectionId: p.connectionId, tasks: p.tasks || [], error: p.error || "", poll: { lastAt: p.pollAt || null, error: p.pollError || "" }, brain: brainView(p) };
}
const postView = (x) => ({ ...x, results: Object.fromEntries(Object.entries(x.results || {}).map(([k, v]) => [k, { ...v, done: v.status === "scheduled" && Date.parse(x.scheduledAt) < Date.now() ? true : undefined }])) });

export function state() {
  const g = store();
  return {
    version: GRAPH_VERSION,
    app: { appId: g.app.appId, appSecret: g.app.appSecret ? maskSecret(g.app.appSecret) : "", configured: !!(g.app.appId && g.app.appSecret) },
    redirectUri: redirectUri(), scopes: SCOPES,
    modes: Object.entries(PAGE_MODES).map(([k, label]) => ({ id: k, label })),
    niches: Object.entries(fin.NICHES).map(([k, label]) => ({ id: k, label })),
    brainAis: Object.entries(BRAIN_AI).map(([id, label]) => ({ id, label })),
    rivals: (getDb().rivals || []).map((r) => ({ id: r.id, name: r.name, note: r.note || "", lastScanAt: r.lastScanAt || null })),
    connections: g.connections.map(publicConn),
    pages: g.pages.map(publicPage),
    faq: g.faq, plans: g.plans,
    posts: g.posts.slice(0, 200).map(postView),
    personal: g.personal.slice(0, 100),
    dueReminders: g.personal.filter((x) => x.status === "draft" && x.remindAt && Date.parse(x.remindAt) <= Date.now()).length,
  };
}

/* ================================ ĐĂNG BÀI ================================ */

const POST_FIELDS = ["text", "link", "media", "format", "pageIds", "scheduledAt", "firstComment"];
function cleanPost(input, base = {}) {
  const out = { ...base };
  for (const k of POST_FIELDS) if (input[k] !== undefined) out[k] = input[k];
  out.text = String(out.text || "").slice(0, 60_000);
  out.link = String(out.link || "").trim();
  if (out.link && !/^https?:\/\//.test(out.link)) throw new Error("link phải bắt đầu bằng http(s)://");
  out.format = ["post", "reel"].includes(out.format) ? out.format : "post";
  out.media = (Array.isArray(out.media) ? out.media : []).slice(0, 10).map((m) => {
    const url = String(m?.url || m || "").trim();
    if (!/^\/media\/[\w.-]+\.(png|jpe?g|webp|mp4)$/.test(url) && !/^https:\/\//.test(url)) throw new Error("ảnh/video phải tải lên app hoặc là link https");
    return { url, type: /\.mp4($|\?)/i.test(url) || m?.type === "video" ? "video" : "photo" };
  });
  if (out.media.some((m) => m.type === "video") && out.media.length > 1) throw new Error("bài có video chỉ được 1 video, không kèm ảnh");
  if (out.format === "reel" && (out.media.length !== 1 || out.media[0].type !== "video")) throw new Error("Reels cần đúng 1 video MP4 dọc");
  out.pageIds = [...new Set((out.pageIds || []).map(String))].filter((x) => page(x));
  if (!out.pageIds.length) throw new Error("chọn ít nhất một Page");
  if (out.scheduledAt) { const t = Date.parse(out.scheduledAt); if (!t) throw new Error("giờ hẹn không hợp lệ"); out.scheduledAt = new Date(t).toISOString(); } else out.scheduledAt = null;
  out.firstComment = String(out.firstComment || "").slice(0, 8000);
  if (!out.text && !out.media.length && !out.link) throw new Error("bài đang trống");
  return out;
}

export function createPost(input = {}) {
  const p = { id: id("fgp"), status: input.status === "review" ? "review" : "draft", results: {}, createdAt: nowIso(), ...cleanPost(input), topic: String(input.topic || "").slice(0, 300) };
  if (input.approve) p.status = "approved";
  store().posts.unshift(p);
  saveDb();
  return p;
}

export function updatePost(postId, patch = {}) {
  const p = store().posts.find((x) => x.id === postId);
  if (!p) throw new Error("không tìm thấy bài");
  if (!["draft", "review", "approved", "failed"].includes(p.status)) throw new Error("bài đã gửi lên Facebook, không sửa được ở đây");
  Object.assign(p, cleanPost(patch, p), { updatedAt: nowIso() });
  if (p.risks && patch.text !== undefined) { const r = fin.financeRisks(p.text); if (r.length) p.risks = r; else delete p.risks; }
  if (patch.status && ["draft", "review"].includes(patch.status)) p.status = patch.status;
  saveDb();
  return p;
}

/** Duyệt: từ giờ app được phép đăng (ngay hoặc theo giờ hẹn). */
export function approvePost(postId, { text } = {}) {
  const p = store().posts.find((x) => x.id === postId);
  if (!p) throw new Error("không tìm thấy bài");
  if (!["draft", "review", "failed"].includes(p.status)) throw new Error("bài này đã được duyệt");
  if (text) p.text = String(text);
  if (p.risks) { const r = p.pageIds.some((x) => isFinance(page(x))) ? fin.financeRisks(p.text) : []; if (r.length) p.risks = r; else delete p.risks; }
  if (p.scheduledAt && Date.parse(p.scheduledAt) < Date.now()) p.scheduledAt = null;
  p.status = "approved"; p.approvedAt = nowIso(); p.error = "";
  saveDb();
  setTimeout(() => publishDue().catch(() => {}), 300);
  return p;
}

export async function deletePost(postId) {
  const g = store();
  const p = g.posts.find((x) => x.id === postId);
  if (!p) throw new Error("không tìm thấy bài");
  // Bài đã giao Facebook hẹn giờ mà chưa tới giờ → huỷ luôn trên Facebook.
  for (const [pid, r] of Object.entries(p.results || {})) {
    if (r.status === "scheduled" && r.fbId && Date.parse(p.scheduledAt) > Date.now() && page(pid)) {
      await graph("DELETE", r.fbId, { token: page(pid).token }).catch((e) => log("error", `Huỷ hẹn giờ trên ${page(pid).name}: ${e.message}`));
    }
  }
  g.posts = g.posts.filter((x) => x.id !== postId);
  saveDb();
  return { ok: true };
}

/** Đọc file media: /media/x → Blob để upload; https → giữ url. */
function mediaBlob(m) {
  const name = m.url.replace(/^\/media\//, "");
  const full = path.join(MEDIA_DIR, name);
  if (!full.startsWith(MEDIA_DIR) || !fs.existsSync(full)) throw new Error(`không còn file ${name}`);
  const ext = name.split(".").pop().toLowerCase();
  const type = ext === "mp4" ? "video/mp4" : `image/${ext === "jpg" ? "jpeg" : ext}`;
  return { blob: new Blob([fs.readFileSync(full)], { type }), name, size: fs.statSync(full).size, buf: () => fs.readFileSync(full) };
}
const isLocal = (m) => m.url.startsWith("/media/");

function withMedia(m, field, params = {}) {
  if (!isLocal(m)) return { params: { ...params, [field === "source" ? (m.type === "video" ? "file_url" : "url") : field]: m.url } };
  const f = mediaBlob(m);
  const form = new FormData();
  form.append("source", f.blob, f.name);
  return { params, form };
}

/** Đăng một bài lên một Page. when: null = đăng ngay, số giây unix = để Facebook hẹn giờ. */
export async function publishToPage(post, p, when = null) {
  post = { ...post, text: hv.stripNotes(post.text) }; // ghi chú nội bộ ("Ý tưởng quay:", "Hook video:") không lên Page
  const token = p.token;
  const sched = when ? { published: false, scheduled_publish_time: when } : {};
  const media = post.media || [];
  if (post.format === "reel") {
    const start = await graph("POST", `${p.id}/video_reels`, { token, params: { upload_phase: "start" } });
    const m = media[0];
    const headers = { Authorization: `OAuth ${token}` };
    let body;
    if (isLocal(m)) { const f = mediaBlob(m); headers.offset = "0"; headers.file_size = String(f.size); body = f.buf(); }
    else headers.file_url = m.url;
    const up = await fetch(start.upload_url || `https://rupload.facebook.com/video-upload/${GRAPH_VERSION}/${start.video_id}`, { method: "POST", headers, body, redirect: "error", signal: AbortSignal.timeout(600_000) });
    const uj = await up.json().catch(() => ({}));
    if (!up.ok || uj.success === false) throw new Error(`Facebook: tải video Reels lỗi (${uj.debug_info?.message || uj.error?.message || up.status})`);
    await graph("POST", `${p.id}/video_reels`, { token, params: { upload_phase: "finish", video_id: start.video_id, video_state: when ? "SCHEDULED" : "PUBLISHED", description: post.text, ...(when ? { scheduled_publish_time: when } : {}) } });
    return { fbId: start.video_id, url: `https://www.facebook.com/reel/${start.video_id}` };
  }
  if (media.length === 1 && media[0].type === "video") {
    const { params, form } = withMedia(media[0], "source", { description: post.text, ...sched });
    const r = await graph("POST", `${p.id}/videos`, { token, params, form, host: GRAPH_VIDEO });
    return { fbId: r.id, url: `https://www.facebook.com/${r.id}` };
  }
  if (media.length === 1) {
    const { params, form } = withMedia(media[0], "source", { caption: post.text, ...sched });
    const r = await graph("POST", `${p.id}/photos`, { token, params, form });
    return { fbId: r.post_id || r.id, url: `https://www.facebook.com/${r.post_id || r.id}` };
  }
  const params = { message: post.text, ...sched };
  if (post.link && !media.length) params.link = post.link;
  for (let i = 0; i < media.length; i++) {
    const up = withMedia(media[i], "source", { published: false, ...(when ? { temporary: true } : {}) });
    const r = await graph("POST", `${p.id}/photos`, { token, ...up });
    params[`attached_media[${i}]`] = { media_fbid: r.id };
  }
  const r = await graph("POST", `${p.id}/feed`, { token, params });
  return { fbId: r.id, url: `https://www.facebook.com/${r.id}` };
}

let publishing = false;
/** Gửi các bài đã duyệt tới hạn (hoặc đủ gần để Facebook hẹn giờ). */
export async function publishDue(now = Date.now()) {
  if (publishing) return 0;
  publishing = true;
  let n = 0;
  try {
    for (const post of store().posts.filter((x) => x.status === "approved" || x.status === "publishing")) {
      const t = post.scheduledAt ? Date.parse(post.scheduledAt) : 0;
      const native = t && t - now >= MIN_NATIVE && t - now <= MAX_NATIVE;
      if (t > now + 60_000 && !native) continue; // chưa tới giờ, cũng chưa vào khoảng Facebook nhận hẹn
      post.status = "publishing"; saveDb();
      for (const pid of post.pageIds) {
        const r0 = post.results[pid];
        if (r0 && ["published", "scheduled"].includes(r0.status)) continue;
        const p = page(pid);
        if (!p) { post.results[pid] = { status: "failed", error: "Page đã bị gỡ", at: nowIso() }; continue; }
        if (p.enabled === false) { post.results[pid] = { status: "failed", error: "Page đang tắt trong app", at: nowIso() }; continue; }
        try {
          const r = await publishToPage(post, p, native ? Math.floor(t / 1000) : null);
          post.results[pid] = { status: native ? "scheduled" : "published", ...r, at: nowIso() };
          if (post.firstComment && !native) await graph("POST", `${r.fbId}/comments`, { token: p.token, params: { message: post.firstComment } }).catch((e) => { post.results[pid].commentError = e.message; });
          n++;
        } catch (e) {
          post.results[pid] = { status: "failed", error: e.message, at: nowIso() };
          log("error", `Fanpage API: đăng lên ${p.name} lỗi: ${e.message}`);
        }
        saveDb();
      }
      const rs = post.pageIds.map((pid) => post.results[pid]?.status);
      post.status = rs.every((s) => s === "failed") ? "failed" : rs.some((s) => s === "failed") ? "partial" : rs.every((s) => s === "scheduled") ? "scheduled" : "published";
      post.error = rs.includes("failed") ? post.pageIds.map((pid) => post.results[pid]).filter((r) => r?.status === "failed").map((r) => r.error).join("; ") : "";
      post.doneAt = nowIso();
      saveDb();
      log("info", `Fanpage API: bài "${String(post.text).slice(0, 40)}" → ${post.status} (${post.pageIds.length} Page)`);
    }
  } finally { publishing = false; }
  return n;
}

/** Đăng lại phần lỗi của một bài. */
export function retryPost(postId) {
  const p = store().posts.find((x) => x.id === postId);
  if (!p) throw new Error("không tìm thấy bài");
  if (!["failed", "partial"].includes(p.status)) throw new Error("bài không có phần lỗi");
  for (const [k, r] of Object.entries(p.results)) if (r.status === "failed") delete p.results[k];
  if (p.scheduledAt && Date.parse(p.scheduledAt) < Date.now()) p.scheduledAt = null;
  p.status = "approved"; saveDb();
  setTimeout(() => publishDue().catch(() => {}), 300);
  return p;
}

/* ------------------------------ AI soạn bài ------------------------------ */

/** AI cục bộ (Codex/Claude CLI) chỉ chạy một yêu cầu một lúc: bận thì chờ rồi thử lại, tối đa ~3 phút. */
const AI_BUSY = /đang xử lý một yêu cầu khác|is busy|already running|try again/i;
export async function withAiRetry(fn, { tries = 12, waitMs = 15_000 } = {}) {
  for (let i = 0; ; i++) {
    try { return await fn(); }
    catch (e) {
      if (!AI_BUSY.test(String(e?.message || "")) || i >= tries - 1) throw e;
      await new Promise((r) => setTimeout(r, waitMs * (0.6 + Math.random() * 0.8)));
    }
  }
}

/** Test có thể thay AI bằng hàm giả: _ai.text = async (system, user, { provider }) => "…". */
export const _ai = { text: null };
/** AI riêng cho Não của một Page (vd "claude"): mọi lời gọi aiText trong lượt chạy đó dùng AI này thay AI chung của app. */
const aiScope = new AsyncLocalStorage();
export const BRAIN_AI = { "": "AI chung của app (Thiết lập)", claude: "Claude (tài khoản Claude đăng nhập trên máy)" };
const withPageAi = (p, fn) => (aiScope.getStore() ? fn() : aiScope.run({ provider: p?.brain?.ai || "" }, fn));
export async function aiText(system, user) {
  const provider = aiScope.getStore()?.provider || "";
  if (_ai.text) return _ai.text(system, user, { provider });
  const javis = await import("./javis.js");
  const ctx = javis.context();
  const messages = [
    { role: "system", content: `${system}\nKhông bịa giá, số liệu, khuyến mãi hay cam kết không có trong thông tin doanh nghiệp.${ctx ? "\n\nThông tin doanh nghiệp:\n" + ctx : ""}` },
    { role: "user", content: user },
  ];
  if (provider === "claude") {
    const cl = await import("./claude.js");
    const m = String(getDb().settings?.claudeModel || "").trim();
    const { text } = await withAiRetry(() => cl.claudeChat(messages, cl.validModel(m) ? m : cl.DEFAULT_CLAUDE_MODEL));
    return String(text || "").trim();
  }
  const { text } = await withAiRetry(() => javis.ai(messages));
  return String(text || "").trim();
}

function topPostsHint(pageIds) {
  const best = pageIds.flatMap((pid) => store().insights[pid]?.posts || []).sort((a, b) => b.score - a.score).slice(0, 5);
  return best.length ? `\nCác bài tương tác tốt nhất gần đây (học phong cách, đừng chép):\n${best.map((b) => `- (${b.score} điểm) ${String(b.message || "").slice(0, 200)}`).join("\n")}` : "";
}

/** AI soạn 1 bài → nháp chờ duyệt. */
export async function draftPost({ topic, pageIds, scheduledAt, extra = "", format = "post", status = "review", personal = false } = {}) {
  topic = String(topic || "").trim();
  if (!topic) throw new Error("nhập chủ đề cần viết");
  const pages = (pageIds || []).map(page).filter(Boolean);
  const voice = pages.map((p) => p.voice).filter(Boolean).join(" / ");
  const finance = !personal && pages.some(isFinance);
  const text = await aiText(
    `Bạn là người viết content Facebook tiếng Việt cho ${personal ? "trang cá nhân của chủ shop (giọng gần gũi, kể chuyện, không quảng cáo lộ liễu)" : `Fanpage ${pages.map((p) => `"${p.name}"`).join(", ")}`}. Viết 1 bài hoàn chỉnh: câu mở đầu gây chú ý, nội dung ngắn gọn dễ đọc, xuống dòng hợp lý, có lời kêu gọi hành động nhẹ nhàng, 2-4 hashtag cuối bài. ${format === "reel" ? "Đây là caption cho Reels: ngắn, 1-3 câu." : ""}${voice ? `\nGiọng văn riêng của Page: ${voice}` : ""}${personal ? "" : topPostsHint(pages.map((p) => p.id))}\nChỉ trả về nội dung bài.`,
    topic + (extra ? `\nYêu cầu thêm: ${extra}` : "") + (finance ? `\n\n${fin.FINANCE_WRITE_RULES}` : ""),
  );
  if (personal) return addPersonal({ text, topic, remindAt: scheduledAt });
  const risks = finance ? fin.financeRisks(text) : [];
  if (risks.length && status === "approved") status = "review"; // câu chữ rủi ro: không tự đăng, chờ người duyệt
  const post = createPost({ text, pageIds: pages.map((p) => p.id), scheduledAt, format, topic, status, approve: status === "approved" });
  if (risks.length) { post.risks = risks; saveDb(); }
  return post;
}

/* ------------------------- Lịch nội dung (AI soạn trước) ------------------------- */

export function savePlan(input = {}) {
  const g = store();
  let pl = input.id && g.plans.find((x) => x.id === input.id);
  if (!pl) { pl = { id: id("fgl"), createdAt: nowIso(), made: [] }; g.plans.push(pl); }
  const topics = (Array.isArray(input.topics) ? input.topics : String(input.topics || "").split("\n")).map((s) => String(s).trim()).filter(Boolean).slice(0, 50);
  if (!topics.length) throw new Error("nhập ít nhất một chủ đề (mỗi dòng một chủ đề)");
  const pageIds = (input.pageIds || []).map(String).filter((x) => page(x));
  if (!pageIds.length) throw new Error("chọn ít nhất một Page");
  const times = (Array.isArray(input.times) ? input.times : String(input.times || "").split(/[,\s]+/)).map((s) => String(s).trim()).filter((s) => /^([01]?\d|2[0-3]):[0-5]\d$/.test(s));
  if (!times.length) throw new Error("nhập giờ đăng dạng 09:00, 20:30");
  const weekdays = (input.weekdays || [1, 2, 3, 4, 5, 6, 0]).map(Number).filter((x) => x >= 0 && x <= 6);
  Object.assign(pl, { name: String(input.name || topics[0]).slice(0, 80), topics, pageIds, times, weekdays, extra: String(input.extra || "").slice(0, 500), aheadDays: Math.min(7, Math.max(1, Number(input.aheadDays) || 2)), enabled: input.enabled !== false, cursor: pl.cursor || 0, updatedAt: nowIso() });
  saveDb();
  setTimeout(() => runPlans().catch((e) => log("error", `Lịch nội dung: ${e.message}`)), 500);
  return pl;
}
export function deletePlan(plId) { const g = store(); g.plans = g.plans.filter((x) => x.id !== plId); saveDb(); return { ok: true }; }

/** Giờ địa phương VN → ISO. day: Date bất kỳ trong ngày đó (theo giờ VN). */
export function vnSlot(dayMs, hhmm) {
  const ymd = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(dayMs);
  return new Date(`${ymd}T${hhmm.padStart(5, "0")}:00+07:00`);
}
export const vnWeekday = (ms) => ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(new Intl.DateTimeFormat("en-US", { timeZone: TZ, weekday: "short" }).format(ms));

/** Mỗi lịch: soạn sẵn nháp cho các khung giờ trong `aheadDays` ngày tới, chưa soạn thì soạn. */
export async function runPlans(now = Date.now()) {
  let made = 0;
  for (const pl of store().plans.filter((x) => x.enabled)) {
    for (let d = 0; d <= pl.aheadDays; d++) {
      const day = now + d * 86400_000;
      if (!pl.weekdays.includes(vnWeekday(day))) continue;
      for (const t of pl.times) {
        const slot = vnSlot(day, t);
        if (slot.getTime() < now + 15 * 60_000) continue;
        const key = slot.toISOString();
        if (pl.made.includes(key)) continue;
        const topic = pl.topics[pl.cursor % pl.topics.length];
        try {
          await draftPost({ topic, pageIds: pl.pageIds, scheduledAt: key, extra: pl.extra });
          pl.cursor++; pl.made.push(key); pl.made = pl.made.slice(-200); made++;
          saveDb();
        } catch (e) { pl.error = e.message; saveDb(); return made; }
        if (made >= 6) return made; // mỗi vòng soạn tối đa 6 bài, vòng sau soạn tiếp
      }
    }
    pl.error = "";
  }
  if (made) log("info", `Lịch nội dung: AI đã soạn ${made} bài chờ duyệt`);
  return made;
}

/* ================================ HỘP THƯ ================================ */

const fold = (s) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/đ/g, "d").replace(/Đ/g, "D").toLowerCase();

export function saveFaq(list = []) {
  const g = store();
  g.faq = (Array.isArray(list) ? list : []).slice(0, 100).map((x) => ({
    id: x.id || id("faq"),
    keywords: (Array.isArray(x.keywords) ? x.keywords : String(x.keywords || "").split(",")).map((k) => String(k).trim()).filter(Boolean).slice(0, 20),
    answer: String(x.answer || "").trim().slice(0, 2000),
    pageIds: (x.pageIds || []).map(String),
  })).filter((x) => x.keywords.length && x.answer);
  saveDb();
  return g.faq;
}

/** Câu hỏi thường gặp khớp với tin (không dấu, không phân biệt hoa thường). */
export function matchFaq(text, pageId) {
  const t = ` ${fold(text).replace(/[^a-z0-9]+/g, " ")} `;
  return store().faq.find((f) => (!f.pageIds?.length || f.pageIds.includes(String(pageId))) && f.keywords.some((k) => t.includes(` ${fold(k).replace(/[^a-z0-9]+/g, " ").trim()} `))) || null;
}

const nameOf = (u) => u?.name || "Khách";

/** Bình luận Graph → item hộp thư. */
export function commentToItem(p, post, c) {
  const mine = String(c.from?.id || "") === p.id;
  return {
    key: `fbg:c:${c.id}`, platform: "facebook", via: "graph", pageId: p.id, accountId: accountIdOf(p.id), kind: "comment",
    threadId: c.parent?.id || c.id, commentId: c.id, postId: post.id,
    author: mine ? p.name : nameOf(c.from), authorId: String(c.from?.id || ""),
    text: String(c.message || (c.attachment ? "[ảnh/sticker]" : "")).slice(0, 2000) || "[ảnh/sticker]",
    ...(c.attachment && !c.message ? { media: { type: "photo" } } : {}),
    url: c.permalink_url || post.permalink_url || "", postUrl: post.permalink_url || "", postText: String(post.message || "").slice(0, 300),
    at: c.created_time ? new Date(c.created_time).toISOString() : nowIso(),
    ...(mine ? { fromMe: true, status: "read" } : {}),
  };
}

/** Tin Messenger Graph → item hộp thư. */
export function messageToItem(p, conv, m) {
  const mine = String(m.from?.id || "") === p.id;
  const other = (conv.participants?.data || []).find((x) => String(x.id) !== p.id) || {};
  const att = m.attachments?.data?.[0];
  const type = att ? (/image/.test(att.mime_type || "") || att.image_data ? "photo" : /video/.test(att.mime_type || "") || att.video_data ? "video" : "file") : "";
  const media = att ? { media: { type, url: att.image_data?.url || att.video_data?.url || att.file_url || "", preview: att.image_data?.preview_url || att.video_data?.preview_url || "", name: att.name || "", w: att.image_data?.width || att.video_data?.width || 0, h: att.image_data?.height || att.video_data?.height || 0 } } : {};
  return {
    key: `fbg:m:${m.id}`, platform: "facebook", via: "graph", pageId: p.id, accountId: accountIdOf(p.id), kind: "message",
    threadId: conv.id, recipientId: String(other.id || ""), chatTitle: other.name || "",
    author: mine ? p.name : nameOf(m.from), authorId: String(m.from?.id || ""),
    text: String(m.message || (media.media ? `[${{ photo: "ảnh", video: "video", file: "tệp" }[media.media.type]}]` : "")).slice(0, 2000),
    ...media, url: conv.link ? `https://www.facebook.com${conv.link}` : "",
    at: m.created_time ? new Date(m.created_time).toISOString() : nowIso(),
    ...(mine ? { fromMe: true, status: "read" } : {}),
  };
}

/** Quét bình luận + Messenger của một Page. Trả về số tin mới. */
export async function pollPage(pid) {
  const p = page(pid);
  if (!p) throw new Error("không tìm thấy Page");
  const inbox = await import("./inbox.js");
  const since = Math.max(Date.parse(p.inboxSince || 0) || 0, Date.now() - 7 * 86400_000);
  const fresh = [];
  const errs = [];
  try {
    const feed = await graph("GET", `${p.id}/feed`, { token: p.token, params: {
      limit: 10,
      fields: "id,message,permalink_url,created_time,comments.limit(25).order(reverse_chronological).filter(stream){id,message,from{id,name},created_time,permalink_url,parent{id},attachment}",
    } });
    for (const post of feed.data || []) for (const c of post.comments?.data || []) {
      const it = commentToItem(p, post, c);
      if (Date.parse(it.at) >= since && inbox.addExternalItem(it, { quiet: true })) fresh.push(it);
    }
  } catch (e) { errs.push(`bình luận: ${e.message}`); }
  try {
    const conv = await graph("GET", `${p.id}/conversations`, { token: p.token, params: {
      platform: "messenger", limit: 15,
      fields: "id,link,updated_time,participants,messages.limit(10){id,message,from,created_time,attachments.limit(1){mime_type,name,file_url,image_data{url,preview_url,width,height},video_data{url,preview_url,width,height}}}",
    } });
    for (const c of conv.data || []) {
      if (Date.parse(c.updated_time) < since) continue;
      for (const m of [...(c.messages?.data || [])].reverse()) {
        const it = messageToItem(p, c, m);
        if (Date.parse(it.at) >= since && inbox.addExternalItem(it, { quiet: true })) fresh.push(it);
        else if (it.media?.url) { const old = getDb().inbox.find((x) => x.key === it.key); if (old) old.media = it.media; } // link ảnh/video của Facebook hết hạn sau vài ngày → làm mới mỗi lần quét
      }
    }
  } catch (e) { errs.push(`tin nhắn: ${e.message}`); }
  p.pollAt = nowIso();
  p.nextPollAt = new Date(Date.now() + POLL_MS + Math.random() * 60_000).toISOString();
  p.pollError = errs.join(" · ");
  saveDb();
  const incoming = fresh.filter((x) => !x.fromMe);
  if (incoming.length) log("info", `Fanpage ${p.name}: ${incoming.length} tin/bình luận mới`);
  for (const it of incoming) handleNew(it).catch((e) => log("error", `Fanpage ${p.name}: ${e.message}`));
  if (errs.length === 2) throw new Error(p.pollError);
  return incoming.length;
}

const autoLog = new Map(); // pageId -> [timestamps]
function autoBudget(pid) {
  const arr = (autoLog.get(pid) || []).filter((t) => Date.now() - t < 3600_000);
  autoLog.set(pid, arr);
  if (arr.length >= AUTO_PER_HOUR) return false;
  arr.push(Date.now());
  return true;
}

/** Tin mới của khách: áp chế độ của Page. */
async function handleNew(item) {
  const p = page(item.pageId);
  if (!p || p.enabled === false || item.fromMe || (item.media && /^\[(ảnh|video|tệp)\]$/.test(item.text))) return; // Page đã tắt: không AI, không trả lời
  const inbox = await import("./inbox.js");
  const it = getDb().inbox.find((x) => x.key === item.key);
  if (!it || it.status !== "new") return;
  if (it.kind === "comment" && p.brain?.enabled && p.brain.hideSpam && (isFinance(p) ? fin.isFinanceSpam(it.text) : isSpam(it.text))) {
    await hideComment(it).catch((e) => brainLog(p, `Không ẩn được bình luận spam của ${it.author}: ${e.message}`));
    return;
  }
  const mode = isSale ? "doc" : p.mode || "duyet"; // bản sale: tự tay, AI không tự soạn/gửi
  if (mode === "doc") return;
  if (Date.now() - Date.parse(it.at) > 2 * 3600_000) return withAiRetry(() => inbox.suggestReply(it.id)).then(() => {}); // tin cũ: chỉ soạn nháp
  if (mode === "faq" || mode === "tu-dong") {
    const f = matchFaq(it.text, p.id);
    if (f && autoBudget(p.id)) {
      await new Promise((r) => setTimeout(r, 15_000 + Math.random() * 30_000));
      if (getDb().inbox.find((x) => x.id === it.id)?.status !== "new") return;
      await inbox.sendReply(it.id, f.answer);
      log("info", `Fanpage ${p.name}: tự trả lời câu hỏi thường gặp cho ${it.author}`);
      return;
    }
  }
  const drafted = await withAiRetry(() => inbox.suggestReply(it.id));
  if (mode === "tu-dong" && drafted.suggestion && isFinance(p) && fin.financeRisks(drafted.suggestion).length) {
    brainLog(p, `Không tự gửi trả lời cho ${it.author} vì câu AI soạn có rủi ro (${fin.financeRisks(drafted.suggestion).join(", ")}) — để ở Hộp thư chờ bạn sửa`);
    return;
  }
  if (mode === "tu-dong" && drafted.suggestion && autoBudget(p.id)) {
    await new Promise((r) => setTimeout(r, 20_000 + Math.random() * 40_000));
    if (getDb().inbox.find((x) => x.id === it.id)?.status !== "new") return;
    await inbox.sendReply(it.id, drafted.suggestion);
  }
}

/** Gửi trả lời cho item Graph (gọi từ inbox.sendToItem). */
export async function sendReply(it, text) {
  const p = page(it.pageId || pageIdOf(it.accountId));
  if (!p) throw new Error("Page đã bị gỡ khỏi app");
  if (it.kind === "comment") {
    const r = await graph("POST", `${it.commentId || it.threadId}/comments`, { token: p.token, params: { message: text } });
    return { fbId: r.id };
  }
  if (!it.recipientId) throw new Error("không biết người nhận tin nhắn");
  const lastIn = getDb().inbox.filter((x) => x.threadId === it.threadId && !x.fromMe).map((x) => Date.parse(x.at)).sort((a, b) => b - a)[0] || 0;
  if (Date.now() - lastIn > 24 * 3600_000) throw new Error("khách nhắn đã quá 24 giờ — Facebook chỉ cho Page trả lời trong 24 giờ kể từ tin cuối của khách");
  const r = await graph("POST", `${p.id}/messages`, { token: p.token, params: { recipient: { id: it.recipientId }, messaging_type: "RESPONSE", message: { text } } });
  return { fbId: r.message_id };
}

/** Gửi một ảnh (tệp trên máy) cho khách Messenger của Page — cùng giới hạn 24 giờ như tin chữ. */
export async function sendReplyImage(it, { buf, name = "anh.jpg", mime = "image/jpeg" }) {
  const p = page(it.pageId || pageIdOf(it.accountId));
  if (!p) throw new Error("Page đã bị gỡ khỏi app");
  if (it.kind !== "message" || !it.recipientId) throw new Error("không biết người nhận tin nhắn");
  const lastIn = getDb().inbox.filter((x) => x.threadId === it.threadId && !x.fromMe).map((x) => Date.parse(x.at)).sort((a, b) => b - a)[0] || 0;
  if (Date.now() - lastIn > 24 * 3600_000) throw new Error("khách nhắn đã quá 24 giờ — Facebook chỉ cho Page trả lời trong 24 giờ kể từ tin cuối của khách");
  const form = new FormData();
  form.append("filedata", new Blob([buf], { type: mime }), name);
  const r = await graph("POST", `${p.id}/messages`, { token: p.token, form, params: { recipient: { id: it.recipientId }, messaging_type: "RESPONSE", message: { attachment: { type: "image", payload: { is_reusable: false } } } } });
  return { fbId: r.message_id };
}

/** Danh sách Page dạng "tài khoản" cho Hộp thư (nhãn + trạng thái quét). */
export function inboxAccounts() {
  return store().pages.filter((p) => p.enabled !== false).map((p) => ({ id: accountIdOf(p.id), platform: "facebook", via: "graph", label: `${p.name} (Page)`, lastPollAt: p.pollAt || null, nextAt: p.nextPollAt || null, error: p.pollError || p.error || "", live: "" }));
}

/* ================================ SỐ LIỆU ================================ */

const PAGE_METRICS = ["page_impressions_unique", "page_post_engagements", "page_views_total", "page_daily_follows_unique", "page_media_view"];
const METRIC_LABEL = { page_impressions_unique: "Người tiếp cận", page_post_engagements: "Lượt tương tác", page_views_total: "Lượt xem Page", page_daily_follows_unique: "Người theo dõi mới", page_media_view: "Lượt xem nội dung" };

/** Dạng bài từ dữ liệu Graph: reel / video / photo / link / text. */
export function postKind(x) {
  const a = x.attachments?.data?.[0] || {};
  const mt = String(a.media_type || a.type || "").toLowerCase();
  const url = String(a.url || x.permalink_url || "");
  if (/\/reel\//.test(url) || /reel/.test(mt)) return "reel";
  if (mt.includes("video") || x.status_type === "added_video") return "video";
  if (mt.includes("photo") || mt.includes("album") || x.status_type === "added_photos") return "photo";
  if (mt.includes("link") || mt === "share" || x.status_type === "shared_story") return "link";
  if (!mt && x.full_picture) return "photo";
  return "text";
}
export const KIND_LABEL = { reel: "Reels", video: "Video", photo: "Ảnh", link: "Link", text: "Chỉ chữ" };

export const postScore = (x) => (x.reactions || 0) + 2 * (x.comments || 0) + 3 * (x.shares || 0);

/** Giờ / thứ hiệu quả từ danh sách bài (giờ VN). */
export function bestTimes(posts) {
  const hours = Array.from({ length: 24 }, () => ({ n: 0, sum: 0 }));
  const days = Array.from({ length: 7 }, () => ({ n: 0, sum: 0 }));
  for (const x of posts) {
    const t = Date.parse(x.at);
    if (!t) continue;
    const h = Number(new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "2-digit", hourCycle: "h23" }).format(t));
    hours[h].n++; hours[h].sum += x.score;
    const wd = vnWeekday(t); days[wd].n++; days[wd].sum += x.score;
  }
  const avg = (b) => (b.n ? Math.round(b.sum / b.n) : 0);
  const H = hours.map((b, h) => ({ hour: h, posts: b.n, avg: avg(b) }));
  const D = days.map((b, d) => ({ day: d, posts: b.n, avg: avg(b) }));
  return { hours: H, days: D, topHours: H.filter((x) => x.posts).sort((a, b) => b.avg - a.avg).slice(0, 3).map((x) => x.hour) };
}

export async function refreshInsights(pid) {
  const p = page(pid);
  if (!p) throw new Error("không tìm thấy Page");
  const out = { at: nowIso(), metrics: {}, errors: [] };
  const until = Math.floor(Date.now() / 1000), since = until - 28 * 86400;
  for (const m of PAGE_METRICS) {
    try {
      const r = await graph("GET", `${p.id}/insights`, { token: p.token, params: { metric: m, period: "day", since, until } });
      const vals = r.data?.[0]?.values || [];
      if (vals.length) out.metrics[m] = { label: METRIC_LABEL[m], total: vals.reduce((s, v) => s + (Number(v.value) || 0), 0), series: vals.map((v) => ({ date: v.end_time?.slice(0, 10), value: Number(v.value) || 0 })) };
    } catch (e) { out.errors.push(`${METRIC_LABEL[m]}: ${e.message}`); }
  }
  const base = "id,message,created_time,permalink_url,full_picture,shares,reactions.summary(total_count).limit(0),comments.summary(total_count).limit(0)";
  let raw = [];
  // Thử đủ trường trước (tiếp cận + dạng bài), Facebook từ chối thì bớt dần.
  // Meta bỏ post_impressions_* (11/2025, trả rỗng không báo lỗi): tiếp cận = người xem duy nhất (post_total_media_view_unique).
  for (const extra of [",status_type,attachments{media_type,type,url},insights.metric(post_total_media_view_unique,post_media_view,post_impressions_unique,post_impressions_paid_unique){name,values}", ",status_type,attachments{media_type,type,url},insights.metric(post_impressions_unique){name,values}", ",status_type,attachments{media_type,type,url}", ""]) {
    try { raw = await graphAll(`${p.id}/published_posts`, { token: p.token, params: { fields: base + extra }, max: 60 }); break; }
    catch (e) { if (!extra) out.errors.push(`Bài viết: ${e.message}`); }
  }
  out.posts = raw.map((x) => {
    const o = { id: x.id, message: String(x.message || "").slice(0, 500), at: x.created_time, url: x.permalink_url, picture: x.full_picture || "",
      reactions: x.reactions?.summary?.total_count || 0, comments: x.comments?.summary?.total_count || 0, shares: x.shares?.count || 0,
      reach: postMetric(x, "post_total_media_view_unique") ?? postMetric(x, "post_impressions_unique"), views: postMetric(x, "post_media_view"), paidReach: postMetric(x, "post_impressions_paid_unique"), kind: postKind(x) };
    o.score = postScore(o);
    return o;
  });
  Object.assign(out, bestTimes(out.posts));
  out.suggestions = store().insights[p.id]?.suggestions || [];
  store().insights[p.id] = out;
  saveDb();
  // Trí nhớ dài hạn của bộ não (MongoDB): lỗi không làm hỏng việc lấy số liệu.
  await mem.recordInsights(p.id, out, mem.appMetas(store().posts, p.id)).catch((e) => log("error", `Não ${p.name}: không lưu được số liệu vào MongoDB: ${e.message}`));
  return out;
}
/** Chỉ số của một bài trong insights.metric(...); bản cũ không có name thì lấy chỉ số đầu. */
function postMetric(x, name) {
  const d = x.insights?.data || [];
  const m = d.find((y) => y.name === name) || (name === "post_impressions_unique" && d.length && !d[0].name ? d[0] : null);
  const v = m?.values?.[0]?.value;
  return v == null ? null : Number(v);
}

/* ------------------------- Tổng hợp chỉ số mọi Page ------------------------- */
// Giá trị ngày của Facebook có end_time = nửa đêm (giờ Mỹ) SAU ngày đó → lùi 1 ngày để ra ngày thật.
const OV_METRICS = { follows: "page_daily_follows_unique", views: "page_media_view", engagements: "page_post_engagements" };
const prevDay = (d) => { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() - 1); return x.toISOString().slice(0, 10); };
/** Mỗi Page đang dùng: người theo dõi + chuỗi theo ngày của theo dõi mới / lượt xem / tương tác. */
export function insightsOverview() {
  const g = store();
  const pages = g.pages.filter((p) => p.enabled !== false).map((p) => {
    const ins = g.insights[p.id] || {};
    const daily = {};
    for (const [k, m] of Object.entries(OV_METRICS)) for (const v of ins.metrics?.[m]?.series || []) if (v.date) (daily[prevDay(v.date)] ||= {})[k] = v.value;
    return { id: p.id, name: p.name, followers: p.fanCount ?? null, at: ins.at || null, errors: (ins.errors || []).length, daily };
  });
  return { pages, refreshing: !!ovRefresh, refreshDone: ovDone };
}
let ovRefresh = null, ovDone = null;
/** Lấy lại số liệu mọi Page đang dùng (chạy nền, 3 Page một lúc). */
export function refreshAllInsights() {
  if (ovRefresh) return { started: false, refreshing: true };
  const ids = store().pages.filter((p) => p.enabled !== false).map((p) => p.id);
  let ok = 0, fail = 0;
  ovRefresh = (async () => {
    const queue = [...ids];
    const worker = async () => { while (queue.length) { const pid = queue.shift(); try { await refreshInsights(pid); ok++; } catch (e) { fail++; log("error", `Số liệu ${page(pid)?.name || pid}: ${e.message}`); } } };
    await Promise.all([worker(), worker(), worker()]);
  })().finally(() => { ovRefresh = null; ovDone = { at: nowIso(), ok, fail }; });
  return { started: true, pages: ids.length };
}

/** AI đọc bài tốt / bài kém + giờ hiệu quả → gợi ý 5 bài tiếp theo. */
export async function suggestNext(pid) {
  const p = page(pid);
  if (!p) throw new Error("không tìm thấy Page");
  let ins = store().insights[p.id];
  if (!ins?.posts) ins = await refreshInsights(pid);
  const sorted = [...ins.posts].sort((a, b) => b.score - a.score);
  const fmt = (x) => `- ${x.score} điểm (${x.reactions} cảm xúc, ${x.comments} bình luận, ${x.shares} chia sẻ): ${x.message.slice(0, 220).replace(/\n/g, " ")}`;
  const raw = await aiText(
    `Bạn là chuyên gia nội dung Fanpage. Phân tích bài tốt và bài kém của Page "${p.name}", rồi đề xuất 5 bài tiếp theo. Trả về JSON thuần, không markdown: {"insight":"2-3 câu nhận xét điều gì đang hiệu quả","ideas":[{"title":"...","idea":"mô tả 1-2 câu nội dung bài","format":"post|reel","hour":20}]}`,
    `Bài tốt nhất:\n${sorted.slice(0, 6).map(fmt).join("\n") || "(chưa có)"}\n\nBài kém nhất:\n${sorted.slice(-4).map(fmt).join("\n") || "(chưa có)"}\n\nGiờ đăng hiệu quả (giờ VN): ${ins.topHours?.join(", ") || "chưa đủ dữ liệu"}`,
  );
  let j;
  try { j = JSON.parse(raw.replace(/^```(?:json)?|```$/g, "").trim()); } catch { j = { insight: raw.slice(0, 600), ideas: [] }; }
  ins.suggestions = (j.ideas || []).slice(0, 5).map((x) => ({ id: id("idea"), title: String(x.title || "").slice(0, 120), idea: String(x.idea || "").slice(0, 400), format: x.format === "reel" ? "reel" : "post", hour: Number.isInteger(x.hour) ? x.hour : ins.topHours?.[0] ?? 20 }));
  ins.insight = String(j.insight || "").slice(0, 800);
  ins.suggestedAt = nowIso();
  saveDb();
  return ins;
}

/** Gợi ý → nháp chờ duyệt, hẹn vào giờ gợi ý gần nhất. */
export async function ideaToDraft(pid, ideaId) {
  const ins = store().insights[String(pid)];
  const idea = ins?.suggestions?.find((x) => x.id === ideaId);
  if (!idea) throw new Error("không tìm thấy gợi ý");
  let at = vnSlot(Date.now(), `${String(idea.hour).padStart(2, "0")}:00`);
  if (at.getTime() < Date.now() + 30 * 60_000) at = new Date(at.getTime() + 86400_000);
  const post = await draftPost({ topic: `${idea.title}. ${idea.idea}`, pageIds: [String(pid)], scheduledAt: at.toISOString(), extra: idea.format === "reel" ? "Viết dạng caption ngắn cho video" : "" });
  idea.draftId = post.id;
  saveDb();
  return post;
}

/* ============================ NICK CÁ NHÂN (tự đăng tay) ============================ */

export function addPersonal({ text, topic = "", remindAt = null } = {}) {
  text = String(text || "").trim();
  if (!text) throw new Error("nội dung trống");
  const x = { id: id("fgn"), text: text.slice(0, 60_000), topic: String(topic).slice(0, 300), remindAt: remindAt ? new Date(remindAt).toISOString() : null, status: "draft", createdAt: nowIso() };
  store().personal.unshift(x);
  saveDb();
  return x;
}
export function updatePersonal(pid, patch = {}) {
  const x = store().personal.find((y) => y.id === pid);
  if (!x) throw new Error("không tìm thấy bài nháp");
  if (patch.text !== undefined) x.text = String(patch.text).slice(0, 60_000);
  if (patch.remindAt !== undefined) { x.remindAt = patch.remindAt ? new Date(patch.remindAt).toISOString() : null; x.remindedAt = null; }
  if (patch.status && ["draft", "done"].includes(patch.status)) { x.status = patch.status; if (patch.status === "done") x.doneAt = nowIso(); }
  saveDb();
  return x;
}
export function deletePersonal(pid) { const g = store(); g.personal = g.personal.filter((x) => x.id !== pid); saveDb(); return { ok: true }; }

function remindPersonal() {
  for (const x of store().personal) {
    if (x.status !== "draft" || !x.remindAt || x.remindedAt || Date.parse(x.remindAt) > Date.now()) continue;
    x.remindedAt = nowIso();
    log("info", `Nhắc đăng nick cá nhân: "${x.text.slice(0, 60)}"`);
    saveDb();
  }
}

/* ================================ NHỊP NỀN ================================ */

let ticking = false;
let planAt = 0;
export async function tick() {
  if (ticking) return;
  ticking = true;
  try {
    await publishDue().catch((e) => log("error", `Fanpage API đăng bài: ${e.message}`));
    for (const p of store().pages) {
      if (p.enabled === false || !p.token || (p.nextPollAt && Date.parse(p.nextPollAt) > Date.now())) continue;
      await pollPage(p.id).catch((e) => log("error", `Fanpage ${p.name}: ${e.message}`));
    }
    if (Date.now() - planAt > 30 * 60_000) { planAt = Date.now(); await runPlans().catch((e) => log("error", `Lịch nội dung: ${e.message}`)); }
    for (const p of store().pages) {
      if (p.enabled === false || !p.brain?.enabled || (p.brain.nextAt && Date.parse(p.brain.nextAt) > Date.now())) continue;
      await runBrain(p.id).catch((e) => brainLog(p, `Lỗi: ${e.message}`));
    }
    await import("./fbstory.js").then((m) => m.tickSeries()).catch((e) => log("error", `Truyện dài kỳ: ${e.message}`));
    remindPersonal();
  } finally { ticking = false; }
}

export async function start() {
  const tasks = await import("./tasks.js");
  tasks.registerTicker("fbgraph", 60_000, () => tick().catch(() => {}));
}

/** Danh sách cho hàng Chờ duyệt (bài Fanpage chờ duyệt). */
export function pendingItems() {
  return store().posts.filter((x) => x.status === "review").map((x) => ({
    platform: "facebook", id: `fg:${x.id}`, accountId: x.pageIds.length === 1 ? accountIdOf(x.pageIds[0]) : null, accountIds: x.pageIds.map(accountIdOf), kind: "post", title: `Bài Fanpage chờ duyệt · ${x.pageIds.map((pid) => page(pid)?.name).filter(Boolean).join(", ")}`,
    text: String(x.text || "").slice(0, 240), note: x.scheduledAt ? `Hẹn đăng ${new Date(x.scheduledAt).toLocaleString("vi-VN", { timeZone: TZ })}` : "Đăng ngay khi duyệt", at: x.createdAt,
  }));
}
export function rejectPost(postId) {
  const p = store().posts.find((x) => x.id === postId);
  if (!p) throw new Error("không tìm thấy bài");
  p.status = "draft"; p.updatedAt = nowIso(); saveDb();
  return { ok: true };
}

/* ============================ ĐỀ XUẤT TĂNG TƯƠNG TÁC ============================ */

const WEEK = 7 * 86400_000;
const median = (a) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

/** Nhịp đăng, tỷ lệ tương tác, xu hướng tuần này so tuần trước. */
export function healthStats(posts, followers, now = Date.now()) {
  const inWeek = (k) => posts.filter((x) => { const t = Date.parse(x.at); return t > now - (k + 1) * WEEK && t <= now - k * WEEK; });
  const w0 = inWeek(0), w1 = inWeek(1);
  const sum = (a) => a.reduce((s, x) => s + x.score, 0);
  const last28 = posts.filter((x) => Date.parse(x.at) > now - 4 * WEEK);
  const perWeek = Math.round((last28.length / 4) * 10) / 10;
  const avg = last28.length ? sum(last28) / last28.length : 0;
  const rate = followers ? Math.round((avg / followers) * 10000) / 100 : null; // % tương tác / người theo dõi, mỗi bài
  const trend = sum(w1) ? Math.round(((sum(w0) - sum(w1)) / sum(w1)) * 100) : (sum(w0) ? 100 : 0);
  const lastPostAt = posts.map((x) => Date.parse(x.at)).filter(Boolean).sort((a, b) => b - a)[0] || null;
  // Điểm 0–100: nhịp đăng (35), tỷ lệ tương tác (35), xu hướng (15), đăng gần đây (15).
  const sFreq = Math.min(35, (perWeek / 5) * 35);
  const sRate = rate == null ? 17 : Math.min(35, (rate / 3) * 35);
  const sTrend = Math.max(0, Math.min(15, 7.5 + trend / 10));
  const days = lastPostAt ? (now - lastPostAt) / 86400_000 : 99;
  const sRecent = days <= 2 ? 15 : days <= 5 ? 8 : 0;
  return { score: Math.round(sFreq + sRate + sTrend + sRecent), postsPerWeek: perWeek, thisWeek: { posts: w0.length, score: sum(w0) }, lastWeek: { posts: w1.length, score: sum(w1) },
    trendPct: trend, engagementRate: rate, avgScore: Math.round(avg), daysSinceLastPost: lastPostAt ? Math.round(days * 10) / 10 : null };
}

/* ------------------------- Giai đoạn Page → chiến lược bài -------------------------
 * Não đọc số liệu thật (người theo dõi, tiếp cận 28 ngày, tương tác mỗi bài, dạng bài) để biết Page
 * đang ở đâu, rồi đổi tỷ lệ Reels / bài bán hàng / kiểu nội dung cho hợp. Page 0 theo dõi mà đăng bài
 * bán hàng thì không ai thấy; lúc đó phải ưu tiên Reels và nội dung đáng chia sẻ để Facebook đưa ra ngoài.
 */
export const STAGES = {
  "khoi-dong": { label: "Khởi động", range: "dưới 100 người theo dõi",
    goal: "Có những người xem và theo dõi đầu tiên: Facebook chỉ đưa bài thường cho người đã theo dõi, nên phải dùng Reels để tới người lạ",
    reelShare: 60, salesMax: 0, postsPerWeek: 7,
    mix: "60% Reels ngắn 15-30 giây gây tò mò/hữu ích; 30% bài hữu ích đáng lưu và chia sẻ (mẹo, danh sách, so sánh); 10% bài hỏi ý kiến dễ trả lời (chọn A/B). KHÔNG bài bán hàng",
    rules: ["Chọn cuộc đua ít người: một góc / bối cảnh / cách kể riêng mà ít Page cùng chủ đề có, lặp lại nó ở mọi bài để người xem nhận ra ngay",
      "Mục tiêu trước mắt là một kết quả nhỏ thấy được (một bài vượt hẳn các bài khác), rồi làm tiếp đúng kiểu đó; không rải đều nhiều kiểu",
      "Câu đầu / 3 giây đầu phải giữ người xem: nêu vấn đề hoặc kết quả ngay, không chào hỏi", "Mỗi bài một ý, đọc trong 10 giây, dễ gửi cho bạn bè", "Không chèn link ra ngoài, không kêu gọi mua", "Kết bài bằng một câu hỏi dễ trả lời để có bình luận đầu tiên", "Bám đúng một chủ đề để Facebook hiểu Page dành cho ai"] },
  "xay-nen": { label: "Xây nền", range: "100 – 999 người theo dõi",
    goal: "Biến người xem thành người theo dõi trung thành, tìm ra dạng bài hợp với Page",
    reelShare: 40, salesMax: 10, postsPerWeek: 7,
    mix: "40% Reels; 35% bài hữu ích/câu chuyện; 15% bài tương tác (hỏi ý kiến, minigame nhỏ); tối đa 10% bài giới thiệu sản phẩm nhẹ nhàng",
    rules: ["Giữ góc khác biệt đã có kết quả, nâng chất lượng nó (chi tiết riêng, đồ vật/bối cảnh độc) thay vì đổi sang trend đông người",
      "Làm series lặp lại (vd 'Mẹo số 1, 2, 3…') để người xem quay lại", "Thử 2-3 dạng bài khác nhau mỗi tuần, giữ dạng có điểm cao", "Bài bán hàng kể câu chuyện / feedback thật, không rao giá khô khan", "Trả lời mọi bình luận trong giờ đầu"] },
  "tang-toc": { label: "Tăng tốc", range: "1.000 – 9.999 người theo dõi",
    goal: "Nhân rộng dạng bài đang hiệu quả, bắt đầu ra đơn đều",
    reelShare: 35, salesMax: 20, postsPerWeek: 10,
    mix: "35% Reels; 30% bài hữu ích; 15% tương tác/cộng đồng; tối đa 20% bài bán hàng (feedback, ưu đãi có hạn)",
    rules: ["Làm lại góc viết của 3 bài tốt nhất theo cách mới", "Đăng đúng giờ hiệu quả", "Bài bán hàng phải có lý do mua ngay (ưu đãi, số lượng, thời hạn)"] },
  "on-dinh": { label: "Ổn định", range: "từ 10.000 người theo dõi",
    goal: "Giữ cộng đồng, tối ưu ra đơn",
    reelShare: 30, salesMax: 30, postsPerWeek: 10,
    mix: "30% Reels; 30% hữu ích; 15% cộng đồng (feedback, hậu trường); tối đa 30% bán hàng",
    rules: ["Ưu tiên nội dung khách tạo (feedback, ảnh khách)", "Chạy minigame / livestream định kỳ", "Theo dõi tỷ lệ tương tác, giảm bài bán hàng nếu tương tác tụt"] },
};
const STAGE_ORDER = ["khoi-dong", "xay-nen", "tang-toc", "on-dinh"];

/** Page đang ở giai đoạn nào + vì sao + chiến lược (tỷ lệ Reels, trần bài bán hàng, kiểu nội dung). */
export function pageStrategy(p, ins = store().insights[p?.id] || {}, now = Date.now()) {
  const followers = Number(p?.fanCount) || 0;
  const posts = (ins.posts || []).filter((x) => Date.parse(x.at) > now - 4 * WEEK);
  const reach28 = ins.metrics?.page_impressions_unique?.total ?? null;
  const reachVals = posts.map((x) => x.reach).filter((v) => v != null);
  const avgReach = reachVals.length ? Math.round(reachVals.reduce((a, v) => a + v, 0) / reachVals.length) : null;
  const avgScore = posts.length ? Math.round(posts.reduce((a, x) => a + (x.score || 0), 0) / posts.length) : 0;
  const newFollows = ins.metrics?.page_daily_follows_unique?.total ?? null;
  let idx = followers < 100 ? 0 : followers < 1000 ? 1 : followers < 10000 ? 2 : 3;
  const reasons = [`${followers.toLocaleString("vi-VN")} người theo dõi`];
  if (reach28 != null) reasons.push(`${reach28.toLocaleString("vi-VN")} người tiếp cận 28 ngày`);
  if (avgReach != null) reasons.push(`mỗi bài tiếp cận TB ${avgReach.toLocaleString("vi-VN")} người`);
  reasons.push(posts.length ? `${posts.length} bài 4 tuần qua, TB ${avgScore} điểm tương tác` : "4 tuần qua chưa có bài nào");
  if (newFollows != null) reasons.push(`+${newFollows} người theo dõi mới 28 ngày`);
  // Nhiều người theo dõi nhưng bài gần như không ai thấy / không ai tương tác: Page "chết", làm lại như khởi động.
  const dead = idx > 0 && posts.length >= 4 && avgScore < 2 && (avgReach == null || avgReach < Math.max(30, followers * 0.01));
  if (dead) { idx = Math.max(0, idx - 1); reasons.push("bài gần như không có tương tác → hạ một giai đoạn, ưu tiên lấy lại tiếp cận"); }
  const key = STAGE_ORDER[idx];
  const st = STAGES[key];
  const signals = [];
  const formats = formatStats(posts);
  if (formats.length > 1) signals.push(`Dạng bài đang hiệu quả nhất: ${formats[0].label} (TB ${formats[0].avg} điểm) — tăng dạng này`);
  if (posts.length && posts.length < 3) signals.push("Đăng quá ít: cần đăng đều mỗi ngày để Facebook có dữ liệu thử");
  if (followers < 100 && reach28 != null && reach28 < 200) signals.push("Tiếp cận rất thấp: mời bạn bè từ nick cá nhân thích Trang và chia sẻ Reels đầu tiên lên trang cá nhân");
  // Page tài chính giữ luật ngành 3 bài giá trị : 1 bài chốt đơn (src/niche-finance.js).
  const fin1 = isFinance(p);
  return { stage: key, label: st.label, range: st.range, goal: st.goal, followers, reach28, avgReach, avgScore, postsLast28: posts.length,
    reelShare: st.reelShare, salesMax: fin1 ? 25 : st.salesMax, postsPerWeek: st.postsPerWeek,
    mix: fin1 ? `Giữ tỷ lệ ngành tài chính 3 bài giá trị : 1 bài chốt đơn; trong phần giá trị ưu tiên ${st.reelShare}% Reels và bài đáng lưu, đáng chia sẻ` : st.mix,
    rules: st.rules.filter((r) => !(fin1 && /bán hàng|mua/.test(r))), reasons, signals, dead };
}
/** Đoạn đưa cho AI khi lên ý tưởng bài. */
export function strategyPrompt(sg, edge = "") {
  return `${edge ? `GÓC KHÁC BIỆT CỦA PAGE (mọi ý tưởng phải bám góc này, đây là thứ khiến người xem dừng lại giữa hàng nghìn Page giống nhau): ${edge}\n` : `Page CHƯA có góc khác biệt: mỗi ý tưởng thử một góc riêng cụ thể (bối cảnh, nhân vật, cách kể, đồ vật lạ) mà ít Page cùng chủ đề làm, tránh nội dung đại trà ai cũng đăng.\n`}GIAI ĐOẠN PAGE: ${sg.label} (${sg.range}). Số liệu: ${sg.reasons.join("; ")}.
Mục tiêu giai đoạn: ${sg.goal}.
Tỷ lệ nội dung phải theo: ${sg.mix}.
Nguyên tắc: ${sg.rules.join("; ")}.${sg.signals.length ? `\nTín hiệu từ số liệu: ${sg.signals.join("; ")}.` : ""}`;
}

/** So sánh dạng bài: số bài + điểm trung bình theo dạng. */
export function formatStats(posts) {
  const by = {};
  for (const x of posts) { const k = x.kind || "text"; (by[k] ||= { kind: k, label: KIND_LABEL[k] || k, posts: 0, sum: 0 }); by[k].posts++; by[k].sum += x.score; }
  return Object.values(by).map((b) => ({ kind: b.kind, label: b.label, posts: b.posts, avg: Math.round(b.sum / b.posts) })).sort((a, b) => b.avg - a.avg);
}

/** Tốc độ Page trả lời khách (bình luận + tin nhắn) trong 14 ngày, từ hộp thư. */
export function responseStats(pid, now = Date.now()) {
  const items = (getDb().inbox || []).filter((x) => x.via === "graph" && x.pageId === String(pid) && Date.parse(x.at) > now - 2 * WEEK);
  const customer = items.filter((x) => !x.fromMe);
  const mins = [];
  let unanswered = 0, unansweredComments = 0, unansweredMessages = 0, oldest = null;
  for (const it of customer) {
    const t = Date.parse(it.at);
    let replyAt = it.reply?.at ? Date.parse(it.reply.at) : null;
    if (!replyAt) {
      const mine = items.filter((y) => y.fromMe && String(y.threadId) === String(it.threadId) && Date.parse(y.at) > t).map((y) => Date.parse(y.at)).sort((a, b) => a - b)[0];
      if (mine) replyAt = mine;
    }
    if (replyAt) mins.push((replyAt - t) / 60_000);
    else if (it.status === "new") { unanswered++; it.kind === "comment" ? unansweredComments++ : unansweredMessages++; if (!oldest || t < oldest) oldest = t; }
  }
  const med = median(mins);
  return { customerItems: customer.length, replied: mins.length, unanswered, unansweredComments, unansweredMessages,
    medianReplyMin: med == null ? null : Math.round(med), oldestUnansweredHours: oldest ? Math.round((now - oldest) / 3600_000) : null,
    replyRate: customer.length ? Math.round((mins.length / customer.length) * 100) : null };
}

/** Bản đề xuất: số liệu + AI viết 5–7 việc cụ thể tuần này. refresh: lấy lại số liệu Facebook trước. */
export async function growthReport(pid, { refresh = false, ai = true } = {}) {
  const p = page(pid);
  if (!p) throw new Error("không tìm thấy Page");
  let ins = store().insights[p.id];
  if (refresh || !ins?.posts || Date.now() - Date.parse(ins.at) > 6 * 3600_000) ins = await refreshInsights(p.id);
  const posts = ins.posts || [];
  const health = healthStats(posts, p.fanCount);
  const formats = formatStats(posts.filter((x) => Date.parse(x.at) > Date.now() - 8 * WEEK));
  const response = responseStats(p.id);
  const top = [...posts].sort((a, b) => b.score - a.score).slice(0, 5);
  const rep = { pageId: p.id, page: p.name, at: nowIso(), followers: p.fanCount, health, formats, response, topHours: ins.topHours || [],
    bestDays: (ins.days || []).filter((d) => d.posts).sort((a, b) => b.avg - a.avg).slice(0, 2).map((d) => d.day),
    top: top.map((x) => ({ id: x.id, score: x.score, kind: x.kind, at: x.at, url: x.url, text: x.message.slice(0, 160) })), summary: "", actions: [] };
  if (ai) {
    const fmtLine = formats.map((f) => `${f.label}: ${f.posts} bài, TB ${f.avg} điểm`).join("; ") || "chưa có";
    const raw = await aiText(
      `Bạn là chuyên gia tăng tương tác Fanpage Facebook tại Việt Nam. Dựa trên số liệu thật của Page "${p.name}", viết nhận xét ngắn và 5-7 việc CỤ THỂ cho tuần này, việc quan trọng nhất trước. Mỗi việc phải đo được (bao nhiêu bài, dạng gì, giờ nào, chủ đề gì). Trả về JSON thuần, không markdown:
{"summary":"2-3 câu: điểm mạnh, điểm yếu lớn nhất","actions":[{"title":"việc cần làm, ngắn","why":"vì sao, dẫn số liệu","type":"post|reply|plan|engage|other","topic":"chủ đề bài (khi type=post)","format":"post|reel","hour":20,"count":2}]}
type: post = viết bài (app tạo nháp được), reply = trả lời bình luận/tin nhắn đang chờ, plan = lập lịch đăng đều, engage = hoạt động tăng tương tác khác (minigame, hỏi ý kiến, livestream...), other = khác.`,
      `Người theo dõi: ${p.fanCount ?? "?"}
Điểm sức khoẻ: ${health.score}/100. Nhịp đăng: ${health.postsPerWeek} bài/tuần. Bài gần nhất: ${health.daysSinceLastPost ?? "?"} ngày trước.
Tuần này: ${health.thisWeek.posts} bài, ${health.thisWeek.score} điểm. Tuần trước: ${health.lastWeek.posts} bài, ${health.lastWeek.score} điểm (${health.trendPct >= 0 ? "+" : ""}${health.trendPct}%).
Tỷ lệ tương tác mỗi bài / người theo dõi: ${health.engagementRate ?? "?"}%.
Dạng bài (8 tuần): ${fmtLine}.
Giờ hiệu quả (VN): ${rep.topHours.join(", ") || "chưa đủ dữ liệu"}.
Trả lời khách 14 ngày: ${response.customerItems} lượt khách, đã trả lời ${response.replyRate ?? "?"}%, thời gian trả lời trung vị ${response.medianReplyMin ?? "?"} phút, đang chờ ${response.unansweredComments} bình luận + ${response.unansweredMessages} tin nhắn${response.oldestUnansweredHours != null ? `, lâu nhất ${response.oldestUnansweredHours} giờ` : ""}.
Bài tốt nhất:
${top.map((x) => `- ${x.score} điểm, ${KIND_LABEL[x.kind] || ""}: ${x.message.slice(0, 160).replace(/\n/g, " ")}`).join("\n") || "(chưa có)"}`,
    );
    let j;
    try { j = JSON.parse(raw.replace(/^```(?:json)?|```$/g, "").trim()); } catch { j = { summary: raw.slice(0, 600), actions: [] }; }
    rep.summary = String(j.summary || "").slice(0, 800);
    rep.actions = (j.actions || []).slice(0, 7).map((a) => ({
      id: id("act"), title: String(a.title || "").slice(0, 160), why: String(a.why || "").slice(0, 300),
      type: ["post", "reply", "plan", "engage", "other"].includes(a.type) ? a.type : "other",
      topic: String(a.topic || a.title || "").slice(0, 300), format: a.format === "reel" ? "reel" : "post",
      hour: Number.isInteger(a.hour) && a.hour >= 0 && a.hour < 24 ? a.hour : rep.topHours[0] ?? 20, count: Math.min(7, Math.max(1, Number(a.count) || 1)), done: false,
    }));
  }
  (store().growth ||= {})[p.id] = rep;
  saveDb();
  return rep;
}

export const getGrowth = (pid) => (store().growth || {})[String(pid)] || null;

/** Làm ngay một việc trong bản đề xuất. post → tạo nháp chờ duyệt (count bài, rải các ngày tới đúng giờ). */
export async function runGrowthAction(pid, actionId) {
  const rep = getGrowth(pid);
  const a = rep?.actions?.find((x) => x.id === actionId);
  if (!a) throw new Error("không tìm thấy việc này");
  const out = { action: a, drafts: [] };
  if (a.type === "post" || a.type === "engage") {
    for (let i = 0; i < Math.min(a.count, 3); i++) {
      let at = vnSlot(Date.now() + (i + 1) * 86400_000, `${String(a.hour).padStart(2, "0")}:00`);
      if (i === 0) { const today = vnSlot(Date.now(), `${String(a.hour).padStart(2, "0")}:00`); if (today.getTime() > Date.now() + 30 * 60_000) at = today; }
      const post = await draftPost({ topic: a.topic, pageIds: [String(pid)], scheduledAt: at.toISOString(), extra: `${a.why}${a.format === "reel" ? ". Viết dạng caption ngắn cho Reels" : ""}${a.count > 1 ? `. Đây là bài ${i + 1}/${a.count}, viết khác các bài còn lại` : ""}` });
      out.drafts.push(post.id);
    }
  }
  a.done = true; a.doneAt = nowIso();
  saveDb();
  return out;
}
export function markGrowthAction(pid, actionId, done = true) {
  const a = getGrowth(pid)?.actions?.find((x) => x.id === actionId);
  if (!a) throw new Error("không tìm thấy việc này");
  a.done = !!done; saveDb();
  return a;
}

/* ================================ NÃO TỰ ĐỘNG ================================ */
/*
 * Mỗi Page một "bộ não", chạy mỗi giờ khi được bật:
 *  1. Mỗi ngày lấy lại số liệu; mỗi tuần viết lại bản đề xuất tăng tương tác.
 *  2. Giữ đủ số bài/tuần trong 7 ngày tới: thiếu thì AI chọn chủ đề (dựa trên trụ cột nội dung,
 *     bài tốt nhất, dạng bài hiệu quả, tránh lặp chủ đề gần đây) và soạn bài vào giờ hiệu quả.
 *     Mặc định bài vào Chờ duyệt; chỉ khi bạn bật "tự đăng" thì bài được duyệt luôn.
 *     Bài Reels luôn chờ duyệt vì cần bạn gắn video.
 *  3. Tương tác: trả lời theo chế độ của Page (chỉ đọc / AI soạn / FAQ / AI tự trả lời) và tuỳ chọn
 *     ẩn bình luận spam (link lạ, rao vay tiền, kiếm tiền online…).
 */

export const BRAIN_DEFAULT = { enabled: false, postsPerWeek: 5, autoPublish: false, pillars: "", hideSpam: false, reelShare: 20, dailyReel: false, maxPerDay: 2, niche: "", refRivals: [], ai: "", edge: "" };
/** Page đang nuôi theo ngành tài chính (xem src/niche-finance.js). */
export const isFinance = (p) => p?.brain?.niche === "finance";
/** Luật thêm vào lời nhắc AI khi trả lời khách của Page (gọi từ inbox.suggestReply). */
export const replyRules = (it) => (it?.via === "graph" && isFinance(page(it.pageId || pageIdOf(it.accountId))) ? fin.FINANCE_REPLY_RULES : "");
const BRAIN_KEYS = Object.keys(BRAIN_DEFAULT);

function brainOf(p) { p.brain ||= { ...BRAIN_DEFAULT, log: [] }; p.brain.log ||= []; return p.brain; }
function brainView(p) {
  const b = p.brain || BRAIN_DEFAULT;
  const ahead = pipeline(p.id);
  return { ...Object.fromEntries(BRAIN_KEYS.map((k) => [k, b[k] ?? BRAIN_DEFAULT[k]])), lastRunAt: b.lastRunAt || null, nextAt: b.nextAt || null, insightsAt: b.insightsAt || null, reportAt: b.reportAt || null,
    refRivals: (b.refRivals || []).filter((x) => (getDb().rivals || []).some((r) => r.id === x)),
    refInsight: b.refInsight ? { at: b.refInsight.at, text: b.refInsight.text, pages: b.refInsight.pages || [] } : null,
    hookVideo: hookVideoView(b),
    playbook: b.playbook ? { at: b.playbook.at, rules: b.playbook.rules || [], summary: b.playbook.summary || "", progress: b.playbook.progress || null, eligible: b.playbook.eligible ?? 0, note: b.playbook.note || "", error: b.playbook.error || "" } : null,
    playbookBlocked: (b.playbookBlocked || []).length,
    upcoming: ahead.length, log: (b.log || []).slice(0, 30), followStage: b.followStage !== false, strategy: pageStrategy(p) };
}
/** Cấu hình mẫu video hook + số clip/nhạc đang có trong thư mục. */
function hookVideoView(b) {
  const c = b.hookVideo;
  if (!c) return null;
  const out = { clipDir: c.clipDir, musicDir: c.musicDir || "", seconds: c.seconds, brand: c.brand !== false, clips: 0, music: 0, usedClips: (b.hookUsed?.clips || []).length, error: "" };
  try { out.clips = hv.listFiles(c.clipDir, hv.VIDEO_RE).length; out.music = c.musicDir ? hv.listFiles(c.musicDir, hv.AUDIO_RE).length : 0; } catch (e) { out.error = e.message; }
  return out;
}
function brainLog(p, text) {
  const b = brainOf(p);
  b.log.unshift({ at: nowIso(), text: String(text).slice(0, 300) });
  b.log.length = Math.min(b.log.length, 50);
  saveDb();
  log("info", `Não ${p.name}: ${text}`);
}

export const _hv = { render: null }; // test: thay hàm dựng video

/**
 * Dựng video hook cho Page theo mẫu đã cài (clip lần lượt, không trùng).
 * - postId: gắn video vào bài đó (chuyển thành Reels, bỏ dòng "Hook video:"/"Ý tưởng quay:" khỏi caption)
 * - preview: dựng thử, không đánh dấu clip/nhạc đã dùng
 * - hook: câu hook tự nhập (bỏ trống thì lấy từ caption của bài)
 */
export async function makeHookVideo(pid, { postId = "", hook = "", preview = false } = {}) {
  const p = page(pid);
  if (!p) throw new Error("không tìm thấy Page");
  const b = brainOf(p), c = b.hookVideo;
  if (!c) throw new Error("Page chưa cài mẫu video hook (Não tự động → Mẫu video hook)");
  const post = postId ? store().posts.find((x) => x.id === postId) : null;
  if (postId) {
    if (!post || !post.pageIds.includes(String(p.id))) throw new Error("không tìm thấy bài của Page này");
    if (!["draft", "review", "approved", "failed"].includes(post.status)) throw new Error("bài đã gửi lên Facebook, không gắn video được nữa");
  }
  const slides = String(hook || "").trim() ? hv.parseScript(hook, { typed: true }) : (post?.hookVideo?.slides || hv.parseScript(post?.text || ""));
  if (!slides.length) throw new Error("nhập câu hook (hoặc chọn bài có caption)");
  const used = b.hookUsed || { clips: [], music: [] };
  const clip = hv.pickMany(hv.listFiles(c.clipDir, hv.VIDEO_RE), used.clips, slides.length);
  if (!clip.names.length) throw new Error(`thư mục ${c.clipDir} không còn clip nào`);
  const music = c.musicDir ? hv.pickNext(hv.listFiles(c.musicDir, hv.AUDIO_RE), used.music) : { name: "", used: [] };
  const out = await (_hv.render || hv.render)({ slides, clips: clip.names.map((x) => path.join(c.clipDir, x)), music: music.name ? path.join(c.musicDir, music.name) : "", seconds: c.seconds, brand: c.brand !== false ? p.name : "" });
  if (!preview) {
    b.hookUsed = { clips: clip.used, music: music.used };
    if (clip.reset) brainLog(p, "Đã dùng hết clip nền, bắt đầu vòng mới từ clip đầu");
  }
  if (post) {
    post.media = [{ url: out.url, type: "video" }];
    post.format = "reel";
    post.text = hv.stripHookLines(post.text);
    post.needsVideo = false;
    post.hookVideo = { hook: slides[0].text, slides, clips: clip.names, music: music.name, at: nowIso() };
  }
  saveDb();
  return { url: out.url, hook: slides[0].text, slides, clips: clip.names, music: music.name, seconds: out.seconds, postId: post?.id || "" };
}

export function setBrain(pid, patch = {}) {
  const p = page(pid);
  if (!p) throw new Error("không tìm thấy Page");
  const b = brainOf(p);
  if (patch.enabled && p.enabled === false) throw new Error(`${p.name} đang tắt — bật Page ở tab Kết nối trước`);
  if (patch.enabled !== undefined) { b.enabled = !!patch.enabled; if (b.enabled) b.nextAt = null; brainLog(p, b.enabled ? "Đã bật bộ não" : "Đã tắt bộ não"); }
  if (patch.postsPerWeek !== undefined) b.postsPerWeek = Math.min(21, Math.max(1, Math.round(Number(patch.postsPerWeek) || 5)));
  if (patch.maxPerDay !== undefined) b.maxPerDay = Math.min(3, Math.max(1, Math.round(Number(patch.maxPerDay) || 2)));
  if (patch.dailyReel !== undefined && !!patch.dailyReel !== !!b.dailyReel) { b.dailyReel = !!patch.dailyReel; brainLog(p, b.dailyReel ? "Bật mỗi ngày 1 Reels: ngày nào trong 7 ngày tới chưa có Reels sẽ được soạn thêm" : "Tắt mỗi ngày 1 Reels"); }
  if (patch.followStage !== undefined && (patch.followStage !== false) !== (b.followStage !== false)) { b.followStage = patch.followStage !== false; brainLog(p, b.followStage ? "Bật lên bài theo giai đoạn Page" : "Tắt lên bài theo giai đoạn Page: dùng đúng tỷ lệ đã cài"); }
  if (patch.reelShare !== undefined) b.reelShare = Math.min(100, Math.max(0, Math.round(Number(patch.reelShare) || 0)));
  if (patch.autoPublish !== undefined && !!patch.autoPublish !== !!b.autoPublish) { b.autoPublish = !!patch.autoPublish; brainLog(p, b.autoPublish ? "Bật TỰ ĐĂNG: bài bộ não soạn sẽ đăng không chờ duyệt" : "Tắt tự đăng: bài vào Chờ duyệt"); }
  if (patch.pillars !== undefined) b.pillars = String(patch.pillars).slice(0, 1500);
  if (patch.edge !== undefined) b.edge = String(patch.edge).slice(0, 800);
  if (patch.hideSpam !== undefined) b.hideSpam = !!patch.hideSpam;
  if (patch.refRivals !== undefined) {
    const known = new Set((getDb().rivals || []).map((r) => r.id));
    const ids = [...new Set((Array.isArray(patch.refRivals) ? patch.refRivals : []).map(String))].filter((x) => known.has(x)).slice(0, MAX_REF);
    if (ids.join() !== (b.refRivals || []).join()) {
      b.refRivals = ids;
      b.refInsight = null; // đổi page tham khảo thì phân tích lại ở lượt chạy tới
      brainLog(p, ids.length ? `Page tham khảo: ${ids.map((x) => getDb().rivals.find((r) => r.id === x)?.name).join(", ")}` : "Bỏ page tham khảo");
    }
  }
  if (patch.ai !== undefined) {
    const v = Object.hasOwn(BRAIN_AI, String(patch.ai)) ? String(patch.ai) : "";
    if (v !== (b.ai || "")) { b.ai = v; brainLog(p, `AI viết bài cho bộ não: ${BRAIN_AI[v]}`); }
  }
  if (patch.hookVideo !== undefined) {
    if (!patch.hookVideo) { if (b.hookVideo) brainLog(p, "Tắt mẫu video hook"); b.hookVideo = null; }
    else {
      const h = patch.hookVideo, clipDir = hv.expandDir(h.clipDir), musicDir = hv.expandDir(h.musicDir);
      if (!clipDir) throw new Error("nhập thư mục chứa clip nền");
      const clips = hv.listFiles(clipDir, hv.VIDEO_RE);
      if (!clips.length) throw new Error(`thư mục ${clipDir} chưa có clip .mp4/.mov nào`);
      const music = musicDir ? hv.listFiles(musicDir, hv.AUDIO_RE) : [];
      if (musicDir && !music.length) throw new Error(`thư mục ${musicDir} chưa có file nhạc .mp3/.m4a/.wav nào`);
      const seconds = Math.min(hv.SECONDS.max, Math.max(hv.SECONDS.min, Math.round(Number(h.seconds) || hv.SECONDS.def)));
      if (clipDir !== b.hookVideo?.clipDir || musicDir !== (b.hookVideo?.musicDir || "")) b.hookUsed = { clips: [], music: [] };
      b.hookVideo = { clipDir, musicDir, seconds, brand: h.brand !== false };
      brainLog(p, `Mẫu video hook: ${clips.length} clip nền${music.length ? `, ${music.length} bài nhạc` : ", không nhạc"}, ${seconds} giây — Reels bộ não soạn sẽ tự có video`);
    }
  }
  if (patch.niche !== undefined) {
    const n = Object.hasOwn(fin.NICHES, String(patch.niche)) ? String(patch.niche) : "";
    if (n !== (b.niche || "")) {
      b.niche = n;
      if (n === "finance" && !String(b.pillars || "").trim()) b.pillars = fin.FINANCE_PILLARS_TEXT;
      brainLog(p, n === "finance" ? "Chuyển sang nuôi Page TÀI CHÍNH: 3 bài giá trị : 1 bài chốt đơn, soát câu chữ cam kết, không ẩn khách hỏi vay" : "Chuyển về nuôi Page chung");
    }
  }
  saveDb();
  return publicPage(p);
}

/** Bài của Page trong 7 ngày tới (đang chờ duyệt / đã duyệt / Facebook đã hẹn). */
function pipeline(pid, now = Date.now()) {
  return store().posts.filter((x) => x.pageIds.includes(String(pid)) && ["review", "approved", "scheduled", "publishing"].includes(x.status) && x.scheduledAt && Date.parse(x.scheduledAt) > now && Date.parse(x.scheduledAt) < now + WEEK);
}

/** Chọn khung giờ còn trống trong 7 ngày tới: rải đều các ngày, vào giờ hiệu quả, tối đa maxPerDay bài/ngày. */
export function pickSlots(pid, need, hours, { maxPerDay = 2, now = Date.now(), extra = [] } = {}) {
  const H = (hours?.length ? hours : [9, 20]).slice(0, 3);
  const taken = [...pipeline(pid, now).map((x) => Date.parse(x.scheduledAt)), ...extra.map((d) => +d)];
  const ymd = (t) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(t);
  const out = [];
  const used = () => [...taken, ...out.map((d) => d.getTime())];
  const ok = (slot) => slot.getTime() > now + 30 * 60_000 && slot.getTime() < now + WEEK
    && !used().some((t) => Math.abs(t - slot.getTime()) < 3 * 3600_000)
    && used().filter((t) => ymd(t) === ymd(slot.getTime())).length < maxPerDay;
  const tryDay = (d, rot) => { for (let k = 0; k < H.length; k++) { const s = vnSlot(now + d * 86400_000, `${String(H[(rot + k) % H.length]).padStart(2, "0")}:00`); if (ok(s)) { out.push(s); return true; } } return false; };
  // Lượt 1: các ngày cách đều nhau (bắt đầu từ ngày mai).
  for (let i = 0; i < need; i++) tryDay(1 + Math.floor((i * 7) / need) % 7, i);
  // Lượt 2: còn thiếu thì lấp vào ngày nào còn chỗ, kể cả hôm nay.
  for (let d = 0; d <= 7 && out.length < need; d++) while (out.length < need && tryDay(d, out.length));
  return out.slice(0, need).sort((x, y) => x - y);
}

/** Mỗi ngày 1 Reels: một khung giờ cho mỗi ngày trong 7 ngày tới chưa có Reels (còn chỗ theo maxPerDay). */
export function reelDaySlots(pid, hours, { maxPerDay = 2, now = Date.now() } = {}) {
  const q = pipeline(pid, now);
  const ymd = (t) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(t);
  const H = [...new Set([...(hours?.length ? hours : []).slice(0, 3), 20, 12, 18, 9])];
  const has = new Set(q.filter(isReelPost).map((x) => ymd(Date.parse(x.scheduledAt))));
  const taken = q.map((x) => Date.parse(x.scheduledAt));
  const out = [];
  for (let d = 0; d <= 7; d++) {
    const day = ymd(now + d * 86400_000);
    if (has.has(day) || out.some((x) => ymd(x.getTime()) === day)) continue;
    for (const h of H) {
      const s = vnSlot(now + d * 86400_000, `${String(h).padStart(2, "0")}:00`), t = s.getTime();
      if (ymd(t) !== day || t <= now + 30 * 60_000 || t >= now + WEEK) continue;
      const all = [...taken, ...out.map((x) => x.getTime())];
      if (all.some((x) => Math.abs(x - t) < 3 * 3600_000) || all.filter((x) => ymd(x) === day).length >= maxPerDay) continue;
      out.push(s); break;
    }
  }
  return out;
}

const SPAM_RE = /(vay\s*(tiền|von|vốn)|giải\s*ngân|kiếm\s*tiền\s*(online|tại nhà)|việc\s*làm\s*online|cờ\s*bạc|casino|tài\s*xỉu|nổ\s*hũ|lô\s*đề|bit\.ly|tinyurl|t\.me\/|zalo\.me\/|click\s*(vào\s*)?link|xem\s*(video|ảnh)\s*(tại|ở)\s*(đây|link)|inbox\s*để\s*nhận\s*(quà|tiền)|hack\s*(fb|facebook|like))/i;
/** Bình luận spam: rao vay tiền, cờ bạc, kiếm tiền online, link rút gọn/nhóm lạ. */
export const isSpam = (text) => SPAM_RE.test(String(text || "")) || (String(text || "").match(/https?:\/\//g) || []).length >= 2;

async function hideComment(it) {
  const p = page(it.pageId);
  await graph("POST", it.commentId || it.threadId, { token: p.token, params: { is_hidden: true } });
  const x = getDb().inbox.find((y) => y.id === it.id);
  if (x) { x.status = "ignored"; x.hidden = true; }
  saveDb();
  brainLog(p, `Đã ẩn bình luận spam của ${it.author}: "${String(it.text).slice(0, 60)}"`);
}

const MAX_REF = 5;
/**
 * Phân tích bài nổi bật của các page tương tự (page tham khảo chọn từ mục Đối thủ) thành
 * "bài học" ngắn cho bộ não: chủ đề/định dạng ăn khách, câu mở, cách kêu gọi, khoảng trống.
 * Chỉ học cách làm, không chép nội dung. Lưu ở brain.refInsight, làm mới mỗi tuần.
 */
export async function analyzeRefPages(pid) { return withPageAi(page(pid), () => analyzeRefPagesNow(pid)); }
async function analyzeRefPagesNow(pid) {
  const p = page(pid);
  if (!p) throw new Error("không tìm thấy Page");
  const b = brainOf(p);
  const ids = b.refRivals || [];
  if (!ids.length) throw new Error("chưa chọn page tham khảo — chọn ở mục Page tham khảo của bộ não");
  const groups = await (_ref.posts || (await import("./rivals.js")).topRivalPosts)(ids, { days: 60, perRival: 8 });
  const withPosts = groups.filter((g) => g.posts.length);
  if (!withPosts.length) throw new Error("các page tham khảo chưa có bài nào — vào mục Đối thủ bấm Quét trước");
  const finance = isFinance(p);
  const list = withPosts.map((g) => `### ${g.name}${g.note ? ` (${g.note})` : ""}\n${g.posts.map((x, i) => `[${i + 1}] ${x.platform}${x.day ? ` ${x.day}` : ""}${x.hour != null ? ` ${x.hour}h` : ""} — ❤${x.likes ?? "?"} 💬${x.comments ?? "?"} ↗${x.shares ?? "?"}: ${String(x.text).replace(/\s+/g, " ").slice(0, 350)}`).join("\n")}`).join("\n\n");
  const text = await aiText(
    `Bạn là chuyên viên chiến lược nội dung. Đọc các bài tương tác cao nhất của vài Fanpage tương tự dưới đây (xếp theo tương tác cao → thấp trong từng page) và rút ra bài học cho Fanpage "${p.name}"${finance ? " (ngành tài chính: vay, thẻ, bảo hiểm)" : ""}. Viết tiếng Việt, ngắn gọn, đúng các mục (tiêu đề "## ", gạch đầu dòng "- "), tổng dưới 1800 ký tự:
## Chủ đề ăn khách
## Định dạng & câu mở bài hiệu quả
## Cách kêu gọi bình luận / chốt đơn
## Khoảng trống ${p.name} có thể chiếm
## 5 góc bài nên thử tuần này
Nêu tên page khi dẫn ví dụ. Chỉ dựa vào dữ liệu, không bịa số. Chỉ học cách làm (góc viết, cấu trúc, cách mở bài), KHÔNG đề xuất chép nguyên văn.${finance ? `\nĐây là ngành tài chính: KHÔNG học theo các câu cam kết chắc chắn được duyệt, "bao đậu", "nợ xấu vẫn vay", đòi phí trước, xin CCCD/OTP — nếu page tham khảo dùng kiểu này thì ghi rõ là KHÔNG nên làm theo.` : ""}`,
    list,
  );
  b.refInsight = { at: nowIso(), text: String(text).slice(0, 3000), pages: withPosts.map((g) => ({ name: g.name, posts: g.posts.length })) };
  saveDb();
  mem.saveRefInsight(p.id, b.refInsight).catch((e) => log("error", `Não ${p.name}: không lưu được bài học page tham khảo vào MongoDB: ${e.message}`));
  brainLog(p, `Phân tích ${withPosts.length} page tham khảo (${withPosts.reduce((s, g) => s + g.posts.length, 0)} bài nổi bật)`);
  return brainView(p);
}
/** Test có thể thay nguồn bài page tham khảo: _ref.posts = async (ids) => [...]. */
export const _ref = { posts: null };

/**
 * Sổ tay bài học: chấm mọi bài 90 ngày qua theo tiếp cận + người theo dõi (so với mức bình thường của Page),
 * gom bằng chứng theo dạng bài / giờ / trụ cột…, rồi AI SỬA sổ tay cũ (giữ quy tắc còn bằng chứng, bỏ quy tắc
 * hết bằng chứng, thêm quy tắc mới đủ ≥5 bài). Bản đang dùng ở brain.playbook, mọi bản lưu MongoDB.
 */
export async function learnPlaybook(pid) { return withPageAi(page(pid), () => learnPlaybookNow(pid)); }
async function learnPlaybookNow(pid, now = Date.now()) {
  const p = page(pid);
  if (!p) throw new Error("không tìm thấy Page");
  const b = brainOf(p);
  let [docs, days] = await Promise.all([mem.loadPosts(p.id, { now }), mem.loadDays(p.id, { now })]);
  let scored = mem.scorePosts(docs, days, now), old = false;
  // 90 ngày gần nhất chưa đủ bài (Page mới, hoặc lâu không đăng): học tạm từ lịch sử 1 năm, quy tắc tối đa "khá chắc".
  if (scored.filter((x) => x.lift != null).length < mem.MIN_POSTS_TO_LEARN) {
    [docs, days] = await Promise.all([mem.loadPosts(p.id, { now, days: 400 }), mem.loadDays(p.id, { now, days: 400 })]);
    const s365 = mem.scorePosts(docs, days, now, { windowDays: 365 });
    if (s365.filter((x) => x.lift != null).length >= mem.MIN_POSTS_TO_LEARN) { scored = s365; old = true; }
  }
  const usable = scored.filter((x) => x.lift != null);
  const facts = mem.groupFacts(scored), prog = mem.progress(scored, days, now);
  const prevRules = b.playbook?.rules || [];
  const base = { at: new Date(now).toISOString(), oldData: old, eligible: usable.length, paid: scored.filter((x) => x.paid).length, progress: prog, error: "" };
  if (usable.length < mem.MIN_POSTS_TO_LEARN) {
    b.playbook = { ...base, rules: prevRules, summary: "", note: `Mới có ${usable.length} bài đủ 3 ngày để chấm (cần ít nhất ${mem.MIN_POSTS_TO_LEARN}). Bộ não vẫn dựa vào giai đoạn Page và page tham khảo, sổ tay sẽ có khi đủ bài.` };
    saveDb();
    await mem.savePlaybook(p.id, { ...b.playbook, facts }).catch(() => {});
    return brainView(p);
  }
  const sorted = [...usable].sort((a, c) => c.lift - a.lift);
  const line = (x) => `- ${Math.round(x.lift * 100)}% · ${x.format === "reel" ? "Reels" : mem.KIND_LABEL[x.kind] || x.kind} · ${x.hour}h ${mem.WEEKDAY_LABEL[x.weekday] || ""}${x.pillar ? ` · ${x.pillar}` : ""}${x.brain ? " · bộ não" : ""}${x.experiment ? " · thử nghiệm" : ""}${x.reach != null ? ` · tiếp cận ${x.reach}` : ""}: ${String(x.text).replace(/\s+/g, " ").slice(0, 160)}`;
  const raw = await aiText(
    `Bạn là chuyên viên phân tích nội dung Fanpage. Mục tiêu duy nhất của Page "${p.name}" lúc này: TĂNG NGƯỜI THEO DÕI VÀ TIẾP CẬN. Mỗi bài đã được chấm so với mức bình thường của chính Page quanh lúc đăng (100% = bình thường, 200% = gấp đôi); bài chạy quảng cáo đã bị loại.
Nhiệm vụ: cập nhật SỔ TAY BÀI HỌC (tối đa 12 quy tắc ngắn, cụ thể, làm theo được khi lên bài).
- Giữ quy tắc cũ nếu BẰNG CHỨNG hiện tại vẫn ủng hộ (cập nhật số); BỎ quy tắc cũ không còn bằng chứng hoặc bị bằng chứng ngược lại.
- Quy tắc từ Page ("source":"page") phải dựa trên một dòng BẰNG CHỨNG có ít nhất ${mem.MIN_N} bài; ghi "n" = số bài đó; chỉ dùng số có trong dữ liệu, không bịa.
- Có thể thêm tối đa 2 quy tắc từ page tham khảo ("source":"doi-thu", "confidence":"thap") khi Page chưa có bằng chứng ngược lại.
- confidence: "cao" khi ≥10 bài và chênh rõ (≥140% hoặc ≤70%); "vua" khi ≥${mem.MIN_N} bài; còn lại "thap".
- Không đưa quy tắc khuyến khích câu tương tác rẻ (xin like/share, giật tít sai sự thật) — Facebook phạt và không ra người theo dõi thật.${isFinance(p) ? "\n- Page tài chính: không quy tắc nào được nới các luật ngành (không hứa chắc được duyệt, không xin CCCD/OTP, tỷ lệ 3 bài giá trị : 1 bài chốt đơn)." : ""}
Trả về JSON thuần: {"summary":"1-2 câu: điều quan trọng nhất học được tuần này","rules":[{"text":"quy tắc","evidence":"dẫn số liệu, vd: Reels 12 bài đạt 210%","n":12,"confidence":"cao|vua|thap","source":"page|doi-thu"}]}`,
    `SỔ TAY HIỆN TẠI:\n${prevRules.map((r) => `- ${r.text} (${r.evidence || "?"})`).join("\n") || "(chưa có)"}
${(b.playbookBlocked || []).length ? `QUY TẮC CHỦ PAGE ĐÃ XOÁ, KHÔNG ĐƯA LẠI:\n${b.playbookBlocked.map((x) => `- ${x}`).join("\n")}\n` : ""}
BẰNG CHỨNG (${usable.length} bài trong ${old ? "1 năm — 90 ngày gần nhất chưa đủ bài, đây là DỮ LIỆU CŨ: ghi rõ trong evidence, không quy tắc nào được \"cao\"" : "90 ngày"}${base.paid ? `, đã loại ${base.paid} bài nghi chạy quảng cáo` : ""}):
${mem.factLines(facts) || "(chưa nhóm nào đủ bài để so)"}
TIẾN BỘ: ${prog.text}
BÀI TỐT NHẤT:\n${sorted.slice(0, 6).map(line).join("\n")}
BÀI KÉM NHẤT:\n${sorted.slice(-6).reverse().map(line).join("\n")}
${b.refInsight?.text ? `BÀI HỌC TỪ PAGE THAM KHẢO:\n${b.refInsight.text.slice(0, 1200)}` : ""}`,
  );
  let j;
  try { j = JSON.parse(String(raw).replace(/^```(?:json)?|```$/g, "").trim()); } catch { throw new Error("AI trả sổ tay không đúng định dạng"); }
  const rules = mem.cleanRules(j.rules, b.playbookBlocked || []).map((r) => (old && r.confidence === "cao" ? { ...r, confidence: "vua" } : r));
  b.playbook = { ...base, rules, summary: String(j.summary || "").slice(0, 400), note: old ? "Học từ bài cũ (trong 1 năm) vì 90 ngày gần nhất chưa đủ bài; sổ tay tự chuyển sang dữ liệu mới khi Page đăng đủ bài." : "" };
  saveDb();
  await mem.savePlaybook(p.id, { ...b.playbook, facts }).catch((e) => log("error", `Não ${p.name}: không lưu được sổ tay vào MongoDB: ${e.message}`));
  brainLog(p, `Học từ ${usable.length} bài: sổ tay có ${rules.length} quy tắc. ${prog.text}`);
  return brainView(p);
}
/** Chủ Page xoá một quy tắc sai: bỏ khỏi sổ tay và chặn AI đưa lại. */
export function removePlaybookRule(pid, text) {
  const p = page(pid);
  if (!p) throw new Error("không tìm thấy Page");
  const b = brainOf(p), t = String(text || "").trim();
  if (!t) throw new Error("thiếu quy tắc cần xoá");
  if (b.playbook?.rules) b.playbook.rules = b.playbook.rules.filter((r) => r.text !== t);
  b.playbookBlocked = [...new Set([...(b.playbookBlocked || []), t.slice(0, 220)])].slice(-40);
  brainLog(p, `Xoá quy tắc khỏi sổ tay: "${t.slice(0, 80)}"`);
  saveDb();
  return brainView(p);
}

/** AI chọn chủ đề cho n bài, dựa trên dữ liệu thật của Page. */
async function brainTopics(p, n, reels) {
  const b = brainOf(p);
  const ins = store().insights[p.id] || {};
  const rep = getGrowth(p.id);
  const recent = store().posts.filter((x) => x.pageIds.includes(p.id)).slice(0, 20).map((x) => x.topic || String(x.text).slice(0, 80)).filter(Boolean);
  const top = [...(ins.posts || [])].sort((a, c) => c.score - a.score).slice(0, 6);
  const finance = isFinance(p);
  const sg = pageStrategy(p, ins);
  const pb = mem.playbookPrompt(b.playbook);
  const tries = pb ? Math.max(1, Math.round(n * 0.2)) : 0;
  const raw = await aiText(
    finance ? fin.financeTopicPrompt(p.name, n, reels) : `Bạn là trưởng nhóm nội dung của Fanpage "${p.name}". Lên ${n} ý tưởng bài cho 7 ngày tới, đúng chiến lược của giai đoạn Page hiện tại (xem GIAI ĐOẠN PAGE bên dưới: tỷ lệ nội dung, số bài bán hàng tối đa), ưu tiên kiểu nội dung đang hiệu quả, KHÔNG lặp chủ đề gần đây. ${reels ? `Trong đó ${reels} ý tưởng là Reels (video ngắn).` : "Không cần Reels."} Trả về JSON thuần: {"ideas":[{"topic":"chủ đề + góc viết cụ thể 1-2 câu","format":"post|reel","pillar":"bán hàng|hữu ích|câu chuyện|tương tác"}]}`,
    `${strategyPrompt(sg, b.edge)}
${b.pillars ? `Trụ cột nội dung chủ Page muốn:\n${b.pillars}\n` : ""}Dạng bài hiệu quả: ${formatStats(ins.posts || []).map((f) => `${f.label} TB ${f.avg}`).join(", ") || "chưa có"}
Bài tốt nhất:\n${top.map((x) => `- ${x.score} điểm: ${x.message.slice(0, 150).replace(/\n/g, " ")}`).join("\n") || "(chưa có)"}
Chủ đề đã soạn gần đây (tránh lặp):\n${recent.map((t) => `- ${t}`).join("\n") || "(chưa có)"}
${rep?.summary ? `Nhận xét tuần này: ${rep.summary}` : ""}
${b.refInsight?.text ? `Bài học từ các page tương tự (chỉ học góc viết/định dạng, KHÔNG chép nội dung của họ):\n${b.refInsight.text.slice(0, 1800)}` : ""}
${pb ? `${pb}\nTHỬ NGHIỆM: trong ${n} ý tưởng, đúng ${tries} ý là thử nghiệm có chủ đích (góc, dạng bài hoặc kiểu mở bài CHƯA có trong sổ tay) để Page học thêm; thêm "experiment": true vào các ý đó, các ý còn lại bám sổ tay.` : ""}`,
  );
  let ideas;
  try { ideas = (JSON.parse(raw.replace(/^```(?:json)?|```$/g, "").trim()).ideas || []).slice(0, n); }
  catch { ideas = raw.split("\n").map((l) => l.replace(/^[-*\d.\s]+/, "").trim()).filter(Boolean).slice(0, n).map((topic) => ({ topic, format: "post" })); }
  if (finance) return fin.enforceMix(ideas, n);
  // Trần bài bán hàng theo giai đoạn (Page 0 theo dõi: không bài bán hàng nào).
  if (b.followStage !== false) {
    let room = Math.floor((n * sg.salesMax) / 100);
    ideas = ideas.filter((x) => !/bán hàng|ban-hang|chot|chốt/i.test(String(x?.pillar || "")) || room-- > 0);
  }
  return ideas;
}

/** Tỷ lệ Reels tính trên cả 7 ngày tới (bài đã xếp + bài sắp soạn), không phải riêng lượt này. */
const isReelPost = (x) => x.format === "reel" || ((x.needsVideo || x.hookVideo) && !["scheduled", "publishing", "published"].includes(x.status)); // đã lên Facebook thì tính theo dạng thật
export function reelsToMake(b, queued, n) {
  const total = queued.length + n;
  const want = Math.round((total * (b.reelShare || 0)) / 100);
  return Math.max(0, Math.min(n, want - queued.filter(isReelPost).length));
}
/** AI không phải lúc nào cũng trả đúng số Reels: ép đúng `reels` ý tưởng là Reels. */
export function forceReels(ideas, reels) {
  const out = (ideas || []).map((x) => ({ ...x, format: x?.format === "reel" ? "reel" : "post" }));
  let have = out.filter((x) => x.format === "reel").length;
  for (const x of out) { if (have <= reels) break; if (x.format === "reel") { x.format = "post"; have--; } }
  for (const x of out) { if (have >= reels) break; if (x.format !== "reel" && x.pillar !== "chot-don") { x.format = "reel"; have++; } }
  return out;
}

/** Một vòng của bộ não cho một Page. Trả về tóm tắt việc đã làm. */
export async function runBrain(pid, opts = {}) { return withPageAi(page(pid), () => runBrainNow(pid, opts)); }
async function runBrainNow(pid, { force = false } = {}) {
  const p = page(pid);
  if (!p) throw new Error("không tìm thấy Page");
  const b = brainOf(p);
  const done = [];
  b.lastRunAt = nowIso();
  b.nextAt = new Date(Date.now() + 3600_000).toISOString();
  saveDb();
  // 1. Số liệu mỗi ngày, đề xuất mỗi tuần.
  if (force || !b.insightsAt || Date.now() - Date.parse(b.insightsAt) > 20 * 3600_000) {
    try { await refreshInsights(p.id); b.insightsAt = nowIso(); done.push("cập nhật số liệu"); }
    catch (e) { brainLog(p, `Không lấy được số liệu: ${e.message}`); }
  }
  if (!b.reportAt || Date.now() - Date.parse(b.reportAt) > WEEK) {
    try { await growthReport(p.id); b.reportAt = nowIso(); done.push("viết đề xuất tuần"); }
    catch (e) { brainLog(p, `Không viết được đề xuất: ${e.message}`); }
  }
  if (b.refRivals?.length && (!b.refInsight || Date.now() - Date.parse(b.refInsight.at) > WEEK)) {
    try { await analyzeRefPages(p.id); done.push("phân tích page tham khảo"); }
    catch (e) { brainLog(p, `Không phân tích được page tham khảo: ${e.message}`); }
  }
  if (!b.playbook || Date.now() - Date.parse(b.playbook.at) > WEEK) {
    try { await learnPlaybook(p.id); if (b.playbook?.rules?.length) done.push("cập nhật sổ tay bài học"); }
    catch (e) { b.playbook = { ...(b.playbook || { rules: [] }), at: nowIso(), error: e.message }; brainLog(p, `Không học được từ kết quả bài: ${e.message}`); }
  }
  // 2. Giữ đủ bài cho 7 ngày tới.
  const queued = pipeline(p.id);
  const have = queued.length;
  // Theo giai đoạn Page (trừ khi chủ Page tắt). Reels ít nhất bằng mức của giai đoạn, nhưng chỉ khi app tự dựng
  // được video (đã cài Mẫu video hook); không thì Reels nằm chờ bạn gắn video, nên giữ tỷ lệ đã cài.
  const sg = b.followStage === false ? null : pageStrategy(p);
  if (sg && sg.stage !== b.stage) { if (b.stage) brainLog(p, `Page chuyển sang giai đoạn ${sg.label} (${sg.range}): đổi chiến lược bài`); b.stage = sg.stage; }
  const bEff = sg && b.hookVideo ? { ...b, reelShare: Math.max(b.reelShare || 0, sg.reelShare) } : b;
  const hours = store().insights[p.id]?.topHours, maxPerDay = b.maxPerDay || 2;
  const reelSlots = b.dailyReel ? reelDaySlots(p.id, hours, { maxPerDay }) : [];
  const need = Math.min(6, Math.max(0, (b.postsPerWeek || 5) - have - reelSlots.length));
  if (need || reelSlots.length) {
    const postSlots = need ? pickSlots(p.id, need, hours, { maxPerDay, extra: reelSlots }) : [];
    const reels = reelSlots.length + (b.dailyReel ? 0 : reelsToMake(bEff, queued, postSlots.length));
    const n = reelSlots.length + postSlots.length;
    const got = n ? forceReels(await brainTopics(p, b.dailyReel ? n + 2 : n, reels), reels) : []; // dư 2 ý: bộ lọc tỷ lệ bài bán hàng có thể bỏ bớt
    // Khung "mỗi ngày 1 Reels" nhận ý tưởng Reels; khung còn lại giữ thứ tự AI đưa.
    const rq = got.filter((x) => x.format === "reel"), pq = got.filter((x) => x.format !== "reel");
    const pairs = b.dailyReel
      ? [...reelSlots.map((at) => [at, rq.shift()]), ...postSlots.map((at) => [at, pq.shift() || (rq[0] && { ...rq.shift(), format: "post" })])]
      : postSlots.map((at, i) => [at, got[i]]);
    const plan = pairs.filter(([, x]) => x).sort((a, c) => a[0] - c[0]);
    const slots = plan.map(([at]) => at), ideas = plan.map(([, x]) => x);
    let made = 0;
    for (let i = 0; i < slots.length && i < ideas.length; i++) {
      if (!b.enabled || p.enabled === false) break; // bị tắt giữa chừng thì dừng ngay
      const idea = ideas[i];
      const reel = idea.format === "reel";
      try {
        const post = await draftPost({ topic: idea.topic, pageIds: [p.id], scheduledAt: slots[i].toISOString(), format: "post",
          extra: [reel ? (b.hookVideo ? "Đây là caption cho Reels (video ngắn): 1-3 câu. Sau caption thêm kịch bản chữ hiện trên video, mỗi dòng không emoji, không hashtag: dòng 'Hook video: …' là MỘT câu tối đa 12 chữ gây tò mò ngay giây đầu. Nếu hook hứa một danh sách (N việc/cách/quy tắc/lỗi…, N từ 2 đến 4) thì thêm đúng N dòng 'Cảnh: …', mỗi dòng một ý cụ thể tối đa 12 chữ, bắt đầu bằng số thứ tự (vd 'Cảnh: 1. Chia lương làm 3 hũ ngay ngày nhận'), rồi dòng 'Kết video: …' là câu hỏi mời bình luận tối đa 10 chữ. Hook không hứa danh sách thì chỉ có dòng Hook video. Video chỉ là chữ trên nền clip minh hoạ chung: caption và kịch bản KHÔNG được hứa trong video có ảnh/ví dụ trước–sau, quay màn hình, unbox, đáp án hay ảnh để đoán; các bước phải đúng thứ tự làm thật" : "Đây là caption cho Reels (video ngắn): 1-3 câu. Thêm dòng cuối 'Ý tưởng quay: …' mô tả video 15-30 giây cần quay") : "",
            isFinance(p) && idea.pillar === "chot-don" ? "Bài chốt đơn: nêu ai phù hợp, điều kiện, chi phí cần lưu ý; kêu gọi xem link đăng ký ở bình luận ghim" : "",
            isFinance(p) && idea.pillar && idea.pillar !== "chot-don" ? "Bài giá trị: không bán hàng, không chèn link; kết bài bằng một câu hỏi mời mọi người bình luận" : ""].filter(Boolean).join(". "),
          status: b.autoPublish && !reel ? "approved" : "review" });
        post.brain = true; if (reel) post.needsVideo = true; if (idea.pillar) post.pillar = String(idea.pillar).slice(0, 40); if (idea.experiment === true) post.experiment = true;
        if (post.risks?.length) brainLog(p, `Bài "${String(idea.topic).slice(0, 50)}" có câu chữ cần xem lại (${post.risks.join(", ")}) — để Chờ duyệt`);
        if (reel && b.hookVideo) {
          try {
            await makeHookVideo(p.id, { postId: post.id });
            if (b.autoPublish && !post.risks?.length) { post.status = "approved"; post.approvedAt = nowIso(); }
          } catch (e) { brainLog(p, `Không dựng được video hook cho "${String(idea.topic).slice(0, 50)}": ${e.message} — bài Reels để Chờ duyệt`); }
        }
        made++;
      } catch (e) { brainLog(p, `Không soạn được bài "${String(idea.topic).slice(0, 50)}": ${e.message}`); break; }
    }
    saveDb();
    if (made) done.push(`soạn ${made} bài ${b.autoPublish ? "(tự đăng đúng giờ)" : "(vào Chờ duyệt)"}`);
    if (made) setTimeout(() => publishDue().catch(() => {}), 500);
  }
  if (done.length) brainLog(p, done.join(", "));
  return brainView(p);
}
