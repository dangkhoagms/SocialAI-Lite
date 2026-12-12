import { mongo } from "./mongo.js";
import { getDb, log } from "./store.js";
import { animalOf, isQuestion, similar } from "./youtube-today.js";

/**
 * NÃO YOUTUBE — file riêng, không dùng chung code với não Fanpage (src/brain-memory.js).
 *
 * Trí nhớ dài hạn (MongoDB "socialai"): yt_videos (số liệu từng video) và yt_playbook (mỗi lần học một bản sổ tay).
 * AI của não: Claude đăng nhập trên máy; Claude lỗi thì dùng AI chung của app.
 *
 * Mỗi video công khai: vì sao có video (ý tưởng nào của bộ não, có phải thử nghiệm) + số liệu chụp sau ~48 giờ,
 * ~7 ngày, ~28 ngày và lần mới nhất. Số liệu chuyên sâu (người đăng ký mới, giữ chân) Google chỉ trả cho 28 ngày
 * gần nhất, nên chỉ ghi khi video còn trong khoảng đó (lúc ấy 28 ngày = cả đời video).
 *
 * Mục tiêu đang học: NGƯỜI ĐĂNG KÝ. Điểm = 0.6 × lượt xem so với mức thường + 0.4 × chuyển đổi (người đăng ký mới
 * trên 1.000 lượt xem) so với mức thường; Shorts chỉ so với Shorts, video dài với video dài.
 */
const DAY = 86400_000;
const TZ = "Asia/Ho_Chi_Minh";
const LIFT_CAP = 5;
export const MIN_AGE_DAYS = 3;
export const WINDOW_DAYS = 120;
export const MIN_VIDEOS_TO_LEARN = 8;
export const MIN_N = 5;            // một nhóm (độ dài, giờ, con vật…) phải có ít nhất 5 video mới thành bằng chứng
const ANALYTICS_DAYS = 30;

/** Test thay được nguồn DB: _io.db = async () => fakeDb. Khi chạy `node --test` mà không thay thì tắt (không bật mongod). */
export const _io = { db: null };
let indexed = null;
async function db() {
  if (_io.db) return _io.db();
  if (process.env.NODE_TEST_CONTEXT) return null;
  const d = await mongo();
  if (!indexed) indexed = Promise.all([d.collection("yt_videos").createIndex({ channelId: 1, at: -1 }), d.collection("yt_playbook").createIndex({ channelId: 1, at: -1 })]).catch(() => { indexed = null; });
  await indexed;
  return d;
}
export const median = (a) => { const s = a.filter((x) => x != null && Number.isFinite(x)).sort((x, y) => x - y); if (!s.length) return null; const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const r2 = (x) => (x == null ? null : Math.round(x * 100) / 100);
const vnParts = (t) => {
  const f = new Intl.DateTimeFormat("en-GB", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23", weekday: "short" }).formatToParts(new Date(t));
  const g = (k) => f.find((x) => x.type === k)?.value;
  return { date: `${g("year")}-${g("month")}-${g("day")}`, hour: Number(g("hour")), weekday: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].indexOf(g("weekday")) };
};
export const isShort = (v) => v.sec > 0 && v.sec <= 180;

/** Video này làm từ ý tưởng nào của bộ não: đăng sau lúc tạo ý tưởng và tiêu đề gần giống. */
export function matchIdea(v, ideaLog = []) {
  const t = Date.parse(v.at);
  return ideaLog.filter((i) => t >= Date.parse(i.at) - 3600_000).map((i) => ({ i, k: similar(v.title, i.title) })).filter((o) => o.k >= 0.6).sort((a, b) => b.k - a.k)[0]?.i || null;
}

/** Thao tác ghi cho một lần đồng bộ (thuần, test được). */
export function snapshotOps(cid, videos, byVideo = {}, ideaLog = [], now = Date.now()) {
  const ops = [], seenAt = new Date(now);
  for (const v of videos || []) {
    const t = Date.parse(v.at);
    if (v.privacy !== "public" || !t || t > now) continue;
    const age = now - t, a = age <= ANALYTICS_DAYS * DAY ? byVideo[v.id] : null, idea = matchIdea(v, ideaLog), vp = vnParts(t);
    const snap = { views: v.views || 0, likes: v.likes || 0, comments: v.comments || 0, seenAt,
      ...(a ? { aViews: Number(a.views) || 0, subs: Number(a.subscribersGained) || 0, keep: a.averageViewPercentage == null ? null : Number(a.averageViewPercentage), avd: a.averageViewDuration == null ? null : Number(a.averageViewDuration) } : {}) };
    const _id = `${cid}:${v.id}`;
    // Ghi từng trường của "latest" để video quá 30 ngày vẫn giữ số chuyển đổi / giữ chân đã chụp trước đó.
    const latest = Object.fromEntries(Object.entries(snap).map(([k, x]) => [`latest.${k}`, x]));
    ops.push({ updateOne: { filter: { _id }, upsert: true, update: {
      $set: { channelId: String(cid), videoId: v.id, at: new Date(t), date: vp.date, hour: vp.hour, weekday: vp.weekday, title: String(v.title || "").slice(0, 200), sec: v.sec || 0,
        short: isShort(v), animal: animalOf(v.title), question: isQuestion(v.title || ""), titleLen: [...String(v.title || "")].length,
        fromIdea: !!idea, ideaId: idea?.id || "", experiment: !!idea?.experiment, lastSeen: seenAt, ...latest },
      $setOnInsert: { firstSeen: seenAt } } } });
    if (age >= 36 * 3600_000) ops.push({ updateOne: { filter: { _id, m48: { $exists: false } }, update: { $set: { m48: { ...snap, late: age > 4 * DAY } } } } });
    if (age >= 7 * DAY) ops.push({ updateOne: { filter: { _id, m7d: { $exists: false } }, update: { $set: { m7d: { ...snap, late: age > 11 * DAY } } } } });
    if (age >= 28 * DAY) ops.push({ updateOne: { filter: { _id, m28: { $exists: false } }, update: { $set: { m28: { ...snap, late: age > 33 * DAY } } } } });
  }
  return ops;
}
export async function record(cid, videos, byVideo, ideaLog, now = Date.now()) {
  const d = await db();
  if (!d) return null;
  const ops = snapshotOps(cid, videos, byVideo, ideaLog, now);
  if (ops.length) await d.collection("yt_videos").bulkWrite(ops, { ordered: true });
  return ops.length;
}
export async function load(cid, { now = Date.now() } = {}) {
  const d = await db();
  if (!d) return [];
  return d.collection("yt_videos").find({ channelId: String(cid), at: { $gte: new Date(now - (WINDOW_DAYS + 10) * DAY) } }).sort({ at: -1 }).limit(2000).toArray();
}
export const savePlaybook = async (cid, doc) => { const d = await db(); if (!d) return null; await d.collection("yt_playbook").insertOne({ channelId: String(cid), ...doc, at: new Date(doc.at || Date.now()) }); return true; };

/* ------------------------------- chấm điểm ------------------------------- */

const ageDays = (x, now) => (now - new Date(x.at).getTime()) / DAY;
/** Lượt xem lúc 7 ngày (so công bằng giữa video cũ và mới); chưa có thì lấy mới nhất. */
const viewsOf = (x) => (x.m7d?.views ?? x.latest?.views ?? 0);
/** Người đăng ký mới / 1.000 lượt xem: lấy mốc có số chuyển đổi muộn nhất trong 28 ngày đầu. */
function convOf(x) {
  for (const s of [x.m28, x.latest, x.m7d]) if (s?.aViews >= 300 && s.subs != null) return (s.subs / s.aViews) * 1000;
  return null;
}
const keepOf = (x) => [x.m28, x.latest, x.m7d].find((s) => s?.keep != null)?.keep ?? null;

export function scoreVideos(docs, now = Date.now()) {
  const ok = docs.filter((x) => ageDays(x, now) >= MIN_AGE_DAYS && ageDays(x, now) <= WINDOW_DAYS)
    .map((x) => ({ doc: x, t: new Date(x.at).getTime(), views: viewsOf(x), conv: convOf(x), keep: keepOf(x) }));
  return ok.map((b) => {
    const same = ok.filter((o) => o !== b && o.doc.short === b.doc.short);
    let near = same.filter((o) => Math.abs(o.t - b.t) <= 21 * DAY);
    if (near.length < 3) near = same;
    const bViews = median(near.map((o) => o.views)), bConv = median(near.map((o) => o.conv));
    const viewsLift = bViews ? Math.min(LIFT_CAP, b.views / bViews) : null;
    const convLift = b.conv != null && bConv ? Math.min(LIFT_CAP, b.conv / bConv) : null;
    const lift = viewsLift == null ? null : convLift == null ? viewsLift : 0.6 * viewsLift + 0.4 * convLift;
    return { ...b.doc, views: b.views, conv: r2(b.conv), keep: b.keep == null ? null : Math.round(b.keep), viewsLift: r2(viewsLift), convLift: r2(convLift), lift: r2(lift) };
  });
}

const lenBucket = (s) => (s <= 30 ? "Tới 30 giây" : s <= 60 ? "31–60 giây" : s <= 180 ? "1–3 phút" : "Trên 3 phút");
const hourBucket = (h) => (h < 6 ? "Khuya (0–6h)" : h < 11 ? "Sáng (6–11h)" : h < 14 ? "Trưa (11–14h)" : h < 18 ? "Chiều (14–18h)" : h < 22 ? "Tối (18–22h)" : "Khuya (22–24h)");
const WD = ["Thứ 2", "Thứ 3", "Thứ 4", "Thứ 5", "Thứ 6", "Thứ 7", "Chủ nhật"];
const DIMS = [
  ["Loại", (x) => (x.short ? "Shorts" : "Video dài")],
  ["Con vật", (x) => (x.animal && !/vật$/.test(x.animal) ? x.animal : "Chủ đề khác")],
  ["Độ dài", (x) => lenBucket(x.sec)],
  ["Tiêu đề", (x) => (x.question ? "Câu hỏi" : "Câu khẳng định")],
  ["Độ dài tiêu đề", (x) => (x.titleLen < 40 ? "Ngắn (<40 ký tự)" : x.titleLen <= 70 ? "Vừa (40–70 ký tự)" : "Dài (>70 ký tự)")],
  ["Khung giờ", (x) => hourBucket(x.hour)],
  ["Thứ", (x) => WD[x.weekday] ?? null],
  ["Giữ chân", (x) => (x.keep == null ? null : x.keep >= 80 ? "Từ 80%" : x.keep >= 60 ? "60–80%" : "Dưới 60%")],
  ["Ai nghĩ", (x) => (x.fromIdea ? "Ý tưởng bộ não" : "Bạn tự nghĩ")],
];
export function groupFacts(scored) {
  const ok = scored.filter((x) => x.lift != null);
  const facts = [];
  for (const [dim, fn] of DIMS) {
    const by = {};
    for (const x of ok) { const k = fn(x); if (k) (by[k] ||= []).push(x); }
    const groups = Object.entries(by).filter(([, a]) => a.length >= MIN_N).map(([label, a]) => ({
      dim, label, n: a.length, lift: r2(median(a.map((x) => x.lift))), views: Math.round(median(a.map((x) => x.views)) || 0), conv: r2(median(a.map((x) => x.conv))) }));
    if (groups.length >= 2) facts.push(...groups.sort((a, b) => b.lift - a.lift));
  }
  return facts;
}
export const factLines = (facts) => facts.map((f) => `- ${f.dim} · ${f.label}: ${f.n} video, đạt ${Math.round(f.lift * 100)}% mức thường, lượt xem 7 ngày TB ${f.views}${f.conv != null ? `, ${String(f.conv).replace(".", ",")} người đăng ký/1.000 lượt xem` : ""}`).join("\n");

/** Ý tưởng bộ não đã thành video tuần qua so với 4 tuần trước; người đăng ký ròng 7 ngày so với 7 ngày trước. */
export function progress(scored, byDay = [], now = Date.now()) {
  const inAge = (x, a, b) => { const d = ageDays(x, now); return d >= a && d < b; };
  const mine = scored.filter((x) => x.fromIdea && x.lift != null);
  const recent = mine.filter((x) => inAge(x, MIN_AGE_DAYS, MIN_AGE_DAYS + 7)), before = mine.filter((x) => inAge(x, MIN_AGE_DAYS + 7, MIN_AGE_DAYS + 35));
  const net = (rows) => (rows.length ? rows.reduce((s, r) => s + (Number(r.subscribersGained) || 0) - (Number(r.subscribersLost) || 0), 0) : null);
  const out = { recent: { n: recent.length, lift: r2(median(recent.map((x) => x.lift))) }, before: { n: before.length, lift: r2(median(before.map((x) => x.lift))) },
    subs7: net(byDay.slice(-7)), subsPrev7: byDay.length >= 14 ? net(byDay.slice(-14, -7)) : null, text: "" };
  const pct = (x) => `${Math.round(x * 100)}%`;
  const parts = [out.recent.n ? `Video làm từ ý tưởng bộ não tuần qua đạt ${pct(out.recent.lift)} mức thường (${out.recent.n} video)${out.before.n ? `, 4 tuần trước ${pct(out.before.lift)} (${out.before.n} video)` : ""}` : "Tuần qua chưa có video nào làm từ ý tưởng bộ não đủ 3 ngày để chấm"];
  if (out.subs7 != null) parts.push(`${out.subs7 >= 0 ? "+" : ""}${out.subs7} người đăng ký 7 ngày có số${out.subsPrev7 != null ? ` (7 ngày trước ${out.subsPrev7 >= 0 ? "+" : ""}${out.subsPrev7})` : ""}`);
  out.text = parts.join(" · ");
  return out;
}

/* ---------------------------------- AI ---------------------------------- */

/** Test thay được AI của não: _ai.text = async (system, user) => "…". */
export const _ai = { text: null };
export const aiInfo = { last: "" };
/** Claude đăng nhập trên máy; lỗi (chưa đăng nhập, hết lượt…) thì gọi `fallback` (AI chung của app) và ghi lý do. */
export async function brainAi(system, user, fallback) {
  if (_ai.text) { aiInfo.last = "claude"; return _ai.text(system, user); }
  try {
    const cl = await import("./claude.js");
    const m = String(getDb().settings?.claudeModel || "").trim();
    const { text } = await cl.claudeChat([{ role: "system", content: system }, { role: "user", content: user }], cl.validModel(m) ? m : cl.DEFAULT_CLAUDE_MODEL);
    aiInfo.last = "claude";
    return String(text || "").trim();
  } catch (e) {
    if (!fallback) throw e;
    log("warn", `Não YouTube: Claude lỗi (${e.message}), dùng AI chung của app`);
    aiInfo.last = `AI chung (Claude lỗi: ${e.message})`;
    return fallback(system, user);
  }
}

/* -------------------------------- sổ tay -------------------------------- */

const norm = (s) => String(s || "").toLowerCase().replace(/\s+/g, " ").trim();
/** Kiểm quy tắc AI trả về: bỏ quy tắc chủ kênh đã xoá, quy tắc dưới MIN_N video, trùng lặp; tối đa 12. */
export function cleanRules(rules, blocked = []) {
  const bl = blocked.map(norm).filter(Boolean), seen = new Set();
  return (Array.isArray(rules) ? rules : []).map((r) => ({
    text: String(r?.text || "").trim().slice(0, 220), evidence: String(r?.evidence || "").trim().slice(0, 220),
    n: Math.max(0, Math.round(Number(r?.n) || 0)), confidence: ["cao", "vua", "thap"].includes(r?.confidence) ? r.confidence : "thap",
  })).filter((r) => r.text && r.n >= MIN_N && !seen.has(norm(r.text)) && seen.add(norm(r.text))
    && !bl.some((b) => norm(r.text).includes(b) || b.includes(norm(r.text)))).slice(0, 12);
}
/** Đoạn sổ tay đưa vào lời nhắc lên ý tưởng video. */
export function playbookPrompt(pb) {
  if (!pb?.rules?.length) return "";
  const conf = { cao: "chắc", vua: "khá chắc", thap: "chưa chắc" };
  return `SỔ TAY BÀI HỌC CỦA KÊNH (rút từ kết quả thật về lượt xem và người đăng ký; ưu tiên quy tắc "chắc", quy tắc "chưa chắc" chỉ là gợi ý):
${pb.rules.map((r) => `- [${conf[r.confidence]}] ${r.text}${r.evidence ? ` (${r.evidence})` : ""}`).join("\n")}`;
}
/** JSON trong câu trả lời AI (AI hay bọc thêm chữ hoặc ```). */
function pickJson(text) {
  const t = String(text), i = t.search(/[[{]/), j = Math.max(t.lastIndexOf("}"), t.lastIndexOf("]"));
  try { if (i >= 0 && j > i) return JSON.parse(t.slice(i, j + 1)); } catch { /* báo lỗi bên dưới */ }
  throw new Error("AI trả sổ tay chưa đúng mẫu — bấm Học lại");
}

/**
 * Một lần học: chấm mọi video 120 ngày qua, gom bằng chứng, Claude SỬA sổ tay cũ (giữ quy tắc còn bằng chứng,
 * bỏ quy tắc hết bằng chứng, thêm quy tắc mới đủ ≥5 video). Trả bản sổ tay mới (đã lưu MongoDB).
 */
export async function learnPlaybook({ cid, channel, byDay = [], old = [], blocked = [], fallback, now = Date.now() }) {
  const scored = scoreVideos(await load(cid, { now }), now);
  const usable = scored.filter((x) => x.lift != null);
  const facts = groupFacts(scored), prog = progress(scored, byDay, now);
  const base = { at: new Date(now).toISOString(), eligible: usable.length, progress: prog, error: "" };
  let pb;
  if (usable.length < MIN_VIDEOS_TO_LEARN) {
    pb = { ...base, rules: old, summary: "", ai: "", note: `Mới có ${usable.length} video đủ 3 ngày để chấm (cần ít nhất ${MIN_VIDEOS_TO_LEARN}). Mỗi lần đồng bộ app lưu thêm số liệu, sổ tay sẽ có khi đủ video.` };
  } else {
    const sorted = [...usable].sort((a, c) => c.lift - a.lift);
    const line = (x) => `- ${Math.round(x.lift * 100)}% · ${x.short ? "Shorts" : "Video dài"} ${x.sec}s · ${x.hour}h · ${x.views} lượt xem 7 ngày${x.conv != null ? ` · ${x.conv} đăng ký/1.000 lượt xem` : ""}${x.keep != null ? ` · giữ chân ${x.keep}%` : ""}${x.fromIdea ? " · ý tưởng bộ não" : ""}${x.experiment ? " · thử nghiệm" : ""}: ${x.title}`;
    const raw = await brainAi(
      `Bạn là chuyên viên phân tích kênh YouTube. Mục tiêu duy nhất của kênh "${channel.title}" lúc này: TĂNG NGƯỜI ĐĂNG KÝ (đang ${channel.subs}, mốc 1.000). Mỗi video đã được chấm so với mức thường của chính kênh quanh lúc đăng (100% = bình thường): 60% theo lượt xem 7 ngày đầu, 40% theo số người đăng ký mới trên 1.000 lượt xem. Shorts chỉ so với Shorts.
Nhiệm vụ: cập nhật SỔ TAY BÀI HỌC (tối đa 12 quy tắc ngắn, cụ thể, làm theo được khi lên ý tưởng và làm video).
- Giữ quy tắc cũ nếu BẰNG CHỨNG hiện tại vẫn ủng hộ (cập nhật số); BỎ quy tắc cũ không còn bằng chứng hoặc bị bằng chứng ngược lại.
- Mỗi quy tắc phải dựa trên một dòng BẰNG CHỨNG có ít nhất ${MIN_N} video; "n" = số video đó; chỉ dùng số có trong dữ liệu, không bịa.
- confidence: "cao" khi ≥10 video và chênh rõ (≥140% hoặc ≤70%); "vua" khi ≥${MIN_N} video; còn lại "thap".
- Giữ chân là kết quả chứ không chọn trực tiếp được: biến nó thành việc làm được (vd cắt video ngắn hơn, vào thẳng ý chính).
- Không đưa quy tắc giật tít sai sự thật hay xin đăng ký lộ liễu đầu video.
Trả về JSON thuần: {"summary":"1-2 câu: điều quan trọng nhất học được tuần này","rules":[{"text":"quy tắc","evidence":"dẫn số liệu, vd: Shorts tới 30 giây, 9 video đạt 180%","n":9,"confidence":"cao|vua|thap"}]}`,
      `SỔ TAY HIỆN TẠI:\n${old.map((r) => `- ${r.text} (${r.evidence || "?"})`).join("\n") || "(chưa có)"}
${blocked.length ? `QUY TẮC CHỦ KÊNH ĐÃ XOÁ, KHÔNG ĐƯA LẠI:\n${blocked.map((x) => `- ${x}`).join("\n")}\n` : ""}
BẰNG CHỨNG (${usable.length} video trong ${WINDOW_DAYS} ngày):
${factLines(facts) || "(chưa nhóm nào đủ video để so)"}
TIẾN BỘ: ${prog.text}
VIDEO TỐT NHẤT:\n${sorted.slice(0, 6).map(line).join("\n")}
VIDEO KÉM NHẤT:\n${sorted.slice(-6).reverse().map(line).join("\n")}`,
      fallback,
    );
    const j = pickJson(raw);
    pb = { ...base, rules: cleanRules(j.rules, blocked), summary: String(j.summary || "").slice(0, 400), note: "", ai: aiInfo.last };
  }
  pb.slot = bestSlot(facts, pb.rules);
  await savePlaybook(cid, { ...pb, facts }).catch((e) => log("warn", `Não YouTube: không lưu được sổ tay vào MongoDB: ${e.message}`));
  return pb;
}

/* --------------------------- não dùng ở mọi chỗ --------------------------- */

const SLOT_HOUR = { "Sáng (6–11h)": 8, "Trưa (11–14h)": 12, "Chiều (14–18h)": 16, "Tối (18–22h)": 19, "Khuya (22–24h)": 22, "Khuya (0–6h)": 22 };
/**
 * Khung giờ và các thứ tốt nhất theo bằng chứng (lift > 1, đủ MIN_N video). Sổ tay có nhắc khung giờ / thứ nào
 * thì ưu tiên cái đó, để giờ gợi ý khớp với điều sổ tay khuyên.
 */
export function bestSlot(facts = [], rules = []) {
  const said = rules.map((x) => String(x.text || "").toLowerCase()).join(" \n ");
  // Khung giờ khớp theo số giờ ("18–22"), thứ khớp theo tên ("thứ 6"): tránh nhầm "tối đa", "dời sang chiều".
  const inRules = (label) => { const m = label.match(/(\d+)–(\d+)h/); return m ? new RegExp(`${m[1]}\\s*[–-]\\s*${m[2]}`).test(said) : said.includes(label.toLowerCase()); };
  const top = (dim) => facts.filter((f) => f.dim === dim && f.lift > 1).sort((a, b) => inRules(b.label) - inRules(a.label) || b.lift - a.lift);
  const h = top("Khung giờ")[0], days = top("Thứ").slice(0, 3);
  if (!h && !days.length) return null;
  return { hourLabel: h?.label || "", hour: h ? SLOT_HOUR[h.label] ?? 19 : 19, hourLift: h?.lift ?? null, days: days.map((d) => ({ label: d.label, weekday: WD.indexOf(d.label), lift: d.lift })) };
}
/** Lần đăng tới theo giờ não gợi ý (giờ VN), sớm nhất sau 2 giờ nữa. */
export function nextSlot(slot, now = Date.now()) {
  if (!slot) return null;
  const want = new Set((slot.days || []).map((d) => d.weekday).filter((x) => x >= 0));
  for (let i = 0; i < 14; i++) {
    const vn = new Date(now + 7 * 3600_000 + i * DAY);
    const at = Date.UTC(vn.getUTCFullYear(), vn.getUTCMonth(), vn.getUTCDate(), slot.hour - 7, 0);
    const wd = (new Date(at + 7 * 3600_000).getUTCDay() + 6) % 7;
    if (at > now + 2 * 3600_000 && (!want.size || want.has(wd))) return new Date(at).toISOString();
  }
  return null;
}
/** Lời nhắc chung cho MỌI việc AI làm trên kênh: tên kênh, mục tiêu, sổ tay (nếu có). */
export function brainContext(channel, pb) {
  return `Bạn là bộ não của kênh YouTube "${channel?.title || ""}"${channel?.subs != null ? ` (${channel.subs} người đăng ký, mục tiêu 1.000)` : ""}. Mọi gợi ý phải phục vụ mục tiêu TĂNG NGƯỜI ĐĂNG KÝ và bám sổ tay bài học của kênh.${pb?.rules?.length ? `\n${playbookPrompt(pb)}` : ""}`;
}
/** Ước lượng độ dài lời đọc tiếng Việt (~2,8 từ/giây). */
export const speakSeconds = (script) => Math.round(String(script || "").trim().split(/\s+/).filter(Boolean).length / 2.8);
