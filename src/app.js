import "./network-policy.js";
import fs from "node:fs";
import path from "node:path";
import { ROOT, getDb, saveDb, log, tailLogs } from "./store.js";
import { listPlatforms, getPacks, getOp } from "./ops.js";
import * as tasks from "./tasks.js";
import { listAccounts, createAccount, updateAccount, deleteAccount, checkAccount, bulkImport, accountSecrets, getAccount, listJoinedGroups, listDestinations, refreshSession } from "./accounts.js";
import { runStats, bridgeStats } from "./runner.js";
import { takeNextTask, completeTask } from "./bridge.js";
import * as bridge from "./bridge.js";
import { id, nowIso, parseCookies } from "./util.js";
import { listPosts, createPost, updatePost, deletePost } from "./posts.js";
import { startLoginSession, listLoginSessions, getLoginSession, cancelLoginSession } from "./login.js";
import { startZaloQr, getZaloQr, cancelZaloQr } from "./zalo-qr.js";
import { profileInfo, removeProfile } from "./profiles.js";
import { queuePost, queueState, tick as publishTick } from "./publisher.js";
import { listCampaigns, createCampaign, updateCampaign, deleteCampaign, runCampaignNow, DEFAULT_AI_PROMPT } from "./campaigns.js";
import { createPost as browserPost } from "./browser.js";
import * as agent from "./agent.js";
import * as inbox from "./inbox.js";
import * as yt from "./youtube.js";
import * as cover from "./cover.js";
import * as threadsRadar from "./threads.js";
import * as igRadar from "./instagram.js";
import * as rivals from "./rivals.js";
import { radarStats } from "./stats.js";
import * as market from "./market.js";
import * as studio from "./studio.js";
import * as javis from "./javis.js";
import { MEDIA_DIR, gateways as revidGateways } from "./revid.js";
import * as leads from "./leads.js";
import * as outreach from "./outreach.js";
import * as mk from "./marketing.js";
import * as boot from "./boot.js";
import { tagIndex, EDITION, PLATFORMS } from "./edition.js";
import { asActor, listActivity, activityCsv } from "./activity.js";
import * as commentStyle from "./comment-style.js";
import { scanWebsite } from "./security-scan.js";

const PUBLIC_DIR = path.join(ROOT, "public");
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".json": "application/json; charset=utf-8",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
};

const routes = [];
function route(method, pattern, handler) {
  // Chặn ngay lúc nạp module: hai route cùng method + cùng regex thì bản thứ hai
  // không bao giờ chạy (dispatch dừng ở match đầu). Đây chính là lỗi từng làm
  // /api/extension/sync và /api/custom-ops âm thầm mất phần chống trùng.
  const dup = routes.find((r) => r.method === method && r.pattern.source === pattern.source);
  if (dup) {
    throw new Error(
      `Route trùng: ${method} ${pattern.source} đã đăng ký trước đó. ` +
        `Xoá bản cũ hoặc đổi đường dẫn — bản thứ hai sẽ không bao giờ chạy.`,
    );
  }
  routes.push({ method, pattern, handler });
}

function send(res, status, body, headers = {}) {
  const isJson = typeof body === "object" && !Buffer.isBuffer(body);
  res.writeHead(status, {
    "content-type": isJson ? "application/json; charset=utf-8" : "text/plain; charset=utf-8",
    "cache-control": "no-store",
    ...headers,
  });
  res.end(isJson ? JSON.stringify(body) : body);
}

function cors(req, res) {
  const origin = req.headers.origin || "";
  if (/^chrome-extension:\/\//.test(origin) || /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin)) {
    res.setHeader("access-control-allow-origin", origin);
    res.setHeader("access-control-allow-methods", "GET,POST,PATCH,DELETE,OPTIONS");
    res.setHeader("access-control-allow-headers", "content-type");
    res.setHeader("access-control-max-age", "600");
  }
}

async function readJson(req, limit = 64 * 1024 * 1024) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new Error("body quá lớn");
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  const text = Buffer.concat(chunks).toString("utf8");
  try {
    return JSON.parse(text);
  } catch {
    throw new Error("JSON không hợp lệ");
  }
}

/* ------------------------------- API routes ------------------------------ */

route("GET", /^\/api\/health$/, async () => ({ ok: true, app: "SocialAI", at: nowIso(), pid: process.pid, tasks: boot.status() }));

route("POST", /^\/api\/security-scan$/, async (req) => {
  const body = await readJson(req, 2048);
  return await scanWebsite(body.url);
});

/* ------------------------- Cài đặt từng bước (wizard) ------------------------ */
// Hồ sơ "bạn bán gì": AI dùng khi viết bình luận, trả lời khách, viết bài.
const BIZ_KEYS = ["name", "industry", "products", "audience", "usp", "tone", "avoid"];
route("GET", /^\/api\/business$/, async () => ({ ...Object.fromEntries(BIZ_KEYS.map((k) => [k, ""])), ...(getDb().brain?.business || {}) }));
route("PATCH", /^\/api\/business$/, async (req) => {
  const body = await readJson(req);
  const d = getDb();
  d.brain ||= {};
  const b = (d.brain.business ||= {});
  for (const k of BIZ_KEYS) if (body[k] !== undefined) b[k] = String(body[k]).trim().slice(0, 2000);
  saveDb();
  log("info", "Đã lưu hồ sơ kinh doanh");
  return b;
});
// Tiến độ cài đặt: wizard dựa vào đây để đánh dấu bước nào đã xong.
route("GET", /^\/api\/setup$/, async () => {
  const d = getDb();
  const b = d.brain?.business || {};
  const s = d.settings || {};
  const provider = s.aiProvider || "openai";
  const accounts = listAccounts();
  const { careState } = await import("./cham-soc.js");
  return {
    done: !!s.setupDoneAt,
    business: !!(b.name || b.products),
    ai: { provider, ready: provider === "openai" ? !!s.openaiApiKey : null },
    extension: bridge.connection().connected,
    accounts: { total: accounts.length, ok: accounts.filter((a) => a.status === "ok").length },
    mode: careState().mode,
  };
});
route("POST", /^\/api\/setup\/done$/, async (req) => {
  const body = await readJson(req).catch(() => ({}));
  const d = getDb();
  d.settings.setupDoneAt = nowIso();
  d.settings.setupSkipped = !!body?.skipped;
  saveDb();
  log("info", body?.skipped ? "Đã bỏ qua cài đặt từng bước" : "Đã hoàn tất cài đặt từng bước");
  return { ok: true };
});

/* Lịch sử hoạt động: mọi việc tool đã làm ra bên ngoài + ai làm. */
const activityFilter = (u) => ({
  type: u.searchParams.get("type") || "", by: u.searchParams.get("by") || "", status: u.searchParams.get("status") || "",
  accountId: u.searchParams.get("accountId") || "", platform: u.searchParams.get("platform") || "", q: u.searchParams.get("q") || "", days: Number(u.searchParams.get("days")) || 0,
});
route("GET", /^\/api\/activity$/, async (_req, _p, u) => listActivity({ ...activityFilter(u), limit: Number(u.searchParams.get("limit")) || 200, offset: Number(u.searchParams.get("offset")) || 0 }));
route("GET", /^\/api\/activity\/export\.csv$/, async (_req, _p, u) => ({ status: 200, headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": 'attachment; filename="lich-su-hoat-dong.csv"' }, body: activityCsv(activityFilter(u)) }));

route("GET", /^\/api\/state$/, async () => {
  const d = getDb();
  const platforms = listPlatforms({ customOps: d.customOps });
  const accounts = listAccounts();
  return {
    at: nowIso(),
    settings: { ...d.settings, openaiApiKey: d.settings.openaiApiKey ? "đã nhập" : "" },
    platforms,
    accounts,
    stats: runStats(),
    bridge: bridgeStats(),
    logs: tailLogs(60),
    posts: listPosts(),
  };
});

// Direct login (method 2): a real Chrome window with a dedicated persistent
// profile per channel. The window is opened by the server, the user signs in
// normally, and we capture the resulting cookies into a new account.
route("POST", /^\/api\/login-sessions$/, async (req) => {
  const body = await readJson(req);
  if (!body.platform) throw new Error("thiếu platform");
  return startLoginSession({ platform: body.platform, label: body.label, proxy: body.proxy });
});

/**
 * Cập nhật phiên cho một kênh đã có (thường là khi "Hết phiên"):
 *   method "extension" — extension đọc cookie trong Chrome bạn đang dùng hằng ngày;
 *   method "browser"   — mở lại cửa sổ đăng nhập (dùng lại profile riêng của kênh);
 *   method "paste"     — dán bộ cookie mới.
 * Cả ba đều thay hẳn bộ cookie, chặn phiên của người khác và kiểm tra ngay.
 */
route("POST", /^\/api\/accounts\/([\w-]+)\/session$/, async (req, [accountId]) => {
  const body = await readJson(req);
  const account = getAccount(accountId);
  if (!account) return { status: 404, body: { error: "không tìm thấy account" } };
  const method = body.method || "extension";
  if (method === "paste") {
    return refreshSession(accountId, { cookies: body.cookies, userAgent: body.userAgent, source: "paste", allowOtherUser: Boolean(body.allowOtherUser) });
  }
  if (method === "browser") {
    const r = await startLoginSession({ accountId });
    return { method, loginSessionId: r.id, status: r.status, message: r.message };
  }
  if (method === "extension") {
    const conn = bridge.connection();
    if (!conn.connected) {
      throw new Error("Chưa thấy extension SocialAI kết nối. Mở Chrome có cài extension (đã đăng nhập đúng tài khoản) rồi thử lại, hoặc chọn \"Đăng nhập lại trong cửa sổ riêng\".");
    }
    const task = bridge.enqueueSessionTask({ account });
    return { method, taskId: task.id, status: task.status };
  }
  throw new Error(`cách cập nhật không hợp lệ: ${method}`);
});

route("GET", /^\/api\/accounts\/([\w-]+)\/session\/([\w-]+)$/, async (_req, [accountId, taskId]) => {
  const task = bridge.getTask(taskId);
  if (!task || task.kind !== "session" || task.accountId !== accountId) {
    return { status: "expired", result: { ok: false, error: "Extension không nhận việc kịp (quá 3 phút). Kiểm tra Chrome và extension rồi thử lại." } };
  }
  return { status: task.status, result: task.result };
});

// Zalo: quét mã QR ngay trong app, mỗi phiên thêm (hoặc cập nhật) một tài khoản.
route("POST", /^\/api\/zalo\/qr$/, async (req) => startZaloQr(await readJson(req).catch(() => ({}))));
route("GET", /^\/api\/zalo\/qr\/([\w-]+)$/, async (_req, [sid]) => getZaloQr(sid));
route("POST", /^\/api\/zalo\/qr\/([\w-]+)\/cancel$/, async (_req, [sid]) => cancelZaloQr(sid));

route("GET", /^\/api\/login-sessions$/, async () => listLoginSessions());

route("GET", /^\/api\/login-sessions\/([\w-]+)$/, async (_req, [sid]) => {
  const s = getLoginSession(sid);
  if (!s) return { status: 404, body: { error: "không tìm thấy phiên" } };
  return s;
});

route("POST", /^\/api\/login-sessions\/([\w-]+)\/cancel$/, async (_req, [sid]) => cancelLoginSession(sid));

route("GET", /^\/api\/profiles\/([\w.-]+)$/, async (_req, [pid]) => profileInfo(pid));

route("DELETE", /^\/api\/profiles\/([\w.-]+)$/, async (_req, [pid]) => ({ removed: removeProfile(pid) }));



route("GET", /^\/api\/accounts$/, async (req) => {
  const url = new URL(req.url, "http://x");
  return listAccounts({ platform: url.searchParams.get("platform") || undefined });
});

route("POST", /^\/api\/accounts$/, async (req) => {
  const body = await readJson(req);
  const account = createAccount(body);
  return { status: 201, body: account };
});

route("POST", /^\/api\/accounts\/bulk$/, async (req) => {
  const body = await readJson(req);
  return bulkImport(body);
});

route("PATCH", /^\/api\/accounts\/([\w-]+)$/, async (req, [accountId]) => {
  const body = await readJson(req);
  return updateAccount(accountId, body);
});

route("DELETE", /^\/api\/accounts\/([\w-]+)$/, async (_req, [accountId]) => deleteAccount(accountId));
// Nhiều tài khoản: vai trò (đọc / làm), hạn mức riêng, cho chạy lại sau khi nghỉ
route("PATCH", /^\/api\/accounts\/([\w-]+)\/pool$/, async (req, [accountId]) => (await import("./pool.js")).setPool(accountId, await readJson(req)));
route("POST", /^\/api\/accounts\/([\w-]+)\/wake$/, async (_r, [accountId]) => (await import("./pool.js")).wake(accountId));

route("GET", /^\/api\/accounts\/([\w-]+)\/secrets$/, async (_req, [accountId]) => {
  const account = getAccount(accountId);
  if (!account) return { status: 404, body: { error: "không tìm thấy account" } };
  return accountSecrets(account);
});

route("GET", /^\/api\/accounts\/([\w-]+)\/destinations$/, async (req, [accountId]) => {
  const cached = new URL(req.url, "http://x").searchParams.get("cached") === "1";
  return listDestinations(accountId, { cached });
});

route("GET", /^\/api\/accounts\/([\w-]+)\/groups$/, async (req, [accountId]) => {
  const q = new URL(req.url, "http://x").searchParams;
  const actAs = q.get("actAs") || "";
  if (q.get("cached") === "1") {
    const account = getAccount(accountId);
    if (!account) return { status: 404, body: { error: "không tìm thấy account" } };
    const empty = { groups: [], hasMore: false, at: null };
    return actAs ? account.pageGroupsCache?.[actAs] || empty : account.groupsCache || empty;
  }
  return listJoinedGroups(accountId, { actAs });
});

route("GET", /^\/api\/campaign-prompt$/, async () => ({ prompt: DEFAULT_AI_PROMPT }));
const headless = () => getDb().settings.browserHeadless !== false;
const feedCache = new Map();

route("GET", /^\/api\/posts$/, async (req) => {
  const q = new URL(req.url, "http://x").searchParams;
  return listPosts({ from: q.get("from"), to: q.get("to") });
});
route("POST", /^\/api\/posts$/, async (req) => {
  const post = createPost(await readJson(req));
  setTimeout(publishTick, 500);
  return post;
});
route("POST", /^\/api\/posts\/([\w-]+)\/publish$/, async (req, [postId]) => {
  const { onlyFailed = false } = await readJson(req).catch(() => ({}));
  return queuePost(postId, { onlyFailed });
});
route("GET", /^\/api\/queue$/, async () => queueState());
// Dry run: open the composer and type, but don't click Post. Returns a screenshot path.
route("POST", /^\/api\/test-post$/, async (req) => {
  const { accountId, type, targetId, text } = await readJson(req);
  const account = getAccount(accountId);
  if (!account) return { status: 404, body: { error: "không tìm thấy account" } };
  const r = await browserPost(account, { type, targetId }, { text: text || "thử", dryRun: true });
  return { ...r, shot: r.shot ? String(r.shot).split("/data/")[1] : "" };
});
route("GET", /^\/api\/campaigns$/, async () => listCampaigns());
route("POST", /^\/api\/campaigns$/, async (req) => createCampaign(await readJson(req)));
route("PATCH", /^\/api\/campaigns\/([\w-]+)$/, async (req, [cid]) => updateCampaign(cid, await readJson(req)));
route("DELETE", /^\/api\/campaigns\/([\w-]+)$/, async (_req, [cid]) => deleteCampaign(cid));
route("GET", /^\/api\/campaigns\/brain$/, async () => (await import("./campaigns.js")).commentBrain());
route("POST", /^\/api\/campaigns\/brain\/learn$/, async () => (await import("./campaigns.js")).learnCommentBrain());
route("POST", /^\/api\/campaigns\/brain\/rules\/remove$/, async (req) => (await import("./campaigns.js")).removeCommentRule((await readJson(req)).text));
route("POST", /^\/api\/campaigns\/([\w-]+)\/run$/, async (_req, [cid]) => runCampaignNow(cid));
// Săn khách (Lead Radar rút gọn): quét feed nhóm → lọc từ khoá → bắt SĐT → lead + CSV.

// Nhắn tin chăm khách (Lead Outreach): lead → soạn tin → duyệt → extension gửi.
route("GET", /^\/api\/cham-soc$/, async () => (await import("./cham-soc.js")).careState());
route("POST", /^\/api\/cham-soc$/, async (req) => (await import("./cham-soc.js")).setCareMode((await readJson(req)).mode));
route("GET", /^\/api\/duyet$/, async () => { const c = await import("./cham-soc.js"); return { ...c.careState(), items: c.listPending() }; });
route("PATCH", /^\/api\/duyet\/([\w:-]+)$/, async (req, [k]) => (await import("./cham-soc.js")).editPendingCampaignComment(k, (await readJson(req)).text));
route("POST", /^\/api\/duyet\/([\w:-]+)\/ok$/, async (req, [k]) => (await import("./cham-soc.js")).approvePending(k, await readJson(req).catch(() => ({}))));
route("POST", /^\/api\/duyet\/([\w:-]+)\/bo$/, async (req, [k]) => (await import("./cham-soc.js")).rejectPending(k));
// Extension hỏi "có tin nào cần gửi không" → server cắt đúng phần hạn mức còn lại.
// Gửi thật một tin đã duyệt: xếp vào hàng đợi bridge để extension gửi.

/* ---------------------- Marketing công cụ group Facebook ------------------- */
// Cùng một hàng đợi browser với publisher → mỗi lúc chỉ một thao tác trình duyệt.
// /api/leads (unified) vẫn là danh sách khách chính; /api/mk/leads chỉ lọc theo radar.
route("POST", /^\/api\/mk\/approvals$/, async (req) => { const b = await readJson(req); return mk.checkApprovals(b.accountId, b.groupIds); });
route("GET", /^\/api\/mk\/groupscans$/, async () => mk.listGroupScans());
route("POST", /^\/api\/mk\/groupsearch$/, async (req) => { const b = await readJson(req); return mk.startGroupSearch(b.accountId, b.q); });
route("POST", /^\/api\/mk\/keywordscan$/, async (req) => { const b = await readJson(req); return mk.startKeywordScan(b.accountId, b.groups, b.keywords); });
route("POST", /^\/api\/mk\/groups\/join$/, async (req) => { const b = await readJson(req); return mk.joinGroups(b.accountId, b.groups, { dryRun: !!b.dryRun, jobId: String(b.jobId || ""), actAs: String(b.actAs || "") }); });

/* ------------------- Khách hàng (Lead) B2B + Não săn khách ------------------ */
const lc = () => import("./leadcrm.js");
const lq = (u) => ({ status: u.searchParams.get("status") || "", q: u.searchParams.get("q") || "", area: u.searchParams.get("area") || "", source: u.searchParams.get("source") || "", due: u.searchParams.get("due") === "1", limit: u.searchParams.get("limit") || 300 });
route("GET", /^\/api\/lead\/brain$/, async () => (await lc()).brain());
route("PUT", /^\/api\/lead\/brain$/, async (req) => (await lc()).setBrain(await readJson(req)));
route("POST", /^\/api\/lead\/brain\/run$/, async (req) => (await lc()).runBrain(await readJson(req).catch(() => ({}))));
route("GET", /^\/api\/lead\/runs\/([\w-]+)$/, async (_req, [rid]) => (await lc()).run(rid));
route("POST", /^\/api\/lead\/maps-search$/, async (req) => (await lc()).mapsSearch(await readJson(req)));
route("POST", /^\/api\/lead\/save-results$/, async (req) => (await lc()).saveResults(await readJson(req)));
route("GET", /^\/api\/lead\/list$/, async (_req, _p, u) => (await lc()).list(lq(u)));
route("GET", /^\/api\/lead\/export\.csv$/, async (_req, _p, u) => ({ status: 200, headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": 'attachment; filename="khach-hang-lead.csv"' }, body: (await lc()).csv(lq(u)) }));
route("POST", /^\/api\/lead$/, async (req) => (await lc()).add(await readJson(req)));
route("PATCH", /^\/api\/lead\/([\w-]+)$/, async (req, [lid]) => (await lc()).update(lid, await readJson(req)));
route("POST", /^\/api\/lead\/([\w-]+)\/pitch$/, async (_req, [lid]) => (await lc()).pitch(lid));

/* --------------------------- Bảng điều phối hợp nhất ----------------------- */
// Gom việc từ MỌI nguồn (người bấm, trợ lý AI, lịch hẹn giờ) về một danh sách
// để người vận hành thấy ngay "lúc này hệ thống định làm gì". Chỉ đọc.

/* --------------------- Hàng đợi công việc thống nhất ---------------------- */
// Một hàng đợi duy nhất cho MỌI việc: người bấm, AI tự quyết, lịch hẹn. Việc do
// AI tạo mang createdBy="ai" để người vận hành luôn phân biệt được ai đã ra lệnh.

route("GET", /^\/api\/tasks$/, async (_req, _p, url) => {
  const q = url.searchParams;
  const st = q.get("status");
  return {
    ok: true,
    tasks: tasks.listTasks({
      status: st ? st.split(",").map((x) => x.trim()).filter(Boolean) : undefined,
      createdBy: q.get("createdBy") || undefined,
      kind: q.get("kind") || undefined,
      accountId: q.get("accountId") || undefined,
      live: q.get("live") === "1",
      limit: Math.min(500, Math.max(1, Number(q.get("limit")) || 100)),
    }),
    locks: tasks.accountLockSnapshot(),
    at: new Date().toISOString(),
  };
});

// Đặt trước /api/tasks/:id để không bị route tham số nuốt mất.
route("GET", /^\/api\/tasks\/stats$/, async () => ({
  ok: true,
  ...tasks.stats(),
  loop: tasks.tickerStats().loop,
  tickers: tasks.tickerStats().rows,
  handlers: tasks.handlerNames(),
}));

route("POST", /^\/api\/tasks$/, async (req) => {
  const body = await readJson(req);
  if (!body?.what || !body?.kind) return { status: 400, body: { error: "cần kind và what" } };
  const t = tasks.enqueue({
    kind: body.kind,
    what: body.what,
    createdBy: body.createdBy,
    priority: body.priority,
    accountId: body.accountId,
    platform: body.platform,
    payload: body.payload,
    notBefore: body.notBefore,
    refOf: body.refOf,
    maxAttempts: body.maxAttempts,
  });
  return { status: 201, body: { ok: true, task: t } };
});

route("GET", /^\/api\/tasks\/([A-Za-z0-9_-]+)$/, async (_req, [taskId]) => {
  const t = tasks.getTask(taskId);
  if (!t) return { status: 404, body: { error: "không tìm thấy việc" } };
  return { ok: true, task: t };
});

route("POST", /^\/api\/tasks\/([A-Za-z0-9_-]+)\/cancel$/, async (req, [taskId]) => {
  const body = await readJson(req).catch(() => ({}));
  const r = tasks.cancelTask(taskId, { reason: body?.reason || "người dùng huỷ" });
  if (!r.ok) return { status: 409, body: r };
  return { ok: true, task: r.task };
});

// Chạy ngay một lượt bộ thực thi — dùng cho nút "chạy ngay" và cho test.
route("POST", /^\/api\/tasks\/drain$/, async (req) => {
  const body = await readJson(req).catch(() => ({}));
  const max = Math.min(20, Math.max(1, Number(body?.max) || 5));
  return { ok: true, ...(await tasks.drain({ max })) };
});

route("POST", /^\/api\/tasks\/tick$/, async () => ({ ok: true, ...tasks.tickNow() }));

/* ------------------------- API cho extension Chrome ------------------------ */
// Extension quét ngay trong tab đang đăng nhập → đẩy lead về đây.
route("POST", /^\/api\/extension\/leads$/, async (req) => leads.ingestLeads(await readJson(req)));
// Ghi chú: /api/extension/sync và /api/custom-ops trước đây bị đăng ký HAI lần;
// bản thứ hai (có chống trùng tài khoản và dedupe op) không bao giờ chạy vì
// dispatch dừng ở match đầu tiên. Nay chỉ còn một bản duy nhất ở mục
// "extension companion endpoints" bên dưới — sửa ở đó, đừng thêm lại ở đây.
route("GET", /^\/api\/extension\/status$/, async () => {
  const db = getDb();
  const conn = bridge.connection();
  return {
    ok: true,
    // Cờ cho biết extension còn kết nối hay không.
    connected: conn.connected,
    connection: conn,
    leads: (db.leads || []).length,
    scans: (db.leadScans || []).length,
    customOps: (db.customOps || []).length,
    outreach: outreach.stats(),
    lastScan: (db.leadScans || [])[0] || null,
  };
});
route("GET", /^\/api\/brain$/, async () => javis.brain());
route("POST", /^\/api\/write$/, async (req) => javis.write(await readJson(req)));
route("GET", /^\/api\/studio\/catalog$/, async () => studio.catalog());
route("POST", /^\/api\/media\/upload$/, async (req) => {
  const { dataUrl } = await readJson(req);
  const m = /^data:(?:image|video)\/(png|jpe?g|webp|mp4);base64,(.+)$/.exec(dataUrl || "");
  if (!m) throw new Error("chỉ nhận ảnh PNG, JPG, WEBP hoặc video MP4");
  const buf = Buffer.from(m[2], "base64");
  if (m[1] === "mp4" ? buf.length > 45e6 : buf.length > 15e6) throw new Error(m[1] === "mp4" ? "video quá 45MB" : "ảnh quá 15MB");
  fs.mkdirSync(MEDIA_DIR, { recursive: true });
  const name = `${id("up")}.${m[1] === "jpeg" ? "jpg" : m[1]}`;
  fs.writeFileSync(path.join(MEDIA_DIR, name), buf);
  return { url: `/media/${name}` };
});
route("POST", /^\/api\/studio\/upload$/, async (req) => studio.uploadRef(await readJson(req)));
route("GET", /^\/api\/studio$/, async () => studio.list());
route("POST", /^\/api\/studio$/, async (req) => studio.create(await readJson(req)));
route("DELETE", /^\/api\/studio\/([\w-]+)$/, async (_r, [x]) => studio.remove(x));
route("GET", /^\/api\/revidapi$/, async () => {
  const { creds, provider } = await import("./revid.js");
  const M = await import("./models.js");
  const c = creds();
  const cat = await M.catalog();
  const d = await M.defaults();
  return {
    base: c.base, keySource: c.keySource, hasKey: !!c.key, provider: provider(),
    balance: cat.balance, balanceVnd: cat.balanceVnd, vndPerCredit: cat.vndPerCredit,
    models: cat.chat.map((m) => m.id),
    modelList: cat.chat.map((m) => ({ id: m.id, name: m.name, free: m.free, creditsTurn: m.turnCredits, available: m.available })),
    defaults: d,
    stale: cat.errors.length > 0,
    fetchedAt: cat.fetchedAt,
  };
});

/** Danh mục + bảng giá đầy đủ (chat/ảnh/video) đọc live, kèm tình trạng cache. */
// ── chẩn đoán hai cổng RevidAPI (cổng bán vs cổng nguồn AI) ───────────────
// Không tốn credit: chỉ đọc danh mục/số dư và một POST rỗng bị từ chối trước
// khi trừ tiền. Dùng khi "AI không chạy" để biết ngay là do key, do cổng, hay
// do hết lượt miễn phí.
route("GET", /^\/api\/revid\/gateways$/, async () => revidGateways());

route("POST", /^\/api\/revid\/reset-free-tier$/, async () => {
  const M = await import("./models.js");
  M.clearFreeTierExhausted();
  return { ok: true, freeTierExhausted: M.freeTierExhausted(), note: "Đã xoá cờ hết lượt miễn phí; lần gọi tới sẽ thử lại model miễn phí." };
});

route("GET", /^\/api\/models(?:\/(\w+))?$/, async (req, [kind]) => {
  const M = await import("./models.js");
  const cat = await M.catalog();   // phải await trước khi đọc status (tránh race)
  const st = M.status();
  const out = { status: st, vndPerCredit: cat.vndPerCredit, balance: cat.balance, balanceVnd: cat.balanceVnd, defaults: await M.defaults(), stale: cat.errors.length > 0, fetchedAt: cat.fetchedAt };
  if (kind === "chat" || kind === "image" || kind === "video") {
    out.kind = kind;
    out.list = await M.priceTable(kind);
    out.raw = cat[kind];
  } else { out.counts = { chat: cat.chat.length, image: cat.image.length, video: cat.video.length }; }
  return out;
});
// Radar nhóm: bài mới trong nhóm theo từ khoá → MongoDB → báo cáo thị trường mỗi ngày
route("GET", /^\/api\/market$/, async () => market.marketState());
route("POST", /^\/api\/market\/topics$/, async (req) => market.addTopic(await readJson(req)));
route("PATCH", /^\/api\/market\/topics\/([\w-]+)$/, async (req, [tid]) => market.updateTopic(tid, await readJson(req)));
route("DELETE", /^\/api\/market\/topics\/([\w-]+)$/, async (_r, [tid]) => market.removeTopic(tid));
route("POST", /^\/api\/market\/topics\/([\w-]+)\/scan$/, async (req, [tid]) => { const b = await readJson(req).catch(() => ({})); const { started, steps } = market.scanTopic(tid, { year: b?.year || null }); return { started, steps }; });
route("POST", /^\/api\/market\/topics\/([\w-]+)\/report$/, async (req, [tid]) => market.buildReport(tid, await readJson(req).catch(() => ({}))));
route("GET", /^\/api\/market\/posts$/, async (req) => { const q = new URL(req.url, "http://x").searchParams; return market.listPosts({ topicId: q.get("topicId") || "", days: q.get("days") ?? 1, q: q.get("q") || "", limit: q.get("limit") || 100 }); });
route("GET", /^\/api\/market\/reports$/, async (req) => { const q = new URL(req.url, "http://x").searchParams; return market.listReports({ topicId: q.get("topicId") || "", kind: q.get("kind") || "" }); });
route("GET", /^\/api\/market\/stats$/, async (req) => { const q = new URL(req.url, "http://x").searchParams; return market.stats(q.get("topicId") || "", q.get("range") || "7"); });
// YouTube: nối Google, số liệu, bình luận, đăng video
const ytJson = async (req) => {
  // Bắt buộc JSON để trang web lạ không thể lén gửi lệnh qua form.
  if (!/^application\/json/.test(req.headers["content-type"] || "")) throw new Error("cần JSON");
  return readJson(req);
};
route("GET", /^\/api\/youtube$/, async () => yt.state());
route("POST", /^\/api\/youtube\/client$/, async (req) => yt.saveClient(await ytJson(req)));
route("POST", /^\/api\/youtube\/login$/, async (req) => { await ytJson(req); return yt.startLogin(); });
route("GET", /^\/api\/youtube\/callback$/, async (_req, _m, url) => {
  let msg = "Đã nối kênh YouTube. Bạn đóng trang này và quay lại SocialAI.", status = 200;
  try { const c = await yt.finishLogin(url.searchParams); if (c?.title) msg = `Đã nối kênh "${c.title}". Bạn đóng trang này và quay lại SocialAI.`; } catch (e) { msg = e.message; status = 400; }
  return { status, body: `<!doctype html><html lang="vi"><meta charset="utf-8"><title>SocialAI</title><body style="font:18px system-ui;max-width:560px;margin:15vh auto;padding:0 20px"><p>${msg.replace(/[&<>"]/g, "")}</p><p><a href="/">Mở SocialAI</a></p>`, headers: { "content-type": "text/html; charset=utf-8", "referrer-policy": "no-referrer" } };
});
route("POST", /^\/api\/youtube\/sync$/, async (req) => { await ytJson(req); return yt.sync(); });
route("POST", /^\/api\/youtube\/disconnect$/, async (req) => { await ytJson(req); return yt.disconnect(); });
route("POST", /^\/api\/youtube\/active$/, async (req) => yt.setActive(String((await ytJson(req)).id || "")));
route("POST", /^\/api\/youtube\/forget$/, async (req) => yt.forget(String((await ytJson(req)).id || "")));
route("POST", /^\/api\/youtube\/ideas$/, async (req) => { await ytJson(req); return yt.makeIdeas(); });
route("PATCH", /^\/api\/youtube\/ideas\/(\w+)$/, async (req, [iid]) => yt.setIdea(iid, await ytJson(req)));
route("POST", /^\/api\/youtube\/brain\/learn$/, async (req) => { await ytJson(req); return yt.learn(); });
route("POST", /^\/api\/youtube\/brain\/rules\/remove$/, async (req) => yt.removeRule((await ytJson(req)).text));
route("GET", /^\/api\/youtube\/research$/, async (_req, _m, url) => yt.searchVideos(String(url.searchParams.get("q") || "").slice(0, 100), { order: url.searchParams.get("order") || "viewCount", max: Number(url.searchParams.get("max")) || 25, publishedAfter: url.searchParams.get("after") || "", duration: url.searchParams.get("duration") || "" }));
route("GET", /^\/api\/youtube\/research\/channel\/([\w-]+)$/, async (_req, [cid]) => yt.channelRecent(cid, 15));
route("POST", /^\/api\/youtube\/precheck$/, async (req) => yt.precheck(await ytJson(req)));
route("POST", /^\/api\/youtube\/comments\/([\w.-]+)\/suggest$/, async (req, [cid]) => { await ytJson(req); return yt.suggest(cid); });
route("POST", /^\/api\/youtube\/comments\/([\w.-]+)\/reply$/, async (req, [cid]) => yt.reply(cid, await ytJson(req)));
route("PATCH", /^\/api\/youtube\/videos\/([\w-]+)$/, async (req, [vid]) => yt.rename(vid, await ytJson(req)));
route("POST", /^\/api\/youtube\/file$/, async (req) => yt.receiveFile(req));
route("POST", /^\/api\/youtube\/publish$/, async (req) => yt.publish(await ytJson(req)));
route("POST", /^\/api\/youtube\/studio$/, async (req) => yt.studioUpload(await ytJson(req)));
// Extension lấy tệp video cho việc đăng qua Studio (đường dẫn /api/ vì extension chỉ được gọi /api/).
route("GET", /^\/api\/youtube\/studio-file\/(br_[\w]+)$/, async (_req, [tid]) => { const f = await yt.studioFile(tid); return { status: 200, body: f.buf, headers: { "content-type": f.type } }; });

// Radar bài viết: đọc bài trang khác → AI cover → đưa sang Lịch đăng
route("GET", /^\/api\/cover$/, async (req) => { const q = new URL(req.url, "http://x").searchParams; return cover.listCover({ sourceId: q.get("sourceId") || "", status: q.get("status") || "" }); });
route("POST", /^\/api\/cover\/sources$/, async (req) => cover.addSource(await readJson(req)));
route("PATCH", /^\/api\/cover\/sources\/([\w-]+)$/, async (req, [sid]) => cover.updateSource(sid, await readJson(req)));
route("DELETE", /^\/api\/cover\/sources\/([\w-]+)$/, async (_r, [sid]) => cover.removeSource(sid));
route("POST", /^\/api\/cover\/sources\/([\w-]+)\/scan$/, async (_r, [sid]) => cover.scanSource(sid));
route("POST", /^\/api\/cover\/items\/([\w-]+)\/rewrite$/, async (req, [iid]) => cover.coverItem(iid, await readJson(req).catch(() => ({}))));
route("PATCH", /^\/api\/cover\/items\/([\w-]+)$/, async (req, [iid]) => cover.updateItem(iid, await readJson(req)));
route("GET", /^\/api\/cover\/items\/([\w-]+)\/image$/, async (_r, [iid]) => cover.itemImage(iid));
route("POST", /^\/api\/cover\/items\/([\w-]+)\/card$/, async (req, [iid]) => cover.makeCard(iid, await readJson(req).catch(() => ({}))));
route("POST", /^\/api\/cover\/items\/([\w-]+)\/schedule$/, async (req, [iid]) => cover.schedulePage(iid, await readJson(req)));
route("PATCH", /^\/api\/cover\/pages\/(\d+)$/, async (req, [pid]) => { if (!cover.radarPage(pid)) throw new Error("Page không đăng được từ Radar"); const b = await readJson(req); return (await import("./fbgraph.js")).updatePage(pid, { purpose: b.purpose ?? "", purposeAuto: false }); });
// Radar Threads: đọc bài Threads (hashtag / từ khoá / @trang) → AI viết lại → Lịch đăng (Threads)
route("GET", /^\/api\/threads$/, async (req) => { const q = new URL(req.url, "http://x").searchParams; return threadsRadar.listRadarWithMongo({ sourceId: q.get("sourceId") || "", status: q.get("status") || "" }); });
route("GET", /^\/api\/threads\/saved$/, async (req) => { const q = new URL(req.url, "http://x").searchParams; return threadsRadar.listSaved({ sourceId: q.get("sourceId") || "", days: q.get("days") ?? 7, q: q.get("q") || "", limit: q.get("limit") || 100 }); });
route("GET", /^\/api\/threads\/stats$/, async (req) => threadsRadar.stats(new URL(req.url, "http://x").searchParams.get("sourceId") || ""));
route("GET", /^\/api\/threads\/reports$/, async (req) => { const q = new URL(req.url, "http://x").searchParams; return threadsRadar.listReports({ sourceId: q.get("sourceId") || "", kind: q.get("kind") || "" }); });
route("POST", /^\/api\/threads\/reports$/, async (req) => { const b = await readJson(req).catch(() => ({})); return threadsRadar.buildReport(b.sourceId || "", { days: b.days, kind: b.kind || "" }); });
// Radar Instagram: đọc bài Instagram (hashtag / @trang / từ khoá) → MongoDB → AI viết lại caption, báo cáo, ý tưởng Shorts
// Theo dõi đối thủ / KOL (chỉ trang công khai): bài, giờ đăng, tương tác → MongoDB → AI phân tích
route("GET", /^\/api\/stats$/, async () => radarStats());
route("GET", /^\/api\/rivals$/, async () => rivals.rivalsState());
route("POST", /^\/api\/rivals$/, async (req) => rivals.addRival(await readJson(req)));
route("PATCH", /^\/api\/rivals\/([\w-]+)$/, async (req, [rid]) => rivals.updateRival(rid, await readJson(req)));
route("DELETE", /^\/api\/rivals\/([\w-]+)$/, async (_r, [rid]) => rivals.removeRival(rid));
route("POST", /^\/api\/rivals\/([\w-]+)\/scan$/, async (req, [rid]) => { const b = await readJson(req).catch(() => ({})); const { started, steps } = rivals.scanRival(rid, { full: Boolean(b?.full) }); return { started, steps }; });
route("GET", /^\/api\/rivals\/([\w-]+)\/stats$/, async (req, [rid]) => rivals.rivalStats(rid, { days: new URL(req.url, "http://x").searchParams.get("days") || 60 }));
route("GET", /^\/api\/rivals\/([\w-]+)\/reports$/, async (_r, [rid]) => rivals.listRivalReports(rid));
route("POST", /^\/api\/rivals\/([\w-]+)\/reports$/, async (req, [rid]) => rivals.buildRivalReport(rid, await readJson(req).catch(() => ({}))));
route("GET", /^\/api\/ig$/, async (req) => { const q = new URL(req.url, "http://x").searchParams; return igRadar.listRadar({ sourceId: q.get("sourceId") || "", status: q.get("status") || "" }); });
route("POST", /^\/api\/ig\/sources$/, async (req) => igRadar.addSource(await readJson(req)));
route("PATCH", /^\/api\/ig\/sources\/([\w-]+)$/, async (req, [sid]) => igRadar.updateSource(sid, await readJson(req)));
route("DELETE", /^\/api\/ig\/sources\/([\w-]+)$/, async (_r, [sid]) => igRadar.removeSource(sid));
route("POST", /^\/api\/ig\/sources\/([\w-]+)\/scan$/, async (_r, [sid]) => igRadar.scanSource(sid));
route("POST", /^\/api\/ig\/items\/([\w-]+)\/rewrite$/, async (req, [iid]) => igRadar.coverItem(iid, await readJson(req).catch(() => ({}))));
route("PATCH", /^\/api\/ig\/items\/([\w-]+)$/, async (req, [iid]) => igRadar.updateItem(iid, await readJson(req)));
route("GET", /^\/api\/ig\/saved$/, async (req) => { const q = new URL(req.url, "http://x").searchParams; return igRadar.listSaved({ sourceId: q.get("sourceId") || "", days: q.get("days") ?? 7, q: q.get("q") || "", sort: q.get("sort") || "new", limit: q.get("limit") || 100 }); });
route("GET", /^\/api\/ig\/stats$/, async (req) => igRadar.stats(new URL(req.url, "http://x").searchParams.get("sourceId") || ""));
route("GET", /^\/api\/ig\/reports$/, async (req) => { const q = new URL(req.url, "http://x").searchParams; return igRadar.listReports({ sourceId: q.get("sourceId") || "", kind: q.get("kind") || "" }); });
route("POST", /^\/api\/ig\/reports$/, async (req) => { const b = await readJson(req).catch(() => ({})); return igRadar.buildReport(b.sourceId || "", { days: b.days, kind: b.kind || "" }); });
route("GET", /^\/api\/threads\/shorts-brief$/, async () => ({ shortsBrief: threadsRadar.shortsBrief() }));
route("PUT", /^\/api\/threads\/shorts-brief$/, async (req) => threadsRadar.setShortsBrief((await readJson(req)).shortsBrief));
route("POST", /^\/api\/threads\/sources$/, async (req) => threadsRadar.addSource(await readJson(req)));
route("PATCH", /^\/api\/threads\/sources\/([\w-]+)$/, async (req, [sid]) => threadsRadar.updateSource(sid, await readJson(req)));
route("DELETE", /^\/api\/threads\/sources\/([\w-]+)$/, async (_r, [sid]) => threadsRadar.removeSource(sid));
route("POST", /^\/api\/threads\/sources\/([\w-]+)\/scan$/, async (_r, [sid]) => threadsRadar.scanSource(sid));
route("POST", /^\/api\/threads\/items\/([\w-]+)\/rewrite$/, async (req, [iid]) => threadsRadar.coverItem(iid, await readJson(req).catch(() => ({}))));
route("PATCH", /^\/api\/threads\/items\/([\w-]+)$/, async (req, [iid]) => threadsRadar.updateItem(iid, await readJson(req)));
route("POST", /^\/api\/threads\/items\/([\w-]+)\/schedule$/, async (req, [iid]) => { const r = await threadsRadar.scheduleItem(iid, await readJson(req)); setTimeout(publishTick, 500); return r; });
route("POST", /^\/api\/threads\/dry-run$/, async (req) => threadsRadar.dryRun(await readJson(req).catch(() => ({}))));
route("GET", /^\/api\/telegram$/, async () => (await import("./telegram.js")).telegramState());
route("PATCH", /^\/api\/telegram$/, async (req) => (await import("./telegram.js")).setTgGroupMode((await readJson(req)).groupMode));
route("POST", /^\/api\/telegram\/bot$/, async (req) => { const r = await (await import("./telegram.js")).addBot(await readJson(req)); inbox.refreshAccount(r.id).catch(() => {}); return r; });
route("POST", /^\/api\/telegram\/login\/start$/, async (req) => (await import("./telegram.js")).loginStart(await readJson(req)));
route("POST", /^\/api\/telegram\/login\/code$/, async (req) => { const r = await (await import("./telegram.js")).loginCode(await readJson(req)); if (r.account) inbox.refreshAccount(r.account.id).catch(() => {}); return r; });
route("POST", /^\/api\/telegram\/login\/password$/, async (req) => { const r = await (await import("./telegram.js")).loginPassword(await readJson(req)); if (r.account) inbox.refreshAccount(r.account.id).catch(() => {}); return r; });
/* ---------------------- Workflow tự động (src/workflows.js) ---------------------- */
const wfm = () => import("./workflows.js");
route("GET", /^\/api\/workflows$/, async (req) => { const m = await wfm(); const all = m.listWorkflows(); const pf = new URL(req.url, "http://x").searchParams.get("platform") || ""; return { items: pf ? all.filter((w) => w.platform === pf) : all, total: all.length, meta: m.meta() }; });
route("GET", /^\/api\/workflows\/runs$/, async (req) => (await wfm()).listRuns({ wfId: new URL(req.url, "http://x").searchParams.get("wf") || "", limit: 60 }));
route("GET", /^\/api\/workflows\/sources$/, async () => (await wfm()).sources());
route("GET", /^\/api\/workflows\/todos$/, async () => (await wfm()).listTodos());
route("POST", /^\/api\/workflows\/todos\/([\w-]+)\/done$/, async (req, [t]) => (await wfm()).setTodoDone(t, (await readJson(req).catch(() => ({}))).done !== false));
route("DELETE", /^\/api\/workflows\/todos\/([\w-]+)$/, async (_r, [t]) => (await wfm()).deleteTodo(t));
route("GET", /^\/api\/workflows\/targets$/, async () => (await wfm()).notifyTargets());
route("GET", /^\/api\/workflows\/fb-sources$/, async () => (await wfm()).fbSources());
route("GET", /^\/api\/workflows\/template\/([\w-]+)$/, async (req, [t]) => (await wfm()).fromTemplate(t, new URL(req.url, "http://x").searchParams.get("platform") || ""));
route("POST", /^\/api\/workflows\/ai-draft$/, async (req) => (await wfm()).aiDraft(await readJson(req)));
route("POST", /^\/api\/workflows$/, async (req) => (await wfm()).saveWorkflow(await readJson(req)));
route("PUT", /^\/api\/workflows\/([\w-]+)$/, async (req, [w]) => (await wfm()).saveWorkflow({ ...(await readJson(req)), id: w }));
route("POST", /^\/api\/workflows\/([\w-]+)\/enabled$/, async (req, [w]) => (await wfm()).setEnabled(w, (await readJson(req)).enabled));
route("POST", /^\/api\/workflows\/([\w-]+)\/run$/, async (_r, [w]) => (await wfm()).runNow(w));
route("DELETE", /^\/api\/workflows\/([\w-]+)$/, async (_r, [w]) => (await wfm()).deleteWorkflow(w));
/* ---------------------- Fanpage qua Graph API (src/fbgraph.js) ---------------------- */
const fbg = () => import("./fbgraph.js");
const oauthPage = (title, msg, ok) => ({ status: ok ? 200 : 400, headers: { "content-type": "text/html; charset=utf-8" }, body: `<!doctype html><meta charset="utf-8"><title>${title}</title><body style="font-family:system-ui;max-width:520px;margin:15vh auto;padding:0 20px;line-height:1.5"><h2>${title}</h2><p>${String(msg).replace(/[<>&]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;" })[c])}</p><p><a href="http://127.0.0.1:${getDb().settings.port || 8789}/#fbgraph">Quay lại SocialAI</a> — hoặc đóng cửa sổ này.</p></body>` });
route("GET", /^\/api\/fbgraph$/, async () => (await fbg()).state());
route("PUT", /^\/api\/fbgraph\/app$/, async (req) => (await fbg()).setApp(await readJson(req)));
route("POST", /^\/api\/fbgraph\/oauth\/start$/, async () => (await fbg()).oauthStart());
route("GET", /^\/api\/fbgraph\/oauth\/callback$/, async (_req, _m, url) => {
  try { const r = await (await fbg()).oauthCallback(url.searchParams); return oauthPage("Đã kết nối Facebook", `${r.connection.name}: ${r.pages} Fanpage đã vào SocialAI.`, true); }
  catch (e) { log("error", `Fanpage API OAuth: ${e.message}`); return oauthPage("Chưa kết nối được", e.message, false); }
});
route("POST", /^\/api\/fbgraph\/token$/, async (req) => (await fbg()).connectWithToken((await readJson(req)).token));
route("POST", /^\/api\/fbgraph\/connections\/([\w-]+)\/sync$/, async (_r, [cid]) => { const m = await fbg(); await m.syncPages(cid); return m.state(); });
route("DELETE", /^\/api\/fbgraph\/connections\/([\w-]+)$/, async (_r, [cid]) => (await fbg()).removeConnection(cid));
route("PATCH", /^\/api\/fbgraph\/pages\/(\d+)$/, async (req, [pid]) => (await fbg()).updatePage(pid, await readJson(req)));
route("POST", /^\/api\/fbgraph\/pages\/(\d+)\/check$/, async (_r, [pid]) => (await fbg()).checkPage(pid));
route("POST", /^\/api\/fbgraph\/pages\/(\d+)\/poll$/, async (_r, [pid]) => ({ added: await (await fbg()).pollPage(pid) }));
route("GET", /^\/api\/fbgraph\/insights-overview$/, async () => (await fbg()).insightsOverview());
route("POST", /^\/api\/fbgraph\/insights-overview$/, async () => (await fbg()).refreshAllInsights());
route("GET", /^\/api\/fbgraph\/pages\/(\d+)\/insights$/, async (_r, [pid]) => (await fbg()).store().insights[pid] || null);
route("POST", /^\/api\/fbgraph\/pages\/(\d+)\/insights$/, async (_r, [pid]) => (await fbg()).refreshInsights(pid));
route("POST", /^\/api\/fbgraph\/pages\/(\d+)\/suggest$/, async (_r, [pid]) => (await fbg()).suggestNext(pid));
route("POST", /^\/api\/fbgraph\/pages\/(\d+)\/ideas\/([\w-]+)$/, async (_r, [pid, iid]) => (await fbg()).ideaToDraft(pid, iid));
route("GET", /^\/api\/fbgraph\/pages\/(\d+)\/growth$/, async (_r, [pid]) => (await fbg()).getGrowth(pid));
route("POST", /^\/api\/fbgraph\/pages\/(\d+)\/growth$/, async (req, [pid]) => (await fbg()).growthReport(pid, { refresh: !!(await readJson(req).catch(() => ({}))).refresh }));
route("POST", /^\/api\/fbgraph\/pages\/(\d+)\/growth\/([\w-]+)\/run$/, async (_r, [pid, aid]) => (await fbg()).runGrowthAction(pid, aid));
route("PATCH", /^\/api\/fbgraph\/pages\/(\d+)\/growth\/([\w-]+)$/, async (req, [pid, aid]) => (await fbg()).markGrowthAction(pid, aid, (await readJson(req)).done));
route("PATCH", /^\/api\/fbgraph\/pages\/(\d+)\/brain$/, async (req, [pid]) => (await fbg()).setBrain(pid, await readJson(req)));
route("POST", /^\/api\/fbgraph\/pages\/(\d+)\/brain\/run$/, async (_r, [pid]) => (await fbg()).runBrain(pid, { force: true }));
route("POST", /^\/api\/fbgraph\/pages\/(\d+)\/brain\/ref-analyze$/, async (_r, [pid]) => (await fbg()).analyzeRefPages(pid));
route("POST", /^\/api\/fbgraph\/pages\/(\d+)\/brain\/learn$/, async (_r, [pid]) => (await fbg()).learnPlaybook(pid));
route("POST", /^\/api\/fbgraph\/pages\/(\d+)\/brain\/rules\/remove$/, async (req, [pid]) => (await fbg()).removePlaybookRule(pid, (await readJson(req)).text));
route("POST", /^\/api\/fbgraph\/pages\/(\d+)\/hook-video$/, async (req, [pid]) => (await fbg()).makeHookVideo(pid, await readJson(req).catch(() => ({}))));
route("GET", /^\/api\/fbgraph\/hook-video\/check$/, async () => (await import("./hookvideo.js")).check());
const fst = () => import("./fbstory.js");
route("GET", /^\/api\/fbgraph\/series$/, async () => (await fst()).listSeries());
route("POST", /^\/api\/fbgraph\/series$/, async (req) => (await fst()).seriesView(await (await fst()).createSeries(await readJson(req))));
route("PATCH", /^\/api\/fbgraph\/series\/([\w-]+)$/, async (req, [sid]) => (await fst()).seriesView((await fst()).updateSeries(sid, await readJson(req))));
route("DELETE", /^\/api\/fbgraph\/series\/([\w-]+)$/, async (_r, [sid]) => (await fst()).deleteSeries(sid));
route("POST", /^\/api\/fbgraph\/series\/([\w-]+)\/write$/, async (_r, [sid]) => { const m = await fst(); await m.writeEpisode(sid); return m.getSeries(sid); });
const sbk = () => import("./storybank.js");
route("GET", /^\/api\/storybank$/, async () => (await sbk()).state());
route("PATCH", /^\/api\/storybank\/settings$/, async (req) => (await sbk()).setSettings(await readJson(req)));
route("POST", /^\/api\/storybank\/batch$/, async (req) => (await sbk()).createBatch(await readJson(req)));
route("PATCH", /^\/api\/storybank\/stories\/([\w-]+)$/, async (req, [sid]) => (await sbk()).update(sid, await readJson(req)));
route("DELETE", /^\/api\/storybank\/stories\/([\w-]+)$/, async (_r, [sid]) => (await sbk()).remove(sid));
route("POST", /^\/api\/storybank\/stories\/([\w-]+)\/choose$/, async (req, [sid]) => (await sbk()).choose(sid, await readJson(req)));
route("POST", /^\/api\/storybank\/stories\/([\w-]+)\/unchoose$/, async (_r, [sid]) => (await sbk()).unchoose(sid));
route("POST", /^\/api\/storybank\/stories\/([\w-]+)\/approve$/, async (_r, [sid]) => (await sbk()).approve(sid));
route("POST", /^\/api\/storybank\/stories\/([\w-]+)\/retry$/, async (_r, [sid]) => (await sbk()).retry(sid));
route("POST", /^\/api\/storybank\/stories\/([\w-]+)\/manual$/, async (req, [sid]) => { const b = await readJson(req); return (await sbk()).markManual(sid, String(b.key || ""), b.done !== false); });
// Claude (có khoá): cùng chức năng kho truyện.
route("GET", /^\/api\/claude\/storybank$/, (req) => cf(req, async () => { const m = await sbk(); const st = m.state(); return { ...st, stories: st.stories.map(({ text, ...x }) => ({ ...x, preview: text.slice(0, 400) })) }; }));
route("GET", /^\/api\/claude\/storybank\/stories\/([\w-]+)$/, (req, [sid]) => cf(req, async () => (await sbk()).state().stories.find((x) => x.id === sid) || { error: "không tìm thấy truyện" }));
route("POST", /^\/api\/claude\/storybank\/batch$/, (req) => cf(req, async () => (await sbk()).createBatch(await ytJson(req))));
route("POST", /^\/api\/claude\/storybank\/stories\/([\w-]+)\/(choose|approve)$/, (req, [sid, act]) => cf(req, async () => { const m = await sbk(); return act === "choose" ? m.choose(sid, await ytJson(req)) : m.approve(sid); }));
route("GET", /^\/api\/fbgraph\/series-video\/check$/, async () => (await import("./storyvideo.js")).check());
route("POST", /^\/api\/fbgraph\/series\/([\w-]+)\/eps\/(\d+)\/approve$/, async (_r, [sid, n]) => (await fst()).approveEpisode(sid, n));
route("POST", /^\/api\/fbgraph\/series\/([\w-]+)\/eps\/(\d+)\/rerender$/, async (_r, [sid, n]) => (await fst()).rerender(sid, n));
route("POST", /^\/api\/fbgraph\/series\/([\w-]+)\/replan$/, async (_r, [sid]) => (await fst()).seriesView(await (await fst()).replan(sid)));
route("PUT", /^\/api\/fbgraph\/faq$/, async (req) => (await fbg()).saveFaq((await readJson(req)).faq));
route("POST", /^\/api\/fbgraph\/posts$/, async (req) => (await fbg()).createPost(await readJson(req)));
route("POST", /^\/api\/fbgraph\/posts\/draft$/, async (req) => (await fbg()).draftPost(await readJson(req)));
route("PATCH", /^\/api\/fbgraph\/posts\/([\w-]+)$/, async (req, [id_]) => (await fbg()).updatePost(id_, await readJson(req)));
route("POST", /^\/api\/fbgraph\/posts\/([\w-]+)\/approve$/, async (req, [id_]) => (await fbg()).approvePost(id_, await readJson(req).catch(() => ({}))));
route("POST", /^\/api\/fbgraph\/posts\/([\w-]+)\/retry$/, async (_r, [id_]) => (await fbg()).retryPost(id_));
route("DELETE", /^\/api\/fbgraph\/posts\/([\w-]+)$/, async (_r, [id_]) => (await fbg()).deletePost(id_));
route("POST", /^\/api\/fbgraph\/plans$/, async (req) => (await fbg()).savePlan(await readJson(req)));
route("DELETE", /^\/api\/fbgraph\/plans\/([\w-]+)$/, async (_r, [id_]) => (await fbg()).deletePlan(id_));
route("POST", /^\/api\/fbgraph\/personal$/, async (req) => { const b = await readJson(req); const m = await fbg(); return b.topic ? m.draftPost({ ...b, personal: true, scheduledAt: b.remindAt }) : m.addPersonal(b); });
route("PATCH", /^\/api\/fbgraph\/personal\/([\w-]+)$/, async (req, [id_]) => (await fbg()).updatePersonal(id_, await readJson(req)));
route("DELETE", /^\/api\/fbgraph\/personal\/([\w-]+)$/, async (_r, [id_]) => (await fbg()).deletePersonal(id_));
route("GET", /^\/api\/zalo-ai$/, async () => inbox.zaloAiState());
route("PATCH", /^\/api\/zalo-ai$/, async (req) => inbox.setZaloGroupMode((await readJson(req)).groupMode));
route("GET", /^\/api\/inbox$/, async (req) => {
  const q = new URL(req.url, "http://x").searchParams;
  return inbox.listInbox({ platform: q.get("platform") || "", status: q.get("status") || "", accountId: q.get("accountId") || "", limit: q.get("limit") || 300 });
});
route("POST", /^\/api\/inbox\/thread-info$/, async (req) => { const b = await readJson(req); return inbox.zaloThreadInfo(String(b.accountId || ""), Array.isArray(b.ids) ? b.ids : []); });
route("POST", /^\/api\/inbox\/history$/, async (req) => { const b = await readJson(req); return inbox.zaloGroupHistory(String(b.accountId || ""), String(b.threadId || "")); });
route("PATCH", /^\/api\/inbox\/thread-ai$/, async (req) => { const b = await readJson(req); return inbox.setThreadAi(String(b.accountId || ""), String(b.threadId || ""), String(b.mode || "")); });
route("POST", /^\/api\/inbox\/thread-read$/, async (req) => { const b = await readJson(req); return inbox.markThreadRead(String(b.accountId || ""), String(b.threadId || "")); });
route("POST", /^\/api\/inbox\/zalo-sync\/([\w-]+)$/, async (req, [aid]) => inbox.startZaloSync(aid, (await readJson(req).catch(() => ({}))).days));
route("GET", /^\/api\/inbox\/zalo-sync\/([\w-]+)$/, async (_r, [aid]) => inbox.zaloSyncState(aid));
route("GET", /^\/api\/inbox\/zalo-contacts\/([\w-]+)$/, async (_r, [aid]) => inbox.zaloContacts(aid));
route("POST", /^\/api\/inbox\/zalo-contacts\/([\w-]+)$/, async (_r, [aid]) => inbox.syncZaloContacts(aid));
route("POST", /^\/api\/inbox\/zalo-send$/, async (req) => { const b = await readJson(req); return b.files?.length ? inbox.sendZaloMediaTo(String(b.accountId || ""), String(b.threadId || ""), !!b.group, b.files.map((f) => ({ name: f.name, data: f.data })), b.text) : inbox.sendZaloTo(String(b.accountId || ""), String(b.threadId || ""), !!b.group, b.text); });
route("POST", /^\/api\/inbox\/refresh\/([\w-]+)$/, async (_r, [aid]) => inbox.refreshAccount(aid));
route("PATCH", /^\/api\/inbox\/([\w-]+)$/, async (req, [iid]) => inbox.updateItem(iid, await readJson(req)));
route("POST", /^\/api\/inbox\/([\w-]+)\/suggest$/, async (_r, [iid]) => inbox.suggestReply(iid));
route("POST", /^\/api\/inbox\/([\w-]+)\/reply$/, async (req, [iid]) => inbox.sendReply(iid, (await readJson(req)).text));
// Gửi ảnh/tệp từ giao diện: files = [{ name, data: base64 }] (không nhận đường dẫn trên máy).
route("POST", /^\/api\/inbox\/([\w-]+)\/send-file$/, async (req, [iid]) => { const b = await readJson(req); return inbox.sendMediaReply(iid, (b.files || []).map((f) => ({ name: f.name, data: f.data })), b.text); });
// API Zalo cho Claude: phải có X-API-KEY (data/claude-api.json).
const cz = async (req, fn) => { const c = await import("./claude-api.js"); c.checkKey(req); return fn(c); };
const czq = (req) => new URL(req.url, "http://x").searchParams;
route("GET", /^\/api\/claude\/zalo$/, (req) => cz(req, (c) => (czq(req).get("fresh") === "0" ? c.overview : c.fresh)({ hours: czq(req).get("hours") || 72, limit: czq(req).get("limit") || 30 })));
route("GET", /^\/api\/claude\/zalo\/thread$/, (req) => cz(req, (c) => c.thread({ accountId: czq(req).get("accountId"), threadId: czq(req).get("threadId"), limit: czq(req).get("limit") || 40 })));
route("POST", /^\/api\/claude\/zalo\/history$/, (req) => cz(req, async (c) => { const b = await ytJson(req); return c.history(b.accountId, b.threadId); }));
route("POST", /^\/api\/claude\/zalo\/read$/, (req) => cz(req, async (c) => { const b = await ytJson(req); return c.markRead(b.accountId, b.threadId); }));
route("POST", /^\/api\/claude\/zalo\/([\w-]+)\/reply$/, (req, [iid]) => cz(req, async (c) => c.reply(iid, (await ytJson(req)).text)));
route("POST", /^\/api\/claude\/zalo\/([\w-]+)\/send-file$/, (req, [iid]) => cz(req, async (c) => { const b = await readJson(req); return c.sendFile(iid, b); }));
route("PATCH", /^\/api\/claude\/zalo\/([\w-]+)$/, (req, [iid]) => cz(req, async (c) => c.setStatus(iid, (await ytJson(req)).status)));
// API Fanpage cho Claude (skill fanpage-xu-ly): cùng khoá X-API-KEY.
const cf = async (req, fn) => { (await import("./claude-api.js")).checkKey(req); return fn(await import("./claude-fanpage.js")); };
route("GET", /^\/api\/claude\/fanpage$/, (req) => cf(req, (c) => (czq(req).get("fresh") === "1" ? c.fresh : c.overview)({ hours: czq(req).get("hours") || 72, limit: czq(req).get("limit") || 30 })));
route("GET", /^\/api\/claude\/fanpage\/thread$/, (req) => cf(req, (c) => c.thread({ itemId: czq(req).get("itemId"), pageId: czq(req).get("pageId"), threadId: czq(req).get("threadId"), limit: czq(req).get("limit") || 40 })));
route("GET", /^\/api\/claude\/fanpage\/posts$/, (req) => cf(req, (c) => c.listPosts({ status: czq(req).get("status") || "" })));
route("POST", /^\/api\/claude\/fanpage\/posts\/draft$/, (req) => cf(req, async (c) => c.draft(await ytJson(req))));
route("POST", /^\/api\/claude\/fanpage\/posts$/, (req) => cf(req, async (c) => c.create(await ytJson(req))));
route("PATCH", /^\/api\/claude\/fanpage\/posts\/([\w-]+)$/, (req, [pid]) => cf(req, async (c) => c.edit(pid, await ytJson(req))));
route("POST", /^\/api\/claude\/fanpage\/posts\/([\w-]+)\/approve$/, (req, [pid]) => cf(req, async (c) => c.approve(pid, (await ytJson(req).catch(() => ({}))).text)));
route("POST", /^\/api\/claude\/fanpage\/posts\/([\w-]+)\/retry$/, (req, [pid]) => cf(req, (c) => c.retry(pid)));
route("DELETE", /^\/api\/claude\/fanpage\/posts\/([\w-]+)$/, (req, [pid]) => cf(req, (c) => c.remove(pid)));
route("GET", /^\/api\/claude\/fanpage\/insights$/, (req) => cf(req, (c) => c.insights(czq(req).get("page"), { refresh: czq(req).get("refresh") === "1" })));
route("POST", /^\/api\/claude\/fanpage\/ideas$/, (req) => cf(req, async (c) => c.ideas((await ytJson(req)).page)));
route("POST", /^\/api\/claude\/fanpage\/ideas\/([\w-]+)$/, (req, [iid]) => cf(req, async (c) => c.ideaDraft((await ytJson(req)).page, iid)));
route("POST", /^\/api\/claude\/fanpage\/personal$/, (req) => cf(req, async (c) => c.personal(await ytJson(req))));
route("POST", /^\/api\/claude\/fanpage\/personal\/([\w-]+)\/done$/, (req, [pid]) => cf(req, (c) => c.personalDone(pid)));
route("GET", /^\/api\/claude\/fanpage\/growth$/, (req) => cf(req, (c) => c.growth(czq(req).get("page"), { refresh: czq(req).get("refresh") === "1" })));
route("POST", /^\/api\/claude\/fanpage\/growth\/([\w-]+)\/run$/, (req, [aid]) => cf(req, async (c) => c.growthRun((await ytJson(req)).page, aid)));
route("GET", /^\/api\/claude\/fanpage\/brain$/, (req) => cf(req, (c) => c.brain()));
// API Săn khách Facebook cho Claude (MCP socialai-leads): cùng khoá X-API-KEY.
const cl = async (req, fn) => { (await import("./claude-api.js")).checkKey(req); return fn(await import("./claude-leads.js")); };
route("GET", /^\/api\/claude\/leads\/accounts$/, (req) => cl(req, (c) => c.accounts()));
route("GET", /^\/api\/claude\/leads\/groups$/, (req) => cl(req, (c) => c.groups({ account: czq(req).get("account"), q: czq(req).get("q") || "", refresh: czq(req).get("refresh") === "1", limit: czq(req).get("limit") || 100 })));
route("POST", /^\/api\/claude\/leads\/group-search$/, (req) => cl(req, async (c) => c.searchGroups(await ytJson(req))));
route("POST", /^\/api\/claude\/leads\/page-search$/, (req) => cl(req, async (c) => c.searchPages(await ytJson(req))));
route("POST", /^\/api\/claude\/leads\/scan$/, (req) => cl(req, async (c) => c.scanGroups(await ytJson(req))));
route("GET", /^\/api\/claude\/leads\/jobs\/([\w-]+)$/, (req, [jid]) => cl(req, (c) => c.job({ jobId: jid, buyersOnly: czq(req).get("buyersOnly") === "1" })));
route("POST", /^\/api\/claude\/leads\/jobs\/([\w-]+)\/save$/, (req, [jid]) => cl(req, async (c) => c.save({ jobId: jid, ...(await ytJson(req)) })));
route("GET", /^\/api\/claude\/leads\/radars$/, (req) => cl(req, (c) => c.radars()));
route("POST", /^\/api\/claude\/leads\/radars$/, (req) => cl(req, async (c) => c.createRadar(await ytJson(req))));
route("PATCH", /^\/api\/claude\/leads\/radars\/([\w-]+)$/, (req, [rid]) => cl(req, async (c) => c.updateRadar(rid, await ytJson(req))));
route("POST", /^\/api\/claude\/leads\/radars\/([\w-]+)\/run$/, (req, [rid]) => cl(req, (c) => c.runRadar(rid)));
route("DELETE", /^\/api\/claude\/leads\/radars\/([\w-]+)$/, (req, [rid]) => cl(req, (c) => c.deleteRadar(rid)));
// Não săn khách + danh sách khách B2B (Google Maps, Fanpage) cho Claude.
const clc = async (req, fn) => { (await import("./claude-api.js")).checkKey(req); return fn(await lc()); };
route("GET", /^\/api\/claude\/leads\/brain$/, (req) => clc(req, (c) => c.brain()));
route("PATCH", /^\/api\/claude\/leads\/brain$/, (req) => clc(req, async (c) => c.setBrain(await ytJson(req))));
route("POST", /^\/api\/claude\/leads\/brain\/run$/, (req) => clc(req, async (c) => c.runBrain(await ytJson(req))));
route("GET", /^\/api\/claude\/leads\/brain\/runs\/([\w-]+)$/, (req, [rid]) => clc(req, (c) => c.run(rid)));
route("POST", /^\/api\/claude\/leads\/maps-search$/, (req) => clc(req, async (c) => c.mapsSearch(await ytJson(req))));
route("POST", /^\/api\/claude\/leads\/save-results$/, (req) => clc(req, async (c) => c.saveResults(await ytJson(req))));
route("POST", /^\/api\/claude\/leads\/pages\/([\w-]+)\/save$/, (req, [jid]) => clc(req, async (c) => c.savePages({ jobId: jid, ...(await ytJson(req)) })));
route("GET", /^\/api\/claude\/leads\/customers$/, (req) => clc(req, (c) => c.list({ status: czq(req).get("status") || "", q: czq(req).get("q") || "", area: czq(req).get("area") || "", source: czq(req).get("source") || "", due: czq(req).get("due") === "1", limit: czq(req).get("limit") || 50 })));
route("POST", /^\/api\/claude\/leads\/customers$/, (req) => clc(req, async (c) => c.add(await ytJson(req))));
route("PATCH", /^\/api\/claude\/leads\/customers\/([\w-]+)$/, (req, [lid]) => clc(req, async (c) => c.update(lid, await ytJson(req))));
route("POST", /^\/api\/claude\/leads\/customers\/([\w-]+)\/pitch$/, (req, [lid]) => clc(req, (c) => c.pitch(lid)));
route("GET", /^\/api\/claude\/leads\/customers\.csv$/, (req) => clc(req, (c) => ({ csv: c.csv({ status: czq(req).get("status") || "", area: czq(req).get("area") || "" }) })));
route("GET", /^\/api\/claude\/leads\/csv$/, (req) => cl(req, (c) => c.csv({ status: czq(req).get("status") || "" })));
route("GET", /^\/api\/claude\/leads$/, (req) => cl(req, (c) => c.list({ status: czq(req).get("status") || "", q: czq(req).get("q") || "", minScore: czq(req).get("minScore") || 0, radarId: czq(req).get("radarId") || "", limit: czq(req).get("limit") || 50 })));
route("PATCH", /^\/api\/claude\/leads\/([\w-]+)$/, (req, [lid]) => cl(req, async (c) => c.update(lid, await ytJson(req))));
route("POST", /^\/api\/claude\/leads\/([\w-]+)\/rewrite$/, (req, [lid]) => cl(req, (c) => c.rewrite(lid)));
route("POST", /^\/api\/claude\/leads\/([\w-]+)\/reply$/, (req, [lid]) => cl(req, async (c) => c.reply(lid, await ytJson(req))));
// Workflow tự động cho Claude (MCP socialai-workflows): phải có X-API-KEY.
const cw = async (req, fn) => { (await import("./claude-api.js")).checkKey(req); return fn(await wfm()); };
const wfBrief = (w) => ({ id: w.id, name: w.name, platform: w.platform, enabled: w.enabled, trigger: w.trigger, steps: w.steps.map((x) => x.type), perHour: w.perHour, runs: w.runs, fails: w.fails,
  lastRun: w.lastRun ? { status: w.lastRun.status, at: w.lastRun.finishedAt || w.lastRun.startedAt || w.lastRun.createdAt, error: w.lastRun.error || "" } : null });
route("GET", /^\/api\/claude\/workflows$/, (req) => cw(req, (m) => {
  const meta = m.meta();
  return { workflows: m.listWorkflows({ platform: czq(req).get("platform") || "" }).map(wfBrief), triggers: meta.triggers, steps: meta.steps, platforms: meta.platforms, scopes: meta.scopes, who: meta.who, hoursModes: meta.hoursModes,
    templates: meta.templates.map((t) => ({ id: t.id, name: t.name, group: t.group, desc: t.desc, platforms: t.platforms, needs: t.needs || "" })) };
}));
route("GET", /^\/api\/claude\/workflows\/runs$/, (req) => cw(req, (m) => m.listRuns({ wfId: czq(req).get("wf") || "", limit: Math.min(100, Number(czq(req).get("limit")) || 30) })));
route("GET", /^\/api\/claude\/workflows\/sources$/, (req) => cw(req, (m) => ({ notifyTargets: m.notifyTargets(), facebook: m.fbSources().map((a) => ({ ...a, groups: a.groups.slice(0, 150) })), ...m.sources() })));
route("GET", /^\/api\/claude\/workflows\/todos$/, (req) => cw(req, (m) => m.listTodos()));
route("POST", /^\/api\/claude\/workflows\/todos\/([\w-]+)\/done$/, (req, [t]) => cw(req, async (m) => m.setTodoDone(t, (await ytJson(req)).done !== false)));
route("GET", /^\/api\/claude\/workflows\/template\/([\w-]+)$/, (req, [t]) => cw(req, (m) => m.fromTemplate(t, czq(req).get("platform") || "")));
route("POST", /^\/api\/claude\/workflows\/ai-draft$/, (req) => cw(req, async (m) => m.aiDraft(await ytJson(req))));
route("POST", /^\/api\/claude\/workflows$/, (req) => cw(req, async (m) => m.saveWorkflow(await ytJson(req))));
route("GET", /^\/api\/claude\/workflows\/([\w-]+)$/, (req, [w]) => cw(req, (m) => { const x = m.getWorkflow(w); if (!x) throw new Error("không tìm thấy workflow"); return x; }));
route("PUT", /^\/api\/claude\/workflows\/([\w-]+)$/, (req, [w]) => cw(req, async (m) => m.saveWorkflow({ ...(await ytJson(req)), id: w })));
route("POST", /^\/api\/claude\/workflows\/([\w-]+)\/enabled$/, (req, [w]) => cw(req, async (m) => m.setEnabled(w, (await ytJson(req)).enabled)));
route("POST", /^\/api\/claude\/workflows\/([\w-]+)\/run$/, (req, [w]) => cw(req, (m) => m.runNow(w)));
route("DELETE", /^\/api\/claude\/workflows\/([\w-]+)$/, (req, [w]) => cw(req, (m) => m.deleteWorkflow(w)));
// API YouTube + Não cho Claude (MCP socialai-youtube): phải có X-API-KEY.
const cy = async (req, fn) => { (await import("./claude-api.js")).checkKey(req); return fn(await import("./claude-youtube.js")); };
route("GET", /^\/api\/claude\/youtube\/brain$/, (req) => cy(req, (c) => c.brain()));
route("GET", /^\/api\/claude\/youtube\/videos$/, (req) => cy(req, (c) => c.videos({ limit: czq(req).get("limit") || 20 })));
route("POST", /^\/api\/claude\/youtube\/ideas$/, (req) => cy(req, async () => { await ytJson(req); return yt.makeIdeas(); }));
route("PATCH", /^\/api\/claude\/youtube\/ideas\/(\w+)$/, (req, [iid]) => cy(req, async () => yt.setIdea(iid, await ytJson(req))));
route("POST", /^\/api\/claude\/youtube\/learn$/, (req) => cy(req, async () => { await ytJson(req); return yt.learn(); }));
route("POST", /^\/api\/claude\/youtube\/brief$/, (req) => cy(req, async (c) => c.brief(await ytJson(req))));
route("POST", /^\/api\/claude\/youtube\/precheck$/, (req) => cy(req, async () => yt.precheck(await ytJson(req))));
route("GET", /^\/api\/claude\/youtube\/research$/, (req) => cy(req, () => { const q = czq(req); return yt.searchVideos(String(q.get("q") || "").slice(0, 100), { order: q.get("order") || "viewCount", max: Number(q.get("max")) || 15, publishedAfter: q.get("after") || "", duration: q.get("duration") || "" }); }));
route("POST", /^\/api\/claude\/youtube\/publish$/, (req) => cy(req, async (c) => c.publish(await ytJson(req))));
route("GET", /^\/api\/claude\/youtube\/uploads$/, (req) => cy(req, (c) => c.uploads()));
route("GET", /^\/api\/claude\/youtube\/uploads\/([\w-]+)$/, (req, [ref]) => cy(req, (c) => c.uploadStatus(ref)));
route("PATCH", /^\/api\/claude\/fanpage\/brain$/, (req) => cf(req, async (c) => { const b = await ytJson(req); return c.setBrain(b.page, b); }));
route("POST", /^\/api\/claude\/fanpage\/brain\/run$/, (req) => cf(req, async (c) => c.runBrain((await ytJson(req)).page)));
route("GET", /^\/api\/claude\/fanpage\/series$/, (req) => cf(req, (c) => c.seriesList()));
route("GET", /^\/api\/claude\/fanpage\/series\/([\w-]+)$/, (req, [sid]) => cf(req, (c) => c.seriesGet(sid)));
route("POST", /^\/api\/claude\/fanpage\/series$/, (req) => cf(req, async (c) => c.seriesCreate(await ytJson(req))));
route("PATCH", /^\/api\/claude\/fanpage\/series\/([\w-]+)$/, (req, [sid]) => cf(req, async (c) => c.seriesUpdate(sid, await ytJson(req))));
route("POST", /^\/api\/claude\/fanpage\/series\/([\w-]+)\/eps\/(\d+)\/approve$/, (req, [sid, n]) => cf(req, (c) => c.seriesApprove(sid, n)));
route("POST", /^\/api\/claude\/fanpage\/series\/([\w-]+)\/write$/, (req, [sid]) => cf(req, (c) => c.seriesWrite(sid)));
route("PATCH", /^\/api\/claude\/fanpage\/pages$/, (req) => cf(req, async (c) => { const b = await ytJson(req); return c.setPage(b.page, b); }));
route("POST", /^\/api\/claude\/fanpage\/([\w-]+)\/reply$/, (req, [iid]) => cf(req, async (c) => c.reply(iid, (await ytJson(req)).text)));
route("POST", /^\/api\/claude\/fanpage\/([\w-]+)\/suggest$/, (req, [iid]) => cf(req, (c) => c.suggest(iid)));
route("PATCH", /^\/api\/claude\/fanpage\/([\w-]+)$/, (req, [iid]) => cf(req, async (c) => c.setStatus(iid, (await ytJson(req)).status)));
route("GET", /^\/api\/agent$/, async () => agent.agentStatus());
route("PATCH", /^\/api\/agent$/, async (req) => agent.updateAgentSettings(await readJson(req)));
// Gọi MỘT tool đơn lẻ ngoài một lượt chạy AI — để vận hành tay và để test.
// Không đụng hạn mức của lượt chạy; tool tự kiểm hạn mức của nó.


route("GET", /^\/api\/guard$/, async () => { const g = await import("./guard.js"); const d = getDb(); return { caps: g.caps(), accounts: d.accounts.map((a) => ({ id: a.id, label: a.label, blockedUntil: a.blockedUntil || null, last24h: (d.actionLog || []).filter((x) => x.accountId === a.id && Date.now() - Date.parse(x.at) < 86400000).length })) }; });
route("POST", /^\/api\/guard\/([\w-]+)\/unblock$/, async (_r, [aid]) => (await import("./guard.js")).clearBlock(aid));
route("POST", /^\/api\/posts\/([\w-]+)\/approve$/, async (_req, [postId]) => {
  const post = (getDb().posts || []).find((p) => p.id === postId);
  if (!post) throw new Error("không tìm thấy bài viết");
  if (post.status !== "review") throw new Error("bài này không ở trạng thái chờ duyệt");
  const late = !post.scheduledAt || Date.parse(post.scheduledAt) < Date.now();
  return updatePost(postId, { status: "scheduled", scheduledAt: late ? new Date(Date.now() + 60_000).toISOString() : post.scheduledAt });
});

// Accounts that share an IP: no proxy, or the same proxy on several accounts of one platform.
route("GET", /^\/api\/accounts\/risk$/, async () => {
  const groups = {};
  for (const a of getDb().accounts) (groups[`${a.platform}|${a.proxy || ""}`] ||= []).push(a);
  const warnings = [];
  for (const [key, list] of Object.entries(groups)) {
    const [platform, proxy] = key.split("|");
    if (list.length < 2) continue;
    warnings.push({ platform, proxy: proxy ? proxy.replace(/\/\/[^@]*@/, "//***@") : "", noProxy: !proxy, accounts: list.map((a) => ({ id: a.id, label: a.label })) });
  }
  return { warnings };
});

route("PATCH", /^\/api\/posts\/([\w-]+)$/, async (req, [postId]) => {
  const post = updatePost(postId, await readJson(req));
  setTimeout(publishTick, 500);
  return post;
});
route("DELETE", /^\/api\/posts\/([\w-]+)$/, async (_req, [postId]) => deletePost(postId));

route("POST", /^\/api\/accounts\/([\w-]+)\/check$/, async (_req, [accountId]) => checkAccount(accountId));









route("GET", /^\/api\/ai\/codex-status$/, async () => (await import("./codex.js")).loginStatus());
route("GET", /^\/api\/ai\/claude-status$/, async () => (await import("./claude.js")).loginStatus());
route("POST", /^\/api\/ai\/test$/, async () => {
  const AI = await import("./revid.js");
  const r = await AI.chat([{role:"user",content:"Chỉ trả lời đúng một câu: Kết nối SocialAI thành công."}]);
  return {ok:true,provider:AI.provider(),text:r.text,model:r.model};
});
route("PATCH", /^\/api\/settings$/, async (req) => {
  const body = await readJson(req);
  const d = getDb();
  if(body.aiProvider !== undefined && !["openai","codex","claude"].includes(body.aiProvider))throw new Error("Nhà cung cấp AI không hợp lệ.");
  if(body.claudeModel !== undefined && String(body.claudeModel).trim() && !(await import("./claude.js")).validModel(String(body.claudeModel).trim()))throw new Error("Claude model ID không hợp lệ (dạng claude-...).");
  if(body.claudeModel !== undefined)d.settings.claudeModel=String(body.claudeModel).trim();
  if(body.codexModel !== undefined && !/^[a-zA-Z0-9][\w.:-]{0,119}$/.test(String(body.codexModel).trim() || "codex-default"))throw new Error("Codex model ID không hợp lệ.");
  if(body.aiProvider !== undefined)d.settings.aiProvider=body.aiProvider;
  if(body.codexModel !== undefined)d.settings.codexModel=String(body.codexModel).trim();
  for (const key of ["runDelayMs", "requestTimeoutMs", "maxLogs"]) {
    if (body[key] !== undefined) d.settings[key] = Math.max(0, Number(body[key]));
  }
  if (body.maxLogs) d.settings.maxLogs = Math.max(50, Number(body.maxLogs));
  if (body.accountHourlyCap !== undefined) d.settings.accountHourlyCap = Math.min(30, Math.max(1, Number(body.accountHourlyCap) || 6));
  if (body.accountDailyCap !== undefined) d.settings.accountDailyCap = Math.min(100, Math.max(1, Number(body.accountDailyCap) || 25));
  if (body.openaiModel !== undefined) d.settings.openaiModel = String(body.openaiModel).trim();
  if (body.openaiApiKey !== undefined) d.settings.openaiApiKey = String(body.openaiApiKey).trim();
  saveDb();
  log("info", "Đã cập nhật cài đặt");
  return { ...d.settings, openaiApiKey: d.settings.openaiApiKey ? "đã nhập" : "" };
});

/* -------------------------- extension browser bridge ---------------------- */

route("GET", /^\/api\/bridge\/next$/, async (req) => {
  const url = new URL(req.url, "http://x");
  const platform = url.searchParams.get("platform") || null;
  // Extension hỏi việc = còn sống. Ghi lại để UI biết đang kết nối hay không.
  bridge.touch(platform);
  const task = takeNextTask(platform || undefined, url.searchParams.get("kind") || null);
  return task ? { task: { ...task, request: task.request } } : { task: null };
});

route("POST", /^\/api\/bridge\/result$/, async (req) => {
  const body = await readJson(req);
  if (!body.taskId) throw new Error("thiếu taskId");
  // Lấy phiên: dùng cookie ngay, chỉ lưu lại bản tóm tắt (không giữ cookie trong hàng đợi).
  const pending = bridge.getTask(body.taskId);
  if (pending?.kind === "session") {
    const r = body.result || {};
    let summary;
    if (r.ok === false || !r.cookies) summary = { ok: false, error: r.error || "extension không đọc được cookie" };
    else {
      try {
        summary = await refreshSession(pending.accountId, { cookies: r.cookies, userAgent: r.userAgent, source: "extension" });
      } catch (err) {
        summary = { ok: false, error: err.message, code: err.code || null };
      }
    }
    completeTask(pending.id, summary);
    return { ok: true, taskId: pending.id, result: summary };
  }
  const task = completeTask(body.taskId, body.result || { ok: false, error: "empty result" });
  if (!task) return { ok: false, error: "task không tồn tại" };
  // Việc gửi tin nhắn: extension chỉ báo kết quả, server tự cập nhật bản ghi.
  let item = null;
  if (task.kind === "dm" && task.dm?.ref) {
    item = outreach.applyDmResult(task.dm.ref, task.result || {});
  }
  if (task.kind === "ytstudio") yt.studioResult(task, task.result || {});
  if (task.kind === "scan" && task.action === "groups" && task.accountId) mergeScannedGroups(task.accountId, task.result);
  if (task.kind === "scan" && task.action === "mystyle" && task.result?.ok) {
    const learned = commentStyle.addFacebookSamples(task.result);
    // Không giữ nguyên văn trong hàng đợi bridge — đã chuyển vào Phong cách của tôi.
    task.result = { ok: true, ...learned };
    saveDb();
  }
  return { ok: true, taskId: task.id, item: item ? { id: item.id, status: item.status } : null };
});

// Nhóm extension lấy được → gộp vào danh sách nhóm đã tham gia của tài khoản.
export function mergeScannedGroups(accountId, result) {
  const account = getDb().accounts?.find((a) => a.id === accountId);
  const got = Array.isArray(result?.groups) ? result.groups : [];
  if (!account || !result?.ok || !got.length) return 0;
  const cache = account.groupsCache || { groups: [], hasMore: false, at: null };
  const byId = new Map((cache.groups || []).map((g) => [String(g.id), g]));
  for (const g of got) {
    const gid = String(g.groupId || g.id || "").trim();
    if (!/^[\w.-]{2,}$/.test(gid)) continue;
    byId.set(gid, { ...byId.get(gid), id: gid, name: String(g.name || byId.get(gid)?.name || gid).slice(0, 200), url: g.url || `https://www.facebook.com/groups/${gid}` });
  }
  account.groupsCache = { ...cache, groups: [...byId.values()], at: nowIso(), source: "extension" };
  saveDb();
  return got.length;
}

// Dashboard giao việc cho extension: chạy trong Chrome bằng phiên Facebook đang đăng nhập.
const FB_URL = /^https:\/\/(www\.|m\.|web\.)?facebook\.com\/.+/;
export function cleanScanRequest(body = {}) {
  const action = String(body.action || "");
  const o = body.options || {};
  const accountId = body.accountId ? String(body.accountId) : null;
  if (accountId && !getAccount(accountId)) throw new Error("tài khoản không tồn tại");
  const n = (v, d, lo, hi) => Math.min(hi, Math.max(lo, Number.isFinite(+v) && v !== "" && v != null ? Math.round(+v) : d));
  if (action === "feed") {
    const groupId = String(o.groupId || "").trim().replace(/^.*\/groups\/([^/?#]+).*$/, "$1");
    if (!/^[\w.-]{2,}$/.test(groupId)) throw new Error("hãy chọn nhóm hoặc dán link nhóm cần quét");
    const keywords = (Array.isArray(o.keywords) ? o.keywords : String(o.keywords || "").split(/[,\n]/)).map((k) => String(k).trim()).filter(Boolean).slice(0, 30);
    return { action, accountId, options: { groupId, keywords, maxPosts: n(o.maxPosts, 30, 5, 100), scrollRounds: n(o.scrollRounds, 3, 1, 10), requirePhone: !!o.requirePhone } };
  }
  if (action === "comments") {
    const url = String(o.url || "").trim();
    if (!FB_URL.test(url)) throw new Error("hãy dán link bài viết Facebook cần quét bình luận");
    return { action, accountId, options: { url, maxComments: n(o.maxComments, 60, 10, 300), expand: n(o.expand, 2, 0, 6) } };
  }
  if (action === "groups") {
    if (!accountId) throw new Error("hãy chọn tài khoản để lưu danh sách nhóm");
    return { action, accountId, options: { max: n(o.max, 300, 10, 1000) } };
  }
  if (action === "bump") {
    const url = String(o.url || "").trim();
    if (!FB_URL.test(url)) throw new Error("hãy dán link bài viết Facebook cần úp");
    const message = String(o.message || "").trim();
    if (!message) throw new Error("hãy nhập nội dung bình luận úp bài (có thể dùng {a|b} để đổi chữ)");
    return { action, accountId, options: { url, message: message.slice(0, 2000) } };
  }
  throw new Error("việc không hợp lệ");
}

route("POST", /^\/api\/extension\/run$/, async (req) => {
  const clean = cleanScanRequest(await readJson(req));
  const acc = clean.accountId ? getAccount(clean.accountId) : null;
  const task = bridge.enqueueScanTask({ ...clean, accountLabel: acc?.label || "" });
  const conn = bridge.connection();
  return { ok: true, taskId: task.id, connected: conn.connected, note: conn.connected ? "" : "Extension chưa kết nối: mở Chrome có extension, việc sẽ chạy khi extension bật lại (giữ 30 phút)." };
});
route("GET", /^\/api\/extension\/run$/, async () => ({ ok: true, tasks: bridge.listScanTasks(20), connection: bridge.connection() }));
route("GET", /^\/api\/extension\/run\/([\w-]+)$/, async (_req, [taskId]) => {
  const t = bridge.listScanTasks(30).find((x) => x.id === taskId);
  if (!t) throw new Error("không tìm thấy việc");
  return { ok: true, task: t };
});

route("GET", /^\/api\/bridge\/stats$/, async () => bridgeStats());

/* --------------------- Phong cách bình luận của tôi --------------------- */
route("POST", /^\/api\/campaigns\/([\w-]+)\/preview$/, async (req, [cid]) => (await import("./campaigns.js")).previewComments(cid, await readJson(req)));
route("GET", /^\/api\/comment-style$/, async () => commentStyle.getStyle());
route("PATCH", /^\/api\/comment-style$/, async (req) => commentStyle.saveStyle(await readJson(req)));
route("POST", /^\/api\/comment-style\/analyze$/, async () => commentStyle.analyzeStyle());
// Nhờ extension đọc bình luận + bài bạn đã viết trên Facebook (đúng tài khoản của kênh) để học giọng.
route("POST", /^\/api\/comment-style\/learn-facebook$/, async (req) => {
  const { accountId } = await readJson(req);
  const acc = getAccount(accountId);
  if (!acc || acc.platform !== "facebook") throw new Error("hãy chọn một kênh Facebook");
  const expectUser = String(acc.cookies?.c_user || "");
  if (!expectUser) throw new Error("kênh này chưa có ID Facebook (c_user) — cập nhật phiên trước");
  const task = bridge.enqueueScanTask({ action: "mystyle", accountId: acc.id, accountLabel: acc.label, options: { expectUser, maxComments: 60, maxPosts: 20 } });
  const conn = bridge.connection();
  return { ok: true, taskId: task.id, connected: conn.connected, note: conn.connected ? "" : "Extension chưa kết nối: mở Chrome có extension SocialAI, việc sẽ chạy khi extension bật lại." };
});

route("GET", /^\/api\/logs$/, async (req) => {
  const url = new URL(req.url, "http://x");
  return tailLogs(Math.min(500, Number(url.searchParams.get("limit") || 100)));
});

/* --------------------- extension companion endpoints --------------------- */

/**
 * Đồng bộ cookie phiên đăng nhập từ extension.
 *
 * Trước đây tệp này đăng ký route HAI lần và bản CÓ chống trùng bị bản đầu che
 * khuất, nên bấm "Đồng bộ" vài lần là sinh tài khoản trùng. Nay chỉ còn một bản,
 * xử lý đủ mọi chế độ mà extension gửi lên:
 *   - "create"/"create-new": tạo mới.
 *   - có accountId        : cập nhật cookie cho đúng tài khoản đó.
 *   - "upsert"            : đã có tài khoản CÙNG danh tính thì cập nhật, chưa có mới tạo.
 *   - "replace"           : thay cookie của tài khoản cùng nhãn.
 */
route("POST", /^\/api\/extension\/sync$/, async (req) => {
  const body = await readJson(req);
  const { platform, label, cookies, userAgent, mode = "create", accountId } = body || {};
  if (!platform) throw new Error("thiếu platform");
  // Zalo: mã thiết bị (localStorage z_uuid của chat.zalo.me) — thư viện chat cần cùng cookie.
  const imei = platform === "zalo" && /^[\w-]{8,100}$/.test(String(body?.imei || "")) ? String(body.imei) : "";
  const extra = imei ? { imei } : undefined;
  // Extension gửi object đã tách sẵn; nơi khác có thể gửi chuỗi thô → chuẩn hoá.
  const jar = parseCookies(cookies);
  if (!Object.keys(jar).length) throw new Error("không có cookie nào");

  if (accountId) {
    const updated = updateAccount(accountId, { cookies: jar, label, userAgent, platform, extra });
    log("info", `Extension cập nhật cookie cho ${updated.label}`, { accountId: updated.id });
    return { ok: true, updated: true, account: updated };
  }

  if (mode === "upsert") {
    // Cùng một phiên đăng nhập → cập nhật, không tạo bản ghi thứ hai.
    const idKey = { facebook: "c_user", tiktok: "uid_tt", zalo: "zpw_uid", threads: "ds_user_id", instagram: "ds_user_id" }[platform];
    const same =
      idKey &&
      jar[idKey] &&
      (getDb().accounts || []).find(
        (a) => a.platform === platform && parseCookies(a.cookies)[idKey] === jar[idKey],
      );
    if (same) {
      const updated = updateAccount(same.id, {
        cookies: jar,
        extra,
        ...(same.userAgent ? {} : { userAgent }),
        ...(label ? { label } : {}),
      });
      log("info", `Extension cập nhật cookie cho ${updated.label}`, { accountId: updated.id });
      return { ok: true, updated: true, account: updated };
    }
  }

  if (mode === "replace") {
    const existing = listAccounts({ platform }).find((a) => a.label === (label || ""));
    if (existing) {
      const updated = updateAccount(existing.id, { cookies: jar, userAgent, extra });
      return { ok: true, updated: true, account: updated };
    }
  }

  // Zalo không có cookie định danh người dùng; cùng mã thiết bị = cùng Chrome → cập nhật, không tạo trùng.
  const sameDevice = imei && (getDb().accounts || []).find((a) => a.platform === "zalo" && a.extra?.imei === imei);
  if (sameDevice) {
    const updated = updateAccount(sameDevice.id, { cookies: jar, userAgent, extra, ...(label ? { label } : {}) });
    log("info", `Extension cập nhật phiên Zalo cho ${updated.label}`, { accountId: updated.id });
    return { ok: true, updated: true, account: updated };
  }

  const account = createAccount({ platform, label, cookies: jar, userAgent, extra });
  log("info", `Extension tạo tài khoản ${account.label}`, { accountId: account.id });
  return { ok: true, created: true, account };
});

/**
 * Lưu op manifest do extension recorder ghi lại từ một request thật.
 * Dedupe theo (platform, id) — trước đây bản `unshift` đơn giản che mất bản này
 * nên mỗi lần ghi lại sinh thêm dòng mới và `getPacks` chỉ thấy bản cuối cùng.
 */
route("POST", /^\/api\/custom-ops$/, async (req) => {
  const body = await readJson(req);
  const d = getDb();
  d.customOps ??= [];
  if (!body.platform || !body.method || !body.url) throw new Error("cần platform, method, url");
  const opId = body.id || `${body.method.toLowerCase()}.custom.${Date.now().toString(36)}`;
  const op = {
    id: opId,
    platform: body.platform,
    label: body.label || `Captured ${body.method} ${new URL(body.url).pathname}`,
    category: body.category || "Captured",
    method: body.method,
    url: body.url,
    headers: body.headers || {},
    bodyTemplate: body.bodyTemplate || null,
    params: body.params || [],
    captureNeeded: false,
    custom: true,
    notes: body.notes || "Ghi từ extension recorder",
    createdAt: body.createdAt || nowIso(),
  };
  const idx = d.customOps.findIndex((o) => o.platform === op.platform && o.id === op.id);
  const replaced = idx >= 0;
  if (replaced) d.customOps[idx] = op;
  else d.customOps.push(op);
  d.customOps = d.customOps.slice(-500);
  saveDb();
  log("info", `Lưu custom op ${op.platform}/${op.id}${replaced ? " (thay bản cũ)" : ""}`, { opId });
  return { status: 201, body: { ...op, replaced } };
});

route("DELETE", /^\/api\/custom-ops\/([\w-]+)\/([\w.-]+)$/, async (_req, [platform, opId]) => {
  const d = getDb();
  const before = d.customOps.length;
  d.customOps = d.customOps.filter((o) => !(o.platform === platform && o.id === opId));
  saveDb();
  return { deleted: before - d.customOps.length };
});

route("GET", /^\/api\/edition$/, async () => ({ edition: EDITION, platforms: PLATFORMS }));
route("GET", /^\/api\/extension\/info$/, async () => ({
  name: "SocialAI",
  version: getDb().version,
  endpoint: "http://127.0.0.1:8789",
  platforms: listPlatforms().map((p) => ({ platform: p.platform, label: p.label })),
}));

/* ------------------------------ static files ----------------------------- */

function serveStatic(req, res, pathname) {
  // icon nhỏ để trình duyệt không báo 404 mỗi lần mở dashboard
  if (pathname === "/favicon.ico") {
    const ico = path.join(PUBLIC_DIR, "favicon.ico");
    if (fs.existsSync(ico)) {
      res.writeHead(200, { "content-type": "image/x-icon", "cache-control": "max-age=86400" });
      fs.createReadStream(ico).pipe(res);
      return;
    }
    res.writeHead(204, { "cache-control": "max-age=86400" });
    res.end();
    return;
  }
  // Bản extension đóng gói sẵn để tải ngay từ dashboard.
  if (pathname === "/socialai-extension.zip" || pathname === "/extension.zip") {
    const zip = path.join(ROOT, "dist", "socialai-extension.zip");
    if (!fs.existsSync(zip)) return send(res, 404, "chưa đóng gói. Chạy: npm run pack:extension");
    res.writeHead(200, {
      "content-type": "application/zip",
      "content-disposition": 'attachment; filename="socialai-extension.zip"',
      "cache-control": "no-cache",
    });
    fs.createReadStream(zip).pipe(res);
    return;
  }
  let rel = decodeURIComponent(pathname);
  if (rel === "/" || rel === "") rel = "/index.html";
  const full = path.join(PUBLIC_DIR, path.normalize(rel).replace(/^(\.\.[/\\])+/, ""));
  if (!full.startsWith(PUBLIC_DIR)) return send(res, 403, "forbidden");
  if (!fs.existsSync(full) || fs.statSync(full).isDirectory()) return send(res, 404, "not found");
  const ext = path.extname(full).toLowerCase();
  res.writeHead(200, { "content-type": MIME[ext] || "application/octet-stream", "cache-control": "no-cache" });
  if (rel === "/index.html") return res.end(tagIndex(fs.readFileSync(full, "utf8")));
  fs.createReadStream(full).pipe(res);
}

export function handleRequest(req, res) {
  res.setHeader("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https://*.zadn.vn https://*.zdn.vn https://*.fbcdn.net https://*.cdninstagram.com https://*.ytimg.com https://*.ggpht.com; media-src 'self' data: blob:; connect-src 'self'; font-src 'self'; frame-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'");
  const url = new URL(req.url, "http://127.0.0.1");
  cors(req, res);
  if (req.method === "OPTIONS") {
    res.writeHead(204);
    return res.end();
  }

  const pathname = url.pathname;
  const shot = pathname.match(/^\/shots\/([\w.-]+\.png)$/);
  if (shot) {
    const full = path.join(ROOT, "data", "shots", shot[1]);
    if (!fs.existsSync(full)) return send(res, 404, "not found");
    res.writeHead(200, { "content-type": "image/png" });
    return fs.createReadStream(full).pipe(res);
  }
  const media = pathname.match(/^\/media\/([\w.-]+\.(png|jpg|jpeg|webp|mp4))$/);
  if (media) {
    const full = path.join(MEDIA_DIR, media[1]);
    if (!fs.existsSync(full)) return send(res, 404, "not found");
    res.writeHead(200, { "content-type": media[2] === "mp4" ? "video/mp4" : `image/${media[2] === "jpg" ? "jpeg" : media[2]}` });
    return fs.createReadStream(full).pipe(res);
  }
  for (const r of routes) {
    if (r.method !== req.method) continue;
    const m = pathname.match(r.pattern);
    if (!m) continue;
    // Bấm trên dashboard = "bạn tự làm"; extension/bridge gọi vào thì là hệ thống.
    asActor(/^\/api\/claude\//.test(pathname) ? "claude" : /^\/api\/(bridge|extension)\//.test(pathname) ? "he-thong" : "tay", () => Promise.resolve()
      .then(() => r.handler(req, m.slice(1), url))
      .then((result) => {
        if (result && typeof result === "object" && "status" in result && "body" in result) {
          send(res, result.status, result.body, result.headers || {});
        } else {
          send(res, 200, result ?? { ok: true });
        }
      })
      .catch((err) => {
        log("error", `${req.method} ${pathname}: ${err.message}`);
        send(res, err.status || 400, { error: err.message });
      }));
    return;
  }

  if (pathname.startsWith("/api/")) return send(res, 404, { error: `no route: ${req.method} ${pathname}` });
  return serveStatic(req, res, pathname);
}
