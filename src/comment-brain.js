import { getDb, saveDb, log } from "./store.js";
import { nowIso } from "./util.js";
import * as mem from "./brain-memory.js";
import { mongo } from "./mongo.js";

/** Cùng MongoDB "socialai" với trí nhớ Fanpage; test thay bằng mem._io.db, khi chạy `node --test` mà không thay thì tắt. */
async function memDb() {
  if (mem._io.db) return mem._io.db();
  if (process.env.NODE_TEST_CONTEXT) return null;
  return mongo();
}

/**
 * Não bình luận: bình luận trong nhóm là để TĂNG TƯƠNG TÁC, nên phải khéo — bộ não học từ kết quả thật:
 *  1. Mỗi bình luận AI soạn được lưu MongoDB (socialai.brain_comments): bài, nhóm, chữ, trạng thái.
 *  2. Bạn duyệt nguyên văn / sửa rồi duyệt / bỏ qua → tín hiệu "khéo hay vụng" theo mắt chủ tài khoản.
 *  3. Sau 1–4 ngày app quay lại đọc bài (tối đa vài bài mỗi lượt) đếm lượt thích + trả lời dưới bình luận của mình.
 *  4. Mỗi tuần AI ĐANG CHẠY của chiến dịch (không ép Claude) gom bằng chứng theo độ dài, câu hỏi, emoji, nhóm…
 *     rồi sửa "sổ tay bình luận"; sổ tay được đưa vào lời nhắc mỗi lần viết bình luận.
 * Mongo lỗi thì chiến dịch vẫn chạy như cũ, chỉ không học.
 */
const COL = "brain_comments";
const DAY = 86400_000;
export const CHECK_MIN_H = 24, CHECK_MAX_D = 4, CHECKS_PER_RUN = 3;

function state() {
  const d = getDb();
  d.commentBrain ||= { playbook: null, blocked: [] };
  d.commentBrain.blocked ||= [];
  return d.commentBrain;
}
export function view() {
  const s = state();
  return { playbook: s.playbook || null, blocked: s.blocked.length };
}

/* -------------------------------- đặc điểm -------------------------------- */

const norm = (s) => String(s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/đ/g, "d").replace(/\s+/g, " ").trim();
export function features(text) {
  const t = String(text || "").trim();
  return {
    len: t.length < 60 ? "Ngắn (<60 ký tự)" : t.length < 160 ? "Vừa (60–160 ký tự)" : "Dài (>160 ký tự)",
    question: /\?\s*\S{0,3}\s*$/.test(t) || /\?/.test(t.slice(-40)) ? "Kết bằng câu hỏi" : "Không hỏi",
    emoji: /\p{Extended_Pictographic}/u.test(t) ? "Có emoji" : "Không emoji",
    opening: /^(chuan|dung|hay|qua|tuyet|cam on|thanks|wow)\b/.test(norm(t)) ? "Mở bằng khen/đồng tình" : /^(minh|em|toi)\b/.test(norm(t)) ? "Mở bằng trải nghiệm/ý kiến" : /^(ai|co ai|ban|anh|chi|moi nguoi|lam sao|sao)\b/.test(norm(t)) && /\?/.test(t) ? "Mở bằng câu hỏi" : "Mở khác",
  };
}

/* ------------------------------ ghi vào Mongo ------------------------------ */

const keyOf = (campaignId, url) => `${campaignId}:${String(url || "").replace(/[?#].*$/, "")}`;

/** Ghi một lượt chiến dịch có chữ bình luận (ok / queued / dry / failed). Lỗi Mongo không làm hỏng chiến dịch. */
export async function logEntry(c, entry) {
  if (!entry?.text || !entry.url || !["ok", "queued", "dry", "failed"].includes(entry.status)) return null;
  const d = await memDb();
  if (!d) return null;
  const set = { campaignId: c.id, campaign: c.name, accountId: c.accountId, group: entry.group || "", url: entry.url, snippet: String(entry.snippet || "").slice(0, 200),
    text: String(entry.text).slice(0, 1000), status: entry.status, at: new Date(entry.at || Date.now()), ...features(entry.text) };
  if (entry.status === "ok") set.postedAt = new Date(entry.at || Date.now());
  await d.collection(COL).updateOne({ _id: keyOf(c.id, entry.url) }, { $set: set, $setOnInsert: { firstAt: new Date() } }, { upsert: true });
  return true;
}
/** Bạn duyệt / sửa / bỏ bình luận chiến dịch trong hàng chờ. */
export async function logDecision(args = {}, decision, final = "") {
  if (!args.campaignId || !args.url) return null;
  const d = await memDb();
  if (!d) return null;
  const set = { decision, decidedAt: new Date() };
  if (decision === "edited") set.finalText = String(final).slice(0, 1000);
  await d.collection(COL).updateOne({ _id: keyOf(args.campaignId, args.url) }, { $set: { ...set, campaignId: args.campaignId, url: args.url, text: String(args.text || "").slice(0, 1000), group: args.group || "", ...(args.text ? features(args.text) : {}) }, $setOnInsert: { at: new Date(), status: "queued" } }, { upsert: true });
  return true;
}

/**
 * Nạp một lần những gì app đã có trước khi não bình luận ra đời: lịch sử chiến dịch AI (bình luận đã đăng)
 * và các lần bạn duyệt / bỏ trong hàng chờ. Chỉ thêm bản ghi chưa có, chạy lại không ghi đè.
 */
export async function backfill() {
  const s = state();
  if (s.backfilledAt) return 0;
  const d = await memDb();
  if (!d) return 0;
  const g = getDb(), col = d.collection(COL);
  let n = 0;
  for (const c of g.campaigns || []) {
    if (!c.aiMode) continue;
    for (const h of c.history || []) {
      if (!h.text || !h.url || !["ok", "queued", "dry"].includes(h.status)) continue;
      await col.updateOne({ _id: keyOf(c.id, h.url) }, { $setOnInsert: { campaignId: c.id, campaign: c.name, accountId: c.accountId, group: h.group || "", url: h.url, snippet: String(h.snippet || "").slice(0, 200),
        text: String(h.text).slice(0, 1000), status: h.status, at: new Date(h.at), ...(h.status === "ok" ? { postedAt: new Date(h.at) } : {}), backfill: true, ...features(h.text) } }, { upsert: true });
      n++;
    }
  }
  for (const a of g.approvals || []) {
    if (a.tool !== "campaign_comment" || !a.args?.campaignId || !a.args?.url || !["done", "rejected"].includes(a.status)) continue;
    await col.updateOne({ _id: keyOf(a.args.campaignId, a.args.url) }, { $set: { decision: a.status === "done" ? "approved" : "rejected", decidedAt: new Date(a.doneAt || a.at || Date.now()) },
      $setOnInsert: { campaignId: a.args.campaignId, url: a.args.url, group: a.args.group || "", text: String(a.args.text || "").slice(0, 1000), status: a.status === "done" ? "ok" : "queued", at: new Date(a.at || Date.now()), backfill: true, ...features(a.args.text) } }, { upsert: true });
    n++;
  }
  s.backfilledAt = nowIso();
  saveDb();
  log("info", `Não bình luận: nạp ${n} bình luận / lần duyệt có sẵn từ trước`);
  return n;
}

/** Bình luận đã đăng 1–4 ngày trước, chưa đo tương tác: lấy vài cái để đọc lại. */
export async function dueChecks(campaignId, now = Date.now(), max = CHECKS_PER_RUN) {
  const d = await memDb();
  if (!d) return [];
  const docs = await d.collection(COL).find({ campaignId, status: "ok", postedAt: { $gte: new Date(now - 60 * DAY) } }).toArray();
  // Bình luận mới: đo khi đăng được 1–4 ngày. Bình luận cũ nạp từ lịch sử: đo một lần (số đã ổn định).
  return docs.filter((x) => { const age = now - new Date(x.postedAt).getTime(); return !x.stats && age >= CHECK_MIN_H * 3600_000 && (age <= CHECK_MAX_D * DAY || x.backfill); }).slice(0, max);
}
export async function saveStats(id, stats) {
  const d = await memDb();
  if (!d) return null;
  await d.collection(COL).updateOne({ _id: id }, { $set: { stats: { ...stats, at: new Date() } } });
  return true;
}

/* -------------------------------- chấm điểm -------------------------------- */

/** Điểm tương tác của bình luận: thích + 3 × trả lời (trả lời = người ta thật sự bắt chuyện). */
export const engagement = (s) => (s && s.found !== false ? (Number(s.reactions) || 0) + 3 * (Number(s.replies) || 0) : null);
const DIMS = [["Độ dài", "len"], ["Câu hỏi", "question"], ["Emoji", "emoji"], ["Cách mở", "opening"], ["Nhóm", "group"]];

/**
 * Bằng chứng theo nhóm (mỗi nhóm ≥ MIN_N bình luận):
 *  - tương tác: trung vị thích + 3×trả lời, % bình luận có người tương tác;
 *  - bạn duyệt: % duyệt nguyên văn / sửa / bỏ.
 */
export function commentFacts(docs) {
  const out = [];
  for (const [dim, k] of DIMS) {
    const by = {};
    for (const x of docs) if (x[k]) (by[x[k]] ||= []).push(x);
    const rows = [];
    for (const [label, a] of Object.entries(by)) {
      const eng = a.map((x) => engagement(x.stats)).filter((v) => v != null);
      const dec = a.filter((x) => x.decision);
      const row = { dim, label, n: a.length };
      if (eng.length >= mem.MIN_N) Object.assign(row, { engN: eng.length, engMed: mem.median(eng), engRate: Math.round((eng.filter((v) => v > 0).length / eng.length) * 100) });
      if (dec.length >= mem.MIN_N) Object.assign(row, { decN: dec.length, okRate: Math.round((dec.filter((x) => x.decision === "approved").length / dec.length) * 100), rejectRate: Math.round((dec.filter((x) => x.decision === "rejected").length / dec.length) * 100) });
      if (row.engN || row.decN) rows.push(row);
    }
    if (rows.length >= 2) out.push(...rows);
  }
  return out;
}
export const factLines = (facts) => facts.map((f) => `- ${f.dim} · ${f.label}: ${[
  f.engN ? `${f.engN} bình luận đã đo, ${f.engRate}% có người thích/trả lời, trung vị ${f.engMed} điểm` : "",
  f.decN ? `${f.decN} lần bạn duyệt: ${f.okRate}% duyệt nguyên văn, ${f.rejectRate}% bỏ` : "",
].filter(Boolean).join("; ")}`).join("\n");

/** Tổng quan để hiện cho bạn: tỷ lệ có tương tác 14 ngày qua so với 14 ngày trước. */
export function progress(docs, now = Date.now()) {
  const win = (a, b) => docs.filter((x) => x.stats && x.postedAt && now - new Date(x.postedAt).getTime() >= a * DAY && now - new Date(x.postedAt).getTime() < b * DAY);
  const rate = (a) => { const e = a.map((x) => engagement(x.stats)).filter((v) => v != null); return e.length ? { n: e.length, rate: Math.round((e.filter((v) => v > 0).length / e.length) * 100), replies: a.reduce((s, x) => s + (Number(x.stats?.replies) || 0), 0) } : { n: 0 }; };
  const r = rate(win(0, 14)), b = rate(win(14, 28));
  const dec = docs.filter((x) => x.decision && now - new Date(x.decidedAt || x.at).getTime() < 28 * DAY);
  const parts = [];
  parts.push(r.n ? `14 ngày qua ${r.rate}% bình luận có người thích/trả lời (${r.n} bình luận đã đo, ${r.replies} lượt trả lời)${b.n ? `, 14 ngày trước ${b.rate}%` : ""}` : "Chưa đo được bình luận nào (đo sau khi đăng 1–4 ngày)");
  if (dec.length) parts.push(`4 tuần qua bạn duyệt nguyên văn ${Math.round((dec.filter((x) => x.decision === "approved").length / dec.length) * 100)}% / ${dec.length} bản nháp`);
  return { recent: r, before: b, decided: dec.length, text: parts.join(" · ") };
}

/* ---------------------------------- học ---------------------------------- */

export const MIN_TO_LEARN = 8;
/**
 * Học lại sổ tay bình luận. `ai(system, user)` là AI đang chạy của chiến dịch (campaigns.js truyền vào).
 * Bản đang dùng ở db.commentBrain.playbook, mọi bản lưu MongoDB brain_playbook (pageId "comments").
 */
export async function learn(ai, now = Date.now()) {
  const s = state();
  const d = await memDb();
  if (!d) throw new Error("MongoDB chưa bật — não bình luận cần MongoDB để học");
  await backfill();
  const docs = await d.collection(COL).find({ at: { $gte: new Date(now - 90 * DAY) } }).toArray();
  const signal = docs.filter((x) => engagement(x.stats) != null || x.decision);
  const facts = commentFacts(docs), prog = progress(docs, now);
  const prev = s.playbook?.rules || [];
  const base = { at: new Date(now).toISOString(), eligible: signal.length, progress: prog, error: "" };
  if (signal.length < MIN_TO_LEARN) {
    s.playbook = { ...base, rules: prev, summary: "", note: `Mới có ${signal.length} bình luận có kết quả (đã đo tương tác hoặc bạn đã duyệt/bỏ), cần ít nhất ${MIN_TO_LEARN}.` };
    saveDb();
    return view();
  }
  const ex = (x) => `- ${engagement(x.stats) ?? "?"} điểm${x.stats ? ` (${x.stats.reactions || 0} thích, ${x.stats.replies || 0} trả lời)` : ""}${x.decision ? ` · bạn ${x.decision === "approved" ? "duyệt nguyên văn" : x.decision === "edited" ? "sửa" : "bỏ"}` : ""} · nhóm ${x.group || "?"}: "${String(x.text).replace(/\s+/g, " ").slice(0, 160)}"${x.finalText ? ` → bạn sửa thành "${String(x.finalText).replace(/\s+/g, " ").slice(0, 160)}"` : ""}`;
  const withEng = signal.filter((x) => engagement(x.stats) != null).sort((a, b) => engagement(b.stats) - engagement(a.stats));
  const raw = await ai(
    `Bạn là người huấn luyện cách bình luận trong nhóm Facebook để TĂNG TƯƠNG TÁC một cách KHÉO LÉO: bình luận tự nhiên như người thật, có ích cho chủ bài, khiến người khác muốn thích hoặc trả lời — không spam, không chèn quảng cáo, không giả làm khách hàng, không câu like.
Dựa trên kết quả thật, cập nhật SỔ TAY BÌNH LUẬN (tối đa 10 quy tắc ngắn, làm theo được khi viết một bình luận).
- Giữ quy tắc cũ nếu bằng chứng còn ủng hộ; bỏ quy tắc không còn bằng chứng.
- Mỗi quy tắc dựa trên một dòng BẰNG CHỨNG có ít nhất ${mem.MIN_N} bình luận; "n" = số đó; chỉ dùng số có trong dữ liệu.
- Bản bạn sửa là cách chủ tài khoản muốn nói: rút quy tắc từ điểm khác nhau giữa bản AI và bản sửa (cũng cần ≥${mem.MIN_N} lần).
- Không quy tắc nào được nới các nguyên tắc trung thực (không bịa trải nghiệm, không quảng cáo, không link).
- confidence: "cao" khi ≥10 bình luận và chênh rõ; "vua" khi ≥${mem.MIN_N}; còn lại "thap".
Trả về JSON thuần: {"summary":"1-2 câu","rules":[{"text":"quy tắc","evidence":"dẫn số","n":8,"confidence":"cao|vua|thap","source":"page"}]}`,
    `SỔ TAY HIỆN TẠI:\n${prev.map((r) => `- ${r.text} (${r.evidence || "?"})`).join("\n") || "(chưa có)"}
${s.blocked.length ? `QUY TẮC CHỦ TÀI KHOẢN ĐÃ XOÁ, KHÔNG ĐƯA LẠI:\n${s.blocked.map((x) => `- ${x}`).join("\n")}\n` : ""}
BẰNG CHỨNG (${signal.length} bình luận có kết quả trong 90 ngày):
${factLines(facts) || "(chưa nhóm nào đủ bình luận để so)"}
TIẾN BỘ: ${prog.text}
BÌNH LUẬN ĐƯỢC TƯƠNG TÁC NHIỀU NHẤT:\n${withEng.slice(0, 6).map(ex).join("\n") || "(chưa đo)"}
BÌNH LUẬN KHÔNG AI TƯƠNG TÁC:\n${withEng.filter((x) => engagement(x.stats) === 0).slice(0, 6).map(ex).join("\n") || "(chưa có)"}
BẠN SỬA HOẶC BỎ:\n${signal.filter((x) => x.decision === "edited" || x.decision === "rejected").slice(0, 8).map(ex).join("\n") || "(chưa có)"}`,
  );
  let j;
  try { j = JSON.parse(String(raw).replace(/^```(?:json)?|```$/g, "").trim()); } catch { throw new Error("AI trả sổ tay bình luận không đúng định dạng"); }
  const rules = mem.cleanRules(j.rules, s.blocked).slice(0, 10);
  s.playbook = { ...base, rules, summary: String(j.summary || "").slice(0, 400), note: "" };
  saveDb();
  await mem.savePlaybook("comments", { ...s.playbook, facts }).catch(() => {});
  log("info", `Não bình luận: học từ ${signal.length} bình luận, sổ tay ${rules.length} quy tắc`);
  return view();
}
export const learnDue = (now = Date.now()) => { const p = state().playbook; return !p || now - Date.parse(p.at) > 7 * DAY; };

export function removeRule(text) {
  const s = state(), t = String(text || "").trim();
  if (!t) throw new Error("thiếu quy tắc cần xoá");
  if (s.playbook?.rules) s.playbook.rules = s.playbook.rules.filter((r) => r.text !== t);
  s.blocked = [...new Set([...s.blocked, t.slice(0, 220)])].slice(-40);
  saveDb();
  return view();
}

/** Đoạn đưa vào lời nhắc mỗi lần AI viết bình luận. */
export function promptBlock() {
  const pb = state().playbook;
  if (!pb?.rules?.length) return "";
  const conf = { cao: "chắc", vua: "khá chắc", thap: "chưa chắc" };
  return `\n\nSỔ TAY BÌNH LUẬN (rút từ kết quả thật: lượt thích, lượt trả lời, bản được chủ tài khoản duyệt; ưu tiên quy tắc "chắc"):
${pb.rules.map((r) => `- [${conf[r.confidence]}] ${r.text}${r.evidence ? ` (${r.evidence})` : ""}`).join("\n")}
Sổ tay chỉ chỉnh CÁCH viết; nguyên tắc trung thực ở trên luôn được ưu tiên.`;
}

/** Tìm bình luận của mình trong danh sách bình luận đọc từ bài (khớp đầu chữ). */
export function findMine(comments, text) {
  const head = norm(text).slice(0, 40);
  if (head.length < 8) return null;
  return comments.find((c) => { const t = norm(c.text); return !c.reply && t.length >= 8 && (t.startsWith(head) || head.startsWith(t.slice(0, 40))); }) || null;
}
/** Từ danh sách bình luận đọc được → số liệu bình luận của mình (không thấy thì found: false). */
export function statsFor(comments, text) {
  const mine = findMine(comments, text);
  if (!mine) return { found: false, reactions: 0, replies: 0 };
  const i = comments.indexOf(mine);
  let after = 0; // trả lời đã mở sẵn ngay dưới bình luận của mình
  for (let k = i + 1; k < comments.length && comments[k].reply; k++) after++;
  return { found: true, reactions: Number(mine.reactions) || 0, replies: Math.max(Number(mine.replyCount) || 0, after) };
}
