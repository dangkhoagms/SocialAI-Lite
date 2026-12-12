import { mongo } from "./mongo.js";

/**
 * Trí nhớ dài hạn của Não tự động (MongoDB "socialai"):
 *  - brain_posts:        mỗi bài của Page (cả bài bạn tự đăng) + vì sao có bài đó (chủ đề, trụ cột, dạng, thử nghiệm)
 *                        + số liệu chụp sau ~48 giờ, ~7 ngày và lần mới nhất. Chỉ thêm / cập nhật, không ghi đè lịch sử.
 *  - brain_days:         người theo dõi mới + tiếp cận theo ngày (Facebook chỉ trả 28 ngày, ở đây giữ mãi).
 *  - brain_playbook:     sổ tay bài học, mỗi lần học thêm một bản (xem lại / so được các tuần).
 *  - brain_ref_insights: các bản đúc kết page tham khảo theo tuần.
 *
 * Mục tiêu đang học: NGƯỜI THEO DÕI + TIẾP CẬN. Mỗi bài được so với mức bình thường của chính Page
 * quanh lúc đăng (không so số tuyệt đối), bài chạy quảng cáo bị loại khỏi phần học.
 * Mongo lỗi thì bộ não vẫn chạy như cũ, chỉ không học.
 */

export const MIN_AGE_DAYS = 3;     // bài phải đủ 3 ngày mới tính (tiếp cận Facebook gần như dừng sau vài ngày)
export const MIN_N = 5;            // một nhóm (dạng bài, giờ, trụ cột…) phải có ít nhất 5 bài mới thành "bằng chứng"
export const MIN_POSTS_TO_LEARN = 8;
export const WINDOW_DAYS = 90;     // chỉ học từ 90 ngày gần nhất: quy tắc cũ tự phai khi không còn bằng chứng
const DAY = 86400_000;
const TZ = "Asia/Ho_Chi_Minh";
const LIFT_CAP = 5;

/** Test thay được nguồn DB: _io.db = async () => fakeDb. Khi chạy `node --test` mà không thay thì tắt (không bật mongod). */
export const _io = { db: null };
async function db() {
  if (_io.db) return _io.db();
  if (process.env.NODE_TEST_CONTEXT) return null;
  const d = await mongo();
  if (!indexed) {
    indexed = Promise.all([
      d.collection("brain_posts").createIndex({ pageId: 1, at: -1 }),
      d.collection("brain_days").createIndex({ pageId: 1, date: -1 }),
      d.collection("brain_playbook").createIndex({ pageId: 1, at: -1 }),
      d.collection("brain_ref_insights").createIndex({ pageId: 1, at: -1 }),
    ]).catch(() => { indexed = null; });
  }
  await indexed;
  return d;
}
let indexed = null;

/* ------------------------------- tiện ích ------------------------------- */

export const median = (a) => { const s = a.filter((x) => x != null && Number.isFinite(x)).sort((x, y) => x - y); if (!s.length) return null; const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const r2 = (x) => (x == null ? null : Math.round(x * 100) / 100);
const vnParts = (t) => {
  const f = new Intl.DateTimeFormat("en-GB", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23", weekday: "short" }).formatToParts(new Date(t));
  const g = (k) => f.find((x) => x.type === k)?.value;
  return { date: `${g("year")}-${g("month")}-${g("day")}`, hour: Number(g("hour")), weekday: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].indexOf(g("weekday")) };
};
const norm = (s) => String(s || "").toLowerCase().replace(/\s+/g, " ").trim();
const nextDate = (d) => { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + 1); return x.toISOString().slice(0, 10); };

export const WEEKDAY_LABEL = ["Thứ 2", "Thứ 3", "Thứ 4", "Thứ 5", "Thứ 6", "Thứ 7", "Chủ nhật"];
export const KIND_LABEL = { reel: "Reels", video: "Video", photo: "Ảnh", link: "Link", text: "Chỉ chữ" };
export function hourBucket(h) {
  if (h == null) return null;
  return h < 6 ? "Khuya (0–6h)" : h < 11 ? "Sáng (6–11h)" : h < 14 ? "Trưa (11–14h)" : h < 18 ? "Chiều (14–18h)" : h < 22 ? "Tối (18–22h)" : "Khuya (22–24h)";
}
export const lengthBucket = (n) => (n < 150 ? "Ngắn (<150 ký tự)" : n < 400 ? "Vừa (150–400 ký tự)" : "Dài (>400 ký tự)");

/* --------------------------- ghép bài app ↔ Facebook --------------------------- */

/** Thông tin "vì sao có bài này" của các bài app soạn cho Page (để nối với số liệu Facebook). */
export function appMetas(posts, pid) {
  return (posts || []).filter((x) => (x.pageIds || []).includes(String(pid))).map((x) => {
    const r = x.results?.[pid] || {};
    return { appPostId: x.id, fbId: r.fbId ? String(r.fbId) : "", url: r.url || "", head: norm(x.text).slice(0, 60), len: String(x.text || "").length,
      brain: !!x.brain, pillar: x.pillar || "", format: x.needsVideo || x.hookVideo || x.format === "reel" ? "reel" : "post",
      topic: String(x.topic || "").slice(0, 200), experiment: !!x.experiment };
  });
}
/** Bài Facebook này là bài app nào? Theo mã bài, mã video (Reels), rồi tới đầu nội dung. */
export function matchAppPost(fp, metas) {
  const id = String(fp.id || ""), tail = id.includes("_") ? id.split("_")[1] : id;
  return metas.find((m) => m.fbId && (m.fbId === id || m.fbId === tail || m.fbId.endsWith(`_${tail}`)))
    || metas.find((m) => m.fbId && fp.url && String(fp.url).includes(m.fbId))
    || metas.find((m) => m.head.length >= 30 && norm(fp.message).startsWith(m.head))
    || null;
}

/* ------------------------------ ghi số liệu ------------------------------ */

/** Tạo các thao tác ghi cho một lần lấy số liệu (thuần, test được). */
export function snapshotOps(pid, ins, metas, now = Date.now()) {
  const ops = [], seenAt = new Date(now);
  for (const fp of ins.posts || []) {
    const t = Date.parse(fp.at);
    if (!fp.id || !t) continue;
    const m = matchAppPost(fp, metas) || {};
    const vp = vnParts(t), text = String(fp.message || "");
    const snap = { reach: fp.reach ?? null, paidReach: fp.paidReach ?? null, reactions: fp.reactions || 0, comments: fp.comments || 0, shares: fp.shares || 0, score: fp.score || 0, seenAt };
    const _id = `${pid}:${fp.id}`;
    ops.push({ updateOne: { filter: { _id }, upsert: true, update: {
      $set: { pageId: String(pid), postId: String(fp.id), at: new Date(t), date: vp.date, hour: vp.hour, weekday: vp.weekday, kind: fp.kind || "text", url: fp.url || "",
        text: text.slice(0, 300), len: m.len || text.length, question: /\?/.test(text.slice(-160)),
        brain: !!m.brain, pillar: m.pillar || "", format: m.format || (fp.kind === "reel" ? "reel" : "post"), topic: m.topic || "", experiment: !!m.experiment, appPostId: m.appPostId || "",
        latest: snap, lastSeen: seenAt },
      $setOnInsert: { firstSeen: seenAt } } } });
    const age = now - t;
    if (age >= 36 * 3600_000) ops.push({ updateOne: { filter: { _id, m48: { $exists: false } }, update: { $set: { m48: { ...snap, late: age > 4 * DAY } } } } });
    if (age >= 6 * DAY) ops.push({ updateOne: { filter: { _id, m7d: { $exists: false } }, update: { $set: { m7d: { ...snap, late: age > 10 * DAY } } } } });
  }
  return ops;
}
/** Người theo dõi mới / tiếp cận theo ngày. Ngày của Facebook có end_time = nửa đêm SAU ngày đó → lùi 1 ngày. */
export function dayOps(pid, ins) {
  const by = {};
  const add = (metric, key) => {
    for (const v of ins.metrics?.[metric]?.series || []) {
      if (!v.date) continue;
      const x = new Date(`${v.date}T00:00:00Z`); x.setUTCDate(x.getUTCDate() - 1);
      const d = x.toISOString().slice(0, 10);
      (by[d] ||= {})[key] = Number(v.value) || 0;
    }
  };
  add("page_daily_follows_unique", "follows");
  add("page_impressions_unique", "reach");
  return Object.entries(by).map(([date, v]) => ({ updateOne: { filter: { _id: `${pid}:${date}` }, upsert: true, update: { $set: { pageId: String(pid), date, ...v } } } }));
}

/** Lưu một lần lấy số liệu. Trả số bài đã ghi, hoặc null khi trí nhớ tắt. */
export async function recordInsights(pid, ins, metas, now = Date.now()) {
  const d = await db();
  if (!d) return null;
  const ops = snapshotOps(pid, ins, metas, now), days = dayOps(pid, ins);
  if (ops.length) await d.collection("brain_posts").bulkWrite(ops, { ordered: true });
  if (days.length) await d.collection("brain_days").bulkWrite(days, { ordered: false });
  return (ins.posts || []).length;
}

export async function loadPosts(pid, { days = WINDOW_DAYS + 30, now = Date.now() } = {}) {
  const d = await db();
  if (!d) return [];
  return d.collection("brain_posts").find({ pageId: String(pid), at: { $gte: new Date(now - days * DAY) } }).sort({ at: -1 }).limit(2000).toArray();
}
export async function loadDays(pid, { days = WINDOW_DAYS + 30, now = Date.now() } = {}) {
  const d = await db();
  if (!d) return [];
  const since = new Date(now - days * DAY).toISOString().slice(0, 10);
  return d.collection("brain_days").find({ pageId: String(pid), date: { $gte: since } }).toArray();
}
export async function savePlaybook(pid, doc) {
  const d = await db();
  if (!d) return null;
  await d.collection("brain_playbook").insertOne({ pageId: String(pid), ...doc, at: new Date(doc.at || Date.now()) });
  return true;
}
export async function playbookHistory(pid, limit = 12) {
  const d = await db();
  if (!d) return [];
  return d.collection("brain_playbook").find({ pageId: String(pid) }, { projection: { facts: 0 } }).sort({ at: -1 }).limit(limit).toArray();
}
export async function saveRefInsight(pid, ref) {
  const d = await db();
  if (!d) return null;
  await d.collection("brain_ref_insights").insertOne({ pageId: String(pid), at: new Date(ref.at || Date.now()), text: ref.text, pages: ref.pages || [] });
  return true;
}

/* ------------------------------- chấm điểm ------------------------------- */

/** Số liệu dùng để chấm: bản 7 ngày nếu có, không thì bản mới nhất. */
const valueOf = (doc) => doc.m7d || doc.latest || {};
const ageDays = (doc, now) => (now - new Date(doc.at).getTime()) / DAY;

/**
 * Chấm từng bài theo mục tiêu theo dõi + tiếp cận, so với mức bình thường của Page quanh lúc đăng (±21 ngày).
 *  - reachLift: tiếp cận / tiếp cận trung vị các bài xung quanh (không có tiếp cận thì dùng điểm tương tác).
 *  - followLift: người theo dõi mới ngày đăng + hôm sau, chia cho các bài cùng khung theo tỷ lệ tiếp cận (ước tính).
 *  - lift = 0.7 × reachLift + 0.3 × followLift (1.0 = đúng mức bình thường của Page).
 * Bài có tiếp cận trả phí, hoặc tiếp cận vọt > 8 lần mà tương tác/tiếp cận rất thấp, bị coi là chạy quảng cáo và bỏ qua.
 */
export function scorePosts(docs, days = [], now = Date.now(), { windowDays = WINDOW_DAYS } = {}) {
  const ok = docs.filter((x) => ageDays(x, now) >= MIN_AGE_DAYS && ageDays(x, now) <= windowDays);
  const follows = Object.fromEntries(days.filter((d) => d.follows != null).map((d) => [d.date, d.follows]));
  // Chia người theo dõi mới của mỗi ngày cho các bài đăng ngày đó và hôm trước, theo tiếp cận.
  const share = {};
  for (const date of Object.keys(follows)) {
    const prev = new Date(`${date}T00:00:00Z`); prev.setUTCDate(prev.getUTCDate() - 1);
    const pd = prev.toISOString().slice(0, 10);
    const inWin = ok.filter((x) => x.date === date || x.date === pd);
    const tot = inWin.reduce((s, x) => s + (valueOf(x).reach || 1), 0);
    for (const x of inWin) share[x._id] = (share[x._id] || 0) + (follows[date] * (valueOf(x).reach || 1)) / (tot || 1);
  }
  const hasFollowData = (x) => follows[x.date] != null || follows[nextDate(x.date)] != null;
  const base = ok.map((x) => {
    const v = valueOf(x);
    return { doc: x, t: new Date(x.at).getTime(), reach: v.reach ?? null, paidReach: v.paidReach ?? null, score: v.score || 0,
      follows: hasFollowData(x) ? r2(share[x._id] || 0) : null };
  });
  const out = [];
  for (const b of base) {
    let near = base.filter((o) => o !== b && Math.abs(o.t - b.t) <= 21 * DAY);
    if (near.length < 3) near = base.filter((o) => o !== b);
    const bReach = median(near.map((o) => o.reach)), bScore = median(near.map((o) => o.score)), bFollow = median(near.map((o) => o.follows));
    let paid = (b.paidReach || 0) > 0;
    if (!paid && b.reach != null && bReach && b.reach > 8 * bReach) {
      const rate = b.score / Math.max(1, b.reach), bRate = median(near.map((o) => (o.reach ? o.score / o.reach : null)));
      if (bRate && rate < 0.3 * bRate) paid = true;
    }
    let reachLift = null;
    if (b.reach != null && bReach) reachLift = Math.min(LIFT_CAP, b.reach / bReach);
    else if (bScore != null) reachLift = Math.min(LIFT_CAP, b.score / Math.max(1, bScore));
    const followLift = b.follows != null && bFollow ? Math.min(LIFT_CAP, b.follows / bFollow) : null;
    const lift = paid || reachLift == null ? null : followLift == null ? reachLift : 0.7 * reachLift + 0.3 * followLift;
    out.push({ ...b.doc, reach: b.reach, score: b.score, follows: b.follows, paid, reachLift: r2(reachLift), followLift: r2(followLift), lift: r2(lift) });
  }
  return out;
}

/** Các nhóm so sánh: dạng bài, trụ cột, khung giờ, thứ, độ dài, kết bằng câu hỏi, bộ não soạn / tự đăng, thử nghiệm. */
const DIMS = [
  ["Dạng bài", (x) => (x.format === "reel" || x.kind === "reel" ? "Reels" : KIND_LABEL[x.kind] || x.kind)],
  ["Trụ cột", (x) => x.pillar || null],
  ["Khung giờ", (x) => hourBucket(x.hour)],
  ["Thứ", (x) => WEEKDAY_LABEL[x.weekday] ?? null],
  ["Độ dài", (x) => lengthBucket(x.len || 0)],
  ["Kết bài", (x) => (x.question ? "Có câu hỏi cuối bài" : "Không hỏi cuối bài")],
  ["Ai soạn", (x) => (x.brain ? "Bộ não soạn" : "Bạn tự đăng")],
];
/** Bằng chứng: mỗi nhóm đủ MIN_N bài → lift trung vị. Chỉ giữ chiều có ít nhất 2 nhóm để so. */
export function groupFacts(scored) {
  const ok = scored.filter((x) => x.lift != null);
  const facts = [];
  for (const [dim, fn] of DIMS) {
    const by = {};
    for (const x of ok) { const k = fn(x); if (k) (by[k] ||= []).push(x); }
    const groups = Object.entries(by).filter(([, a]) => a.length >= MIN_N).map(([label, a]) => ({
      dim, label, n: a.length, lift: r2(median(a.map((x) => x.lift))), reach: median(a.map((x) => x.reach)) == null ? null : Math.round(median(a.map((x) => x.reach))),
      follows: r2(median(a.map((x) => x.follows))) }));
    if (groups.length >= 2) facts.push(...groups.sort((a, b) => b.lift - a.lift));
  }
  return facts;
}

/**
 * Bộ não có tiến bộ không: lift trung vị của bài bộ não soạn đã đủ số liệu trong 7 ngày gần nhất
 * (đăng 3–10 ngày trước) so với 4 tuần trước đó; kèm người theo dõi mới 7 ngày so với 7 ngày trước.
 */
export function progress(scored, days = [], now = Date.now()) {
  const inAge = (x, a, b) => { const d = ageDays(x, now); return d >= a && d < b; };
  const brain = scored.filter((x) => x.brain && x.lift != null);
  const recent = brain.filter((x) => inAge(x, MIN_AGE_DAYS, MIN_AGE_DAYS + 7)), before = brain.filter((x) => inAge(x, MIN_AGE_DAYS + 7, MIN_AGE_DAYS + 35));
  const allRecent = scored.filter((x) => x.lift != null && inAge(x, MIN_AGE_DAYS, MIN_AGE_DAYS + 7));
  const sumDays = (a, b) => {
    const from = new Date(now - b * DAY).toISOString().slice(0, 10), to = new Date(now - a * DAY).toISOString().slice(0, 10);
    const v = days.filter((d) => d.follows != null && d.date > from && d.date <= to);
    return v.length ? v.reduce((s, d) => s + d.follows, 0) : null;
  };
  const out = { recent: { n: recent.length, lift: r2(median(recent.map((x) => x.lift))) }, before: { n: before.length, lift: r2(median(before.map((x) => x.lift))) },
    pageRecent: { n: allRecent.length, lift: r2(median(allRecent.map((x) => x.lift))) }, follows7: sumDays(1, 8), followsPrev7: sumDays(8, 15), text: "" };
  const pct = (x) => `${Math.round(x * 100)}%`;
  const parts = [];
  if (out.recent.n) parts.push(`Bài bộ não tuần qua đạt ${pct(out.recent.lift)} mức bình thường của Page (${out.recent.n} bài)${out.before.n ? `, 4 tuần trước ${pct(out.before.lift)} (${out.before.n} bài)` : ""}`);
  else parts.push("Tuần qua chưa có bài bộ não nào đủ 3 ngày để chấm");
  if (out.follows7 != null) parts.push(`+${out.follows7} người theo dõi 7 ngày${out.followsPrev7 != null ? ` (7 ngày trước +${out.followsPrev7})` : ""}`);
  out.text = parts.join(" · ");
  return out;
}

/** Dòng bằng chứng đưa cho AI. */
export const factLines = (facts) => facts.map((f) => `- ${f.dim} · ${f.label}: ${f.n} bài, đạt ${Math.round(f.lift * 100)}% mức bình thường${f.reach != null ? `, tiếp cận TB ${f.reach}` : ""}${f.follows != null ? `, ~${f.follows} theo dõi mới/bài` : ""}`).join("\n");

/** Kiểm quy tắc AI trả về: bỏ quy tắc bị bạn xoá, quy tắc từ Page mà ít hơn MIN_N bài, cắt độ dài, tối đa 12. */
export function cleanRules(rules, blocked = []) {
  const bl = blocked.map(norm).filter(Boolean);
  const seen = new Set();
  return (Array.isArray(rules) ? rules : []).map((r) => ({
    text: String(r?.text || "").trim().slice(0, 220), evidence: String(r?.evidence || "").trim().slice(0, 220),
    n: Math.max(0, Math.round(Number(r?.n) || 0)), confidence: ["cao", "vua", "thap"].includes(r?.confidence) ? r.confidence : "thap",
    source: r?.source === "doi-thu" ? "doi-thu" : "page",
  })).filter((r) => r.text && !seen.has(norm(r.text)) && seen.add(norm(r.text))
    && !bl.some((b) => norm(r.text).includes(b) || b.includes(norm(r.text)))
    && (r.source === "doi-thu" || r.n >= MIN_N)).slice(0, 12);
}

/** Đoạn sổ tay đưa vào lời nhắc lên ý tưởng bài. */
export function playbookPrompt(pb) {
  if (!pb?.rules?.length) return "";
  const conf = { cao: "chắc", vua: "khá chắc", thap: "chưa chắc" };
  return `SỔ TAY BÀI HỌC CỦA PAGE (rút từ kết quả thật về tiếp cận và người theo dõi; ưu tiên làm theo quy tắc "chắc", quy tắc "chưa chắc" chỉ là gợi ý):
${pb.rules.map((r) => `- [${conf[r.confidence]}${r.source === "doi-thu" ? ", từ page tham khảo" : ""}] ${r.text}${r.evidence ? ` (${r.evidence})` : ""}`).join("\n")}`;
}
