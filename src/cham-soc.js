/**
 * Chế độ chăm sóc — MỘT công tắc cho cả app, thay cho 4 cờ rời rạc
 * (agent.requireApproval, chatbot.autoSuggest, outreach.autoSend, và việc
 * trợ lý AI tự gửi bình luận/tin nhắn).
 *
 *  - "tay"     Người chăm sóc: AI không soạn sẵn, không gửi gì. Mọi hành động
 *              gửi đi mà trợ lý AI muốn làm đều vào hàng chờ duyệt.
 *  - "duyet"   AI soạn, người duyệt (mặc định): AI soạn câu trả lời, bài, tin
 *              chăm khách; không gì ra ngoài khi chưa bấm Duyệt.
 *  - "tu-dong" AI chăm sóc: AI tự gửi trong giới hạn an toàn (guard theo ngày).
 *
 * Hàng chờ duyệt thống nhất gom 4 nguồn: hành động của trợ lý AI, bài chờ
 * duyệt, tin chăm khách đang là nháp, câu trả lời AI đã soạn trong hộp thư.
 */
import { getDb, saveDb, log } from "./store.js";
import { aiAllowed as inboxAiAllowed, threadAiMode } from "./inbox.js";
import { addActivity, asActor, currentActor } from "./activity.js";
import { id, nowIso } from "./util.js";
import { isSale } from "./edition.js";
import { pendingItems as fbgraphPending, isOffItem as fbgraphOff } from "./fbgraph.js";

export const MODES = ["tay", "duyet", "tu-dong"];
export const MODE_LABEL = { tay: "Người chăm sóc", duyet: "AI soạn, tôi duyệt", "tu-dong": "AI tự chăm sóc" };

/** Các tool của trợ lý AI có gửi thứ gì đó ra ngoài cho người thật. */
export function isSendAction(tool, args = {}) {
  if (["engage", "reply_message", "send_outreach", "join_groups"].includes(tool)) return true;
  if (tool === "control_rotation") return ["start", "retry", "reset"].includes(String(args.action || ""));
  return false;
}

function db() {
  const d = getDb();
  d.settings ||= {};
  d.approvals ||= [];
  return d;
}

export function getCareMode() {
  if (isSale) return "tay"; // bản sale: không có chế độ, luôn tự tay
  const m = db().settings.careMode;
  return MODES.includes(m) ? m : "duyet";
}

export function setCareMode(mode) {
  if (isSale) mode = "tay"; // bản sale: luôn tự tay
  if (!MODES.includes(mode)) throw new Error(`chế độ không hợp lệ: ${mode} (chọn tay | duyet | tu-dong)`);
  const d = db();
  d.settings.careMode = mode;
  d.settings.agent ||= {};
  d.settings.agent.requireApproval = mode !== "tu-dong";
  d.brain ||= {};
  d.brain.chatbot ||= { autoSuggest: false, persona: "" };
  d.brain.chatbot.autoSuggest = mode !== "tay";
  if (d.outreach?.settings) d.outreach.settings.autoSend = mode === "tu-dong";
  saveDb();
  log("info", `Chế độ chăm sóc: ${MODE_LABEL[mode]}`);
  return careState();
}

export function careState() {
  const mode = getCareMode();
  return { mode, label: MODE_LABEL[mode], fixed: isSale, modes: (isSale ? ["tay"] : MODES).map((m) => ({ id: m, label: MODE_LABEL[m] })), pending: listPending().length };
}

/* ------------------------------ hàng chờ duyệt ----------------------------- */

const TOOL_LABEL = {
  engage: "Thả cảm xúc / bình luận",
  reply_message: "Trả lời khách",
  send_outreach: "Gửi tin chăm khách",
  control_rotation: "Chạy đăng nhóm xoay vòng",
  join_groups: "Xin vào nhóm",
  campaign_comment: "Bình luận chiến dịch",
};

function summarize(tool, a = {}) {
  if (tool === "engage") return `${(a.urls || []).length} bài × ${(a.accountIds || []).length} tài khoản${a.comments?.length ? ` — "${String(a.comments[0]).slice(0, 80)}"` : ""}`;
  if (tool === "reply_message") return String(a.text || "").slice(0, 160);
  if (tool === "send_outreach") return `${(a.ids || []).length} tin`;
  if (tool === "control_rotation") return `${a.action} ${a.id}`;
  if (tool === "campaign_comment") return String(a.text || "").slice(0, 240);
  if (tool === "join_groups") return (a.groups || []).map((g) => g.name || g.id).slice(0, 5).join(", ");
  return "";
}

/** Trợ lý AI muốn gửi nhưng chế độ chưa cho tự gửi → ghi vào hàng chờ. */
export function enqueueAgentAction(tool, args = {}, run = {}) {
  const d = db();
  const item = { id: id("dy"), tool, args, runId: run.id || null, goal: String(run.goal || "").slice(0, 200), at: nowIso(), status: "pending" };
  d.approvals.unshift(item);
  d.approvals = d.approvals.slice(0, 500);
  saveDb();
  return { queued: true, approvalId: item.id, note: `chế độ "${MODE_LABEL[getCareMode()]}": đã đưa vào hàng chờ duyệt, chưa gửi gì` };
}

// Tài khoản của một nháp: thanh "Tài khoản đang xem" lọc hàng chờ theo id này.
// accountIds khi nháp chạm nhiều tài khoản (bài đăng nhiều nơi, thả cảm xúc nhiều nick).
function ownerOf(ids, d) {
  const list = [...new Set((ids || []).filter(Boolean).map(String))];
  const plats = new Set(list.map((x) => (x.startsWith("fbp_") ? "facebook" : (d.accounts || []).find((a) => a.id === x)?.platform)).filter(Boolean));
  return {
    platform: plats.size === 1 ? [...plats][0] : "facebook",
    accountId: list.length === 1 ? list[0] : null,
    ...(list.length > 1 ? { accountIds: list } : {}),
  };
}

/** Gom mọi thứ đang chờ người duyệt, mới nhất trước. */
export function listPending() {
  const d = db();
  const out = [];
  for (const a of d.approvals) {
    if (a.status !== "pending") continue;
    const ag = a.args || {};
    out.push({ ...ownerOf([ag.accountId, ...(Array.isArray(ag.accountIds) ? ag.accountIds : [])], d), id: `ag:${a.id}`, kind: "agent", title: TOOL_LABEL[a.tool] || a.tool, text: summarize(a.tool, a.args), note: a.tool === "campaign_comment" ? `${a.goal || "Chiến dịch"} · ${ag.group || ""} · bài: ${String(ag.snippet || "").slice(0, 100)}` : a.goal ? `Trợ lý AI · ${a.goal}` : "Trợ lý AI", url: ag.url || "", at: a.at });
  }
  for (const p of d.posts || []) {
    if (p.status !== "review") continue;
    out.push({ ...ownerOf((p.targets || []).map((t) => t.accountId), d), id: `po:${p.id}`, kind: "post", title: "Bài chờ duyệt", text: String(p.content || "").slice(0, 240), note: p.scheduledAt ? `Hẹn đăng ${p.scheduledAt}` : "Đăng ngay khi duyệt", at: p.updatedAt || p.createdAt });
  }
  for (const it of d.outreach?.items || []) {
    if (it.status !== "draft") continue;
    out.push({ ...ownerOf([it.accountId], d), id: `ck:${it.id}`, kind: "outreach", title: `Tin chăm khách · ${it.author || "khách"}`, text: String(it.text || "").slice(0, 240), note: it.groupName || "", at: it.draftedAt });
  }
  for (const it of d.inbox || []) {
    if (it.fromMe || it.status !== "new" || !it.suggestion) continue;
    if (fbgraphOff(it)) continue; // Fanpage đã tắt
    if (it.threadId && threadAiMode(it) === "auto") continue; // AI tự trả lời cuộc trò chuyện này
    if (!inboxAiAllowed(it, "draft")) continue; // nhóm Zalo đang "chỉ đọc"
    out.push({ id: `ib:${it.id}`, platform: it.platform, accountId: it.accountId || null, group: Number(it.threadType) === 1, kind: "inbox", title: `${it.kind === "comment" ? "Trả lời bình luận" : "Trả lời tin nhắn"} · ${it.author || "khách"}`, text: it.suggestion, note: `Khách: ${String(it.text || "").slice(0, 120)}`, at: it.createdAt });
  }
  for (const q of d.joinQa || []) {
    if (q.status !== "draft") continue;
    const acc = (d.accounts || []).find((a) => a.id === q.accountId);
    out.push({ platform: acc?.platform || "facebook", accountId: q.accountId || null, id: `jq:${q.id}`, kind: "join", title: q.groupName, text: `${q.form.length} câu hỏi thành viên`, note: acc?.label ? `Tài khoản ${acc.label}` : "", url: q.url, at: q.at,
      form: q.form, answers: q.answers, error: q.error || "" });
  }
  try { out.push(...fbgraphPending()); } catch {}
  return out.sort((x, y) => String(y.at || "").localeCompare(String(x.at || "")));
}

/** Sửa bản nháp bình luận chiến dịch đang chờ duyệt; tuyệt đối không gửi. */
export function editPendingCampaignComment(key, text) {
  const [kind, rid] = split(key);
  if (kind !== "ag") throw new Error("chỉ sửa được bình luận chiến dịch");
  const value = String(text || "").trim();
  if (!value || value.length > 3000) throw new Error("nội dung phải từ 1 đến 3000 ký tự");
  if (/revid\s*api/i.test(value)) throw new Error("bản nháp không được chứa nội dung quảng bá RevidAPI");
  const a = db().approvals.find((x) => x.id === rid && x.status === "pending");
  if (!a || a.tool !== "campaign_comment") throw new Error("không tìm thấy bình luận chiến dịch đang chờ duyệt");
  a.args.text = value;
  saveDb();
  return { id: key, status: a.status, text: a.args.text };
}

function split(key) {
  const m = /^(ag|po|ck|ib|jq|fg):(.+)$/.exec(String(key || ""));
  if (!m) throw new Error("mã duyệt không hợp lệ");
  return [m[1], m[2]];
}

/** Duyệt = làm thật. `text` cho phép sửa nội dung trước khi gửi. */
export async function approvePending(key, opts = {}) {
  // Trong vòng "AI tự làm" giữ nhãn ai; còn lại là bạn bấm duyệt.
  return asActor(currentActor() === "ai" ? "ai" : "duyet", () => approveInner(key, opts));
}
async function approveInner(key, { text, answers } = {}) {
  const [k, rid] = split(key);
  const d = db();
  if (k === "jq") return { ok: true, ...(await import("./marketing.js")).answerJoin(rid, answers) };
  if (k === "fg") return { ok: true, post: (await import("./fbgraph.js")).approvePost(rid, { text }) };
  if (k === "ag") {
    const a = d.approvals.find((x) => x.id === rid && x.status === "pending");
    if (!a) throw new Error("mục này đã được xử lý hoặc không còn");
    if (text && a.tool === "campaign_comment" && String(text) !== String(a.args.text || "")) {
      // Bạn sửa nháp AI rồi mới duyệt → bản sửa đúng giọng bạn: học làm mẫu phong cách.
      try { (await import("./comment-style.js")).learnFromEdit(a.args.text, text); } catch {}
    }
    if (a.tool === "campaign_comment") {
      const edited = text && String(text) !== String(a.args.text || "");
      (await import("./comment-brain.js")).logDecision(a.args, edited ? "edited" : "approved", edited ? text : "").catch(() => {});
    }
    if (text && (a.tool === "reply_message" || a.tool === "campaign_comment")) a.args.text = String(text);
    a.status = "running"; saveDb();
    try {
      if (a.tool === "campaign_comment") {
        const { checkQuota, useQuota } = await import("./agent.js");
        checkQuota("comments", 1, 0, a.args.accountId || null);
        a.result = await (await import("./campaigns.js")).postCampaignComment(a.args);
        useQuota("comments", 1, 0, a.args.accountId || null);
      } else {
        const { __runTool } = await import("./agent.js");
        a.result = await __runTool(a.tool, a.args, { id: `duyet_${a.id}`, credits: 0 });
      }
      a.status = "done";
    } catch (err) {
      a.status = "failed"; a.error = err.message;
      saveDb();
      throw err;
    }
    a.doneAt = nowIso(); saveDb();
    return { ok: true, result: a.result };
  }
  if (k === "po") {
    const { updatePost } = await import("./posts.js");
    const post = (d.posts || []).find((x) => x.id === rid);
    if (!post || post.status !== "review") throw new Error("bài này không còn ở trạng thái chờ duyệt");
    const late = !post.scheduledAt || Date.parse(post.scheduledAt) < Date.now();
    const patch = { status: "scheduled", scheduledAt: late ? new Date(Date.now() + 60_000).toISOString() : post.scheduledAt };
    if (text) patch.content = String(text);
    return { ok: true, post: updatePost(rid, patch) };
  }
  if (k === "ck") {
    const outreach = await import("./outreach.js");
    const it = d.outreach?.items?.find((x) => x.id === rid);
    if (!it) throw new Error("không tìm thấy tin chăm khách");
    if (text) it.text = String(text);
    outreach.approve([rid]);
    const r = await outreach.queueSend(rid, {});
    return { ok: true, status: r.item?.status || "approved" };
  }
  const inbox = await import("./inbox.js");
  const it = d.inbox.find((x) => x.id === rid);
  if (!it) throw new Error("không tìm thấy tin");
  const r = await inbox.sendReply(rid, text || it.suggestion); // trả lời tin nhắn: không tính hạn mức bình luận
  return { ok: true, status: r.status };
}

export async function rejectPending(key) {
  const [k, rid] = split(key);
  const d = db();
  const x = listPending().find((y) => y.id === key);
  const src = k === "ag" ? d.approvals.find((y) => y.id === rid)?.args : k === "ib" ? d.inbox.find((y) => y.id === rid) : null;
  if (x) addActivity({ type: "reject", by: "tay", accountId: src?.accountId || "", url: src?.url || src?.postUrl || "", target: x.title, text: x.text, note: `Bạn bỏ qua: ${x.note || ""}` });
  if (k === "jq") return (await import("./marketing.js")).skipJoin(rid);
  if (k === "fg") return (await import("./fbgraph.js")).rejectPost(rid);
  if (k === "ag") {
    const a = d.approvals.find((x) => x.id === rid);
    if (!a) throw new Error("không tìm thấy mục");
    a.status = "rejected"; a.doneAt = nowIso();
    if (a.tool === "campaign_comment") (await import("./comment-brain.js")).logDecision(a.args, "rejected").catch(() => {});
  } else if (k === "po") {
    const p = (d.posts || []).find((x) => x.id === rid);
    if (!p) throw new Error("không tìm thấy bài viết");
    p.status = "draft"; p.updatedAt = nowIso();
  } else if (k === "ck") {
    (await import("./outreach.js")).skip([rid]);
  } else {
    const it = d.inbox.find((x) => x.id === rid);
    if (!it) throw new Error("không tìm thấy tin");
    it.suggestion = ""; it.status = "read";
  }
  saveDb();
  return { ok: true };
}

/* --------------------------- tự chăm sóc (tu-dong) -------------------------- */

let busy = false;
/**
 * Chỉ chạy khi chế độ "tu-dong": tự gửi câu trả lời AI đã soạn và tin chăm
 * khách nháp. Mỗi vòng tối đa 3 việc, mọi lượt đi qua guard theo ngày của
 * trợ lý — hết hạn mức thì dừng, không cố.
 */
export async function autoTick() { return asActor("ai", autoTickInner); }
async function autoTickInner() {
  if (busy || getCareMode() !== "tu-dong") return { skipped: true };
  busy = true;
  const done = [];
  try {
    // Xin vào nhóm: chỉ tự gửi khi không còn câu phải để người điền (SĐT/email…, radio chưa chọn).
    const { joinNeedsHuman } = await import("./marketing.js");
    const d0 = db();
    const ibOk = (x) => { const it = d0.inbox.find((y) => `ib:${y.id}` === x.id); return !!it && inboxAiAllowed(it, "auto"); };
    const items = listPending().filter((x) => (x.kind === "inbox" && ibOk(x)) || x.kind === "outreach" || (x.kind === "agent" && x.title === TOOL_LABEL.campaign_comment)
      || (x.kind === "join" && !x.error && !joinNeedsHuman(x.form, x.answers))).slice(0, 3);
    for (const x of items) {
      try {
        await approvePending(x.id);
        done.push({ id: x.id, ok: true });
      } catch (err) {
        done.push({ id: x.id, ok: false, error: err.message });
        if (/vượt giới hạn|vượt trần|công tắc khẩn/.test(err.message)) break;
        // Không gửi được thì gỡ khỏi vòng tự động để không lặp vô hạn.
        if (x.kind === "inbox") {
          const it = db().inbox.find((y) => `ib:${y.id}` === x.id);
          if (it) { it.status = "read"; it.autoError = err.message.slice(0, 200); saveDb(); }
        }
      }
    }
    if (done.length) log("info", `Tự chăm sóc: đã xử lý ${done.filter((x) => x.ok).length}/${done.length} việc`);
  } finally {
    busy = false;
  }
  return { done };
}

export async function startCare() {
  if (isSale) { // bản sale: tắt hết cờ tự động (AI không soạn sẵn, không tự gửi)
    const s = db().settings;
    if (s.careMode !== "tay" || s.agent?.requireApproval !== true || getDb().brain?.chatbot?.autoSuggest || getDb().outreach?.settings?.autoSend) setCareMode("tay");
  }
  const tasks = await import("./tasks.js");
  tasks.registerTicker("cham-soc", 120_000, () => autoTick().catch(() => {}));
}
