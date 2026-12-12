import { getDb, saveDb, log } from "./store.js";
import { withReader, readers } from "./pool.js";
import { id, nowIso } from "./util.js";
import { readPagePosts, readThreadsPosts, readInstagramPosts } from "./browser.js";
import { enqueueTask } from "./publisher.js";
import { checkQuota, useQuota, agentSettings } from "./agent.js";
import * as revid from "./revid.js";
import * as tasks from "./tasks.js";
import { mongo, mongoUrl } from "./mongo.js";
import { normalizeSourceUrl } from "./cover.js";
import { normalizeThreadsSource } from "./threads.js";
import { normalizeIgSource } from "./instagram.js";

/**
 * Theo dõi đối thủ / KOL: chỉ dành cho TRANG CÔNG KHAI của doanh nghiệp, thương hiệu hoặc người
 * của công chúng đăng bài để kinh doanh (fanpage, KOL) — không dùng để theo dõi cá nhân bình thường.
 * Không đọc danh sách bạn bè, nhóm hay hoạt động riêng của ai: chỉ đọc bài họ tự đăng công khai.
 *
 * Mỗi đối thủ có thể gồm fanpage Facebook, @Threads, @Instagram. Tool đọc bài (chữ, giờ đăng,
 * lượt tương tác), lưu MongoDB (socialai.rival_posts), thống kê nhịp đăng / giờ đăng / bài nổi bật
 * và AI phân tích chiến lược nội dung (socialai.rival_reports).
 */
const AUTO_EVERY = 24 * 3600_000; // đối thủ không cần quét dày: 1 lần/ngày
const headless = () => getDb().settings.browserHeadless !== false;
const dayKey = (d = new Date()) => d.toLocaleDateString("sv-SE");
const PF = { facebook: "Facebook", threads: "Threads", instagram: "Instagram" };

function db() {
  const d = getDb();
  d.rivals ||= [];
  return d;
}
const rival = (rid) => {
  const r = db().rivals.find((x) => x.id === rid);
  if (!r) throw new Error("không tìm thấy đối thủ");
  return r;
};

/** Chuẩn hoá các kênh của một đối thủ. Trang Facebook phải là link trang (không phải nhóm / bài). */
export function cleanChannels({ facebook = "", threads = "", instagram = "" } = {}) {
  const out = {};
  if (String(facebook).trim()) out.facebook = normalizeSourceUrl(facebook);
  if (String(threads).trim()) {
    const t = normalizeThreadsSource(String(threads).trim().replace(/^(?!@|#|https?:|www\.|threads\.)/i, "@"));
    if (t.kind !== "user") throw new Error("Threads: nhập @tên tài khoản của đối thủ, không phải hashtag");
    out.threads = t.url;
  }
  if (String(instagram).trim()) {
    const g = normalizeIgSource(String(instagram).trim().replace(/^(?!@|#|https?:|www\.|instagram\.)/i, "@"));
    if (g.kind !== "user") throw new Error("Instagram: nhập @tên tài khoản của đối thủ, không phải hashtag");
    out.instagram = g.url;
  }
  if (!Object.keys(out).length) throw new Error("nhập ít nhất một kênh: fanpage Facebook, @Threads hoặc @Instagram");
  return out;
}

export function listRivals() {
  return db().rivals;
}

export function addRival({ name = "", note = "", confirmPublic = false, ...ch } = {}) {
  if (!confirmPublic) throw new Error("chỉ theo dõi trang công khai của doanh nghiệp / KOL — tick ô xác nhận trước khi thêm");
  const channels = cleanChannels(ch);
  if (db().rivals.some((r) => Object.values(r.channels).some((u) => Object.values(channels).includes(u)))) throw new Error("kênh này đã có trong danh sách đối thủ");
  const r = { id: id("rv"), name: String(name).trim().slice(0, 80) || Object.values(channels)[0].replace(/^https:\/\/www\.[^/]+\//, "").replace(/\/$/, ""), note: String(note).trim().slice(0, 200), channels, auto: true, createdAt: nowIso(), lastScanAt: null, errors: {} };
  db().rivals.push(r);
  saveDb();
  log("info", `Đối thủ: thêm ${r.name}`);
  return r;
}

export function updateRival(rid, patch = {}) {
  const r = rival(rid);
  if (patch.name !== undefined) r.name = String(patch.name).trim().slice(0, 80) || r.name;
  if (patch.note !== undefined) r.note = String(patch.note).trim().slice(0, 200);
  if (patch.auto !== undefined) r.auto = Boolean(patch.auto);
  if (["facebook", "threads", "instagram"].some((k) => patch[k] !== undefined)) r.channels = cleanChannels({ ...Object.fromEntries(Object.entries(r.channels)), ...patch });
  saveDb();
  return r;
}

export function removeRival(rid) {
  rival(rid);
  db().rivals = db().rivals.filter((x) => x.id !== rid);
  saveDb();
  return { ok: true }; // bài đã lưu trong MongoDB vẫn giữ
}

/* ------------------------------ MongoDB ------------------------------ */
let indexed = null;
async function col(name = "rival_posts") {
  const db0 = await mongo();
  indexed ||= Promise.all([
    db0.collection("rival_posts").createIndexes([{ key: { key: 1 }, unique: true }, { key: { rivalId: 1, postedAt: -1 } }, { key: { rivalId: 1, score: -1 } }]),
    db0.collection("rival_reports").createIndex({ rivalId: 1, at: -1 }),
  ]).catch((e) => { indexed = null; throw e; });
  await indexed;
  return db0.collection(name);
}

/** Điểm tương tác: cảm xúc/like + 2×bình luận + 3×chia sẻ. */
export const engagement = (p) => (Number(p.likes) || 0) + 2 * (Number(p.comments) || 0) + 3 * (Number(p.shares) || 0);
export const rivalPostKey = (pf, url) => `${pf}:${String(url || "").match(/\/(?:post|p|reel|posts|videos)\/([\w-]+)/)?.[1] || String(url || "").match(/(?:story_fbid|fbid)=(\w+)/)?.[1] || url}`;

async function savePosts(r, pf, posts) {
  const c = await col();
  const now = new Date();
  let added = 0;
  for (const p of posts) {
    const text = String(p.text || "").trim();
    if (!p.url || !text) continue;
    const t = p.postedAt || p.time;
    const posted = t ? new Date(t) : null;
    const ok = posted && !Number.isNaN(posted.getTime());
    const m = { likes: p.reactions ?? p.likes ?? null, comments: p.comments ?? null, shares: p.shares ?? null };
    const res = await c.updateOne(
      { key: rivalPostKey(pf, p.url) },
      {
        $setOnInsert: { key: rivalPostKey(pf, p.url), rivalId: r.id, platform: pf, url: p.url, text, firstSeen: now },
        // Ngày giờ đăng, tương tác và ảnh cập nhật mỗi lần thấy lại (tương tác tăng dần theo thời gian).
        $set: {
          lastSeen: now, image: p.image || "",
          ...(ok ? { postedAt: posted, day: dayKey(posted), hour: posted.getHours(), weekday: posted.getDay() } : {}),
          ...Object.fromEntries(Object.entries(m).filter(([, v]) => v != null)),
          score: engagement(m),
        },
      },
      { upsert: true },
    );
    if (res.upsertedCount) added++;
  }
  return added;
}

export async function mongoInfo() {
  try { return { ok: true, url: mongoUrl(), db: "socialai", posts: await (await col()).estimatedDocumentCount() }; }
  catch (e) { return { ok: false, url: mongoUrl(), error: e.message }; }
}

/* ------------------------------ quét ------------------------------ */
const progress = new Map();

/**
 * full = quét lùi cả năm: cuộn sâu tới khi gặp bài cũ hơn 365 ngày (tối đa ~300 bài/kênh,
 * mất khoảng 5–15 phút mỗi kênh). Thường chỉ cần làm 1 lần, sau đó tự quét mỗi ngày giữ dữ liệu đầy.
 */
export function scanRival(rid, { full = false } = {}) {
  const r = rival(rid);
  if (progress.has(rid)) throw new Error("đối thủ này đang được quét");
  const d = db();
  const pick = (pf) => readers(pf)[0] || null;
  const read = (pf, fn) => withReader(pf, "", fn, { anonymous: pf !== "facebook", label: `Đối thủ ${r.name}` });
  const steps = Object.entries(r.channels).map(([pf, url]) => ({
    pf, url,
    run: () => {
      const until = full ? new Date(Date.now() - 365 * 86400_000) : null;
      const o = (limit, deepLimit, rounds) => ({ headless: headless(), ...(full ? { limit: deepLimit, rounds, until } : { limit }) });
      return pf === "facebook" ? read("facebook", (a) => readPagePosts(a, url, o(15, 300, 150)))
        : pf === "threads" ? read("threads", (a) => readThreadsPosts(a, url, o(15, 300, 150)))
          : read("instagram", (a) => readInstagramPosts(a, url, o(12, 150, 60)));
    },
  }));
  if (r.channels.facebook && !pick("facebook")) throw new Error("cần một tài khoản Facebook đã đăng nhập để đọc fanpage");
  const pr = { step: 0, total: steps.length, full, label: "Đang chờ tới lượt…", found: 0, added: 0 };
  progress.set(rid, pr);
  const done = (async () => {
    try {
      await col();
      r.errors = {};
      for (const s of steps) {
        pr.step++; pr.label = `Đọc ${PF[s.pf]}${full ? " — quét lùi cả năm, vài phút mỗi kênh" : ""}`;
        try {
          let posts = await new Promise((res, rej) => enqueueTask(() => s.run().then(res, rej)));
          if (s.pf !== "facebook") { const h = s.url.match(/\/@?([\w.]+)\/?$/)?.[1]?.toLowerCase(); posts = posts.filter((p) => !p.author || String(p.author).toLowerCase() === h); }
          pr.found += posts.length;
          pr.added += await savePosts(r, s.pf, posts);
          if (!posts.length) r.errors[s.pf] = "không đọc được bài nào — trang có thể cần đăng nhập hoặc link sai";
        } catch (e) { r.errors[s.pf] = e.message; }
      }
      Object.assign(r, { lastScanAt: nowIso(), lastFound: pr.found, lastAdded: pr.added });
      log("info", `Đối thủ ${r.name}${full ? " (quét cả năm)" : ""}: đọc ${pr.found} bài, ${pr.added} bài mới`);
      return { found: pr.found, added: pr.added, errors: r.errors };
    } finally {
      progress.delete(rid);
      saveDb();
    }
  })();
  done.catch((e) => log("error", `Đối thủ ${r.name}: ${e.message}`));
  return { started: true, steps: steps.length, done };
}

export async function rivalsState() {
  return { rivals: db().rivals.map((r) => ({ ...r, progress: progress.get(r.id) || null })), mongo: await mongoInfo() };
}

/* ------------------------------ thống kê ------------------------------ */
/** Nhịp đăng theo tuần (8 tuần), bản đồ giờ đăng (thứ × giờ), tương tác trung bình, bài nổi bật. */
export async function rivalStats(rid, { days = 60 } = {}) {
  rival(rid);
  const c = await col();
  const from = new Date(); from.setDate(from.getDate() - Number(days || 60));
  const posts = await c.find({ rivalId: rid, postedAt: { $gte: from } }).project({ _id: 0 }).toArray();
  const undated = await c.countDocuments({ rivalId: rid, postedAt: { $exists: false } });
  const weeks = new Map();
  const heat = Array.from({ length: 7 }, () => Array(24).fill(0));
  const byPf = {};
  for (const p of posts) {
    const d = new Date(p.postedAt);
    const monday = new Date(d); monday.setDate(d.getDate() - ((d.getDay() + 6) % 7));
    const wk = dayKey(monday);
    weeks.set(wk, (weeks.get(wk) || 0) + 1);
    heat[p.weekday ?? d.getDay()][p.hour ?? d.getHours()]++;
    const b = (byPf[p.platform] ||= { n: 0, score: 0 });
    b.n++; b.score += p.score || 0;
  }
  const top = [...posts].sort((a, b) => (b.score || 0) - (a.score || 0)).slice(0, 10);
  // Nhịp đăng tính theo khoảng thời gian THẬT của các bài đã đọc (bài cũ nhất → nay),
  // không chia cho cả khoảng chọn — mỗi lượt quét chỉ đọc ~15 bài mới nhất.
  const oldest = posts.reduce((m, p) => Math.min(m, Date.parse(p.postedAt)), Date.now());
  const spanDays = Math.max(7, Math.round((Date.now() - oldest) / 86400_000));
  return {
    days: Number(days), total: posts.length, undated, spanDays, perWeekAvg: Number((posts.length / (spanDays / 7)).toFixed(1)),
    perWeek: [...weeks].sort().map(([week, n]) => ({ week, n })),
    heat,
    byPlatform: Object.entries(byPf).map(([pf, b]) => ({ platform: pf, label: PF[pf], posts: b.n, avgScore: Math.round(b.score / Math.max(1, b.n)) })),
    top,
  };
}

/* ------------------------------ AI phân tích ------------------------------ */
export async function buildRivalReport(rid, { days = 60 } = {}) {
  const r = rival(rid);
  const st = await rivalStats(rid, { days });
  const c = await col();
  const from = new Date(); from.setDate(from.getDate() - Number(days || 60));
  const posts = await c.find({ rivalId: rid, $or: [{ postedAt: { $gte: from } }, { postedAt: { $exists: false } }] }).sort({ score: -1 }).limit(50).toArray();
  if (!posts.length) throw new Error("chưa có bài nào của đối thủ này — bấm Quét trước");
  checkQuota(null, 0, 2);
  const brief = (await import("./javis.js")).context();
  const shorts = (await import("./threads.js")).shortsBrief();
  const DOW = ["CN", "T2", "T3", "T4", "T5", "T6", "T7"];
  const hot = [];
  st.heat.forEach((row, d) => row.forEach((n, h) => n && hot.push([n, `${DOW[d]} ${h}h`])));
  hot.sort((a, b) => b[0] - a[0]);
  const facts = `Tool đã đọc ${st.total} bài có ngày đăng, trải trong ${st.spanDays} ngày gần nhất (≈ ${st.perWeekAvg} bài/tuần trong khoảng đó; đây là các bài MỚI NHẤT tool đọc được, không phải toàn bộ lịch sử trang). Theo kênh: ${st.byPlatform.map((x) => `${x.label} ${x.posts} bài, tương tác TB ${x.avgScore}`).join("; ") || "—"}. Giờ đăng nhiều nhất: ${hot.slice(0, 5).map(([n, l]) => `${l} (${n})`).join(", ") || "chưa rõ"}.`;
  const list = posts.map((p, i) => `[${i + 1}] ${PF[p.platform]} ${p.day || "?"}${p.hour != null ? ` ${p.hour}h` : ""} — ❤${p.likes ?? "?"} 💬${p.comments ?? "?"} ↗${p.shares ?? "?"}: ${p.text.replace(/\s+/g, " ").slice(0, 400)}`).join("\n\n");
  const M = await import("./models.js");
  const { text, credits } = await revid.chat([
    { role: "system", content: `Bạn là chuyên viên phân tích đối thủ cạnh tranh trên mạng xã hội. Phân tích chiến lược nội dung CÔNG KHAI của "${r.name}"${r.note ? ` (${r.note})` : ""} từ các bài họ đã đăng (xếp theo tương tác cao → thấp) và số liệu dưới đây. Viết tiếng Việt, ngắn gọn cho chủ doanh nghiệp, đúng các mục (tiêu đề "## ", gạch đầu dòng "- "):
## Tóm tắt
## Nhịp đăng & giờ đăng
## Chủ đề / định dạng ăn khách nhất
## Họ đang bán gì, giá, lời kêu gọi
## Điểm yếu / khoảng trống bạn có thể chiếm
## Việc bạn nên làm tuần này
Trích bài bằng [n]. Chỉ dựa vào dữ liệu, không bịa số. Không bình luận đời tư của ai — chỉ nói về nội dung kinh doanh.

Số liệu: ${facts}${brief ? `\n\nDoanh nghiệp của người đọc:\n${brief.slice(0, 2000)}` : ""}${shorts ? `\n\nKênh YouTube của người đọc:\n${shorts.slice(0, 1200)}` : ""}` },
    { role: "user", content: `${posts.length} bài:\n\n${list}` },
  ], await M.resolveChat(agentSettings().model));
  useQuota(null, 0, credits);
  const rep = { rivalId: rid, rivalName: r.name, days: Number(days), range: `${days} ngày gần nhất`, day: dayKey(), at: new Date(), postCount: posts.length, text: String(text).trim(), refs: posts.map((p, i) => ({ n: i + 1, url: p.url, author: `${PF[p.platform]} · ❤${p.likes ?? "?"} 💬${p.comments ?? "?"}`, groupName: "" })) };
  await (await col("rival_reports")).insertOne({ ...rep });
  r.lastReportAt = nowIso();
  saveDb();
  return rep;
}

export async function listRivalReports(rid, { limit = 10 } = {}) {
  const items = await (await col("rival_reports")).find({ rivalId: rid }).sort({ at: -1 }).limit(Math.min(30, Number(limit) || 10)).toArray();
  return { items: items.map(({ _id, ...x }) => x) };
}

/** Bài đối thủ app thấy lần đầu từ mốc since (ms), mới nhất trước — dùng cho Workflow "Đối thủ có bài mới". */
export async function rivalRecentPosts({ rivalIds = [], since = 0, limit = 40 } = {}) {
  const c = await col();
  const q = { firstSeen: { $gte: new Date(Number(since) || 0) } };
  if (rivalIds.length) q.rivalId = { $in: rivalIds };
  const posts = await c.find(q).sort({ firstSeen: -1 }).limit(Math.min(100, Number(limit) || 40)).project({ _id: 0 }).toArray();
  const names = Object.fromEntries(db().rivals.map((r) => [r.id, r.name]));
  return posts.map((p) => ({ rivalId: p.rivalId, rivalName: names[p.rivalId] || "?", platform: PF[p.platform] || p.platform, url: p.url, text: p.text, score: p.score || 0, postedAt: p.postedAt ? new Date(p.postedAt).toISOString() : null }));
}

/**
 * Bài tương tác cao nhất của mỗi page tham khảo trong `days` ngày (dùng cho bộ não Fanpage học
 * page tương tự). Trả về theo từng page để AI so được page nào làm gì.
 */
export async function topRivalPosts(rivalIds = [], { days = 60, perRival = 8 } = {}) {
  const ids = rivalIds.filter((x) => db().rivals.some((r) => r.id === x));
  if (!ids.length) return [];
  const c = await col();
  const from = new Date(); from.setDate(from.getDate() - Number(days || 60));
  const out = [];
  for (const rid of ids) {
    const r = rival(rid);
    const posts = await c.find({ rivalId: rid, $or: [{ postedAt: { $gte: from } }, { postedAt: { $exists: false } }] })
      .sort({ score: -1 }).limit(Math.min(20, Number(perRival) || 8)).project({ _id: 0 }).toArray();
    out.push({ rivalId: rid, name: r.name, note: r.note || "", posts: posts.map((p) => ({ platform: PF[p.platform] || p.platform, url: p.url, text: p.text, likes: p.likes ?? null, comments: p.comments ?? null, shares: p.shares ?? null, score: p.score || 0, day: p.day || "", hour: p.hour ?? null })) });
  }
  return out;
}

async function autoTick() {
  for (const r of db().rivals) {
    if (!r.auto || progress.has(r.id)) continue;
    if (r.lastScanAt && Date.now() - Date.parse(r.lastScanAt) < AUTO_EVERY) continue;
    try { await scanRival(r.id).done; } catch (e) { log("error", `Đối thủ ${r.name}: ${e.message}`); }
  }
}

export function startRivals() {
  tasks.registerTicker("rivals", 60 * 60_000, () => autoTick().catch(() => {}));
}
