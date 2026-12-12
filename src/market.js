import { getDb, saveDb, log } from "./store.js";
import { withReader } from "./pool.js";
import { id, nowIso } from "./util.js";
import { readGroupFeed, searchGroupPosts, searchAllPosts } from "./browser.js";
import { enqueueTask } from "./publisher.js";
import { checkQuota, useQuota, agentSettings } from "./agent.js";
import * as revid from "./revid.js";
import * as tasks from "./tasks.js";
import { mongo, mongoStatus } from "./mongo.js";

/**
 * Radar nhóm (nghiên cứu thị trường): theo dõi bài mới trong các nhóm Facebook
 * theo từ khoá (vd "vibe code"), lưu vào MongoDB cục bộ, rồi AI tổng hợp
 * "hôm nay thị trường có gì mới".
 *
 * Cấu hình chủ đề nằm trong db.json (d.market.topics). Bài và báo cáo nằm trong
 * MongoDB: socialai.market_posts (mỗi bài 1 lần, theo url) và socialai.market_reports.
 * Chỉ ĐỌC — không bình luận, không bấm gì trong nhóm.
 */
const MAX_GROUPS = 15, MAX_KW = 6;
const headless = () => getDb().settings.browserHeadless !== false;
const fold = (s) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/đ/g, "d").replace(/Đ/g, "D").toLowerCase();
const dayKey = (d = new Date()) => d.toLocaleDateString("sv-SE"); // YYYY-MM-DD theo giờ máy
const progress = new Map(); // topicId -> { step, total, found, added }

function db() {
  const d = getDb();
  d.market ||= {};
  d.market.topics ||= [];
  return d;
}
const topic = (tid) => {
  const t = db().market.topics.find((x) => x.id === tid);
  if (!t) throw new Error("không tìm thấy chủ đề");
  return t;
};
const fbAccounts = () => db().accounts.filter((a) => a.platform === "facebook" && a.cookies && Object.keys(a.cookies).length);

function clean(input, prev = {}) {
  const name = String(input.name ?? prev.name ?? "").trim().slice(0, 80);
  const keywords = [...new Set((Array.isArray(input.keywords) ? input.keywords : String(input.keywords ?? (prev.keywords || []).join(",")).split(/[,\n]/)).map((k) => String(k).trim()).filter(Boolean))].slice(0, MAX_KW);
  if (!keywords.length) throw new Error("nhập ít nhất một từ khoá");
  const groups = (Array.isArray(input.groups) ? input.groups : prev.groups || [])
    .map((g) => ({ id: String(g.id || "").replace(/[^\w.-]/g, ""), name: String(g.name || g.id || "").slice(0, 120) }))
    .filter((g) => g.id)
    .slice(0, MAX_GROUPS);
  if (!fbAccounts().length) throw new Error("cần ít nhất một tài khoản Facebook đã đăng nhập để đọc nhóm");
  // "" = tự xoay vòng giữa các tài khoản đọc
  const accountId = input.accountId === "" || fbAccounts().some((a) => a.id === input.accountId) ? input.accountId : prev.accountId || "";
  const everyHours = Math.min(24, Math.max(2, parseInt(input.everyHours ?? prev.everyHours ?? 6, 10) || 6));
  return { name: name || keywords[0], keywords, groups, accountId, auto: Boolean(input.auto ?? prev.auto ?? false), everyHours };
}

export async function marketState() {
  const d = db();
  return { topics: d.market.topics.map((t) => ({ ...t, progress: progress.get(t.id) || null })), mongo: await mongoStatus() };
}

export function addTopic(input) {
  const t = { id: id("mt"), ...clean(input), createdAt: nowIso(), lastScanAt: null, error: "" };
  db().market.topics.push(t);
  saveDb();
  log("info", `Radar nhóm: thêm chủ đề "${t.name}" (${t.keywords.join(", ")})`);
  return t;
}
export function updateTopic(tid, patch) {
  const t = topic(tid);
  Object.assign(t, clean(patch, t));
  saveDb();
  return t;
}
export function removeTopic(tid) {
  topic(tid);
  db().market.topics = db().market.topics.filter((x) => x.id !== tid);
  saveDb();
  return { ok: true }; // bài đã lưu trong MongoDB vẫn giữ để tra cứu sau
}

/** Chạy 1 lượt đọc trình duyệt qua hàng chờ chung (không mở 2 trình duyệt cùng lúc). */
const queued = (fn) => new Promise((resolve, reject) => enqueueTask(() => fn().then(resolve, reject)));

const matchKw = (text, kws) => kws.filter((k) => fold(text).includes(fold(k)));
const groupIdOf = (url) => url.match(/\/groups\/([^/]+)\//)?.[1] || "";
/** Một bài = một mã bài (link nhóm có thể là tên hoặc số, cùng một bài). */
const postKey = (url) => url.match(/\/(?:posts|permalink)\/(\w+)/)?.[1] || url.match(/story_fbid=(\w+)/)?.[1] || url;

async function savePosts(t, posts, { via, requireMatch, group }) {
  const col = (await mongo()).collection("market_posts");
  let added = 0;
  const now = new Date();
  for (const p of posts) {
    const text = String(p.text || "").trim();
    if (!p.url || !text) continue;
    let kws = matchKw(`${text} ${p.imgAlt || ""}`, t.keywords);
    if (!kws.length) { if (requireMatch) continue; kws = requireMatch === false && via.kw ? [via.kw] : []; }
    const gid = group?.id || groupIdOf(p.url);
    // "Ngày" của bài = ngày đăng thật (nếu đọc được), không thì ngày tool thấy bài.
    const posted = p.postedAt ? new Date(p.postedAt) : null;
    const r = await col.updateOne(
      { key: postKey(p.url) },
      {
        $setOnInsert: { key: postKey(p.url), url: p.url, text, author: p.author || "", image: p.image || "", groupId: gid, groupName: group?.name || "", firstSeen: now, postedAt: posted, day: dayKey(posted || now), ...(posted ? {} : { dateUnknown: true }) },
        $set: { lastSeen: now },
        $addToSet: { topicIds: t.id, keywords: { $each: kws }, via: via.kind },
      },
      { upsert: true },
    );
    if (r.upsertedCount) added++;
  }
  return added;
}

/**
 * Quét một chủ đề: mỗi nhóm đọc bài mới nhất + tìm theo từng từ khoá. Không có nhóm → tìm trên toàn Facebook.
 * year (vd 2026) = QUÉT CẢ NĂM: cuộn sâu dòng thời gian nhóm tới khi qua ngày 1/1 của năm đó,
 * và tìm theo từ khoá với bộ lọc "Ngày đăng: năm …" của Facebook. Chạy lâu (vài phút mỗi bước).
 */
export const YEAR_DEEP = { feedLimit: 400, searchLimit: 200, rounds: 80 };
export function scanTopic(tid, { year = null } = {}) {
  const t = topic(tid);
  if (progress.has(tid)) throw new Error("chủ đề này đang được quét");
  year = year ? Number(year) : null;
  if (year && !(year >= 2015 && year <= new Date().getFullYear())) throw new Error("năm không hợp lệ");
  const deep = year ? { year, rounds: YEAR_DEEP.rounds, since: new Date(year, 0, 1).toISOString() } : null;
  const fl = deep ? YEAR_DEEP.feedLimit : 20, gl = deep ? YEAR_DEEP.searchLimit : 10, al = deep ? YEAR_DEEP.searchLimit : 15;
  const pre = deep ? `[Cả năm ${year}] ` : "";
  if (!fbAccounts().length) throw new Error("cần ít nhất một tài khoản Facebook đã đăng nhập để đọc nhóm");
  const steps = [];
  if (t.groups.length) {
    for (const g of t.groups) {
      // Cả năm: bỏ bước đọc dòng thời gian (nhóm đông bài, cuộn vài phút vẫn chỉ tới tuần trước) —
      // tìm theo từ khoá có lọc "năm" mới rải được đủ các tháng.
      if (!deep) steps.push({ label: `Đọc bài mới: ${g.name}`, run: (acc) => readGroupFeed(acc, g.id, { limit: fl, headless: headless(), deep }), save: (ps) => savePosts(t, ps, { via: { kind: "feed" }, requireMatch: true, group: g }) });
      for (const kw of t.keywords) steps.push({ label: `${pre}Tìm "${kw}" trong ${g.name}`, run: (acc) => searchGroupPosts(acc, g.id, kw, { limit: gl, headless: headless(), deep }), save: (ps) => savePosts(t, ps, { via: { kind: "search", kw }, requireMatch: false, group: g }) });
    }
  } else {
    for (const kw of t.keywords) steps.push({ label: `${pre}Tìm "${kw}" trên Facebook`, run: (acc) => searchAllPosts(acc, kw, { limit: al, headless: headless(), deep }), save: (ps) => savePosts(t, ps, { via: { kind: "search", kw }, requireMatch: false }) });
  }
  const pr = { step: 0, total: steps.length, label: "Đang chờ tới lượt…", found: 0, added: 0, errors: [], year };
  progress.set(tid, pr);
  const done = (async () => {
    try {
      await mongo(); // báo lỗi sớm nếu MongoDB không chạy
      for (const s of steps) {
        pr.step++; pr.label = s.label;
        try {
          // Mỗi bước chọn tài khoản đọc riêng → việc được chia đều cho các tài khoản.
          const posts = await queued(() => withReader("facebook", t.accountId, s.run, { label: `Radar nhóm ${t.name}` }));
          pr.found += posts.length;
          pr.added += await s.save(posts);
        } catch (e) { pr.errors.push(`${s.label}: ${e.message}`); }
      }
      Object.assign(t, { lastScanAt: nowIso(), lastAdded: pr.added, error: pr.errors.length === steps.length ? pr.errors[0] : "" });
      if (year) t.yearScan = { year, at: nowIso(), found: pr.found, added: pr.added, errors: pr.errors.length };
      log("info", `Radar nhóm "${t.name}": đọc ${pr.found} bài, ${pr.added} bài mới`);
      return { found: pr.found, added: pr.added, errors: pr.errors };
    } catch (e) {
      t.error = e.message;
      throw e;
    } finally {
      progress.delete(tid);
      saveDb();
    }
  })();
  done.catch((e) => log("error", `Radar nhóm "${t.name}": ${e.message}`));
  return { started: true, steps: steps.length, done };
}

/** Mốc bắt đầu của một khoảng xem: số ngày gần đây, "year" = từ 1/1 năm nay, "2026" = cả năm 2026. */
export function periodStart(days, now = new Date()) {
  const v = String(days ?? "");
  if (v === "year") return dayKey(new Date(now.getFullYear(), 0, 1));
  if (/^\d{4}$/.test(v)) return `${v}-01-01`;
  const n = Number(v);
  if (!(n > 0)) return null;
  const since = new Date(now); since.setDate(since.getDate() - (n - 1));
  return dayKey(since);
}

/** Bài đã lưu (mới nhất trước). days = số ngày gần đây (0 = tất cả) hoặc "year". */
export async function listPosts({ topicId = "", days = 1, q = "", limit = 100 } = {}) {
  const col = (await mongo()).collection("market_posts");
  const f = {};
  if (topicId) f.topicIds = topicId;
  const from = periodStart(days);
  if (from) f.day = { $gte: from };
  if (q) f.$text = { $search: String(q).slice(0, 100) };
  const [items, total] = await Promise.all([
    col.find(f).sort({ day: -1, postedAt: -1, firstSeen: -1 }).limit(Math.min(500, Number(limit) || 100)).toArray(),
    col.countDocuments(f),
  ]);
  return { total, items: items.map(({ _id, ...x }) => x) };
}

/** AI tổng hợp bài mới trong ngày của một chủ đề → lưu vào market_reports. */
export async function buildReport(tid, { days = 1, kind = "" } = {}) {
  const shorts = kind === "shorts";
  const t = topic(tid);
  const db0 = await mongo();
  const isYear = String(days) === "year";
  days = isYear ? "year" : [1, 3, 7, 30, 90].includes(Number(days)) ? Number(days) : 1;
  const day = dayKey();
  const from = periodStart(days);
  const range = isYear ? `từ đầu năm ${new Date().getFullYear()} (${from} → ${day})` : days === 1 ? `hôm nay (${day})` : `${days} ngày gần nhất (${from} → ${day})`;
  // Khoảng dài: lấy rải đều theo tháng (mỗi tháng tối đa vài bài) để AI thấy cả diễn biến, không chỉ tuần cuối.
  let posts;
  if (isYear || days >= 30) {
    const all = await db0.collection("market_posts").find({ topicIds: tid, day: { $gte: from } }).sort({ day: -1, postedAt: -1 }).limit(3000).toArray();
    const byMonth = new Map();
    for (const p of all) { const m = p.day.slice(0, 7); if (!byMonth.has(m)) byMonth.set(m, []); byMonth.get(m).push(p); }
    const per = Math.max(6, Math.floor(120 / Math.max(1, byMonth.size)));
    posts = [...byMonth.values()].flatMap((list) => list.filter((p) => p.text.length > 60).slice(0, per)).slice(0, 120);
  } else {
    posts = await db0.collection("market_posts").find({ topicIds: tid, day: { $gte: from } }).sort({ day: -1, postedAt: -1 }).limit(60).toArray();
  }
  if (!posts.length) throw new Error(`${range} chưa có bài nào cho "${t.name}"${days === 1 ? " — thử báo cáo 7 ngày" : " — bấm Quét trước"}`);
  checkQuota(null, 0, 2);
  const brief = (await import("./javis.js")).context();
  const cut = posts.length > 60 ? 350 : 700;
  const list = posts.map((p, i) => `[${i + 1}] ${p.day} ${p.groupName ? `(${p.groupName}) ` : ""}${p.author ? p.author + ": " : ""}${p.text.replace(/\s+/g, " ").slice(0, cut)}`).join("\n\n");
  const M = await import("./models.js");
  const { text, credits } = await revid.chat([
    { role: "system", content: shorts ? (await import("./threads.js")).shortsPrompt("Facebook", t.name) : `Bạn là chuyên viên nghiên cứu thị trường. Đọc các bài mới trong nhóm Facebook về chủ đề "${t.name}" (từ khoá: ${t.keywords.join(", ")}) và viết báo cáo NGẮN bằng tiếng Việt cho chủ doanh nghiệp đọc trong 2 phút.
Dùng đúng các mục sau (tiêu đề bắt đầu bằng "## "), mỗi mục 2–5 gạch đầu dòng "- ", bỏ mục nào không có dữ liệu:
## Tóm tắt
## Chủ đề đang được bàn nhiều
## Nhu cầu & vấn đề người dùng
## Sản phẩm, công cụ, đối thủ được nhắc
## Giá cả & ngân sách
## Cơ hội cho bạn
## Bài nên đọc
Trích bài bằng số trong ngoặc vuông như [3]. Chỉ dựa vào nội dung bài, không bịa số liệu. Nếu bài là quảng cáo/spam thì bỏ qua.${isYear || days >= 30 ? `\nĐây là khoảng thời gian dài: thêm mục "## Diễn biến theo thời gian" (chủ đề nào nổi lên / giảm đi qua các tháng) ngay sau Tóm tắt.` : ""}${brief ? `\n\nDoanh nghiệp của người đọc (để viết mục "Cơ hội cho bạn"):\n${brief.slice(0, 2500)}` : ""}` },
    { role: "user", content: `${range[0].toUpperCase() + range.slice(1)} — ${posts.length} bài:\n\n${list}` },
  ], await M.resolveChat(agentSettings().model));
  useQuota(null, 0, credits);
  const rep = { topicId: tid, kind: shorts ? "shorts" : "market", topicName: shorts ? `Ý tưởng Shorts · ${t.name}` : t.name, day, days, range, at: new Date(), postCount: posts.length, text: String(text).trim(), refs: posts.map((p, i) => ({ n: i + 1, url: p.url, groupName: p.groupName || "", author: p.author || "" })) };
  await db0.collection("market_reports").updateOne({ topicId: tid, day, days, kind: rep.kind }, { $set: rep }, { upsert: true });
  t.lastReportAt = nowIso();
  saveDb();
  return rep;
}

export async function listReports({ topicId = "", kind = "", limit = 14 } = {}) {
  const col = (await mongo()).collection("market_reports");
  const f = topicId ? { topicId } : {};
  f.kind = kind === "shorts" ? "shorts" : { $ne: "shorts" };
  const items = await col.find(f).sort({ day: -1, at: -1 }).limit(Math.min(60, Number(limit) || 14)).toArray();
  return { items: items.map(({ _id, ...x }) => x) };
}

/** Thống kê nhanh: số bài mới theo ngày (7 ngày) + từ khoá. */
export async function stats(topicId, range = "7") {
  const col = (await mongo()).collection("market_posts");
  const year = String(range) === "year";
  const m = { day: { $gte: periodStart(year ? "year" : 7) } };
  if (topicId) m.topicIds = topicId;
  // Cả năm: gom theo tháng (YYYY-MM); 7 ngày: theo ngày.
  const unit = year ? { $substr: ["$day", 0, 7] } : "$day";
  const [byDay, byKw, byGroup] = await Promise.all([
    col.aggregate([{ $match: m }, { $group: { _id: unit, n: { $sum: 1 } } }, { $sort: { _id: 1 } }]).toArray(),
    col.aggregate([{ $match: m }, { $unwind: "$keywords" }, { $group: { _id: "$keywords", n: { $sum: 1 } } }, { $sort: { n: -1 } }, { $limit: 10 }]).toArray(),
    col.aggregate([{ $match: m }, { $group: { _id: "$groupName", n: { $sum: 1 } } }, { $sort: { n: -1 } }, { $limit: 8 }]).toArray(),
  ]);
  return { byDay: byDay.map((x) => ({ day: x._id, n: x.n })), byKeyword: byKw.map((x) => ({ keyword: x._id, n: x.n })), byGroup: byGroup.map((x) => ({ group: x._id || "(ngoài nhóm)", n: x.n })) };
}

/* Tự quét theo chu kỳ; quét xong có bài mới thì tự viết báo cáo của ngày. */
async function autoTick() {
  for (const t of db().market.topics) {
    if (!t.auto || progress.has(t.id)) continue;
    if (t.lastScanAt && Date.now() - Date.parse(t.lastScanAt) < t.everyHours * 3600_000) continue;
    try {
      const r = await scanTopic(t.id).done;
      if (r.added) await buildReport(t.id, { days: 1 }).catch((e) => log("error", `Radar nhóm "${t.name}" báo cáo: ${e.message}`));
    } catch (e) { log("error", `Radar nhóm "${t.name}": ${e.message}`); }
  }
}

export function startMarket() {
  tasks.registerTicker("market", 15 * 60_000, () => autoTick().catch(() => {}));
}
