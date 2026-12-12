/**
 * Workflow tự động: chuỗi "Khi nào chạy → Điều kiện → Làm gì" do người dùng dựng.
 *
 * Bản đầu (2026-12-07) chỉ có hai kiểu kích hoạt và bốn kiểu bước:
 *   Kích hoạt:  schedule (giờ VN cố định, chọn thứ trong tuần)
 *               message  (tin mới vào Hộp thư: Zalo / Telegram / Messenger / bình luận Page),
 *                        lọc thêm được trong/ngoài giờ làm việc và khách mới/khách quen
 *               rival    (đối thủ vừa quét có bài mới — bài lưu ở MongoDB rival_posts)
 *               metric   (điểm sức khoẻ Page tụt dưới ngưỡng hoặc giảm X điểm, kiểm tối đa 1 lần/giờ)
 *   Bước thêm (2026-12-07 tối): wait (chờ X phút, chạy tiếp qua hàng đợi với notBefore, không chặn việc khác),
 *               extract_tasks / due_tasks (AI bắt việc + hạn từ tin nhắn, nhắc việc sắp tới hạn),
 *               rival_digest (AI tóm tắt bài mới của đối thủ), page_advice (AI đề xuất việc cho Page).
 *   Bước:       ai_reply   AI soạn trả lời cho tin vừa tới → nằm ở Chờ duyệt, KHÔNG tự gửi
 *               ai_post    AI viết bài Fanpage → nằm ở Chờ duyệt, KHÔNG tự đăng
 *               ai_summary AI tóm tắt tin nhắn trong N giờ qua (bản tin buổi sáng)
 *               unreplied  liệt kê tin riêng của khách chưa trả lời quá N giờ
 *               notify     gửi kết quả tới một cuộc trò chuyện CỦA BẠN (Zalo/Telegram) hoặc chỉ lưu trong app
 *
 * Nguyên tắc:
 *   • Không bước nào tự gửi tin cho khách hay tự đăng bài: mọi thứ ra ngoài đi qua Chờ duyệt.
 *     Riêng notify gửi tới cuộc trò chuyện do bạn chọn (thường là chính bạn), có giới hạn lượt.
 *   • Mỗi workflow có hạn mức lượt chạy/giờ; vượt thì bỏ lượt và ghi rõ, không dồn lại.
 *   • Lỗi ghi vào lịch sử chạy kèm lý do tiếng Việt, không âm thầm thử lại vô hạn.
 *   • Lượt chạy đi qua hàng đợi chung src/tasks.js (loại việc "workflow.run").
 */
import { getDb, saveDb, log } from "./store.js";
import { id, nowIso } from "./util.js";
import * as tasks from "./tasks.js";
import { isSale } from "./edition.js";

const TZ = "Asia/Ho_Chi_Minh";
const KEEP_RUNS = 300;
/** Lịch chỉ chạy nếu app đang bật trong khoảng này sau mốc giờ (tránh chạy bù cả loạt khi mở máy muộn). */
const SCHEDULE_GRACE_MS = 30 * 60_000;
const MAX_SUMMARY_MSGS = 400;
const MAX_GROUPS = 10;
const MAX_TEAM = 30;
/** Giãn cách giữa hai tin gửi team, để Zalo/Telegram không coi là nhắn hàng loạt. */
const TEAM_GAP_MS = [3000, 7000];

/** Nhận ID nhóm, hoặc link facebook.com/groups/<id|tên>; trả phần định danh nhóm. */
export function groupIdOf(v) {
  const s = String(v || "").trim();
  const m = /facebook\.com\/groups\/([^/?#\s]+)/i.exec(s);
  const g = m ? m[1] : s;
  return /^[\w.-]{2,100}$/.test(g) ? g : "";
}

export const TRIGGERS = { schedule: "Theo giờ", message: "Khi có tin mới", rival: "Đối thủ có bài mới", metric: "Điểm sức khoẻ Page tụt" };
export const STEPS = {
  ai_reply: "AI soạn trả lời (chờ duyệt)",
  auto_send: "Gửi tin trả lời tự động",
  ai_post: "AI viết bài Fanpage (chờ duyệt)",
  ai_summary: "AI tóm tắt tin nhắn",
  unreplied: "Liệt kê tin chưa trả lời",
  extract_tasks: "AI bắt việc từ tin nhắn",
  due_tasks: "Nhắc việc sắp tới hạn",
  fb_groups: "Tìm khách trong group Facebook",
  rival_digest: "AI tóm tắt bài mới của đối thủ",
  page_advice: "AI đề xuất việc cho Page",
  wait: "Chờ X phút",
  notify: "Gửi thông báo cho bạn",
  team_message: "Gửi tin cho team",
};
export const PLATFORMS = { zalo: "Zalo", telegram: "Telegram", facebook: "Facebook / Fanpage" };
/** Bước chỉ chạy được trên một nền tảng. */
const STEP_PLATFORM = { ai_post: "facebook", fb_groups: "facebook", page_advice: "facebook" };
/** Điều kiện của kích hoạt "Khi có tin mới". */
export const WHO = { any: "Mọi người", new: "Khách mới (lần đầu nhắn)", known: "Khách quen (đã từng nhắn)" };
export const HOURS_MODE = { any: "Mọi lúc", in: "Trong giờ làm việc", out: "Ngoài giờ làm việc" };
const MAX_WAIT_MIN = 240;
/** Điểm sức khoẻ Page chỉ kiểm tra tối đa 1 lần/giờ cho mỗi workflow. */
const METRIC_EVERY_MS = 3_600_000;
const MAX_TODOS = 300;

/** Đoán nền tảng cho workflow tạo trước khi có trường này. */
function guessPlatform(w) {
  const step = (w.steps || []).find((s) => STEP_PLATFORM[s.type]);
  if (step) return STEP_PLATFORM[step.type];
  const all = [...(w.trigger?.platforms || []), ...(w.steps || []).flatMap((s) => s.platforms || [])];
  return ["zalo", "telegram", "facebook"].find((p) => all.includes(p)) || "zalo";
}

export const SCOPES = { private: "Tin riêng", group: "Tin trong nhóm", comment: "Bình luận" };

/* Bản sale (lite): chỉ Facebook + Zalo, luôn tự tay — không bước nào tự gửi khách / tự đăng bài,
   không có đối thủ và điểm sức khoẻ Page. */
const SALE_OFF_STEPS = new Set(["auto_send", "ai_post", "rival_digest", "page_advice"]);
const SALE_OFF_TRIGGERS = new Set(["rival", "metric"]);
const SALE_PLATFORMS = ["facebook", "zalo"];
const pick = (obj, ok) => Object.fromEntries(Object.entries(obj).filter(([k]) => ok(k)));
const onlySalePf = (list) => (Array.isArray(list) ? list.filter((x) => SALE_PLATFORMS.includes(x)) : list);
function allowed() {
  if (!isSale) return { triggers: TRIGGERS, steps: STEPS, platforms: PLATFORMS, templates: TEMPLATES };
  const templates = TEMPLATES
    .filter((t) => !SALE_OFF_TRIGGERS.has(t.trigger.type) && !t.steps.some((x) => SALE_OFF_STEPS.has(x.type)) && t.platforms.some((x) => SALE_PLATFORMS.includes(x)))
    .map((t) => ({
      ...t,
      platforms: onlySalePf(t.platforms),
      trigger: t.trigger.platforms ? { ...t.trigger, platforms: onlySalePf(t.trigger.platforms) } : t.trigger,
      steps: t.steps.map((x) => (x.platforms ? { ...x, platforms: onlySalePf(x.platforms) } : x)),
    }));
  return {
    triggers: pick(TRIGGERS, (k) => !SALE_OFF_TRIGGERS.has(k)),
    steps: pick(STEPS, (k) => !SALE_OFF_STEPS.has(k)),
    platforms: pick(PLATFORMS, (k) => SALE_PLATFORMS.includes(k)),
    templates,
  };
}

/** Phụ thuộc bên ngoài — test thay bằng hàm giả. */
export const _deps = {
  aiText: async (system, user) => (await import("./fbgraph.js")).aiText(system, user),
  suggestReply: async (itemId) => (await import("./inbox.js")).suggestReply(itemId),
  sendToItem: async (it, text) => (await import("./inbox.js")).sendToItem(it, text),
  draftPost: async (input) => (await import("./fbgraph.js")).draftPost(input),
  scanGroup: async (input) => (await import("./leads.js")).scanGroup(input),
  sendReply: async (itemId, text) => (await import("./activity.js")).asActor("ai", async () => (await import("./inbox.js")).sendReply(itemId, text)),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  careMode: async () => (await import("./cham-soc.js")).getCareMode(),
  /** Bài đối thủ app thấy lần đầu từ mốc since (MongoDB rival_posts). */
  rivalPosts: async (q) => (await import("./rivals.js")).rivalRecentPosts(q),
  /** Điểm sức khoẻ Page tính từ số liệu đã lưu (không gọi Facebook). */
  pageHealth: async (pid) => {
    const m = await import("./fbgraph.js");
    const p = m.getPage(pid);
    if (!p) return null;
    const ins = m.store().insights[p.id];
    if (!ins?.posts?.length) return { pageId: p.id, name: p.name || p.id, score: null };
    const h = m.healthStats(ins.posts, p.fanCount);
    return { pageId: p.id, name: p.name || p.id, score: h.score, health: h };
  },
  growthAdvice: async (pid) => (await import("./fbgraph.js")).growthReport(pid, { refresh: false, ai: true }),
  now: () => Date.now(),
};

function db() {
  const d = getDb();
  if (!Array.isArray(d.workflows)) d.workflows = [];
  if (!Array.isArray(d.workflowRuns)) d.workflowRuns = [];
  return d;
}

const fold = (s) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/đ/g, "d").replace(/Đ/g, "D").toLowerCase();
const splitList = (v) => (Array.isArray(v) ? v : String(v || "").split(/[,\n]/)).map((x) => String(x).trim()).filter(Boolean);
const fill = (tpl, ctx) => String(tpl || "").replace(/\{\{\s*(\w+)\s*\}\}/g, (_m, k) => (ctx[k] ?? "") === "" ? "" : String(ctx[k]));

/* ════════════════════════════ chuẩn hoá dữ liệu ════════════════════════════ */

function normTime(t) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(t || "").trim());
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) throw new Error(`giờ "${t}" không hợp lệ, cần dạng HH:MM`);
  return `${m[1].padStart(2, "0")}:${m[2]}`;
}

const clampInt = (v, lo, hi, dflt) => { const n = Math.trunc(Number(v)); return Number.isFinite(n) && v !== "" && v !== null && v !== undefined ? Math.min(hi, Math.max(lo, n)) : dflt; };

function normDays(v, dflt = [1, 2, 3, 4, 5, 6, 0]) {
  const days = [...new Set((Array.isArray(v) ? v : dflt).map(Number).filter((n) => n >= 0 && n <= 6))].sort();
  if (!days.length) throw new Error("chọn ít nhất một ngày trong tuần");
  return days;
}

function normTrigger(t = {}, platform) {
  if (t.type === "schedule") {
    const times = [...new Set(splitList(t.times).map(normTime))].sort();
    if (!times.length) throw new Error("lịch chạy cần ít nhất một giờ");
    if (times.length > 12) throw new Error("tối đa 12 giờ chạy mỗi ngày");
    return { type: "schedule", times, days: normDays(t.days) };
  }
  if (t.type === "message") {
    const platforms = [platform];
    const scopes = (Array.isArray(t.scopes) ? t.scopes : ["private", "comment"]).filter((s) => s in SCOPES);
    if (!scopes.length) throw new Error("chọn ít nhất một loại tin");
    const who = t.who in WHO ? t.who : "any";
    const hoursMode = t.hoursMode in HOURS_MODE ? t.hoursMode : "any";
    const out = { type: "message", platforms, scopes, keywords: splitList(t.keywords).slice(0, 50), who, hoursMode };
    if (hoursMode !== "any") {
      const w = t.work || {};
      out.work = { from: normTime(w.from || "08:00"), to: normTime(w.to || "17:30"), days: normDays(w.days, [1, 2, 3, 4, 5, 6]) };
      if (out.work.from >= out.work.to) throw new Error("giờ làm việc: giờ bắt đầu phải sớm hơn giờ kết thúc");
    }
    return out;
  }
  if (t.type === "rival") {
    const all = getDb().rivals || [];
    if (!all.length) throw new Error("chưa có đối thủ nào. Vào mục Đối thủ để thêm và bật tự quét mỗi ngày trước");
    const rivalIds = [...new Set(splitList(t.rivalIds))].filter((x) => all.some((r) => r.id === x));
    return { type: "rival", rivalIds, minPosts: clampInt(t.minPosts, 1, 50, 1) };
  }
  if (t.type === "metric") {
    if (platform !== "facebook") throw new Error("kích hoạt theo điểm Page chỉ dùng được khi nền tảng chạy là Facebook");
    const pages = getDb().fbGraph?.pages || [];
    const pageIds = [...new Set(splitList(t.pageIds))].filter((x) => pages.some((p) => String(p.id) === x));
    if (!pageIds.length) throw new Error("chọn ít nhất một Page để theo dõi điểm sức khoẻ");
    const below = clampInt(t.below, 0, 100, 50);
    const drop = clampInt(t.drop, 0, 100, 10);
    if (!below && !drop) throw new Error("đặt ngưỡng điểm hoặc mức tụt (ít nhất một trong hai lớn hơn 0)");
    return { type: "metric", pageIds, below, drop };
  }
  throw new Error("kiểu kích hoạt không hợp lệ");
}

function normStep(s = {}, trigger, platform) {
  if (!(s.type in STEPS)) throw new Error(`bước "${s.type}" không hợp lệ`);
  if (STEP_PLATFORM[s.type] && STEP_PLATFORM[s.type] !== platform) throw new Error(`bước "${STEPS[s.type]}" chỉ dùng được khi nền tảng chạy là ${PLATFORMS[STEP_PLATFORM[s.type]]}`);
  if (s.type === "ai_reply") {
    if (trigger.type !== "message") throw new Error("bước AI soạn trả lời chỉ dùng được với kích hoạt Khi có tin mới");
    return { type: "ai_reply" };
  }
  if (s.type === "auto_send") {
    if (trigger.type !== "message") throw new Error("bước gửi tin tự động chỉ dùng được với kích hoạt Khi có tin mới (chỉ trả lời người vừa nhắn)");
    const mode = s.mode === "text" ? "text" : "ai";
    const text = String(s.text || "").trim().slice(0, 2000);
    if (mode === "text" && !text) throw new Error("nhập nội dung tin sẽ gửi");
    return { type: "auto_send", mode, text, perThreadPerDay: Math.min(10, Math.max(1, Math.trunc(Number(s.perThreadPerDay) || 3))), groups: Boolean(s.groups) };
  }
  if (s.type === "ai_post") {
    const topics = splitList(s.topics).slice(0, 60);
    const pageIds = splitList(s.pageIds);
    if (!topics.length) throw new Error("bước viết bài cần ít nhất một chủ đề");
    if (!pageIds.length) throw new Error("bước viết bài cần chọn Page");
    return { type: "ai_post", topics, pageIds };
  }
  if (s.type === "ai_summary") {
    return { type: "ai_summary", platforms: [platform], hours: Math.min(72, Math.max(1, Math.trunc(Number(s.hours) || 14))), focus: String(s.focus || "").trim().slice(0, 500) };
  }
  if (s.type === "unreplied") {
    return { type: "unreplied", platforms: [platform], hours: Math.min(72, Math.max(1, Number(s.hours) || 2)) };
  }
  if (s.type === "fb_groups") {
    const accountId = String(s.accountId || "");
    const acc = (getDb().accounts || []).find((a) => a.id === accountId);
    if (!acc || acc.platform !== "facebook") throw new Error("bước tìm khách cần chọn một tài khoản Facebook");
    const groups = [...new Set(splitList(s.groups).map(groupIdOf).filter(Boolean))];
    if (!groups.length) throw new Error("chọn hoặc dán ít nhất một nhóm Facebook");
    if (groups.length > MAX_GROUPS) throw new Error(`mỗi lượt quét tối đa ${MAX_GROUPS} nhóm, để tránh Facebook khoá tài khoản`);
    const keywords = splitList(s.keywords).slice(0, 40);
    if (!keywords.length) throw new Error("nhập từ khoá người cần mua hay dùng (vd: cần mua, tìm, ai bán)");
    return { type: "fb_groups", accountId, groups, keywords, product: String(s.product || "").trim().slice(0, 300), minScore: Math.min(100, Math.max(0, Math.trunc(Number(s.minScore ?? 60)))), postsPerGroup: Math.min(40, Math.max(5, Math.trunc(Number(s.postsPerGroup) || 20))) };
  }
  if (s.type === "team_message") {
    if (!["zalo", "telegram"].includes(platform)) throw new Error("bước gửi tin cho team chỉ dùng được khi nền tảng chạy là Zalo hoặc Telegram");
    const seen = new Set();
    const targets = (Array.isArray(s.targets) ? s.targets : []).map((t) => ({ platform: t.platform, accountId: String(t.accountId || ""), threadId: String(t.threadId || ""), threadType: Number(t.threadType) || 0, label: String(t.label || "").slice(0, 120) }))
      .filter((t) => t.accountId && t.threadId && !seen.has(`${t.accountId}|${t.threadId}`) && seen.add(`${t.accountId}|${t.threadId}`));
    if (!targets.length) throw new Error("chọn ít nhất một người hoặc nhóm trong team để gửi");
    if (targets.some((t) => t.platform !== platform)) throw new Error(`người nhận phải là cuộc trò chuyện ${PLATFORMS[platform]}, đúng nền tảng chạy`);
    if (targets.length > MAX_TEAM) throw new Error(`mỗi lượt gửi tối đa ${MAX_TEAM} người/nhóm`);
    const mode = s.mode === "ai" ? "ai" : "text";
    const text = String(s.text || "").trim().slice(0, 2000);
    if (!text) throw new Error(mode === "ai" ? "nhập yêu cầu để AI viết tin (vd: lời chào buổi sáng + nhắc họp 9h)" : "nhập nội dung tin gửi team");
    return { type: "team_message", targets, mode, text, sameForAll: s.sameForAll !== false };
  }
  if (s.type === "wait") return { type: "wait", minutes: clampInt(s.minutes, 1, MAX_WAIT_MIN, 30) };
  if (s.type === "extract_tasks") return { type: "extract_tasks", platforms: [platform], hours: clampInt(s.hours, 1, 72, 6) };
  if (s.type === "due_tasks") return { type: "due_tasks", hours: clampInt(s.hours, 1, 168, 24) };
  if (s.type === "rival_digest") {
    const all = getDb().rivals || [];
    if (!all.length) throw new Error("chưa có đối thủ nào. Vào mục Đối thủ để thêm trước");
    const rivalIds = [...new Set(splitList(s.rivalIds))].filter((x) => all.some((r) => r.id === x));
    return { type: "rival_digest", rivalIds, hours: clampInt(s.hours, 1, 168, 24) };
  }
  if (s.type === "page_advice") {
    const pages = getDb().fbGraph?.pages || [];
    const pageIds = [...new Set(splitList(s.pageIds))].filter((x) => pages.some((p) => String(p.id) === x));
    if (!pageIds.length && trigger.type !== "metric") throw new Error("bước đề xuất việc cần chọn Page (hoặc dùng kích hoạt Điểm sức khoẻ Page tụt)");
    return { type: "page_advice", pageIds };
  }
  // notify
  const target = s.target && s.target.kind === "chat"
    ? { kind: "chat", platform: s.target.platform, accountId: String(s.target.accountId || ""), threadId: String(s.target.threadId || ""), threadType: Number(s.target.threadType) || 0, label: String(s.target.label || "").slice(0, 120) }
    : { kind: "app" };
  if (target.kind === "chat") {
    if (!["zalo", "telegram"].includes(target.platform)) throw new Error("thông báo chỉ gửi được qua Zalo hoặc Telegram");
    if (!target.accountId || !target.threadId) throw new Error("chọn cuộc trò chuyện nhận thông báo");
  }
  const text = String(s.text || "").trim().slice(0, 2000);
  return { type: "notify", target, text: text || (trigger.type === "message" ? "{{platformLabel}} · {{author}}: {{text}}" : "{{summary}}") };
}

function normalize(input = {}, prev = null) {
  const name = String(input.name ?? prev?.name ?? "").trim().slice(0, 120);
  if (!name) throw new Error("đặt tên cho workflow");
  const platform = String(input.platform ?? prev?.platform ?? "");
  if (!(platform in PLATFORMS)) throw new Error("chọn nền tảng chạy cho workflow (Facebook, Zalo hoặc Telegram)");
  if (isSale) {
    const A = allowed();
    if (!(platform in A.platforms)) throw new Error("bản này chỉ chạy workflow trên Facebook hoặc Zalo");
    const tt = (input.trigger ?? prev?.trigger)?.type;
    if (tt && !(tt in A.triggers)) throw new Error(`bản này không có kích hoạt "${TRIGGERS[tt] || tt}"`);
    const off = (input.steps ?? prev?.steps ?? []).find((x) => x && !(x.type in A.steps));
    if (off) throw new Error(`bản này không có bước "${STEPS[off.type] || off.type}" (mọi tin cho khách bạn tự gửi)`);
  }
  const trigger = normTrigger(input.trigger ?? prev?.trigger, platform);
  const rawSteps = input.steps ?? prev?.steps ?? [];
  if (!Array.isArray(rawSteps) || !rawSteps.length) throw new Error("workflow cần ít nhất một bước");
  if (rawSteps.length > 8) throw new Error("tối đa 8 bước");
  const steps = rawSteps.map((s) => normStep(s, trigger, platform));
  if (steps[steps.length - 1].type === "wait") throw new Error("bước Chờ X phút không được là bước cuối, thêm việc cần làm sau khi chờ");
  const perHour = Math.min(60, Math.max(1, Math.trunc(Number(input.perHour ?? prev?.perHour) || 20)));
  return { name, platform, trigger, steps, perHour, enabled: input.enabled === undefined ? prev?.enabled ?? false : Boolean(input.enabled) };
}

/* ═══════════════════════════════ CRUD ═══════════════════════════════ */

export function listWorkflows({ platform = "" } = {}) {
  const d = db();
  return d.workflows.filter((w) => !platform || w.platform === platform).map((w) => ({ ...w, lastRun: d.workflowRuns.find((r) => r.wfId === w.id) || null }));
}

export const getWorkflow = (wid) => db().workflows.find((w) => w.id === wid) || null;

export function saveWorkflow(input = {}) {
  const d = db();
  const prev = input.id ? d.workflows.find((w) => w.id === input.id) : null;
  if (input.id && !prev) throw new Error("không tìm thấy workflow");
  const clean = normalize(input, prev);
  const now = new Date(_deps.now()).toISOString();
  if (prev) {
    const wasOn = prev.enabled;
    Object.assign(prev, clean, { updatedAt: now });
    // Vừa bật lại: chỉ xử lý tin tới từ lúc này, không quét lại tin cũ.
    if (!wasOn && prev.enabled) prev.cursor = now;
    saveDb();
    return prev;
  }
  const wf = { id: id("wf"), ...clean, createdAt: now, updatedAt: now, cursor: now, slots: {}, runs: 0, fails: 0, template: input.template || null };
  d.workflows.push(wf);
  saveDb();
  return wf;
}

export function setEnabled(wid, enabled) {
  const wf = getWorkflow(wid);
  if (!wf) throw new Error("không tìm thấy workflow");
  return saveWorkflow({ id: wid, enabled: Boolean(enabled) });
}

export function deleteWorkflow(wid) {
  const d = db();
  d.workflows = d.workflows.filter((w) => w.id !== wid);
  saveDb();
  return { ok: true };
}

export function listRuns({ wfId = "", limit = 50 } = {}) {
  return db().workflowRuns.filter((r) => !wfId || r.wfId === wfId).slice(0, Math.min(200, Math.max(1, Number(limit) || 50)));
}

/* ═══════════════════════════ mẫu dựng sẵn ═══════════════════════════ */

export const TEMPLATES = [
  {
    id: "hoi-gia",
    platforms: ["zalo", "telegram", "facebook"],
    name: "Khách hỏi giá → AI soạn trả lời, báo cho bạn",
    desc: "Tin riêng hoặc bình luận có chữ giá, bao nhiêu, ship… AI soạn câu trả lời vào Chờ duyệt và báo bạn biết.",
    group: "Bán hàng",
    trigger: { type: "message", platforms: ["zalo", "telegram", "facebook"], scopes: ["private", "comment"], keywords: ["giá", "bao nhiêu", "báo giá", "ship", "còn hàng", "size"] },
    steps: [{ type: "ai_reply" }, { type: "notify", target: { kind: "app" }, text: "Khách {{author}} ({{platformLabel}}) hỏi: {{text}}\nAI đã soạn trả lời, vào Chờ duyệt để gửi." }],
  },
  {
    id: "tu-tra-loi",
    platforms: ["zalo", "telegram", "facebook"],
    name: "Tự trả lời khách nhắn tới",
    desc: "Khách nhắn tin riêng hoặc bình luận có chữ giá, còn hàng, ship… AI tự trả lời ngay. Chỉ tự gửi khi chế độ chung là AI tự làm, tối đa 3 tin/người/ngày.",
    group: "Bán hàng",
    trigger: { type: "message", platforms: ["zalo"], scopes: ["private", "comment"], keywords: ["giá", "bao nhiêu", "còn hàng", "ship", "size", "địa chỉ"] },
    steps: [{ type: "auto_send", mode: "ai", perThreadPerDay: 3 }, { type: "notify", target: { kind: "app" }, text: "Đã tự trả lời {{author}} ({{platformLabel}}): {{text}}" }],
  },
  {
    id: "nhan-team-sang",
    platforms: ["zalo", "telegram"],
    name: "Nhắn team 8h sáng",
    desc: "8h sáng thứ 2–6 tự gửi tin cho các thành viên hoặc nhóm team bạn chọn: lời chào và việc cần làm trong ngày. Gửi lần lượt, cách nhau vài giây.",
    group: "Văn phòng",
    trigger: { type: "schedule", times: ["08:00"], days: [1, 2, 3, 4, 5] },
    steps: [{ type: "team_message", targets: [], mode: "text", text: "Chào {{name}}, chúc cả nhà ngày mới làm việc hiệu quả! Nhớ cập nhật tiến độ việc hôm nay vào nhóm trước 17h nhé.", sameForAll: true }],
    needs: "Chọn người nhận trong team trước khi bật.",
  },
  {
    id: "ban-tin-sang",
    platforms: ["zalo", "telegram"],
    name: "Bản tin 8h sáng",
    desc: "AI đọc tin Zalo/Telegram từ tối qua, tóm tắt việc giao cho bạn, ai nhắc tên bạn, việc gấp.",
    group: "Văn phòng",
    trigger: { type: "schedule", times: ["08:00"], days: [1, 2, 3, 4, 5, 6] },
    steps: [{ type: "ai_summary", platforms: ["zalo", "telegram"], hours: 14 }, { type: "notify", target: { kind: "app" }, text: "Bản tin sáng:\n{{summary}}" }],
  },
  {
    id: "nhac-tra-loi",
    platforms: ["zalo", "telegram", "facebook"],
    name: "Nhắc tin chưa trả lời",
    desc: "10h, 14h, 17h: liệt kê tin riêng của khách/sếp đã chờ quá 2 giờ mà bạn chưa trả lời.",
    group: "Văn phòng",
    trigger: { type: "schedule", times: ["10:00", "14:00", "17:00"], days: [1, 2, 3, 4, 5, 6] },
    steps: [{ type: "unreplied", platforms: ["zalo", "telegram", "facebook"], hours: 2 }, { type: "notify", target: { kind: "app" }, text: "{{summary}}" }],
  },
  {
    id: "bai-moi-sang",
    platforms: ["facebook"],
    name: "Mỗi sáng viết 1 bài Fanpage",
    desc: "8h30 AI viết một bài theo danh sách chủ đề (lần lượt), bài vào Chờ duyệt, duyệt xong mới đăng.",
    group: "Marketing",
    trigger: { type: "schedule", times: ["08:30"], days: [1, 2, 3, 4, 5, 6, 0] },
    steps: [{ type: "ai_post", topics: [], pageIds: [] }],
    needs: "Chọn Page và nhập chủ đề trước khi bật.",
  },
  {
    id: "tim-khach-group",
    platforms: ["facebook"],
    name: "Tìm kiếm khách hàng trong group Facebook",
    desc: "9h và 15h đọc bài mới trong các group bạn chọn, lọc bài có người cần mua, AI chấm điểm đúng nhu cầu rồi báo bạn kèm SĐT và link bài. Chỉ đọc, không bình luận.",
    group: "Bán hàng",
    trigger: { type: "schedule", times: ["09:00", "15:00"], days: [1, 2, 3, 4, 5, 6, 0] },
    steps: [
      { type: "fb_groups", accountId: "", groups: [], keywords: ["cần mua", "cần tìm", "tìm mua", "ai bán", "ở đâu bán", "xin địa chỉ", "báo giá", "xin giá", "cần đặt", "tư vấn giúp"], product: "", minScore: 60, postsPerGroup: 20 },
      { type: "notify", target: { kind: "app" }, text: "{{summary}}" },
    ],
    needs: "Chọn tài khoản Facebook, các group và mô tả sản phẩm trước khi bật.",
  },
  {
    id: "bao-cao-cuoi-ngay",
    platforms: ["zalo", "telegram", "facebook"],
    name: "Báo cáo cuối ngày",
    desc: "17h30 thứ 2–6: AI tóm tắt việc trong ngày từ tin nhắn (đã xong, còn tồn, việc gấp) và liệt kê tin khách còn chờ trả lời.",
    group: "Văn phòng",
    trigger: { type: "schedule", times: ["17:30"], days: [1, 2, 3, 4, 5] },
    steps: [
      { type: "ai_summary", hours: 10, focus: "Viết như báo cáo cuối ngày: việc đã xong, việc còn tồn, việc cần làm sáng mai" },
      { type: "unreplied", hours: 2 },
      { type: "notify", target: { kind: "app" }, text: "Báo cáo cuối ngày ({{time}}):\n{{summary}}" },
    ],
  },
  {
    id: "ngoai-gio",
    platforms: ["zalo", "telegram", "facebook"],
    name: "Trả lời ngoài giờ",
    desc: "Khách nhắn tin riêng ngoài giờ làm việc (trước 8h, sau 17h30, Chủ nhật) thì tự gửi một câu báo đã nhận tin. Mỗi người tối đa 1 tin/ngày. Chỉ tự gửi khi chế độ chung là AI tự làm.",
    group: "Bán hàng",
    trigger: { type: "message", scopes: ["private"], keywords: [], who: "any", hoursMode: "out", work: { from: "08:00", to: "17:30", days: [1, 2, 3, 4, 5, 6] } },
    steps: [
      { type: "auto_send", mode: "text", text: "Chào {{author}}, shop đã nhận được tin nhắn. Hiện đang ngoài giờ làm việc (8h–17h30, thứ 2–7), mình sẽ trả lời bạn sớm nhất trong giờ làm nhé!", perThreadPerDay: 1 },
      { type: "notify", target: { kind: "app" }, text: "Ngoài giờ: {{author}} ({{platformLabel}}) nhắn: {{text}}" },
    ],
  },
  {
    id: "bat-viec",
    platforms: ["zalo", "telegram"],
    name: "Bắt việc từ tin nhắn",
    desc: "8h, 12h, 17h: AI đọc tin 6 giờ qua, rút việc được giao kèm hạn, lưu vào danh sách Việc bắt từ tin nhắn rồi nhắc các việc tới hạn trong 24 giờ.",
    group: "Văn phòng",
    trigger: { type: "schedule", times: ["08:00", "12:00", "17:00"], days: [1, 2, 3, 4, 5, 6] },
    steps: [{ type: "extract_tasks", hours: 6 }, { type: "due_tasks", hours: 24 }, { type: "notify", target: { kind: "app" }, text: "{{summary}}" }],
  },
  {
    id: "doi-thu-bai-moi",
    platforms: ["zalo", "telegram", "facebook"],
    name: "Đối thủ có bài mới → tóm tắt gửi bạn",
    desc: "Mỗi khi app quét đối thủ (mục Đối thủ, bật tự quét mỗi ngày) và thấy bài mới, AI tóm tắt họ đang đẩy gì, bài nào ăn khách, bạn nên làm gì, rồi gửi cho bạn.",
    group: "Marketing",
    trigger: { type: "rival", rivalIds: [], minPosts: 1 },
    steps: [{ type: "rival_digest", rivalIds: [], hours: 24 }, { type: "notify", target: { kind: "app" }, text: "Đối thủ {{rivalName}} có {{added}} bài mới:\n{{summary}}" }],
    needs: "Cần có đối thủ ở mục Đối thủ. Nên chọn Zalo/Telegram của bạn để nhận tin.",
  },
  {
    id: "page-tut-diem",
    platforms: ["facebook"],
    name: "Page tụt điểm → AI đề xuất việc",
    desc: "Mỗi giờ xem điểm sức khoẻ Page (từ số liệu đã lưu). Điểm xuống dưới 50 hoặc tụt từ 10 điểm thì AI viết các việc nên làm tuần này và báo bạn.",
    group: "Marketing",
    trigger: { type: "metric", pageIds: [], below: 50, drop: 10 },
    steps: [{ type: "page_advice", pageIds: [] }, { type: "notify", target: { kind: "app" }, text: "Page {{pageName}}: {{reason}}.\n{{summary}}" }],
    needs: "Chọn Page cần theo dõi trước khi bật.",
  },
];

export function fromTemplate(tid, platform = "") {
  const t = allowed().templates.find((x) => x.id === tid);
  if (!t) throw new Error("không có mẫu này");
  const pf = t.platforms.includes(platform) ? platform : t.platforms[0];
  return { name: t.name, platform: pf, trigger: structuredClone(t.trigger), steps: structuredClone(t.steps), perHour: 20, enabled: false, template: t.id };
}

/* ═══════════════════════════ kích hoạt ═══════════════════════════ */

function vnParts(ms) {
  const f = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23", weekday: "short" });
  const p = Object.fromEntries(f.formatToParts(ms).map((x) => [x.type, x.value]));
  return { ymd: `${p.year}-${p.month}-${p.day}`, hm: `${p.hour}:${p.minute}`, weekday: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(p.weekday) };
}

/** Mốc ms có nằm trong giờ làm việc (giờ VN) không. */
export function inWorkHours(work, ms) {
  const { hm, weekday } = vnParts(ms);
  return work.days.includes(weekday) && hm >= work.from && hm < work.to;
}

const threadKeyOf = (it) => `${it.accountId}|${it.threadId || it.authorId || it.author || it.id}`;

/** Người này đã từng nhắn / được nhắn trước tin này chưa (dựa vào Hộp thư). */
function isKnownContact(it) {
  const key = threadKeyOf(it);
  const at = Date.parse(it.at || it.createdAt) || 0;
  return (db().inbox || []).some((x) => x.id !== it.id && x.platform === it.platform && threadKeyOf(x) === key && (Date.parse(x.at || x.createdAt) || 0) < at);
}

/** Các mốc lịch tới hạn mà chưa chạy, trong khoảng ân hạn. */
export function dueSlots(wf, now = _deps.now()) {
  if (wf.trigger?.type !== "schedule") return [];
  const { ymd, weekday } = vnParts(now);
  if (!wf.trigger.days.includes(weekday)) return [];
  const out = [];
  for (const t of wf.trigger.times) {
    const at = Date.parse(`${ymd}T${t}:00+07:00`);
    const key = `${ymd} ${t}`;
    if (now >= at && now - at <= SCHEDULE_GRACE_MS && !(wf.slots || {})[key]) out.push(key);
  }
  return out;
}

const scopeOf = (it) => (it.kind === "comment" ? "comment" : Number(it.threadType) === 1 ? "group" : "private");

/** Tin này có khớp điều kiện của workflow không. */
export function matchMessage(wf, it) {
  const t = wf.trigger;
  if (t?.type !== "message" || !it || it.fromMe || it.catchup) return false;
  if (!t.platforms.includes(it.platform)) return false;
  if (!t.scopes.includes(scopeOf(it))) return false;
  if (t.keywords.length) {
    const body = fold(it.text);
    if (!t.keywords.some((k) => body.includes(fold(k)))) return false;
  }
  if (t.hoursMode && t.hoursMode !== "any" && t.work) {
    const inside = inWorkHours(t.work, Date.parse(it.at || it.createdAt) || _deps.now());
    if ((t.hoursMode === "in") !== inside) return false;
  }
  if (t.who && t.who !== "any" && (t.who === "known") !== isKnownContact(it)) return false;
  return true;
}

function usedThisHour(wf, now) {
  return db().workflowRuns.filter((r) => r.wfId === wf.id && r.status !== "limited" && now - Date.parse(r.at) < 3_600_000).length;
}

function addRun(wf, trigger) {
  const d = db();
  const run = { id: id("wfr"), wfId: wf.id, wfName: wf.name, at: nowIso(), trigger, status: "queued", steps: [], error: null };
  d.workflowRuns.unshift(run);
  if (d.workflowRuns.length > KEEP_RUNS) d.workflowRuns.length = KEEP_RUNS;
  return run;
}

/** Xếp một lượt chạy vào hàng đợi chung (hoặc ghi "vượt hạn mức"). */
/** Bản sale: workflow dùng nền tảng / kích hoạt / bước không có trong bản này thì không chạy. */
function saleBlock(wf) {
  if (!isSale) return "";
  const A = allowed();
  if (!(wf.platform in A.platforms)) return "bản này chỉ chạy workflow Facebook / Zalo";
  if (!(wf.trigger?.type in A.triggers)) return `bản này không có kích hoạt "${TRIGGERS[wf.trigger?.type] || wf.trigger?.type}"`;
  const off = (wf.steps || []).find((x) => !(x.type in A.steps));
  return off ? `bản này không có bước "${STEPS[off.type] || off.type}"` : "";
}

export function fire(wf, trigger, { manual = false } = {}) {
  const now = _deps.now();
  const run = addRun(wf, trigger);
  const blocked = saleBlock(wf);
  if (blocked) { run.status = "failed"; run.error = blocked; saveDb(); return run; }
  if (!manual && usedThisHour(wf, now) > wf.perHour) {
    run.status = "limited";
    run.error = `vượt hạn mức ${wf.perHour} lượt/giờ, bỏ lượt này`;
    saveDb();
    return run;
  }
  saveDb();
  tasks.enqueue({ kind: "workflow.run", what: `Workflow "${wf.name}"`, createdBy: manual ? "human" : "schedule", priority: manual ? "high" : "normal", payload: { runId: run.id }, refOf: wf.id, maxAttempts: 1 });
  return run;
}

/** Một nhịp kiểm tra: lịch tới hạn + tin mới khớp điều kiện. */
export function scan(now = _deps.now()) {
  const d = db();
  let fired = 0, dirty = false;
  for (const wf of d.workflows) {
    if (!wf.enabled) continue;
    if (wf.trigger.type === "schedule") {
      for (const key of dueSlots(wf, now)) {
        wf.slots = { ...(wf.slots || {}), [key]: nowIso() };
        // Giữ gọn: chỉ nhớ 60 mốc gần nhất.
        const keys = Object.keys(wf.slots).sort();
        for (const k of keys.slice(0, Math.max(0, keys.length - 60))) delete wf.slots[k];
        fire(wf, { type: "schedule", slot: key });
        fired += 1;
      }
    } else if (wf.trigger.type === "message") {
      const since = Date.parse(wf.cursor || wf.createdAt) || 0;
      const fresh = (d.inbox || []).filter((it) => (Date.parse(it.createdAt) || 0) > since).reverse();
      let newest = since;
      for (const it of fresh) {
        newest = Math.max(newest, Date.parse(it.createdAt) || 0);
        if (!matchMessage(wf, it)) continue;
        fire(wf, { type: "message", itemId: it.id, author: it.author || "", text: String(it.text || "").slice(0, 300), platform: it.platform });
        fired += 1;
      }
      if (newest > since) wf.cursor = new Date(newest).toISOString();
    } else if (wf.trigger.type === "rival") {
      // Chỉ các lượt quét đối thủ xảy ra sau lúc bật workflow, mỗi lượt quét xét một lần.
      const since = Date.parse(wf.cursor || wf.createdAt) || 0;
      const seen = ((wf.state ||= {}).rivalSeen ||= {});
      for (const r of d.rivals || []) {
        if (wf.trigger.rivalIds.length && !wf.trigger.rivalIds.includes(r.id)) continue;
        const at = Date.parse(r.lastScanAt) || 0;
        if (at <= since || at <= (Date.parse(seen[r.id]) || 0)) continue;
        seen[r.id] = r.lastScanAt;
        dirty = true;
        if ((Number(r.lastAdded) || 0) < (wf.trigger.minPosts || 1)) continue;
        fire(wf, { type: "rival", rivalId: r.id, rivalName: r.name || "", added: Number(r.lastAdded) || 0, scannedAt: r.lastScanAt });
        fired += 1;
      }
    }
  }
  if (fired || dirty) saveDb();
  return { fired };
}

/** Kiểm điểm sức khoẻ Page cho workflow kích hoạt theo số liệu (tối đa 1 lần/giờ mỗi workflow). */
export async function scanMetrics(now = _deps.now()) {
  let fired = 0, checked = 0;
  for (const wf of db().workflows) {
    if (!wf.enabled || wf.trigger?.type !== "metric") continue;
    const st = (wf.state ||= {});
    if (now - (Date.parse(st.metricAt) || 0) < METRIC_EVERY_MS) continue;
    st.metricAt = new Date(now).toISOString();
    checked += 1;
    const scores = (st.scores ||= {});
    for (const pid of wf.trigger.pageIds) {
      let h;
      try { h = await _deps.pageHealth(pid); } catch (err) { log("error", `Workflow "${wf.name}": không đọc được điểm Page ${pid}: ${err.message}`); continue; }
      if (!h || h.score == null) continue; // chưa có số liệu: Não tự động / Tăng tương tác sẽ lấy
      const prev = scores[pid];
      scores[pid] = h.score;
      const { below, drop } = wf.trigger;
      const why = [];
      // Dưới ngưỡng: chỉ báo lúc vừa rơi xuống, không báo lặp mỗi giờ khi vẫn đang thấp.
      if (below && h.score < below && (prev == null || prev >= below)) why.push(`điểm sức khoẻ ${h.score}/100, dưới ngưỡng ${below}`);
      if (drop && prev != null && prev - h.score >= drop) why.push(`tụt ${prev - h.score} điểm (từ ${prev} xuống ${h.score})`);
      if (!why.length) continue;
      fire(wf, { type: "metric", pageId: String(pid), pageName: h.name || String(pid), score: h.score, prev: prev ?? null, reason: why.join(", ") });
      fired += 1;
    }
  }
  if (checked) saveDb();
  return { fired, checked };
}

/** Bấm "Chạy thử": chạy ngay, bỏ qua lịch. Kích hoạt theo tin thì dùng tin mới nhất khớp điều kiện. */
export function runNow(wid) {
  const wf = getWorkflow(wid);
  if (!wf) throw new Error("không tìm thấy workflow");
  let trigger = { type: "manual" };
  if (wf.trigger.type === "message") {
    const it = (db().inbox || []).find((x) => matchMessage(wf, x));
    if (!it) throw new Error("chưa có tin nào khớp điều kiện để chạy thử");
    trigger = { type: "manual", itemId: it.id, author: it.author || "", text: String(it.text || "").slice(0, 300), platform: it.platform };
  } else if (wf.trigger.type === "rival") {
    const ids = wf.trigger.rivalIds;
    const r = (db().rivals || []).filter((x) => !ids.length || ids.includes(x.id)).sort((a, b) => (Date.parse(b.lastScanAt) || 0) - (Date.parse(a.lastScanAt) || 0))[0];
    if (!r) throw new Error("không còn đối thủ nào để chạy thử");
    trigger = { type: "manual", rivalId: r.id, rivalName: r.name || "", added: Number(r.lastAdded) || 0 };
  } else if (wf.trigger.type === "metric") {
    const pid = wf.trigger.pageIds[0];
    const p = (getDb().fbGraph?.pages || []).find((x) => String(x.id) === pid);
    trigger = { type: "manual", pageId: pid, pageName: p?.name || pid, reason: "chạy thử" };
  }
  return fire(wf, trigger, { manual: true });
}

/* ═══════════════════════════ chạy các bước ═══════════════════════════ */

function recentMessages(platforms, hours, now) {
  const since = now - hours * 3_600_000;
  return (db().inbox || []).filter((it) => platforms.includes(it.platform) && (Date.parse(it.at || it.createdAt) || 0) >= since && String(it.text || "").trim());
}

async function stepSummary(step, ctx, now) {
  const msgs = recentMessages(step.platforms, step.hours, now).slice(0, MAX_SUMMARY_MSGS).reverse();
  if (!msgs.length) return { summary: `Không có tin nhắn nào trong ${step.hours} giờ qua.`, note: "không có tin" };
  const lines = msgs.map((m) => `[${m.platform}${Number(m.threadType) === 1 ? ` · nhóm ${m.chatTitle || m.threadName || m.threadId}` : ""}] ${m.fromMe ? "Tôi" : m.author || "?"}: ${String(m.text).replace(/\s+/g, " ").slice(0, 300)}`);
  const summary = await _deps.aiText(
    "Bạn là trợ lý văn phòng. Đọc tin nhắn Zalo/Telegram/Facebook của chủ tài khoản và viết bản tin ngắn bằng tiếng Việt, gồm các mục: (1) Việc được giao cho tôi hoặc cần tôi làm, kèm hạn nếu có; (2) Ai nhắc tới tôi hoặc hỏi tôi mà chưa được trả lời; (3) Việc gấp; (4) Tóm tắt từng nhóm 1–2 dòng. Bỏ mục nào không có. Không bịa nội dung không có trong tin. Gạch đầu dòng, ngắn gọn." + (step.focus ? `\nChú ý thêm: ${step.focus}` : ""),
    lines.join("\n"),
  );
  return { summary: summary || "AI không trả về nội dung.", note: `${msgs.length} tin` };
}

function stepUnreplied(step, now) {
  const items = db().inbox || [];
  const cutoff = now - step.hours * 3_600_000;
  const byThread = new Map();
  for (const it of items) {
    if (!step.platforms.includes(it.platform) || Number(it.threadType) === 1 || it.kind === "comment") continue;
    const k = `${it.accountId}|${it.threadId || it.id}`;
    const at = Date.parse(it.at || it.createdAt) || 0;
    const cur = byThread.get(k);
    if (!cur || at > cur.at) byThread.set(k, { at, it });
  }
  const waiting = [...byThread.values()].filter(({ at, it }) => !it.fromMe && it.status === "new" && at <= cutoff).sort((a, b) => a.at - b.at);
  if (!waiting.length) return { summary: `Không có tin riêng nào chờ quá ${step.hours} giờ.`, note: "0 tin" };
  const fmt = (ms) => { const h = Math.floor((now - ms) / 3_600_000); return h >= 24 ? `${Math.floor(h / 24)} ngày` : `${h} giờ`; };
  const lines = waiting.slice(0, 30).map(({ at, it }) => `• ${it.author || "?"} (${PLATFORMS[it.platform] || it.platform}, chờ ${fmt(at)}): ${String(it.text || "").replace(/\s+/g, " ").slice(0, 120)}`);
  return { summary: `${waiting.length} tin chưa trả lời:\n${lines.join("\n")}${waiting.length > 30 ? `\n… và ${waiting.length - 30} tin khác` : ""}`, note: `${waiting.length} tin` };
}

async function stepFbGroups(step) {
  const product = step.product || (() => { const b = getDb().brain?.business || {}; return [b.name, b.industry].filter(Boolean).join(" — "); })();
  const found = [];
  const errors = [];
  const busy = await tasks.withAccountLock(step.accountId, "Workflow tìm khách trong group", async () => {
    for (const g of step.groups) {
      try {
        const scan = await _deps.scanGroup({ accountId: step.accountId, groupId: g, keywords: step.keywords, limit: step.postsPerGroup });
        for (const l of getDb().leads || []) if (l.scanId === scan.id) found.push(l);
      } catch (err) {
        errors.push(`${g}: ${err.message}`);
        if (/đăng nhập|checkpoint|login|khoá|bị chặn/i.test(err.message)) break; // phiên Facebook hỏng: dừng, đừng thử tiếp các nhóm khác
      }
    }
  });
  if (!busy.ok) throw new Error(busy.reason);
  if (!found.length && errors.length === step.groups.length) throw new Error(`không đọc được nhóm nào: ${errors.slice(0, 3).join("; ")}`);
  let leads = found;
  if (found.length && product) {
    const list = found.slice(0, 40);
    let rated = [];
    try {
      const raw = await _deps.aiText(
        `Bạn lọc khách tiềm năng cho người bán: "${product}". Với mỗi bài đăng trong group Facebook, chấm 0-100 mức độ người đăng đang thật sự CẦN MUA đúng loại sản phẩm này (người bán hàng, quảng cáo, rao vặt của shop khác = dưới 20). Trả về JSON dạng {"items":[{"i":1,"score":80,"reason":"ngắn gọn"}]} và không gì khác.`,
        list.map((l, i) => `${i + 1}. ${l.author || "?"}: ${String(l.text || "").replace(/\s+/g, " ").slice(0, 400)}`).join("\n"),
      );
      rated = JSON.parse(String(raw).match(/\{[\s\S]*\}/)?.[0] || "{}").items || [];
    } catch (err) {
      errors.push(`AI chấm điểm lỗi, giữ nguyên kết quả lọc từ khoá: ${err.message}`);
    }
    if (rated.length) {
      for (const r of rated) {
        const l = list[Number(r.i) - 1];
        if (!l) continue;
        l.score = Math.max(0, Math.min(100, Math.trunc(Number(r.score) || 0)));
        if (l.phones?.length) l.score = Math.max(l.score, 70);
        l.reason = String(r.reason || "").slice(0, 200);
      }
      saveDb();
      leads = list.filter((l) => Number.isFinite(l.score) && l.score >= step.minScore).sort((a, b) => b.score - a.score);
    }
  }
  const head = `Tìm khách trong ${step.groups.length} group: ${found.length} bài mới khớp từ khoá${leads !== found ? `, ${leads.length} bài đạt từ ${step.minScore} điểm` : ""}.`;
  const lines = leads.slice(0, 20).map((l) => `• ${l.author || "?"}${Number.isFinite(l.score) ? ` (${l.score} điểm)` : ""}${l.phones?.length ? ` · SĐT ${l.phones.join(", ")}` : ""}\n  ${String(l.text || "").replace(/\s+/g, " ").slice(0, 160)}${l.reason ? `\n  Lý do: ${l.reason}` : ""}\n  ${l.postUrl || ""}`);
  const summary = [head, ...lines, leads.length > 20 ? `… và ${leads.length - 20} khách khác, xem ở mục Săn nhóm & bài.` : "", errors.length ? `Lưu ý: ${errors.join("; ")}` : ""].filter(Boolean).join("\n");
  return { summary, note: `${leads.length} khách${errors.length ? ` · ${errors.length} lỗi` : ""}` };
}

/* ─────────── việc bắt từ tin nhắn ─────────── */

function todos() {
  const d = db();
  if (!Array.isArray(d.workflowTodos)) d.workflowTodos = [];
  return d.workflowTodos;
}

export function listTodos({ done = null } = {}) {
  return todos().filter((t) => done === null || Boolean(t.done) === Boolean(done));
}

export function setTodoDone(tid, done = true) {
  const t = todos().find((x) => x.id === tid);
  if (!t) throw new Error("không tìm thấy việc");
  t.done = Boolean(done);
  t.doneAt = t.done ? nowIso() : null;
  saveDb();
  return t;
}

export function deleteTodo(tid) {
  const d = db();
  d.workflowTodos = todos().filter((x) => x.id !== tid);
  saveDb();
  return { ok: true };
}

const fmtVn = (ms) => new Date(ms).toLocaleString("vi-VN", { timeZone: TZ, hour: "2-digit", minute: "2-digit", day: "2-digit", month: "2-digit" });

async function stepExtractTasks(step, wf, now) {
  const msgs = recentMessages(step.platforms, step.hours, now).slice(0, MAX_SUMMARY_MSGS).reverse();
  if (!msgs.length) return { summary: `Không có tin nhắn nào trong ${step.hours} giờ qua để bắt việc.`, note: "không có tin" };
  const { ymd, hm, weekday } = vnParts(now);
  const lines = msgs.map((m, i) => `${i + 1}. [${m.platform}${Number(m.threadType) === 1 ? ` · nhóm ${m.chatTitle || m.threadName || m.threadId}` : ""}] ${m.fromMe ? "Tôi" : m.author || "?"}: ${String(m.text).replace(/\s+/g, " ").slice(0, 300)}`);
  const raw = await _deps.aiText(
    `Bạn là trợ lý văn phòng. Từ tin nhắn dưới đây, rút ra các VIỆC mà chủ tài khoản ("Tôi") được giao, đã hứa sẽ làm, hoặc được nhờ làm. Bỏ chuyện phiếm, chào hỏi, việc người khác tự làm. Bây giờ là ${hm} ngày ${ymd} (${["Chủ nhật", "Thứ 2", "Thứ 3", "Thứ 4", "Thứ 5", "Thứ 6", "Thứ 7"][weekday]}), giờ Việt Nam. Hạn chót: đổi "mai", "thứ 6", "trước 17h", "cuối tuần" thành ngày giờ cụ thể dạng YYYY-MM-DDTHH:MM (không nói giờ thì lấy 17:00); không có hạn thì để "". Trả về đúng một JSON {"tasks":[{"task":"việc cần làm, ngắn gọn","from":"ai giao hoặc nhắc","due":"YYYY-MM-DDTHH:MM hoặc rỗng","msg":số thứ tự tin}]}. Không có việc thì {"tasks":[]}. Không bịa việc không có trong tin.`,
    lines.join("\n"),
  );
  let list;
  try { list = JSON.parse(String(raw).match(/\{[\s\S]*\}/)?.[0] || "").tasks; } catch { throw new Error("AI trả về không đúng dạng danh sách việc"); }
  if (!Array.isArray(list)) throw new Error("AI trả về không đúng dạng danh sách việc");
  const store = todos();
  const open = new Set(store.filter((t) => !t.done).map((t) => t.key));
  const added = [];
  for (const x of list.slice(0, 30)) {
    const task = String(x?.task || "").replace(/\s+/g, " ").trim().slice(0, 300);
    if (!task) continue;
    const key = fold(task).replace(/[^a-z0-9 ]/g, "").replace(/\s+/g, " ").trim().slice(0, 120);
    if (open.has(key)) continue;
    open.add(key);
    const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})$/.exec(String(x.due || "").trim());
    const dueMs = m ? Date.parse(`${m[1]}T${m[2]}:00+07:00`) : NaN;
    const src = msgs[Number(x.msg) - 1];
    const t = { id: id("todo"), key, task, from: String(x.from || src?.author || "").slice(0, 120), due: Number.isFinite(dueMs) ? new Date(dueMs).toISOString() : null,
      platform: src?.platform || step.platforms[0], accountId: src?.accountId || "", threadId: String(src?.threadId || ""), quote: String(src?.text || "").replace(/\s+/g, " ").slice(0, 200),
      wfId: wf.id, createdAt: new Date(now).toISOString(), done: false, doneAt: null };
    store.unshift(t);
    added.push(t);
  }
  // Giữ gọn: bỏ việc đã xong cũ nhất trước.
  while (store.length > MAX_TODOS) { const i = store.map((t) => t.done).lastIndexOf(true); store.splice(i >= 0 ? i : store.length - 1, 1); }
  saveDb();
  if (!added.length) return { summary: `Không có việc mới trong ${msgs.length} tin ${step.hours} giờ qua.`, note: "0 việc mới" };
  const out = added.map((t) => `• ${t.task}${t.due ? ` (hạn ${fmtVn(Date.parse(t.due))})` : ""}${t.from ? ` · ${t.from}` : ""}`);
  return { summary: `Bắt được ${added.length} việc mới:\n${out.join("\n")}`, note: `${added.length} việc mới` };
}

function stepDueTasks(step, now) {
  const open = todos().filter((t) => !t.done);
  const list = open.filter((t) => t.due && Date.parse(t.due) <= now + step.hours * 3_600_000).sort((a, b) => Date.parse(a.due) - Date.parse(b.due));
  const noDue = open.filter((t) => !t.due).length;
  const tail = noDue ? `\n(${noDue} việc chưa có hạn, xem ở mục Việc bắt từ tin nhắn.)` : "";
  if (!list.length) return { summary: `Không có việc nào tới hạn trong ${step.hours} giờ tới.${tail}`, note: "0 việc" };
  const left = (ms) => { const h = Math.round((ms - now) / 3_600_000); return ms < now ? "QUÁ HẠN" : h < 1 ? "dưới 1 giờ nữa" : `còn ${h} giờ`; };
  const out = list.slice(0, 30).map((t) => `• [${left(Date.parse(t.due))}] ${t.task} (hạn ${fmtVn(Date.parse(t.due))}${t.from ? `, ${t.from}` : ""})`);
  return { summary: `${list.length} việc tới hạn trong ${step.hours} giờ tới:\n${out.join("\n")}${tail}`, note: `${list.length} việc` };
}

/* ─────────── đối thủ & Page ─────────── */

async function stepRivalDigest(step, ctx, now) {
  const ids = step.rivalIds.length ? step.rivalIds : ctx.rivalId ? [ctx.rivalId] : [];
  const posts = await _deps.rivalPosts({ rivalIds: ids, since: now - step.hours * 3_600_000, limit: 40 });
  if (!posts?.length) return { summary: `Đối thủ không có bài mới trong ${step.hours} giờ qua.`, note: "0 bài" };
  const lines = posts.map((p, i) => `[${i + 1}] ${p.rivalName || "?"} · ${p.platform} · ${p.score ?? 0} điểm tương tác: ${String(p.text || "").replace(/\s+/g, " ").slice(0, 400)}`);
  const ai = await _deps.aiText(
    "Bạn theo dõi đối thủ cạnh tranh trên mạng xã hội cho chủ doanh nghiệp nhỏ. Đọc các bài MỚI của đối thủ và viết ngắn gọn bằng tiếng Việt, gạch đầu dòng: (1) Họ đang đẩy sản phẩm, khuyến mãi, giá gì; (2) Bài nào tương tác cao và vì sao; (3) 1–3 việc bạn nên làm ngay. Trích bài bằng [n]. Chỉ dựa vào bài, không bịa số liệu, không bình luận đời tư.",
    lines.join("\n\n"),
  );
  const links = posts.slice(0, 10).map((p, i) => `[${i + 1}] ${p.url || ""}`).join("\n");
  return { summary: `${String(ai || "AI không trả về nội dung.").trim()}\n\nLink bài:\n${links}`, note: `${posts.length} bài` };
}

async function stepPageAdvice(step, ctx) {
  const ids = step.pageIds.length ? step.pageIds : ctx.pageId ? [ctx.pageId] : [];
  if (!ids.length) throw new Error("không có Page để đề xuất việc");
  const parts = [];
  for (const pid of ids) {
    const rep = await _deps.growthAdvice(pid);
    const acts = (rep?.actions || []).map((a) => `• ${a.title}${a.why ? ` — ${a.why}` : ""}`).join("\n");
    parts.push(`${rep?.page || pid}: điểm sức khoẻ ${rep?.health?.score ?? "?"}/100.\n${rep?.summary || ""}${acts ? `\n${acts}` : ""}`.trim());
  }
  return { summary: `${parts.join("\n\n")}\nBấm làm ngay từng việc ở Fanpage (API) → Tăng tương tác.`, note: `${ids.length} Page` };
}

/** Các bước đọc/tóm tắt nối kết quả vào {{summary}} để bước sau (thông báo) gửi đủ. */
const addSummary = (ctx, s) => { ctx.summary = ctx.summary ? `${ctx.summary}\n\n${s}` : s; };

/** Số tin workflow này đã tự gửi vào cùng cuộc trò chuyện trong 24 giờ qua. */
function sentToThread(wf, key, now) {
  return db().workflowRuns.filter((r) => r.wfId === wf.id && now - Date.parse(r.at) < 86_400_000 && r.steps.some((s) => s.type === "auto_send" && s.sent && s.thread === key)).length;
}

async function stepAutoSend(step, ctx, wf, now, rec) {
  const it = (db().inbox || []).find((x) => x.id === ctx.itemId);
  if (!it) throw new Error("không còn tin để trả lời");
  if (Number(it.threadType) === 1 && !step.groups) return { note: "tin trong nhóm, bước này chỉ tự trả lời tin riêng và bình luận" };
  if (it.status === "replied") return { note: "tin đã được trả lời rồi, không gửi thêm" };
  const key = `${it.accountId}|${it.threadId || it.id}`;
  rec.thread = key;
  const used = sentToThread(wf, key, now);
  if (used >= step.perThreadPerDay) return { note: `đã tự gửi ${used} tin cho người này trong 24 giờ, đạt giới hạn ${step.perThreadPerDay}, không gửi thêm` };
  let text = step.mode === "text" ? fill(step.text, ctx).trim() : "";
  if (step.mode === "ai") text = String((await _deps.suggestReply(it.id))?.suggestion || "").trim();
  if (!text) throw new Error("không có nội dung để gửi");
  const mode = await _deps.careMode();
  if (mode !== "tu-dong") {
    // Không ở "AI tự làm": để bản nháp vào Chờ duyệt thay vì gửi.
    it.suggestion = text;
    saveDb();
    return { note: `chế độ chung đang là "${mode === "tay" ? "Tự tay" : "AI soạn, tôi duyệt"}", chưa gửi, câu trả lời nằm ở Chờ duyệt. Muốn tự gửi hãy chọn "AI tự làm" ở thanh trên`, draft: text.slice(0, 500) };
  }
  await _deps.sendReply(it.id, text.slice(0, 3500));
  rec.sent = true;
  return { note: `đã tự gửi cho ${it.author || "khách"}`, output: text.slice(0, 4000) };
}

/** Tên gọi của người nhận lấy từ nhãn cuộc trò chuyện ("Zalo · Lan Anh (nick X)" → "Lan Anh"). */
const nameOf = (t) => String(t.label || "").replace(/^[^·]*·\s*/, "").replace(/\s*\(nick [^)]*\)\s*$/, "").replace(/^Nhóm\s+/, "").trim() || "bạn";

async function stepTeam(step, ctx) {
  const write = async (name) => {
    if (step.mode === "text") return fill(step.text, { ...ctx, name }).trim();
    return String(await _deps.aiText(
      "Bạn viết tin nhắn công việc ngắn gọn bằng tiếng Việt, giọng thân thiện, lịch sự, gửi cho thành viên trong team qua Zalo/Telegram. Không bịa số liệu, lịch họp hay việc không có trong yêu cầu. Chỉ trả về nội dung tin.",
      `Yêu cầu: ${fill(step.text, { ...ctx, name })}\nHôm nay: ${ctx.time}${name && !step.sameForAll ? `\nGửi cho: ${name}` : ""}${ctx.summary ? `\nThông tin từ bước trước:\n${ctx.summary}` : ""}`,
    ) || "").trim();
  };
  const shared = step.mode === "ai" && step.sameForAll ? await write("") : null;
  const sent = [], failed = [];
  for (const [i, t] of step.targets.entries()) {
    const name = nameOf(t);
    try {
      const text = step.mode === "text" ? await write(name) : shared ?? await write(name);
      if (!text) throw new Error("nội dung trống");
      if (i > 0) await _deps.sleep(TEAM_GAP_MS[0] + Math.floor(Math.random() * (TEAM_GAP_MS[1] - TEAM_GAP_MS[0])));
      await _deps.sendToItem({ platform: t.platform, accountId: t.accountId, threadId: t.threadId, threadType: t.threadType, author: name, kind: "message", text: "" }, text.slice(0, 3500));
      sent.push({ name, text });
    } catch (err) {
      failed.push(`${name}: ${err.message}`);
    }
  }
  if (!sent.length) throw new Error(`không gửi được cho ai: ${failed.slice(0, 3).join("; ")}`);
  const output = [`Đã gửi ${sent.length}/${step.targets.length} người/nhóm.`, ...sent.slice(0, 10).map((x) => `• ${x.name}: ${x.text.replace(/\s+/g, " ").slice(0, 200)}`), failed.length ? `Lỗi: ${failed.join("; ")}` : ""].filter(Boolean).join("\n");
  return { note: `đã gửi ${sent.length}/${step.targets.length}${failed.length ? `, ${failed.length} lỗi` : ""}`, output };
}

async function runStep(step, ctx, wf, now, rec = {}) {
  if (step.type === "ai_reply") {
    if (!ctx.itemId) throw new Error("không có tin để trả lời");
    const it = await _deps.suggestReply(ctx.itemId);
    return { note: "đã soạn, đang ở Chờ duyệt", draft: String(it?.suggestion || "").slice(0, 500) };
  }
  if (step.type === "auto_send") return stepAutoSend(step, ctx, wf, now, rec);
  if (step.type === "team_message") return stepTeam(step, ctx);
  if (step.type === "ai_post") {
    const n = wf.runs || 0;
    const topic = step.topics[n % step.topics.length];
    const post = await _deps.draftPost({ topic, pageIds: step.pageIds, status: "review" });
    return { note: `bài "${topic}" đang ở Chờ duyệt`, postId: post?.id || null };
  }
  const reader = {
    ai_summary: () => stepSummary(step, ctx, now),
    fb_groups: () => stepFbGroups(step),
    unreplied: () => stepUnreplied(step, now),
    extract_tasks: () => stepExtractTasks(step, wf, now),
    due_tasks: () => stepDueTasks(step, now),
    rival_digest: () => stepRivalDigest(step, ctx, now),
    page_advice: () => stepPageAdvice(step, ctx),
  }[step.type];
  if (reader) {
    const r = await reader();
    addSummary(ctx, r.summary);
    return { note: r.note, output: r.summary.slice(0, 4000) };
  }
  // notify
  const text = fill(step.text, ctx).trim();
  if (!text) return { note: "nội dung trống, bỏ qua" };
  if (step.target.kind !== "chat") return { note: "đã lưu trong app", output: text.slice(0, 4000) };
  const t = step.target;
  await _deps.sendToItem({ platform: t.platform, accountId: t.accountId, threadId: t.threadId, threadType: t.threadType, author: t.label || "bạn", kind: "message", text: "" }, text.slice(0, 3500));
  return { note: `đã gửi tới ${t.label || t.threadId}`, output: text.slice(0, 4000) };
}

/** Handler của hàng đợi: chạy lần lượt các bước của một lượt. */
export async function executeRun(runId) {
  const d = db();
  const run = d.workflowRuns.find((r) => r.id === runId);
  if (!run) return { ok: false, error: "lượt chạy không còn", retryable: false };
  const wf = d.workflows.find((w) => w.id === run.wfId);
  if (!wf) {
    run.status = "failed"; run.error = "workflow đã bị xoá"; saveDb();
    return { ok: false, error: run.error, retryable: false };
  }
  if (!["queued", "waiting"].includes(run.status)) return { ok: false, error: `lượt chạy đang ở trạng thái "${run.status}", không chạy lại`, retryable: false };
  const now = _deps.now();
  const tr = run.trigger || {};
  // Chạy tiếp sau bước Chờ: dùng lại ngữ cảnh đã lưu và bắt đầu từ bước kế tiếp.
  const resumed = run.status === "waiting";
  const ctx = resumed && run.ctx ? run.ctx : {
    author: tr.author || "", text: tr.text || "", platform: tr.platform || "", platformLabel: PLATFORMS[tr.platform] || tr.platform || "", itemId: tr.itemId || "",
    rivalId: tr.rivalId || "", rivalName: tr.rivalName || "", added: tr.added ?? "", pageId: tr.pageId || "", pageName: tr.pageName || "", score: tr.score ?? "", reason: tr.reason || "",
    summary: "", workflow: wf.name,
  };
  ctx.time = new Date(now).toLocaleString("vi-VN", { timeZone: TZ });
  const from = resumed ? Number(run.nextStep) || 0 : 0;
  if (resumed && run.stepCount != null && run.stepCount !== wf.steps.length) {
    run.status = "failed"; run.error = "workflow đã bị sửa trong lúc chờ, dừng lượt này"; run.finishedAt = nowIso(); saveDb();
    return { ok: false, error: run.error, retryable: false };
  }
  run.status = "running";
  run.startedAt ||= nowIso();
  delete run.ctx; delete run.resumeAt;
  saveDb();
  for (let i = from; i < wf.steps.length; i++) {
    const step = wf.steps[i];
    if (step.type === "wait") {
      const resumeAt = new Date(now + step.minutes * 60_000);
      run.steps.push({ type: "wait", label: STEPS.wait, status: "ok", note: `chờ ${step.minutes} phút, chạy tiếp lúc ${fmtVn(resumeAt.getTime())}` });
      Object.assign(run, { status: "waiting", nextStep: i + 1, stepCount: wf.steps.length, ctx, resumeAt: resumeAt.toISOString() });
      saveDb();
      tasks.enqueue({ kind: "workflow.run", what: `Workflow "${wf.name}" (chạy tiếp sau ${step.minutes} phút chờ)`, createdBy: "schedule", payload: { runId }, refOf: wf.id, notBefore: resumeAt.toISOString(), maxAttempts: 1 });
      return { ok: true, result: { runId, waitingUntil: resumeAt.toISOString() } };
    }
    const rec = { type: step.type, label: STEPS[step.type], status: "running" };
    run.steps.push(rec);
    try {
      Object.assign(rec, await runStep(step, ctx, wf, now, rec), { status: "ok" });
    } catch (err) {
      Object.assign(rec, { status: "failed", error: err.message });
      run.status = "failed";
      run.error = `bước "${STEPS[step.type]}" lỗi: ${err.message}`;
      run.finishedAt = nowIso();
      wf.fails = (wf.fails || 0) + 1;
      wf.runs = (wf.runs || 0) + 1;
      saveDb();
      log("error", `Workflow "${wf.name}": ${run.error}`);
      return { ok: false, error: run.error, retryable: false };
    }
    saveDb();
  }
  run.status = "done";
  run.finishedAt = nowIso();
  wf.runs = (wf.runs || 0) + 1;
  saveDb();
  return { ok: true, result: { runId } };
}

/** Cuộc trò chuyện Zalo/Telegram có thể nhận thông báo (lấy từ Hộp thư). */
export function notifyTargets() {
  const d = db();
  const seen = new Map();
  for (const it of d.inbox || []) {
    if (!["zalo", "telegram"].includes(it.platform) || !it.threadId) continue;
    const k = `${it.accountId}|${it.threadId}`;
    if (seen.has(k)) continue;
    const acc = (d.accounts || []).find((a) => a.id === it.accountId);
    const name = Number(it.threadType) === 1 ? `Nhóm ${it.chatTitle || it.threadName || it.threadId}` : it.fromMe ? it.threadName || it.threadId : it.author || it.threadName || it.threadId;
    seen.set(k, { platform: it.platform, accountId: it.accountId, threadId: String(it.threadId), threadType: Number(it.threadType) || 0, label: `${PLATFORMS[it.platform]} · ${name}${acc?.label ? ` (nick ${acc.label})` : ""}` });
  }
  return [...seen.values()].slice(0, 200);
}

/* ═══════════════════════════ AI dựng workflow từ mô tả ═══════════════════════════ */

const SCHEMA_HINT = `Cấu trúc JSON một workflow:
{
  "name": "tên ngắn tiếng Việt",
  "platform": "facebook" | "zalo" | "telegram",
  "trigger": một trong
     {"type":"schedule","times":["HH:MM",...],"days":[0-6]}   (0=CN,1=T2,...,6=T7; giờ Việt Nam)
     {"type":"message","scopes":["private"|"group"|"comment"],"keywords":["từ khoá",...],"who":"any"|"new"|"known","hoursMode":"any"|"in"|"out","work":{"from":"08:00","to":"17:30","days":[1,2,3,4,5,6]}}   (tin mới vào Hộp thư của nền tảng đó; keywords rỗng = mọi tin; who: khách mới lần đầu nhắn / khách quen; hoursMode: chỉ trong hoặc ngoài giờ làm việc "work")
     {"type":"rival","rivalIds":["id đối thủ"],"minPosts":1}   (khi app quét đối thủ và thấy bài mới; rivalIds rỗng = mọi đối thủ)
     {"type":"metric","pageIds":["id Page"],"below":0-100,"drop":0-100}   chỉ platform facebook: điểm sức khoẻ Page xuống dưới "below" hoặc tụt "drop" điểm (kiểm mỗi giờ)
  "steps": mảng 1-8 bước, mỗi bước một trong
     {"type":"ai_reply"}   chỉ khi trigger là message: AI soạn trả lời tin vừa tới, vào Chờ duyệt
     {"type":"auto_send","mode":"ai"|"text","text":"nội dung nếu mode text, chèn được {{author}}","perThreadPerDay":1-10}   chỉ khi trigger là message: tự gửi tin trả lời cho đúng người vừa nhắn (chỉ gửi thật khi chế độ chung là AI tự làm, không thì vào Chờ duyệt)
     {"type":"ai_post","topics":["chủ đề",...],"pageIds":["id Page"]}   chỉ platform facebook: AI viết bài Fanpage vào Chờ duyệt
     {"type":"ai_summary","hours":1-72,"focus":"điều cần chú ý"}   AI tóm tắt tin nhắn N giờ qua
     {"type":"unreplied","hours":1-72}   liệt kê tin riêng của khách chưa trả lời quá N giờ
     {"type":"fb_groups","accountId":"id tài khoản","groups":["id group"],"keywords":["cần mua",...],"product":"sản phẩm","minScore":0-100,"postsPerGroup":5-40}   chỉ platform facebook: tìm khách trong group Facebook, tối đa 10 group
     {"type":"team_message","targets":["mã cuộc trò chuyện",...],"mode":"text"|"ai","text":"nội dung (text, chèn được {{name}}) hoặc yêu cầu để AI viết (ai)","sameForAll":true}   chỉ platform zalo/telegram: gửi tin cho các thành viên/nhóm team mà người dùng chọn
     {"type":"extract_tasks","hours":1-72}   AI rút việc được giao + hạn từ tin nhắn N giờ qua, lưu vào danh sách việc
     {"type":"due_tasks","hours":1-168}   liệt kê việc đã bắt sắp tới hạn trong N giờ tới (kèm việc quá hạn)
     {"type":"rival_digest","rivalIds":["id đối thủ"],"hours":1-168}   AI tóm tắt bài mới của đối thủ (rỗng = đối thủ vừa kích hoạt)
     {"type":"page_advice","pageIds":["id Page"]}   chỉ platform facebook: AI đề xuất việc tuần này cho Page (rỗng = Page vừa kích hoạt metric)
     {"type":"wait","minutes":1-240}   chờ X phút rồi mới làm bước sau (không được là bước cuối)
     {"type":"notify","target":"app" hoặc mã cuộc trò chuyện trong danh sách,"text":"nội dung, chèn được {{summary}} {{author}} {{text}} {{platformLabel}} {{time}} {{rivalName}} {{added}} {{pageName}} {{score}} {{reason}}"}   gửi kết quả cho chủ tài khoản
  "perHour": 1-60
}`;

/** Lấy mảng/đối tượng JSON đầu tiên trong câu trả lời của AI. */
function pickJson(text) {
  const m = String(text || "").match(/\{[\s\S]*\}/);
  if (!m) throw new Error("AI không trả về workflow, hãy mô tả rõ hơn");
  return JSON.parse(m[0]);
}

/**
 * Người dùng mô tả bằng lời → AI dựng bản nháp workflow. KHÔNG lưu, KHÔNG bật:
 * trả về bản nháp + danh sách điều cần xem lại để giao diện mở trình sửa.
 */
export async function aiDraft({ prompt, platform = "" } = {}) {
  const ask = String(prompt || "").trim();
  if (ask.length < 8) throw new Error("mô tả workflow bạn muốn (ít nhất vài chữ)");
  if (ask.length > 2000) throw new Error("mô tả tối đa 2000 ký tự");
  const A = allowed();
  const pf = platform in A.platforms ? platform : "";
  const fb = fbSources();
  const pages = (() => { try { return (getDb().fbGraph?.pages || []).map((p) => ({ id: String(p.id), name: String(p.name || p.id) })); } catch { return []; } })();
  const targets = notifyTargets();
  const context = [
    pf ? `Nền tảng người dùng đang chọn: ${pf} (ưu tiên nếu mô tả không nói rõ).` : "",
    fb.length ? `Tài khoản Facebook và group đã tham gia:\n${fb.map((a) => `- tài khoản ${a.id} "${a.label}": ${a.groups.slice(0, 80).map((g) => `${g.id}="${g.name}"`).join("; ") || "(chưa có danh sách group)"}`).join("\n")}` : "Chưa có tài khoản Facebook.",
    pages.length ? `Fanpage: ${pages.map((p) => `${p.id}="${p.name}"`).join("; ")}` : "Chưa kết nối Fanpage.",
    sources().rivals.length ? `Đối thủ đang theo dõi: ${sources().rivals.map((r) => `${r.id}="${r.name}"`).join("; ")}` : "Chưa có đối thủ nào (không dùng được kích hoạt rival / bước rival_digest).",
    targets.length ? `Cuộc trò chuyện nhận thông báo (dùng mã trong ngoặc vuông): ${targets.slice(0, 60).map((t, i) => `[c${i}] ${t.label}`).join("; ")}` : "Chưa có cuộc trò chuyện nhận thông báo, dùng \"app\".",
    isSale ? `Bản này chỉ có nền tảng facebook và zalo; chỉ dùng kích hoạt ${Object.keys(A.triggers).join(", ")}; chỉ dùng các bước ${Object.keys(A.steps).join(", ")} (KHÔNG có auto_send, ai_post, rival_digest, page_advice: người dùng tự gửi tin cho khách).` : "",
    `Mẫu tham khảo:\n${A.templates.map((t) => `- ${t.name}: ${JSON.stringify({ platform: t.platforms[0], trigger: t.trigger, steps: t.steps })}`).join("\n")}`,
  ].filter(Boolean).join("\n\n");
  const raw = await _deps.aiText(
    `Bạn dựng workflow tự động cho app SocialAI từ mô tả của người dùng. Chỉ dùng đúng các kiểu bước dưới đây, không bịa kiểu mới. Chọn group, Page, cuộc trò chuyện theo đúng id trong danh sách; không có thì để trống. Với fb_groups: chỉ chọn group mà TÊN cho thấy đúng là nơi khách mục tiêu hay hỏi (ví dụ khách cần ERP → group doanh nghiệp, chủ shop, kế toán, quản trị, ERP/phần mềm quản lý); group lệch chủ đề (affiliate, học tập, cộng đồng AI chung…) thì KHÔNG chọn dù là group duy nhất có. Không có group nào hợp thì để "groups":[] và ghi vào missing: tên vài loại group nên tham gia rồi dán link vào bước này. Chỉ dùng auto_send khi người dùng nói rõ muốn tự gửi/tự trả lời; không bao giờ gửi tin cho người chưa nhắn trước (ví dụ khách tìm được trong group). ai_reply và ai_post luôn vào Chờ duyệt. Trả về đúng một JSON: {"workflow": <workflow>, "explain": "1-3 câu tiếng Việt giải thích workflow làm gì", "missing": ["điều người dùng cần bổ sung", ...]}.\n\n${SCHEMA_HINT}`,
    `${context}\n\nMô tả của người dùng: ${ask}`,
  );
  const out = pickJson(raw);
  const w = out.workflow && typeof out.workflow === "object" ? out.workflow : out;
  const draft = {
    name: String(w.name || "").slice(0, 120),
    platform: w.platform in A.platforms ? w.platform : pf || "zalo",
    trigger: w.trigger && typeof w.trigger === "object" ? w.trigger : { type: "schedule", times: ["08:00"], days: [1, 2, 3, 4, 5, 6] },
    steps: (Array.isArray(w.steps) ? w.steps : []).filter((s) => s && s.type in A.steps).slice(0, 8).map((s) => {
      if (s.type !== "notify") return s;
      const m = /^c(\d+)$/.exec(String(s.target || ""));
      const t = m ? targets[Number(m[1])] : null;
      return { type: "notify", text: String(s.text || ""), target: t ? { kind: "chat", ...t } : { kind: "app" } };
    }).map((s) => {
      if (s.type !== "team_message") return s;
      const list = (Array.isArray(s.targets) ? s.targets : []).map((k) => { const m = /^c(\d+)$/.exec(String(k)); return m ? targets[Number(m[1])] : null; }).filter(Boolean);
      return { type: "team_message", targets: list, mode: s.mode === "ai" ? "ai" : "text", text: String(s.text || ""), sameForAll: s.sameForAll !== false };
    }),
    perHour: Number(w.perHour) || 20,
    enabled: false,
  };
  if (!draft.steps.length) draft.steps = [{ type: "notify", target: { kind: "app" }, text: "" }];
  const issues = [...(Array.isArray(out.missing) ? out.missing.map((x) => String(x).slice(0, 200)).slice(0, 6) : [])];
  try { normalize(draft); } catch (err) { issues.unshift(`Cần sửa trước khi lưu: ${err.message}`); }
  return { draft, explain: String(out.explain || "").slice(0, 600), issues };
}

/** Tài khoản Facebook và các nhóm đã biết (đã tham gia) để chọn trong bước tìm khách. */
export function fbSources() {
  return (getDb().accounts || []).filter((a) => a.platform === "facebook").map((a) => ({
    id: a.id, label: a.label || a.id,
    groups: (a.groupsCache?.groups || []).slice(0, 300).map((g) => ({ id: String(g.id), name: String(g.name || g.id) })),
  }));
}

export function meta() {
  return { ...allowed(), scopes: SCOPES, who: WHO, hoursModes: HOURS_MODE, sale: isSale };
}

/** Đối thủ và Page để chọn trong kích hoạt / bước mới. */
export function sources() {
  const d = getDb();
  return {
    rivals: (d.rivals || []).map((r) => ({ id: r.id, name: r.name || r.id, auto: Boolean(r.auto), lastScanAt: r.lastScanAt || null })),
    pages: (d.fbGraph?.pages || []).map((p) => ({ id: String(p.id), name: String(p.name || p.id) })),
  };
}

let started = false;
export function start() {
  if (started) return { ok: true, already: true };
  started = true;
  tasks.registerHandler("workflow.run", (task) => executeRun(task.payload?.runId));
  tasks.registerTicker("workflows", 30_000, () => { scan(); return scanMetrics().catch((e) => log("error", `Workflow số liệu: ${e.message}`)); });
  // Lượt kẹt ở "running" do tắt app giữa chừng: đánh lỗi rõ ràng, không chạy lại (có thể đã gửi một phần).
  const d = db();
  let fixed = 0;
  for (const w of d.workflows) if (!w.platform) { w.platform = guessPlatform(w); fixed += 1; }
  for (const r of d.workflowRuns) if (r.status === "running") { r.status = "failed"; r.error = "app tắt giữa lúc đang chạy"; fixed += 1; }
  if (fixed) saveDb();
  return { ok: true };
}
