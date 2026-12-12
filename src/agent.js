import { getDb, saveDb, log } from "./store.js";
import { id, nowIso } from "./util.js";
import * as tasks from "./tasks.js";
import * as revid from "./revid.js";
import * as models from "./models.js";
import { listDestinations } from "./accounts.js";
import { createPost } from "./posts.js";
import { tick as publishTick, enqueueTask } from "./publisher.js";
import { createCampaign, listCampaigns } from "./campaigns.js";
import { readGroupFeed } from "./browser.js";
import * as inbox from "./inbox.js";
import * as leads from "./leads.js";
import * as outreach from "./outreach.js";
import * as marketing from "./marketing.js";
import * as accountsApi from "./accounts.js";
import { runOp } from "./runner.js";
import * as chamSoc from "./cham-soc.js";

/**
 * Autonomous agent. The RevidAPI chat endpoint has no native tool calling, so
 * the model answers in JSON: {"thought", "tool", "args"} or {"thought", "final"}.
 * Each run is a goal; tasks re-run a goal every N minutes.
 *
 * Hard guardrails live here, not in the prompt: daily caps on credits, posts,
 * comments and videos, a max step count, and a global kill switch.
 */
const MAX_STEPS = 16;
const DEFAULT_LIMITS = { creditsPerDay: 300, postsPerDay: 6, commentsPerDay: 20, videosPerDay: 2, imagesPerDay: 10 };
const stopFlags = new Set();
let timer = null;

function db() {
  const d = getDb();
  d.agentRuns ||= [];
  d.agentTasks ||= [];
  d.agentUsage ||= {};
  d.settings.agent ||= {};
  return d;
}
export function agentSettings() {
  const a = db().settings.agent;
  return {
    enabled: a.enabled !== false,
    model: a.model || "", // rỗng = để models.js chọn model rẻ nhất còn sống
    limits: { ...DEFAULT_LIMITS, ...(a.limits || {}) },
    brief: a.brief || "",
    requireApproval: !!a.requireApproval,
  };
}
export function updateAgentSettings(patch) {
  const a = db().settings.agent;
  if (patch.enabled !== undefined) a.enabled = !!patch.enabled;
  if (patch.requireApproval !== undefined) a.requireApproval = !!patch.requireApproval;
  if (patch.model !== undefined) a.model = String(patch.model || ""); // "" = tự chọn model rẻ nhất còn sống
  if (patch.brief !== undefined) a.brief = String(patch.brief).slice(0, 4000);
  if (patch.limits) {
    a.limits = { ...(a.limits || {}) };
    for (const k of Object.keys(DEFAULT_LIMITS)) if (patch.limits[k] !== undefined) a.limits[k] = Math.max(0, Number(patch.limits[k]) || 0);
  }
  if (patch.openaiApiKey !== undefined) db().settings.openaiApiKey = String(patch.openaiApiKey).trim();
  saveDb();
  if (a.enabled === false) for (const r of db().agentRuns) if (r.status === "running") stopFlags.add(r.id);
  return agentStatus();
}

const today = () => new Date().toLocaleDateString("sv-SE");
function usage() {
  const d = db();
  for (const k of Object.keys(d.agentUsage)) if (k < new Date(Date.now() - 14 * 864e5).toLocaleDateString("sv-SE")) delete d.agentUsage[k];
  return (d.agentUsage[today()] ||= { credits: 0, posts: 0, comments: 0, videos: 0, images: 0 });
}
function guard(kind, n, cost = 0, accountId = null) {
  const u = usage(), L = agentSettings().limits;
  const cap = { posts: L.postsPerDay, comments: L.commentsPerDay, videos: L.videosPerDay, images: L.imagesPerDay }[kind];
  // Có tài khoản → hạn mức tính RIÊNG cho tài khoản đó (nhiều tài khoản = làm được nhiều hơn).
  const used = accountId ? u.byAcc?.[accountId]?.[kind] || 0 : u[kind];
  if (cap !== undefined && used + n > cap) throw new Error(`vượt giới hạn hôm nay${accountId ? " của tài khoản này" : ""}: ${kind} ${used}/${cap}`);
  if (cost && u.credits + cost > L.creditsPerDay) throw new Error(`vượt trần credit hôm nay: đã dùng ${u.credits}/${L.creditsPerDay}, việc này cần ~${cost}`);
}
function spend(run, credits, kind, n = 0) {
  const u = usage();
  u.credits += credits;
  if (kind) u[kind] += n;
  run.credits = (run.credits || 0) + credits;
  saveDb();
}

/** Shared caps for manual actions outside an agent run (e.g. inbox replies). */
export function checkQuota(kind, n = 1, cost = 0, accountId = null) {
  if (!agentSettings().enabled) throw new Error("agent đang tắt (công tắc khẩn) — không gửi được");
  guard(kind, n, cost, accountId);
}
export function useQuota(kind, n = 1, credits = 0, accountId = null) {
  const u = usage();
  u.credits += credits;
  if (kind) u[kind] += n;
  if (kind && accountId) { u.byAcc ||= {}; const b = (u.byAcc[accountId] ||= {}); b[kind] = (b[kind] || 0) + n; }
  saveDb();
}

export async function agentStatus() {
  let bal = null, balErr = "";
  try { bal = await revid.balance(); } catch (e) { balErr = e.message; }
  const c = revid.creds();
  const s = agentSettings();
  // Model thực tế sẽ dùng: nếu để trống thì models.js chọn model rẻ nhất còn sống.
  let effectiveModel = s.model || null;
  try { effectiveModel = await models.resolveChat(s.model || null); } catch { /* giữ nguyên */ }
  // systemPrompt để màn hình Trợ lý AI (và test) thấy đúng bộ tool đang bật.
  let sys = "";
  try { sys = systemPrompt(); } catch { /* prompt dựng sau khi TOOLS khởi tạo */ }
  return { ...s, effectiveModel, usage: usage(), balance: bal, balanceError: balErr, keySource: c.keySource, hasKey: !!c.key, provider: revid.provider(), systemPrompt: sys, toolCount: Object.keys(TOOLS).length };
}

/* ---------------- tools ---------------- */

/**
 * Chạy một tool bằng tên + tham số, không qua LLM. Dùng cho test và cho
 * đường "gọi thẳng" khi người dùng bấm nút trong UI. Không bọc guard/spend —
 * chính từng tool đã tự lo.
 */
export async function __runTool(name, args = {}, run = { id: "manual", credits: 0 }) {
  const t = TOOLS[name];
  if (!t) throw new Error(`không có tool tên "${name}"`);
  return t.run(args || {}, run);
}
export function __toolNames() {
  return Object.keys(TOOLS);
}

/**
 * Giá thật của một lượt tạo, đọc từ bảng giá live (src/models.js).
 * Không đoán, không hard-code — nếu bảng giá không có thì trả null và để
 * nơi gọi dùng số dư trước/sau để tính.
 */
async function costOf(kind, model, opts = {}) {
  try {
    const p = kind === "image" ? await models.priceImage(model, opts) : await models.priceVideo(model, opts);
    return p?.credits ?? null;
  } catch (e) {
    throw new Error(e.message); // sai cỡ/thời lượng → báo rõ, không đoán bừa
  }
}

const TOOLS = {
  list_channels: {
    desc: "Liệt kê tài khoản và nơi đăng được (trang cá nhân, Page, nhóm) kèm id.",
    args: "{}",
    async run() {
      const out = [];
      for (const a of getDb().accounts) {
        const row = { accountId: a.id, platform: a.platform, name: a.profileName || a.label };
        if (a.platform === "facebook") {
          const d = await listDestinations(a.id, { cached: true }).catch(() => null);
          row.profile = d?.profile?.id;
          row.pages = (d?.pages || []).map((p) => ({ id: p.id, name: p.name }));
          row.groups = (d?.groups || []).slice(0, 60).map((g) => ({ id: g.id, name: g.name }));
        }
        out.push(row);
      }
      return out;
    },
  },
  get_balance: { desc: "Số dư credit RevidAPI và mức đã dùng hôm nay so với giới hạn.", args: "{}", async run() { return { balance: await revid.balance(), today: usage(), limits: agentSettings().limits }; } },
  list_models: {
    desc: "Danh sách model RevidAPI theo loại (chat|image|video) kèm giá credit THẬT đọc live từ API, sắp rẻ→đắt.",
    args: '{"kind":"chat|image|video"}',
    async run({ kind = "image", type } = {}) {
      const k = (type || kind || "image").toLowerCase();
      const c = await models.catalog();
      if (k === "image") return c.image.filter((m) => m.available).sort((a, b) => a.credits - b.credits).map((m) => ({ model: m.id, name: m.name, credits: m.credits, credits_max: m.creditsMax, vnd: m.vnd }));
      if (k === "video") return c.video.sort((a, b) => a.minCredits - b.minCredits).map((m) => ({ model: m.id, name: m.name, credits_min: m.minCredits, durations: m.durations, resolutions: m.resolutions, audio: m.hasAudio }));
      return c.chat.filter((m) => m.available).sort((a, b) => a.turnCredits - b.turnCredits).map((m) => ({ model: m.id, name: m.name, free: m.free, credits_turn: m.turnCredits }));
    },
  },
  generate_image: {
    desc: "Tạo ảnh bằng AI (tốn credit). Trả media_id để đính vào bài. Để trống model = tự chọn model ảnh rẻ nhất đang bán; gọi list_models({kind:'image'}) để xem giá từng model.",
    args: '{"prompt":"mô tả chi tiết bằng tiếng Anh","model":"(tuỳ chọn)","aspect_ratio":"1:1|9:16|16:9"}',
    async run(a, run) {
      if (!a.prompt) throw new Error("thiếu prompt");
      const model = await models.matchImage(a.model || null);
      const est = await costOf("image", model);
      guard("images", 1, est);
      const before = await revid.balance().catch(() => NaN);
      const r = await revid.generateImage({ ...a, model }, { shouldStop: () => stopFlags.has(run.id) });
      const after = await revid.balance().catch(() => NaN);
      const used = Number.isFinite(before - after) && before - after >= 0 ? before - after : (est ?? 0);
      spend(run, used, "images", 1);
      return { media_id: r.mediaId, url: r.url, model, credits: used };
    },
  },
  generate_video: {
    desc: "Tạo video AI (tốn nhiều credit, 1–10 phút). Trả media_id. Để trống model = tự chọn model video rẻ nhất đang bán. duration phải là giá trị có thật trong bảng giá (models.priceVideo sẽ báo lựa chọn hợp lệ nếu sai). Có thể truyền img_url là url ảnh vừa tạo để làm video từ ảnh.",
    args: '{"prompt":"mô tả cảnh bằng tiếng Anh","model":"(tuỳ chọn)","duration":5,"aspect_ratio":"9:16","img_url":"(tuỳ chọn)"}',
    async run(a, run) {
      if (!a.prompt) throw new Error("thiếu prompt");
      const model = await models.matchVideo(a.model || null);
      const priceRow = await models.priceVideo(model, { duration: a.duration, audio: !!a.audio });
      const est = priceRow?.credits ?? null;
      guard("videos", 1, est);
      const before = await revid.balance().catch(() => NaN);
      const r = await revid.generateVideo({ ...a, model, img_url: a.img_url && /^https?:/.test(a.img_url) ? a.img_url : undefined }, { shouldStop: () => stopFlags.has(run.id) });
      const after = await revid.balance().catch(() => NaN);
      const used = Number.isFinite(before - after) && before - after >= 0 ? before - after : (est ?? 0);
      spend(run, used, "videos", 1);
      return { media_id: r.mediaId, url: r.url, source_url: r.sourceUrl, model, seconds: r.duration, credits: used };
    },
  },
  create_post: {
    desc: "Đăng bài Facebook ngay hoặc hẹn giờ. targets lấy từ list_channels: type=profile (targetId=profile id), page, group.",
    args: '{"content":"nội dung","media_ids":["..."],"targets":[{"accountId":"acc_..","type":"group","targetId":"123","targetName":"Tên"}],"scheduledAt":"ISO, bỏ trống = đăng ngay"}',
    async run(a, run) {
      const targets = Array.isArray(a.targets) ? a.targets : [];
      guard("posts", targets.length || 1);
      const media = (a.media_ids || []).map(revid.mediaToAttachment);
      const hasVideo = media.some((m) => m.type.startsWith("video"));
      const at = a.scheduledAt && Date.parse(a.scheduledAt) > Date.now() ? a.scheduledAt : new Date().toISOString();
      const p = createPost({ content: a.content || "", media, targets, format: media.length ? (hasVideo ? "video" : "photo") : "status", scheduledAt: at, status: agentSettings().requireApproval ? "review" : "scheduled", source: "agent" });
      p.agentRun = run.id;
      saveDb();
      spend(run, 0, "posts", targets.length);
      setTimeout(publishTick, 500);
      return { postId: p.id, scheduledAt: at, note: "đã đưa vào hàng chờ đăng; dùng check_posts để xem kết quả" };
    },
  },
  check_posts: {
    desc: "Xem trạng thái các bài gần đây (published/failed/partial) và lỗi từng nơi.",
    args: '{"limit":5}',
    async run({ limit = 5 }) {
      return (getDb().posts || []).slice(-limit).reverse().map((p) => ({ id: p.id, status: p.status, at: p.scheduledAt, text: p.content.slice(0, 80), results: Object.values(p.results || {}).map((r) => ({ status: r.status, error: r.error, url: r.url })) }));
    },
  },
  read_group: {
    desc: "Đọc các bài mới nhất trong một nhóm Facebook (để tìm bài cần tương tác). Trả url, tác giả, nội dung.",
    args: '{"accountId":"acc_..","groupId":"123","limit":10}',
    async run({ accountId, groupId, limit = 10 }) {
      const account = getDb().accounts.find((x) => x.id === accountId);
      if (!account) throw new Error("không có tài khoản này");
      const posts = await new Promise((res, rej) => enqueueTask(() => readGroupFeed(account, String(groupId), { limit: Math.min(20, limit), headless: getDb().settings.browserHeadless !== false }).then(res, rej)));
      return posts.map((p) => ({ url: p.url, author: p.author, text: String(p.text || "").slice(0, 300) }));
    },
  },
  create_campaign: {
    desc: "Tạo chiến dịch tự bình luận định kỳ vào bài mới có từ khoá trong các nhóm.",
    args: '{"name":"..","accountId":"acc_..","groups":[{"id":"123","name":".."}],"keywords":[".."],"comments":[".."],"reaction":"like","intervalMin":60,"dailyLimit":5,"active":true}',
    async run(a) { const c = createCampaign({ ...a, dryRun: false, confirmLive: true, active: false }); return { campaignId: c.id, note: "đã tạo, đang tắt — người dùng xem lại rồi bấm Bật" }; },
  },
  list_campaigns: { desc: "Các chiến dịch tự bình luận đang có.", args: "{}", async run() { return listCampaigns().map((c) => ({ id: c.id, name: c.name, active: c.active, groups: c.groups.length, keywords: c.keywords })); } },

  /* ─────────── Hộp thư đa kênh: Facebook + Zalo ─────────── */
  list_inbox: {
    desc: "Đọc hộp thư khách hàng trên MỌI kênh (facebook: bình luận; zalo: tin nhắn). Lọc theo kênh/trạng thái. Trả id, kênh, người gửi, nội dung, trạng thái.",
    args: '{"platform":"facebook|zalo|(trống = tất cả)","status":"new|read|replied|ignored|(trống)","limit":20}',
    async run({ platform, status, limit = 20 } = {}) {
      const r = inbox.listInbox({ platform: platform || undefined, status: status || undefined });
      return {
        unread: r.unread,
        accounts: r.accounts.map((a) => ({ accountId: a.id, platform: a.platform, name: a.label, live: a.live, error: a.error || undefined })),
        items: r.items.slice(0, Math.min(50, limit)).map((m) => ({ id: m.id, platform: m.platform, kind: m.kind, author: m.author, text: String(m.text || "").slice(0, 400), status: m.status, accountId: m.accountId, at: m.at, suggestion: m.suggestion || undefined })),
      };
    },
  },
  draft_reply: {
    desc: "Để AI soạn câu trả lời cho một tin trong hộp thư (chưa gửi). Tốn ít credit chat. Sau đó dùng reply_message để gửi.",
    args: '{"itemId":"ib_.."}',
    async run({ itemId } = {}, run = {}) {
      if (!itemId) throw new Error("thiếu itemId — gọi list_inbox trước");
      guard("comments", 0, 1);
      const before = await revid.balance().catch(() => NaN);
      const it = await inbox.suggestReply(itemId);
      const after = await revid.balance().catch(() => NaN);
      if (Number.isFinite(before - after) && before - after > 0) spend(run, before - after, "credits", 0);
      return { itemId: it.id, suggestion: it.suggestion, author: it.author };
    },
  },
  reply_message: {
    desc: "Gửi câu trả lời vào một tin trong hộp thư (Facebook bình luận hoặc Zalo). Đây là hành động thật, gửi cho khách.",
    args: '{"itemId":"ib_..","text":"nội dung"}',
    async run({ itemId, text } = {}, run = {}) {
      if (!itemId || !text) throw new Error("cần itemId và text");
      const acc = getDb().accounts.find((a) => a.id === (getDb().inbox.find((x) => x.id === itemId) || {}).accountId);
      if (acc) guard("comments", 1);
      const it = await inbox.sendReply(itemId, text);
      if (acc) spend(run, 0, "comments", 1);
      return { itemId: it.id, status: it.status, platform: it.platform };
    },
  },

  /* ─────────── Săn khách + chăm khách (mọi kênh) ─────────── */
  list_leads: {
    desc: "Danh sách khách tiềm năng đã săn được (từ quét nhóm, radar bình luận, extension). Có sẵn số điện thoại, nhóm, nội dung bài.",
    args: '{"status":"new|contacted|won|lost|(trống)","q":"từ khoá","limit":30}',
    async run({ status, q, limit = 30 } = {}) {
      const rows = leads.listLeads({ status: status || undefined, q: q || undefined });
      return rows.slice(0, Math.min(100, limit)).map((l) => ({ id: l.id, author: l.author, phones: l.phones || [], text: String(l.text || "").slice(0, 250), group: l.group || l.groupName || "", postUrl: l.postUrl, status: l.status, at: l.at }));
    },
  },
  search_groups: {
    desc: "Tìm nhóm Facebook theo từ khoá (mở trình duyệt thật). Kết quả vào mục Săn nhóm & bài — dùng list_group_scans để đọc.",
    args: '{"accountId":"acc_..","q":"từ khoá tìm nhóm"}',
    async run({ accountId, q } = {}, run = {}) {
      if (!accountId || !q) throw new Error("cần accountId và q");
      guard("posts", 1);
      const r = marketing.startGroupSearch(accountId, q);
      spend(run, 0, "posts", 1);
      return { jobId: r?.id || r?.jobId || null, note: "đang tìm trong trình duyệt, xem list_group_scans sau 1–2 phút" };
    },
  },
  join_groups: {
    desc: "Xin vào các nhóm Facebook (lấy id từ list_group_scans). Bấm nút Tham gia trong trình duyệt thật, cách nhau 40–90 giây, tối đa 10 nhóm/ngày/tài khoản. Nhóm có câu hỏi thành viên sẽ dừng ở trạng thái chờ người trả lời.",
    args: '{"accountId":"acc_..","groups":[{"id":"123","name":".."}]}',
    async run({ accountId, groups } = {}) {
      if (!accountId) throw new Error("cần accountId");
      const r = await marketing.joinGroups(accountId, groups);
      return { ...r, note: "đang xin vào nhóm ngầm, xem trạng thái ở list_group_scans" };
    },
  },
  scan_group_keywords: {
    desc: "Quét bài trong các nhóm đã chọn để tìm bài có từ khoá ý định mua. Chạy trình duyệt thật, mất vài phút.",
    args: '{"accountId":"acc_..","groups":[{"id":"123","name":".."}],"keywords":["cần mua","báo giá"]}',
    async run({ accountId, groups, keywords } = {}, run = {}) {
      if (!accountId) throw new Error("cần accountId");
      guard("posts", 1);
      const r = marketing.startKeywordScan(accountId, groups, keywords);
      spend(run, 0, "posts", 1);
      return { jobId: r?.id || r?.jobId || null, note: "đang quét, xem list_group_scans để đọc kết quả" };
    },
  },
  list_group_scans: {
    desc: "Kết quả tìm nhóm / quét bài theo từ khoá: mỗi việc có danh sách bài hoặc nhóm tìm được kèm điểm liên quan.",
    args: '{}',
    async run() {
      return marketing.listGroupScans().slice(0, 20).map((g) => ({ id: g.id, kind: g.kind, q: g.q || "", keywords: g.keywords || [], status: g.status, at: g.at, items: (g.items || []).slice(0, 20).map((x) => ({ name: x.name || x.title || "", url: x.url || "", score: x.score ?? null, group: x.group || "" })) }));
    },
  },
  draft_outreach: {
    desc: "Soạn tin nhắn chăm khách cho các lead đã có (dùng mẫu spintax hoặc AI). Mặc định KHÔNG gửi — chỉ tạo bản nháp để người duyệt.",
    args: '{"leadIds":[".."],"limit":10,"useAi":false}',
    async run({ leadIds, limit = 10, useAi } = {}) {
      const r = await outreach.draftBatch({ leadIds, limit: Math.min(50, limit), useAi });
      return { created: r.created, skipped: r.skipped, items: (r.items || []).map((i) => ({ id: i.id, leadId: i.leadId, text: String(i.text || "").slice(0, 300), status: i.status })) };
    },
  },
  outreach_stats: {
    desc: "Tình hình chăm khách: bao nhiêu nháp/chờ duyệt/đã gửi/thất bại, còn gửi được bao nhiêu hôm nay.",
    args: '{}',
    async run() { return outreach.stats(); },
  },
  send_outreach: {
    desc: "Duyệt và đưa tin chăm khách vào hàng đợi gửi thật (Messenger). Chỉ gửi được tin đã có bản nháp và bật cờ an toàn.",
    args: '{"ids":["dm_.."]}',
    async run({ ids } = {}, run = {}) {
      if (!Array.isArray(ids) || !ids.length) throw new Error("cần danh sách ids");
      outreach.approve(ids);
      const out = [];
      for (const idm of ids.slice(0, 20)) {
        guard("comments", 1);
        try {
          const r = await outreach.queueSend(idm, {});
          spend(run, 0, "comments", 1);
          out.push({ id: idm, queued: true, taskId: r.task?.id || null, status: r.item?.status || null });
        } catch (err) {
          // Một tin lỗi không được làm hỏng cả lượt — ghi lại rồi đi tiếp.
          out.push({ id: idm, queued: false, error: err.message });
        }
      }
      return out;
    },
  },

  /* ─────────── Công cụ marketing group + sức khoẻ tài khoản ─────────── */
  list_rotations: { desc: "Các chiến dịch đăng nhóm xoay vòng (mỗi nhóm một biến thể khác nhau để tránh trùng nội dung).", args: "{}", async run() { return marketing.listRotations().map((r) => ({ id: r.id, name: r.name, accountId: r.accountId, groups: (r.groups || []).length, status: r.status, done: (r.results ? Object.keys(r.results).length : 0) })); } },
  control_rotation: {
    desc: "Bật/tạm dừng/chạy lại một chiến dịch đăng nhóm xoay vòng.",
    args: '{"id":"rot_..","action":"start|pause|reset|retry"}',
    async run({ id: rid, action } = {}) {
      if (!rid || !action) throw new Error("cần id và action");
      return marketing.controlRotation(rid, action);
    },
  },
  list_radars: { desc: "Các radar theo dõi bình luận trong nhóm (AI lọc người thật sự muốn mua).", args: "{}", async run() { return marketing.listRadars().map((r) => ({ id: r.id, name: r.name, postUrl: r.postUrl, accountId: r.accountId, minScore: r.minScore, active: r.active })); } },
  run_radar: { desc: "Chạy ngay một radar: đọc bình luận mới, chấm điểm bằng AI, thêm khách tiềm năng và soạn câu trả lời.", args: '{"id":"rdr_.."}', async run({ id: rid } = {}) { if (!rid) throw new Error("cần id"); return marketing.runRadarNow(rid); } },
  account_health: {
    desc: "Sức khoẻ mọi tài khoản trên mọi kênh: còn sống không, bị chặn đến bao giờ, đã làm bao nhiêu thao tác trong 24h so với hạn mức, còn thiếu cookie gì.",
    args: '{}',
    async run() {
      const d = getDb();
      const g = await import("./guard.js");
      const caps = g.caps();
      return d.accounts.map((a) => {
        const last24 = (d.actionLog || []).filter((x) => x.accountId === a.id && Date.now() - Date.parse(x.at) < 86400000).length;
        const need = a.platform === "zalo" ? ["zpw_sek"] : a.platform === "facebook" ? ["c_user", "xs"] : [];
        return {
          accountId: a.id,
          platform: a.platform,
          name: a.label,
          blockedUntil: a.blockedUntil || null,
          last24h: last24,
          dailyCap: caps.daily,
          hourlyCap: caps.hourly,
          missingCookies: need.filter((c) => !a.cookies?.[c]),
          profile: a.pagesCache?.profile?.name || null,
        };
      });
    },
  },
};

function systemPrompt() {
  const s = agentSettings();
  const toolDoc = Object.entries(TOOLS).map(([n, t]) => `- ${n}: ${t.desc}\n  args: ${t.args}`).join("\n");
  return `Bạn là trợ lý marketing tự động cho DANGKHOAGMS, điều khiển các tài khoản mạng xã hội và công cụ tạo ảnh/video AI. Bạn tự quyết định và tự làm, không hỏi lại người dùng.
Bây giờ là ${new Date().toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" })} (giờ Việt Nam).
${s.brief ? `\nThông tin thương hiệu/sản phẩm do chủ tài khoản cung cấp:\n${s.brief}\n` : ""}
Công cụ:
${toolDoc}

Quy tắc:
- Mỗi lượt CHỈ trả về MỘT object JSON, không có chữ nào khác:
  {"thought":"lý do ngắn","tool":"tên_công_cụ","args":{...}}
  hoặc khi xong: {"thought":"...","final":"báo cáo ngắn cho chủ tài khoản: đã làm gì, link/id nếu có"}
- Luôn gọi list_channels trước khi đăng để lấy đúng accountId/targetId; không bịa id.
- Tiết kiệm credit: dùng model rẻ, mặc định video 5 giây; không tạo lại nếu đã có kết quả.
- Viết bài tiếng Việt tự nhiên, không spam, không hứa hẹn sai sự thật.
- Nếu công cụ báo lỗi giới hạn hoặc hết credit, dừng và báo cáo.`;
}

function parseAction(text) {
  const t = String(text).replace(/^```(?:json)?\s*|\s*```$/g, "").trim();
  try { return JSON.parse(t); } catch {}
  const m = t.match(/\{[\s\S]*\}/);
  if (m) { try { return JSON.parse(m[0]); } catch {} }
  return null;
}

const short = (v) => { const s = JSON.stringify(v); return s.length > 4000 ? s.slice(0, 4000) + "…(cắt bớt)" : s; };

async function runLoop(run) {
  const s = agentSettings();
  const messages = [{ role: "system", content: systemPrompt() }, { role: "user", content: run.goal }];
  const step = (x) => { run.steps.push({ at: nowIso(), ...x }); saveDb(); };
  for (let i = 0; i < MAX_STEPS; i++) {
    if (stopFlags.has(run.id) || !agentSettings().enabled) throw new Error("đã dừng");
    guard(null, 0, 1);
    const r = await revid.chat(messages, await models.resolveChat(s.model));
    spend(run, r.credits, null);
    const act = parseAction(r.text);
    messages.push({ role: "assistant", content: r.text });
    if (!act) { step({ type: "error", error: "AI trả về không đúng JSON", raw: r.text.slice(0, 500) }); messages.push({ role: "user", content: "Sai định dạng. Chỉ trả một object JSON theo quy tắc." }); continue; }
    if (act.final) { step({ type: "final", thought: act.thought, text: act.final }); return act.final; }
    const tool = TOOLS[act.tool];
    if (!tool) { step({ type: "error", thought: act.thought, error: `không có công cụ ${act.tool}` }); messages.push({ role: "user", content: `Lỗi: không có công cụ "${act.tool}".` }); continue; }
    const st = { type: "tool", thought: act.thought, tool: act.tool, args: act.args || {}, status: "running" };
    run.steps.push({ at: nowIso(), ...st }); saveDb();
    const cur = run.steps[run.steps.length - 1];
    try {
      // Chế độ chăm sóc: chỉ "AI tự chăm sóc" mới được gửi thật; còn lại vào hàng chờ duyệt.
      const out = chamSoc.isSendAction(act.tool, act.args || {}) && chamSoc.getCareMode() !== "tu-dong"
        ? chamSoc.enqueueAgentAction(act.tool, act.args || {}, run)
        : await tool.run(act.args || {}, run);
      Object.assign(cur, { status: out?.queued ? "queued" : "ok", result: out });
      messages.push({ role: "user", content: `Kết quả ${act.tool}: ${short(out)}` });
    } catch (err) {
      Object.assign(cur, { status: "failed", error: err.message });
      messages.push({ role: "user", content: `Lỗi ${act.tool}: ${err.message}` });
      if (err.fatal) throw err;
    }
    saveDb();
  }
  throw new Error(`quá ${MAX_STEPS} bước chưa xong`);
}

export function startRun(goal, { taskId = null } = {}) {
  goal = String(goal || "").trim();
  if (!goal) throw new Error("hãy nhập việc cần làm");
  if (!agentSettings().enabled) throw new Error("trợ lý đang tắt (công tắc dừng khẩn cấp)");
  if (revid.needsKey()) throw new Error("chưa có OpenAI API key");
  const run = { id: id("run"), goal, taskId, status: "running", createdAt: nowIso(), credits: 0, steps: [] };
  const d = db();
  d.agentRuns.unshift(run);
  d.agentRuns = d.agentRuns.slice(0, 60);
  saveDb();
  runLoop(run)
    .then((final) => { run.status = "done"; run.final = final; })
    .catch((err) => { run.status = stopFlags.has(run.id) || err.message === "đã dừng" ? "stopped" : "failed"; run.error = err.message; log("error", `Trợ lý: ${err.message}`); })
    .finally(() => { run.endedAt = nowIso(); stopFlags.delete(run.id); saveDb(); });
  return run;
}

export const listRuns = () => db().agentRuns.slice(0, 30);
export function stopRun(rid) { stopFlags.add(rid); return { ok: true }; }
export function deleteRun(rid) { const d = db(); d.agentRuns = d.agentRuns.filter((r) => r.id !== rid || r.status === "running"); saveDb(); return { ok: true }; }

/* ---------------- recurring tasks ---------------- */
export const listTasks = () => db().agentTasks;
export function saveTask(input) {
  const d = db();
  let t = input.id && d.agentTasks.find((x) => x.id === input.id);
  const goal = String(input.goal ?? t?.goal ?? "").trim();
  if (!goal) throw new Error("hãy nhập việc cần làm");
  const everyMin = Math.max(30, Number(input.everyMin ?? t?.everyMin ?? 1440) || 1440);
  if (!t) { t = { id: id("task"), createdAt: nowIso(), lastRunAt: null }; d.agentTasks.push(t); }
  Object.assign(t, { goal, everyMin, active: input.active ?? t.active ?? true });
  saveDb();
  return t;
}
export function deleteTask(tid) { const d = db(); d.agentTasks = d.agentTasks.filter((t) => t.id !== tid); saveDb(); return { ok: true }; }

function tick() {
  if (!agentSettings().enabled) return;
  const now = Date.now();
  for (const t of db().agentTasks) {
    if (!t.active) continue;
    if (db().agentRuns.some((r) => r.taskId === t.id && r.status === "running")) continue;
    if (!t.lastRunAt || now - Date.parse(t.lastRunAt) >= t.everyMin * 60_000) {
      t.lastRunAt = nowIso();
      saveDb();
      try { startRun(t.goal, { taskId: t.id }); } catch (e) { log("error", `Việc định kỳ: ${e.message}`); }
    }
  }
}
export function startAgent() {
  for (const r of db().agentRuns) if (r.status === "running") { r.status = "stopped"; r.error = "máy chủ khởi động lại"; }
  saveDb();
  // Nhịp do src/tasks.js giữ (một vòng lặp duy nhất cho cả app).
  tasks.registerTicker("agent", 60_000, tick);
}
