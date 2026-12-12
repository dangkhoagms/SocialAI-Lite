import { getDb, saveDb, log } from "./store.js";
import { withReader, readers } from "./pool.js";
import { id, nowIso } from "./util.js";
import { readInstagramPosts } from "./browser.js";
import { enqueueTask } from "./publisher.js";
import { checkQuota, useQuota, agentSettings } from "./agent.js";
import * as revid from "./revid.js";
import * as tasks from "./tasks.js";
import { mongo, mongoUrl } from "./mongo.js";
import { shortsPrompt } from "./threads.js";

/**
 * Radar Instagram: theo dõi hashtag / trang cá nhân / từ khoá trên instagram.com, đọc bài
 * (chữ, tác giả, ngày, số like/bình luận), lưu MongoDB, AI viết lại caption theo giọng của bạn,
 * AI tổng hợp xu hướng và ý tưởng Shorts/Reels.
 *
 * Chỉ ĐỌC trang nguồn. Chưa tự đăng lên Instagram (Instagram bắt buộc có ảnh/video): bạn chép
 * caption đã viết lại rồi đăng bằng app Instagram.
 *
 * MongoDB: socialai.instagram_posts (mỗi bài 1 lần, theo mã bài) và socialai.instagram_reports.
 */
export const IG_MAX = 2200; // giới hạn caption của Instagram
const AUTO_EVERY = 6 * 3600_000;
const MAX_ITEMS = 500;
const headless = () => getDb().settings.browserHeadless !== false;
const dayKey = (d = new Date()) => d.toLocaleDateString("sv-SE");

function db() {
  const d = getDb();
  d.igRadar ||= {};
  d.igRadar.sources ||= [];
  d.igRadar.items ||= [];
  return d;
}
const R = () => db().igRadar;
const src = (sid) => {
  const s = R().sources.find((x) => x.id === sid);
  if (!s) throw new Error("không tìm thấy nguồn");
  return s;
};
const item = (iid) => {
  const it = R().items.find((x) => x.id === iid);
  if (!it) throw new Error("không tìm thấy bài");
  return it;
};
export const igAccounts = () => db().accounts.filter((a) => a.platform === "instagram" && a.cookies?.sessionid);

/**
 * Chuẩn hoá nguồn Instagram. Nhận:
 *  - "#dongvat" / link instagram.com/explore/tags/dongvat/ (hoặc /popular/dongvat/) → hashtag
 *  - "@natgeo" / link instagram.com/natgeo/ → trang cá nhân
 *  - link instagram.com/explore/search/keyword/?q=… hoặc chữ thường có dấu cách → tìm từ khoá (cần đăng nhập)
 */
export function normalizeIgSource(raw) {
  let u = String(raw || "").trim();
  if (!u) throw new Error("nhập link Instagram, @tên hoặc #hashtag");
  const tag = (t) => {
    const q = String(t).replace(/^#/, "").replace(/\s+/g, "").toLowerCase();
    if (!q) throw new Error("hashtag trống");
    return { url: `https://www.instagram.com/explore/tags/${encodeURIComponent(q)}/`, kind: "tag", name: `#${q}` };
  };
  if (/^@[\w.]{1,30}$/.test(u)) return { url: `https://www.instagram.com/${u.slice(1).toLowerCase()}/`, kind: "user", name: u.toLowerCase() };
  if (/^#\S+$/u.test(u) || (/^[^\s/#?&.:@]+$/u.test(u) && !/^(https?|www)/i.test(u))) return tag(u);
  if (/^[^/#?&:@]+( [^/#?&:@]+){1,5}$/u.test(u) && !/^(https?|www)|\./i.test(u)) {
    return { url: `https://www.instagram.com/explore/search/keyword/?q=${encodeURIComponent(u)}`, kind: "search", name: `Tìm: ${u}` };
  }
  if (!/^https?:\/\//i.test(u)) u = "https://" + u.replace(/^\/+/, "");
  let url;
  try { url = new URL(u); } catch { throw new Error("link không hợp lệ"); }
  if (!/^(www\.|m\.)?instagram\.com$/i.test(url.hostname)) throw new Error("chỉ nhận link instagram.com");
  const path = url.pathname.replace(/\/+$/, "");
  let m = path.match(/^\/(?:explore\/tags|popular)\/([^/]+)$/);
  if (m) return tag(decodeURIComponent(m[1]));
  if (/^\/explore\/search\/keyword$/.test(path)) {
    const q = (url.searchParams.get("q") || "").trim();
    if (!q) throw new Error("link tìm kiếm thiếu từ khoá (q=…)");
    return { url: `https://www.instagram.com/explore/search/keyword/?q=${encodeURIComponent(q)}`, kind: "search", name: `Tìm: ${q}` };
  }
  if (/^\/(?:[\w.]+\/)?(p|reel|reels|tv|stories)\//.test(path + "/") && !/^\/[\w.]+$/.test(path)) throw new Error("đây là link một bài — dán link trang cá nhân (instagram.com/tentk) hoặc hashtag");
  m = path.match(/^\/([\w.]{1,30})$/);
  if (m && !/^(explore|accounts|direct|reels|stories|about|legal|developer|p|reel)$/i.test(m[1])) return { url: `https://www.instagram.com/${m[1].toLowerCase()}/`, kind: "user", name: `@${m[1].toLowerCase()}` };
  throw new Error("dán link hashtag (instagram.com/explore/tags/…), trang cá nhân (instagram.com/tentk) hoặc gõ #hashtag / @tên");
}

export const igPostKey = (url) => String(url || "").match(/\/(?:p|reel)\/([\w-]+)/)?.[1] || String(url || "");

/* ------------------------------ MongoDB ------------------------------ */
let indexed = null;
async function col(name = "instagram_posts") {
  const db0 = await mongo();
  indexed ||= Promise.all([
    db0.collection("instagram_posts").createIndexes([
      { key: { key: 1 }, unique: true },
      { key: { day: -1 } },
      { key: { sourceIds: 1, firstSeen: -1 } },
      { key: { likes: -1 } },
      { key: { text: "text" }, default_language: "none" },
    ]),
    db0.collection("instagram_reports").createIndex({ sourceId: 1, day: -1 }),
  ]).catch((e) => { indexed = null; throw e; });
  await indexed;
  return db0.collection(name);
}

export async function savePosts(s, posts) {
  const c = await col();
  const now = new Date();
  let added = 0;
  for (const p of posts) {
    const text = String(p.text || "").trim();
    if (!p.url || !text) continue;
    const posted = p.time ? new Date(p.time) : null;
    const ok = posted && !Number.isNaN(posted.getTime());
    const r = await c.updateOne(
      { key: igPostKey(p.url) },
      {
        $setOnInsert: { key: igPostKey(p.url), url: p.url, type: p.type || "", author: p.author || "", text, postedAt: ok ? posted : null, day: dayKey(ok ? posted : now), firstSeen: now },
        // Số like / bình luận và ảnh (link ảnh hết hạn sau vài ngày) thì cập nhật mỗi lần thấy lại.
        $set: { lastSeen: now, image: p.image || "", ...(p.likes != null ? { likes: p.likes } : {}), ...(p.comments != null ? { comments: p.comments } : {}) },
        $addToSet: { sourceIds: s.id, sourceNames: s.name },
      },
      { upsert: true },
    );
    if (r.upsertedCount) added++;
  }
  return added;
}

export async function mongoInfo() {
  try {
    return { ok: true, url: mongoUrl(), db: "socialai", posts: await (await col()).estimatedDocumentCount() };
  } catch (e) {
    return { ok: false, url: mongoUrl(), error: e.message };
  }
}

const since = (days) => { const d = new Date(); d.setDate(d.getDate() - (Number(days) - 1)); return dayKey(d); };

/** Bài đã lưu. sort = "new" (mới nhất) | "likes" (nhiều like nhất). */
export async function listSaved({ sourceId = "", days = 7, q = "", sort = "new", limit = 100 } = {}) {
  const c = await col();
  const f = {};
  if (sourceId) f.sourceIds = sourceId;
  if (Number(days) > 0) f.day = { $gte: since(days) };
  if (q) f.$text = { $search: String(q).slice(0, 100) };
  const order = sort === "likes" ? { likes: -1, day: -1 } : { day: -1, postedAt: -1, firstSeen: -1 };
  const [items, total] = await Promise.all([c.find(f).sort(order).limit(Math.min(500, Number(limit) || 100)).toArray(), c.countDocuments(f)]);
  return { total, items: items.map(({ _id, ...x }) => x) };
}

export async function stats(sourceId = "") {
  const c = await col();
  const m = { day: { $gte: since(7) } };
  if (sourceId) m.sourceIds = sourceId;
  const [byDay, byAuthor, bySource] = await Promise.all([
    c.aggregate([{ $match: m }, { $group: { _id: "$day", n: { $sum: 1 } } }, { $sort: { _id: 1 } }]).toArray(),
    c.aggregate([{ $match: m }, { $group: { _id: "$author", n: { $sum: 1 }, likes: { $sum: { $ifNull: ["$likes", 0] } } } }, { $sort: { likes: -1, n: -1 } }, { $limit: 8 }]).toArray(),
    c.aggregate([{ $match: m }, { $unwind: "$sourceNames" }, { $group: { _id: "$sourceNames", n: { $sum: 1 } } }, { $sort: { n: -1 } }, { $limit: 8 }]).toArray(),
  ]);
  return { byDay: byDay.map((x) => ({ day: x._id, n: x.n })), byAuthor: byAuthor.map((x) => ({ author: x._id ? `@${x._id}` : "(không rõ)", n: x.likes || x.n })), bySource: bySource.map((x) => ({ source: x._id, n: x.n })) };
}

/* ------------------------------ nguồn ------------------------------ */
export async function listRadar({ sourceId = "", status = "" } = {}) {
  const r = R();
  const items = r.items.filter((x) => (!sourceId || x.sourceId === sourceId) && (!status || x.status === status));
  return { sources: r.sources, items: items.slice(0, 200), max: IG_MAX, mongo: await mongoInfo() };
}

export function addSource({ url, accountId = "", name = "" } = {}) {
  const n = normalizeIgSource(url);
  if (R().sources.some((s) => s.url === n.url)) throw new Error("nguồn này đã có trong Radar Instagram");
  const acc = igAccounts().find((a) => a.id === accountId) || igAccounts()[0] || null;
  const s = { id: id("isrc"), url: n.url, kind: n.kind, name: String(name || "").trim().slice(0, 80) || n.name, accountId: acc?.id || "", auto: false, shorts: false, createdAt: nowIso(), lastScanAt: null, error: "" };
  R().sources.push(s);
  saveDb();
  log("info", `Radar Instagram: thêm nguồn ${s.name}`);
  return s;
}

export function updateSource(sid, patch = {}) {
  const s = src(sid);
  if (patch.auto !== undefined) s.auto = Boolean(patch.auto);
  if (patch.shorts !== undefined) s.shorts = Boolean(patch.shorts);
  if (patch.name !== undefined) s.name = String(patch.name).trim().slice(0, 80) || s.name;
  if (patch.accountId !== undefined && (patch.accountId === "" || igAccounts().some((a) => a.id === patch.accountId))) s.accountId = patch.accountId;
  saveDb();
  return s;
}

export function removeSource(sid) {
  src(sid);
  const r = R();
  r.sources = r.sources.filter((x) => x.id !== sid);
  r.items = r.items.filter((x) => x.sourceId !== sid || x.status === "posted");
  saveDb();
  return { ok: true };
}

export function scanSource(sid, { limit = 12 } = {}) {
  const s = src(sid);
  if (s.scanning) throw new Error("nguồn này đang được quét");
  let acc = null;
  if (!readers("instagram").length && s.kind !== "tag") throw new Error("Instagram chỉ cho xem trang cá nhân / tìm từ khoá khi đã đăng nhập — thêm tài khoản Instagram ở mục Tài khoản");
  s.scanning = true;
  saveDb();
  return new Promise((resolve, reject) => {
    enqueueTask(async () => {
      try {
        let got = await withReader("instagram", s.accountId, (a) => { acc = a; return readInstagramPosts(a, s.url, { limit, headless: headless() }); }, { anonymous: s.kind === "tag", label: `Radar Instagram ${s.name}` });
        if (s.kind === "user") got = got.filter((p) => !p.author || `@${p.author}`.toLowerCase() === s.name.toLowerCase());
        const r = R();
        let added = 0;
        for (const p of [...got].reverse()) {
          if (r.items.some((x) => x.url === p.url)) {
            const old = r.items.find((x) => x.url === p.url);
            Object.assign(old, { likes: p.likes ?? old.likes, comments: p.comments ?? old.comments, image: p.image || old.image });
            continue;
          }
          r.items.unshift({ id: id("icv"), sourceId: s.id, url: p.url, type: p.type, author: p.author || "", text: p.text, image: p.image || "", likes: p.likes, comments: p.comments, postedAt: p.time || "", foundAt: nowIso(), status: "new", cover: "" });
          added++;
        }
        if (r.items.length > MAX_ITEMS) r.items.length = MAX_ITEMS;
        let saved = null, mongoError = "";
        try { saved = await savePosts(s, got); } catch (e) { mongoError = e.message; log("warn", `Radar Instagram: chưa lưu được vào MongoDB — ${e.message}`); }
        Object.assign(s, {
          lastScanAt: nowIso(), lastSaved: saved, mongoError,
          error: got.length ? "" : acc ? "không thấy bài nào — kiểm tra lại link" : "không thấy bài nào — Instagram có thể cần đăng nhập để xem nguồn này",
        });
        log("info", `Radar Instagram: ${s.name} — ${added} bài mới`);
        resolve({ added, found: got.length, saved, mongoError, anonymous: !acc });
      } catch (err) {
        s.error = err.message;
        reject(err);
      } finally {
        delete s.scanning;
        saveDb();
      }
    });
  });
}

/* ------------------------------ AI ------------------------------ */
function myPostSamples(limit = 6) {
  return (db().posts || [])
    .filter((p) => p.kind === "post" && p.content && (p.status === "published" || p.status === "partial") && p.source !== "cover")
    .slice(-limit)
    .map((p) => p.content.slice(0, 500));
}

/** AI viết lại bài gốc thành caption Instagram của bạn. */
export async function coverItem(iid, { extra = "" } = {}) {
  const it = item(iid);
  checkQuota(null, 0, 1);
  const brief = (await import("./javis.js")).context();
  const samples = myPostSamples();
  const M = await import("./models.js");
  const { text, credits } = await revid.chat([
    { role: "system", content: `Bạn viết lại caption một bài Instagram của người khác thành caption MỚI của chủ tài khoản để họ đăng lên Instagram của mình.
- Giữ ý chính / thông tin hữu ích, viết lại hoàn toàn bằng lời mới: đổi câu mở đầu, đổi cấu trúc, không chép nguyên câu nào dài quá 6 chữ.
- Kiểu Instagram: dòng đầu là câu móc (hook) gây tò mò vì chỉ dòng đầu hiện trước "xem thêm"; thân bài ngắn, xuống dòng thoáng, emoji vừa phải; cuối có 1 câu kêu gọi (lưu lại / bình luận / theo dõi) và 3–6 hashtag liên quan (có hashtag tiếng Việt).
- Tối đa khoảng 800 ký tự (Instagram giới hạn ${IG_MAX}).
- Viết bằng tiếng Việt (bài gốc tiếng nước ngoài thì dịch ý sang tiếng Việt).
- Không nhắc tác giả / tài khoản gốc, không ghi "nguồn", không tag @ai cả. Bỏ link, số điện thoại, mã giảm giá, tên shop của bài gốc.
- Không bịa số liệu, giá, cam kết không có trong bài gốc.
- Chỉ trả về caption, không giải thích.${samples.length ? `\n\nViết theo GIỌNG của chủ tài khoản — vài bài họ đã đăng:\n${samples.map((t) => "---\n" + t).join("\n")}` : ""}${brief ? `\n\nThông tin doanh nghiệp của chủ tài khoản (dùng khi hợp với bài):\n${brief}` : ""}` },
    { role: "user", content: `Caption gốc:\n${it.text}${extra ? `\n\nYêu cầu thêm: ${String(extra).slice(0, 300)}` : ""}` },
  ], await M.resolveChat(agentSettings().model));
  useQuota(null, 0, credits);
  it.cover = [...String(text).trim().replace(/^["“]|["”]$/g, "")].slice(0, IG_MAX).join("");
  if (it.status === "new") it.status = "covered";
  saveDb();
  return it;
}

export function updateItem(iid, patch = {}) {
  const it = item(iid);
  if (patch.cover !== undefined) it.cover = String(patch.cover).slice(0, IG_MAX + 200);
  if (patch.status && ["new", "covered", "posted", "skipped"].includes(patch.status)) it.status = patch.status;
  saveDb();
  return it;
}

/** AI tổng hợp bài đã lưu → báo cáo thị trường, hoặc ý tưởng Shorts/Reels (kind "shorts"). */
export async function buildReport(sourceId = "", { days = 1, kind = "" } = {}) {
  const s = sourceId ? src(sourceId) : null;
  const shorts = kind === "shorts";
  const shortsSrc = R().sources.filter((x) => x.shorts).map((x) => x.id);
  if (shorts && !s && !shortsSrc.length) throw new Error("chưa có nguồn nào bật “Ý tưởng Shorts” — bật ở nguồn bạn muốn dùng");
  const name = s ? s.name : shorts ? "các nguồn ý tưởng Shorts" : "mọi nguồn Instagram";
  days = [0, 1, 3, 7, 30, 90].includes(Number(days)) ? Number(days) : 1;
  const day = dayKey();
  const from = days ? since(days) : "0000";
  const range = days === 0 ? `mọi bài đã lưu (tới ${day})` : days === 1 ? `hôm nay (${day})` : `${days} ngày gần nhất (${from} → ${day})`;
  const f = { day: { $gte: from } };
  if (sourceId) f.sourceIds = sourceId;
  else if (shorts) f.sourceIds = { $in: shortsSrc };
  // Bài nhiều like lên trước: AI thấy rõ đề tài nào đang ăn khách.
  const posts = await (await col()).find(f).sort({ likes: -1, day: -1 }).limit(60).toArray();
  if (!posts.length) throw new Error(`${range} chưa có bài nào cho ${name}${days === 1 ? " — thử 7 hoặc 30 ngày" : " — bấm Quét trước"}`);
  checkQuota(null, 0, 2);
  const brief = (await import("./javis.js")).context();
  const list = posts.map((p, i) => `[${i + 1}] ${p.day} @${p.author}${p.likes != null ? ` (${p.likes} like, ${p.comments ?? 0} bình luận)` : ""}: ${p.text.replace(/\s+/g, " ").slice(0, 500)}`).join("\n\n");
  const M = await import("./models.js");
  const sys = shorts
    ? shortsPrompt("Instagram", name) + "\nSố like / bình luận của từng bài là tín hiệu đề tài nào đang được quan tâm — ưu tiên đề tài của bài nhiều like."
    : `Bạn là chuyên viên nghiên cứu thị trường. Đọc các bài trên Instagram của nguồn "${name}" (kèm số like / bình luận) và viết báo cáo NGẮN bằng tiếng Việt cho chủ doanh nghiệp đọc trong 2 phút (bài tiếng nước ngoài thì tóm ý bằng tiếng Việt).
Dùng đúng các mục sau (tiêu đề bắt đầu bằng "## "), mỗi mục 2–5 gạch đầu dòng "- ", bỏ mục nào không có dữ liệu:
## Tóm tắt
## Bài / đề tài ăn khách nhất (nhiều like, bình luận)
## Chủ đề đang được bàn nhiều
## Nhu cầu & vấn đề người dùng
## Sản phẩm, công cụ, đối thủ được nhắc
## Cơ hội cho bạn
## Bài nên viết lại
Trích bài bằng số trong ngoặc vuông như [3]. Chỉ dựa vào nội dung bài, không bịa số liệu. Bỏ qua bài spam.${brief ? `\n\nDoanh nghiệp của người đọc (để viết mục "Cơ hội cho bạn"):\n${brief.slice(0, 2500)}` : ""}`;
  const { text, credits } = await revid.chat([
    { role: "system", content: sys },
    { role: "user", content: `${range[0].toUpperCase() + range.slice(1)} — ${posts.length} bài:\n\n${list}` },
  ], await M.resolveChat(agentSettings().model));
  useQuota(null, 0, credits);
  const rep = { sourceId, kind: shorts ? "shorts" : "market", sourceName: shorts ? `Ý tưởng Shorts · ${name}` : name, day, days, range, at: new Date(), postCount: posts.length, text: String(text).trim(), refs: posts.map((p, i) => ({ n: i + 1, url: p.url, author: p.author ? `@${p.author}${p.likes != null ? ` · ${p.likes} like` : ""}` : "", groupName: "" })) };
  await (await col("instagram_reports")).updateOne({ sourceId, day, days, kind: rep.kind }, { $set: rep }, { upsert: true });
  if (s) { s.lastReportAt = nowIso(); saveDb(); }
  return rep;
}

export async function listReports({ sourceId = "", kind = "", limit = 14 } = {}) {
  const f = { sourceId, kind: kind === "shorts" ? "shorts" : { $ne: "shorts" } };
  const items = await (await col("instagram_reports")).find(f).sort({ day: -1, at: -1 }).limit(Math.min(60, Number(limit) || 14)).toArray();
  return { items: items.map(({ _id, ...x }) => x) };
}

async function autoTick() {
  for (const s of R().sources) {
    if (!s.auto || s.scanning) continue;
    if (s.lastScanAt && Date.now() - Date.parse(s.lastScanAt) < AUTO_EVERY) continue;
    try {
      const r = await scanSource(s.id);
      if (r.saved) await buildReport(s.id, { days: 1 }).catch((e) => log("error", `Radar Instagram báo cáo ${s.name}: ${e.message}`));
    } catch (e) { log("error", `Radar Instagram tự quét ${s.name}: ${e.message}`); }
  }
}

export function startInstagram() {
  for (const s of R().sources) delete s.scanning;
  saveDb();
  tasks.registerTicker("ig-radar", 30 * 60_000, () => autoTick().catch(() => {}));
}
