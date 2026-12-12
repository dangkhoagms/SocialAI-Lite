import { getDb, saveDb, log } from "./store.js";
import { withReader } from "./pool.js";
import { id, nowIso } from "./util.js";
import { readThreadsPosts, createThreadsPost, THREADS_MAX } from "./browser.js";
import { enqueueTask } from "./publisher.js";
import { checkQuota, useQuota, agentSettings } from "./agent.js";
import { createPost } from "./posts.js";
import * as revid from "./revid.js";
import * as tasks from "./tasks.js";
import { mongo, mongoUrl } from "./mongo.js";

/**
 * Radar Threads: theo dõi hashtag / từ khoá / trang cá nhân trên threads.com,
 * đọc bài mới, AI viết lại ("cover") thành bài Threads của bạn (≤500 ký tự, giọng chat)
 * rồi đưa sang Lịch đăng (target type "threads") để đăng ngay hoặc hẹn giờ.
 *
 * Chỉ ĐỌC trang nguồn. Việc đăng đi qua Lịch đăng nên vẫn có giờ hẹn, giới hạn an toàn
 * (guard.js) và ghi Lịch sử hoạt động như mọi bài khác.
 */
const AUTO_EVERY = 6 * 3600_000;
const MAX_ITEMS = 500;
const headless = () => getDb().settings.browserHeadless !== false;
export { THREADS_MAX };

function db() {
  const d = getDb();
  d.threadsRadar ||= {};
  d.threadsRadar.sources ||= [];
  d.threadsRadar.items ||= [];
  return d;
}
const R = () => db().threadsRadar;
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
export const threadsAccounts = () => db().accounts.filter((a) => a.platform === "threads" && a.cookies?.sessionid);

/** Số ký tự như Threads đếm (emoji tính 1). */
export const threadsLength = (t) => [...String(t || "")].length;

/** Cắt bài cho vừa giới hạn Threads, ưu tiên cắt ở cuối câu / cuối dòng. */
export function fitThreads(text, max = THREADS_MAX) {
  const t = String(text || "").trim();
  const chars = [...t];
  if (chars.length <= max) return t;
  const head = chars.slice(0, max).join("");
  const cut = Math.max(head.lastIndexOf("\n"), ...[". ", "! ", "? ", "… "].map((p) => head.lastIndexOf(p) + 1));
  return (cut > max * 0.6 ? head.slice(0, cut) : head.replace(/\s+\S*$/, "")).trim();
}

/**
 * Chuẩn hoá nguồn Threads. Nhận:
 *  - link tìm kiếm: threads.com/search?q=Affiliate&serp_type=tags
 *  - link trang cá nhân: threads.com/@ten (link một bài của họ cũng được, lấy phần @ten)
 *  - gõ tắt: "@ten" (trang cá nhân), "#Affiliate" hoặc "Affiliate" (hashtag)
 * Trả { url, kind: "tag"|"search"|"user", name }.
 */
export function normalizeThreadsSource(raw) {
  let u = String(raw || "").trim();
  if (!u) throw new Error("nhập link Threads, @tên hoặc #hashtag");
  if (/^@[\w.]{1,30}$/.test(u)) return { url: `https://www.threads.com/${u.toLowerCase()}`, kind: "user", name: u.toLowerCase() };
  if (/^#?[^\s/#?&.:]+( [^\s/#?&.:]+){0,3}$/u.test(u) && !/^(https?|www)/i.test(u)) {
    const q = u.replace(/^#/, "").trim();
    return { url: `https://www.threads.com/search?q=${encodeURIComponent(q)}&serp_type=tags`, kind: "tag", name: `#${q}` };
  }
  if (!/^https?:\/\//i.test(u)) u = "https://" + u.replace(/^\/+/, "");
  let url;
  try { url = new URL(u); } catch { throw new Error("link không hợp lệ"); }
  if (!/^(www\.)?threads\.(com|net)$/i.test(url.hostname)) throw new Error("chỉ nhận link threads.com");
  if (url.pathname.replace(/\/+$/, "") === "/search") {
    const q = (url.searchParams.get("q") || "").trim();
    if (!q) throw new Error("link tìm kiếm thiếu từ khoá (q=…)");
    const tag = url.searchParams.get("serp_type") === "tags";
    const filter = url.searchParams.get("filter") === "recent" ? "&filter=recent" : "";
    return { url: `https://www.threads.com/search?q=${encodeURIComponent(q)}${tag ? "&serp_type=tags" : ""}${filter}`, kind: tag ? "tag" : "search", name: tag ? `#${q}` : `Tìm: ${q}` };
  }
  const m = url.pathname.match(/^\/(@[\w.]{1,30})(\/|$)/);
  if (m) {
    const h = m[1].toLowerCase();
    return { url: `https://www.threads.com/${h}`, kind: "user", name: h };
  }
  throw new Error("dán link tìm kiếm (threads.com/search?q=…) hoặc trang cá nhân (threads.com/@ten)");
}

export async function listRadarWithMongo(q = {}) {
  return { ...listRadar(q), mongo: await mongoInfo() };
}

export function listRadar({ sourceId = "", status = "" } = {}) {
  const r = R();
  const items = r.items.filter((x) => (!sourceId || x.sourceId === sourceId) && (!status || x.status === status));
  const posts = (db().posts || [])
    .filter((p) => p.targets?.some((t) => t.type === "threads"))
    .slice(-30)
    .reverse()
    .map((p) => ({ id: p.id, status: p.status, scheduledAt: p.scheduledAt, content: p.content.slice(0, 160), error: Object.values(p.results || {}).find((x) => x.error)?.error || "", accountId: p.targets[0]?.accountId }));
  return { sources: r.sources, items: items.slice(0, 200), posts, max: THREADS_MAX };
}

export function addSource({ url, accountId = "", name = "" } = {}) {
  const n = normalizeThreadsSource(url);
  if (R().sources.some((s) => s.url === n.url)) throw new Error("nguồn này đã có trong Radar Threads");
  const acc = threadsAccounts().find((a) => a.id === accountId) || threadsAccounts()[0] || null;
  const s = { id: id("tsrc"), url: n.url, kind: n.kind, name: String(name || "").trim().slice(0, 80) || n.name, accountId: acc?.id || "", auto: false, createdAt: nowIso(), lastScanAt: null, error: "" };
  R().sources.push(s);
  saveDb();
  log("info", `Radar Threads: thêm nguồn ${s.name}`);
  return s;
}

export function updateSource(sid, patch = {}) {
  const s = src(sid);
  if (patch.auto !== undefined) s.auto = Boolean(patch.auto);
  if (patch.shorts !== undefined) s.shorts = Boolean(patch.shorts);
  if (patch.name !== undefined) s.name = String(patch.name).trim().slice(0, 80) || s.name;
  if (patch.accountId !== undefined && (patch.accountId === "" || threadsAccounts().some((a) => a.id === patch.accountId))) s.accountId = patch.accountId;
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

/** Bỏ dòng "Đang trả lời …" Threads chèn vào đầu bài trả lời. */
const cleanText = (t) => String(t || "").replace(/^(Đang trả lời|Replying to)\s*@?[\w.]*\s*/i, "").trim();

/* ------------------------------ MongoDB ------------------------------ */
/*
 * Mọi bài đọc được (không chỉ bài mới của Radar) được lưu vào MongoDB cục bộ như Radar nhóm:
 *   socialai.threads_posts   — mỗi bài 1 lần (theo mã bài), ghi nguồn nào đã thấy nó
 *   socialai.threads_reports — báo cáo AI tổng hợp theo nguồn / theo khoảng ngày
 * MongoDB lỗi thì Radar vẫn chạy (bài vẫn hiện để viết lại), chỉ báo lỗi ở nguồn.
 */
const dayKey = (d = new Date()) => d.toLocaleDateString("sv-SE"); // YYYY-MM-DD theo giờ máy
export const threadsPostKey = (url) => String(url || "").match(/\/post\/([\w-]+)/)?.[1] || String(url || "");
let indexed = null;
async function tcol(name = "threads_posts") {
  const db0 = await mongo();
  indexed ||= Promise.all([
    db0.collection("threads_posts").createIndexes([
      { key: { key: 1 }, unique: true },
      { key: { day: -1 } },
      { key: { sourceIds: 1, firstSeen: -1 } },
      { key: { text: "text" }, default_language: "none" },
    ]),
    db0.collection("threads_reports").createIndex({ sourceId: 1, day: -1 }),
  ]).catch((e) => { indexed = null; throw e; });
  await indexed;
  return db0.collection(name);
}

/** Lưu bài vào MongoDB; trả số bài lần đầu được lưu. */
export async function savePosts(s, posts) {
  const col = await tcol();
  const now = new Date();
  let added = 0;
  for (const p of posts) {
    const text = cleanText(p.text);
    if (!p.url || !text) continue;
    const posted = p.time ? new Date(p.time) : null;
    const ok = posted && !Number.isNaN(posted.getTime());
    const r = await col.updateOne(
      { key: threadsPostKey(p.url) },
      {
        $setOnInsert: { key: threadsPostKey(p.url), url: p.url, author: p.author || "", text, image: p.image || "", postedAt: ok ? posted : null, day: dayKey(ok ? posted : now), firstSeen: now },
        $set: { lastSeen: now },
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
    const col = await tcol();
    return { ok: true, url: mongoUrl(), db: "socialai", posts: await col.estimatedDocumentCount() };
  } catch (e) {
    return { ok: false, url: mongoUrl(), error: e.message };
  }
}

/** Bài đã lưu (mới nhất trước). days = số ngày gần đây (0 = tất cả). */
export async function listSaved({ sourceId = "", days = 7, q = "", limit = 100 } = {}) {
  const col = await tcol();
  const f = {};
  if (sourceId) f.sourceIds = sourceId;
  if (Number(days) > 0) { const since = new Date(); since.setDate(since.getDate() - (Number(days) - 1)); f.day = { $gte: dayKey(since) }; }
  if (q) f.$text = { $search: String(q).slice(0, 100) };
  const [items, total] = await Promise.all([
    col.find(f).sort({ day: -1, postedAt: -1, firstSeen: -1 }).limit(Math.min(500, Number(limit) || 100)).toArray(),
    col.countDocuments(f),
  ]);
  return { total, items: items.map(({ _id, ...x }) => x) };
}

/** Thống kê 7 ngày: số bài theo ngày đăng, tài khoản đăng nhiều nhất, theo nguồn. */
export async function stats(sourceId = "") {
  const col = await tcol();
  const since = new Date(); since.setDate(since.getDate() - 6);
  const m = { day: { $gte: dayKey(since) } };
  if (sourceId) m.sourceIds = sourceId;
  const [byDay, byAuthor, bySource] = await Promise.all([
    col.aggregate([{ $match: m }, { $group: { _id: "$day", n: { $sum: 1 } } }, { $sort: { _id: 1 } }]).toArray(),
    col.aggregate([{ $match: m }, { $group: { _id: "$author", n: { $sum: 1 } } }, { $sort: { n: -1 } }, { $limit: 8 }]).toArray(),
    col.aggregate([{ $match: m }, { $unwind: "$sourceNames" }, { $group: { _id: "$sourceNames", n: { $sum: 1 } } }, { $sort: { n: -1 } }, { $limit: 8 }]).toArray(),
  ]);
  return { byDay: byDay.map((x) => ({ day: x._id, n: x.n })), byAuthor: byAuthor.map((x) => ({ author: x._id ? `@${x._id}` : "(không rõ)", n: x.n })), bySource: bySource.map((x) => ({ source: x._id, n: x.n })) };
}

/* --------------------------- Ý tưởng YouTube Shorts --------------------------- */
/** Mô tả kênh YouTube của bạn — AI dựa vào đây để gợi ý đề tài hợp kênh. Sửa được trên trang. */
export const DEFAULT_SHORTS_BRIEF = `Kênh YouTube Dangkhoagms — Shorts tiếng Việt dạng "sự thật bất ngờ về động vật" (series "1000 câu hỏi vì sao?"), dài dưới 60 giây, ảnh bìa chữ to: câu hỏi gây tò mò + chữ vàng.
Video nhiều xem nhất (8–9,5 nghìn lượt): con vật nhanh nhất trái đất (chim cắt 320 km/h), cá heo/cá mập trắng, cá sấu khóc khi ăn, capybara không phải chuột.
Video ít xem (1–2 nghìn): lạc đà nuốt cây gai, chim gõ kiến đập đầu, voi nghe bằng chân.
=> Đề tài thắng: kỷ lục (nhanh nhất/mạnh nhất/nguy hiểm nhất), con vật quen thuộc bị hiểu lầm, đối đầu giữa hai loài.`;
/** Lời dặn AI cho báo cáo "Ý tưởng Shorts" — dùng chung cho Radar Threads và Radar nhóm Facebook. */
export function shortsPrompt(where, name) {
  return `Bạn là biên tập viên nội dung cho một kênh YouTube Shorts. Đọc các bài mới trên ${where} về động vật / sự thật thú vị (nguồn "${name}") để tìm ĐỀ TÀI người xem đang tò mò, rồi đề xuất ý tưởng Shorts cho kênh dưới đây.

Về kênh:
${shortsBrief()}

Viết bằng tiếng Việt, đúng các mục sau (tiêu đề bắt đầu bằng "## "), gạch đầu dòng "- ":
## Người xem đang tò mò gì
2–4 ý: con vật / câu hỏi nào được nhắc nhiều, kèm số bài [n].
## 10 ý tưởng Shorts nên làm
Mỗi ý tưởng 1 gạch đầu dòng theo mẫu: **Tiêu đề (≤ 60 ký tự, dạng câu hỏi hoặc khẳng định gây sốc)** — Câu mở 3 giây: "…" — Chữ trên ảnh bìa: "…" — Vì sao hợp kênh (giống video thắng nào) [n].
Xếp ý tưởng hợp nhất lên đầu. Ưu tiên KIỂU đề tài đã thắng của kênh (kỷ lục, hiểu lầm phổ biến, đối đầu hai loài) nhưng với CON VẬT / CÂU HỎI MỚI.
KHÔNG đề xuất lại đề tài kênh đã làm (các video được nhắc trong phần "Về kênh"). Mỗi ý tưởng nên bắt nguồn từ điều người xem trong các bài đang nhắc tới; ghi [n] của bài đó. Nếu bài không đủ gợi ý thì tự đề xuất đề tài cùng kiểu thắng và ghi "(gợi ý thêm)" thay cho [n].
## Cần kiểm chứng trước khi làm
Liệt kê con số / sự thật trong các ý tưởng cần tra lại nguồn đáng tin (bài trên mạng có thể sai).
## Nên tránh
1–3 đề tài kém hợp (giống các video ít xem của kênh) hoặc dễ gây tranh cãi.
Trích bài bằng số trong ngoặc vuông như [3]. Không bịa số liệu; sự thật nào bạn không chắc thì ghi rõ "cần kiểm chứng". Bỏ qua bài quảng cáo, xin follow.`;
}
export function shortsBrief() { return R().shortsBrief || DEFAULT_SHORTS_BRIEF; }
export function setShortsBrief(text) { R().shortsBrief = String(text || "").trim().slice(0, 3000); saveDb(); return { shortsBrief: shortsBrief() }; }

/** AI tổng hợp bài Threads đã lưu của một nguồn (hoặc mọi nguồn) → threads_reports. */
export async function buildReport(sourceId = "", { days = 1, kind = "" } = {}) {
  const s = sourceId ? src(sourceId) : null;
  const shorts = kind === "shorts";
  const shortsSrc = R().sources.filter((x) => x.shorts).map((x) => x.id);
  if (shorts && !s && !shortsSrc.length) throw new Error("chưa có nguồn nào bật “Ý tưởng Shorts” — bật ở nguồn bạn muốn dùng");
  const name = s ? s.name : shorts ? "các nguồn ý tưởng Shorts" : "mọi nguồn Threads";
  days = [1, 3, 7, 30].includes(Number(days)) ? Number(days) : 1;
  const day = dayKey();
  const since = new Date(); since.setDate(since.getDate() - (days - 1));
  const range = days === 1 ? `hôm nay (${day})` : `${days} ngày gần nhất (${dayKey(since)} → ${day})`;
  const f = { day: { $gte: dayKey(since) } };
  if (sourceId) f.sourceIds = sourceId;
  else if (shorts) f.sourceIds = { $in: shortsSrc };
  const posts = await (await tcol()).find(f).sort({ day: -1, postedAt: -1 }).limit(60).toArray();
  if (!posts.length) throw new Error(`${range} chưa có bài nào cho ${name}${days === 1 ? " — thử báo cáo 7 ngày" : " — bấm Quét trước"}`);
  checkQuota(null, 0, 2);
  const brief = (await import("./javis.js")).context();
  const list = posts.map((p, i) => `[${i + 1}] ${p.day} @${p.author}: ${p.text.replace(/\s+/g, " ").slice(0, 600)}`).join("\n\n");
  const M = await import("./models.js");
  const sys = shorts ? shortsPrompt("Threads", name) : null;
  const { text, credits } = await revid.chat([
    { role: "system", content: sys || `Bạn là chuyên viên nghiên cứu thị trường. Đọc các bài mới trên Threads của nguồn "${name}" và viết báo cáo NGẮN bằng tiếng Việt cho chủ doanh nghiệp đọc trong 2 phút (bài tiếng nước ngoài thì tóm ý bằng tiếng Việt).
Dùng đúng các mục sau (tiêu đề bắt đầu bằng "## "), mỗi mục 2–5 gạch đầu dòng "- ", bỏ mục nào không có dữ liệu:
## Tóm tắt
## Chủ đề đang được bàn nhiều
## Nhu cầu & vấn đề người dùng
## Sản phẩm, công cụ, đối thủ được nhắc
## Giá cả & ngân sách
## Cơ hội cho bạn
## Bài nên đọc / nên viết lại
Trích bài bằng số trong ngoặc vuông như [3]. Chỉ dựa vào nội dung bài, không bịa số liệu. Bài spam / xin follow chéo thì bỏ qua.${brief ? `\n\nDoanh nghiệp của người đọc (để viết mục "Cơ hội cho bạn"):\n${brief.slice(0, 2500)}` : ""}` },
    { role: "user", content: `${range[0].toUpperCase() + range.slice(1)} — ${posts.length} bài:\n\n${list}` },
  ], await M.resolveChat(agentSettings().model));
  useQuota(null, 0, credits);
  const rep = { sourceId, kind: shorts ? "shorts" : "market", sourceName: shorts ? `Ý tưởng Shorts · ${name}` : name, day, days, range, at: new Date(), postCount: posts.length, text: String(text).trim(), refs: posts.map((p, i) => ({ n: i + 1, url: p.url, author: p.author ? `@${p.author}` : "", groupName: "" })) };
  await (await tcol("threads_reports")).updateOne({ sourceId, day, days, kind: rep.kind }, { $set: rep }, { upsert: true });
  if (s) { s.lastReportAt = nowIso(); saveDb(); }
  return rep;
}

export async function listReports({ sourceId = "", kind = "", limit = 14 } = {}) {
  const f = { sourceId };
  if (kind === "shorts") f.kind = "shorts"; else f.kind = { $ne: "shorts" };
  const items = await (await tcol("threads_reports")).find(f).sort({ day: -1, at: -1 }).limit(Math.min(60, Number(limit) || 14)).toArray();
  return { items: items.map(({ _id, ...x }) => x) };
}

/** Đọc bài mới của nguồn (nối tiếp với việc đăng bài để không mở 2 trình duyệt cùng lúc). */
export function scanSource(sid, { limit = 15 } = {}) {
  const s = src(sid);
  if (s.scanning) throw new Error("nguồn này đang được quét");
  let acc = null;
  s.scanning = true;
  saveDb();
  return new Promise((resolve, reject) => {
    enqueueTask(async () => {
      try {
        let got = await withReader("threads", s.accountId, (a) => { acc = a; return readThreadsPosts(a, s.url, { limit, headless: headless() }); }, { anonymous: true, label: `Radar Threads ${s.name}` });
        // Trang cá nhân: chỉ lấy bài của chính người đó (bỏ bài người khác trả lời).
        if (s.kind === "user") got = got.filter((p) => `@${p.author}`.toLowerCase() === s.name.toLowerCase() || s.url.endsWith(`/@${String(p.author).toLowerCase()}`));
        const r = R();
        let added = 0;
        for (const p of got.reverse()) {
          const text = cleanText(p.text);
          if (!text) continue;
          if (r.items.some((x) => x.url === p.url)) continue;
          r.items.unshift({ id: id("tcv"), sourceId: s.id, url: p.url, author: p.author || "", text, image: p.image || "", postedAt: p.time || "", foundAt: nowIso(), status: "new", cover: "" });
          added++;
        }
        if (r.items.length > MAX_ITEMS) r.items.length = MAX_ITEMS;
        // Lưu vào MongoDB (lỗi MongoDB không làm hỏng lượt quét).
        let saved = null, mongoError = "";
        try { saved = await savePosts(s, got); } catch (e) { mongoError = e.message; log("warn", `Radar Threads: chưa lưu được vào MongoDB — ${e.message}`); }
        s.lastSaved = saved;
        s.mongoError = mongoError;
        Object.assign(s, {
          lastScanAt: nowIso(),
          error: got.length ? "" : acc ? "không thấy bài nào — kiểm tra lại link" : "không thấy bài nào — Threads có thể cần đăng nhập để xem nguồn này (thêm tài khoản Threads)",
        });
        log("info", `Radar Threads: ${s.name} — ${added} bài mới`);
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

/** Bài bạn đã tự đăng → để AI viết đúng giọng. Ưu tiên bài Threads, thiếu thì lấy bài Facebook. */
function myPostSamples(limit = 6) {
  const mine = (db().posts || []).filter((p) => p.kind === "post" && p.content && (p.status === "published" || p.status === "partial") && p.source !== "cover");
  const th = mine.filter((p) => p.targets?.some((t) => t.type === "threads"));
  return (th.length >= 3 ? th : mine).slice(-limit).map((p) => p.content.slice(0, 500));
}

/** AI viết lại bài gốc thành bài Threads của bạn. */
export async function coverItem(iid, { extra = "" } = {}) {
  const it = item(iid);
  checkQuota(null, 0, 1);
  const brief = (await import("./javis.js")).context();
  const samples = myPostSamples();
  const M = await import("./models.js");
  const { text, credits } = await revid.chat([
    { role: "system", content: `Bạn viết lại một bài Threads của người khác thành bài Threads MỚI của chủ tài khoản để họ đăng lên Threads của mình.
- Giữ ý chính / thông tin hữu ích, nhưng viết lại hoàn toàn bằng lời mới: đổi câu mở đầu, đổi cấu trúc, không chép nguyên câu nào dài quá 6 chữ.
- Kiểu Threads: ngắn gọn, giọng nói chuyện tự nhiên như đang chat với bạn bè, câu ngắn, xuống dòng thoáng. Tối đa ${THREADS_MAX - 60} ký tự (Threads giới hạn ${THREADS_MAX}). Có thể kết bằng một câu hỏi để mọi người bình luận.
- Viết bằng tiếng Việt (bài gốc tiếng nước ngoài thì dịch ý sang tiếng Việt).
- Không nhắc tới tác giả hay tài khoản gốc, không ghi "nguồn", không xưng là người khác, không tag @ai cả.
- Không bịa giá, số liệu, cam kết không có trong bài gốc hoặc thông tin doanh nghiệp. Bỏ số điện thoại, link, mã giới thiệu, tên shop của bài gốc.
- Emoji vừa phải; tối đa 1 hashtag (Threads chỉ nhận 1 chủ đề).
- Chỉ trả về nội dung bài, không giải thích.${samples.length ? `\n\nViết theo GIỌNG của chủ tài khoản — đây là vài bài họ đã đăng:\n${samples.map((t) => "---\n" + t).join("\n")}` : ""}${brief ? `\n\nThông tin doanh nghiệp của chủ tài khoản (dùng khi hợp với bài):\n${brief}` : ""}` },
    { role: "user", content: `Bài gốc:\n${it.text}${extra ? `\n\nYêu cầu thêm: ${String(extra).slice(0, 300)}` : ""}` },
  ], await M.resolveChat(agentSettings().model));
  useQuota(null, 0, credits);
  it.cover = fitThreads(String(text).trim().replace(/^["“]|["”]$/g, ""));
  if (it.status === "new") it.status = "covered";
  saveDb();
  return it;
}

export function updateItem(iid, patch = {}) {
  const it = item(iid);
  if (patch.cover !== undefined) it.cover = String(patch.cover).slice(0, 2000);
  if (patch.status && ["new", "covered", "posted", "skipped"].includes(patch.status)) it.status = patch.status;
  saveDb();
  return it;
}

/** Tải ảnh của bài gốc (chỉ ảnh từ máy chủ Instagram/Threads) → data URL để đính kèm. */
export async function itemImage(iid) {
  const it = item(iid);
  if (!it.image) throw new Error("bài gốc không có ảnh");
  const u = new URL(it.image);
  if (!/(^|\.)(fbcdn\.net|cdninstagram\.com)$/.test(u.hostname)) throw new Error("ảnh không phải từ Threads");
  const r = await fetch(u, { signal: AbortSignal.timeout(20_000) });
  if (!r.ok) throw new Error(`không tải được ảnh (${r.status}) — quét lại nguồn để lấy link ảnh mới`);
  const type = r.headers.get("content-type") || "image/jpeg";
  if (!/^image\//.test(type)) throw new Error("link ảnh không trả về ảnh");
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length > 12 * 1024 * 1024) throw new Error("ảnh quá lớn");
  return { name: "anh-radar-threads.jpg", type, dataUrl: `data:${type};base64,${buf.toString("base64")}` };
}

/**
 * Đưa bài đã viết lại sang Lịch đăng cho tài khoản Threads.
 * scheduledAt bỏ trống = đăng ngay (bộ đăng bài chạy trong vòng ~30 giây).
 */
export async function scheduleItem(iid, { accountId, scheduledAt = null, withImage = false, text } = {}) {
  const it = item(iid);
  const content = String(text ?? it.cover ?? "").trim();
  if (!content) throw new Error("bài đang trống — bấm AI viết lại hoặc tự viết");
  if (threadsLength(content) > THREADS_MAX) throw new Error(`bài Threads tối đa ${THREADS_MAX} ký tự (đang ${threadsLength(content)}) — rút gọn bớt`);
  const acc = threadsAccounts().find((a) => a.id === accountId) || (!accountId && threadsAccounts()[0]);
  if (!acc) throw new Error("chưa có tài khoản Threads đã đăng nhập — vào Tài khoản → Thêm tài khoản → Threads");
  const at = scheduledAt ? new Date(scheduledAt) : new Date();
  if (Number.isNaN(at.getTime())) throw new Error("giờ hẹn không hợp lệ");
  const media = withImage && it.image ? [await itemImage(iid)] : [];
  const post = createPost({
    content,
    media,
    format: media.length ? "photo" : "status",
    targets: [{ accountId: acc.id, type: "threads", targetName: acc.profileName || acc.label }],
    scheduledAt: at.toISOString(),
    status: "scheduled",
    source: "cover",
  });
  it.cover = content;
  it.status = "posted";
  it.postId = post.id;
  saveDb();
  return { post: { id: post.id, scheduledAt: post.scheduledAt }, item: it };
}

/** Thử đăng: mở hộp soạn Threads, gõ bài, chụp màn hình rồi đóng — không bấm Đăng. */
export function dryRun({ accountId, text = "" } = {}) {
  const acc = threadsAccounts().find((a) => a.id === accountId) || (!accountId && threadsAccounts()[0]);
  if (!acc) throw new Error("chưa có tài khoản Threads đã đăng nhập — vào Tài khoản → Thêm tài khoản → Threads");
  const body = String(text || "Thử soạn bài từ SocialAI (không đăng)").trim();
  return new Promise((resolve) => {
    enqueueTask(async () => {
      try {
        const r = await createThreadsPost(acc, { text: body, dryRun: true, headless: headless() });
        resolve({ ok: true, shot: r.shot ? `/shots/${String(r.shot).split("/").pop()}` : "" });
      } catch (err) {
        // Trả lỗi kèm ảnh chụp để bạn xem hộp soạn đang kẹt ở đâu.
        resolve({ ok: false, error: err.message, shot: err.shot ? `/shots/${String(err.shot).split("/").pop()}` : "" });
      }
    });
  });
}

async function autoTick() {
  for (const s of R().sources) {
    if (!s.auto || s.scanning) continue;
    if (s.lastScanAt && Date.now() - Date.parse(s.lastScanAt) < AUTO_EVERY) continue;
    try {
      const r = await scanSource(s.id);
      // Giống Radar nhóm: tự quét xong có bài mới lưu vào MongoDB thì tự viết báo cáo của ngày.
      if (r.saved) await buildReport(s.id, { days: 1 }).catch((e) => log("error", `Radar Threads báo cáo ${s.name}: ${e.message}`));
    } catch (e) { log("error", `Radar Threads tự quét ${s.name}: ${e.message}`); }
  }
}

export function startThreads() {
  for (const s of R().sources) delete s.scanning; // app vừa khởi động lại
  saveDb();
  // Bài Radar đã đọc trước khi có MongoDB → lưu bù (upsert theo mã bài, chạy lại không sao).
  setTimeout(async () => {
    try {
      for (const s of R().sources) {
        const mine = R().items.filter((x) => x.sourceId === s.id).map((x) => ({ url: x.url, author: x.author, text: x.text, image: x.image, time: x.postedAt }));
        if (mine.length) await savePosts(s, mine);
      }
    } catch (e) { log("warn", `Radar Threads: lưu bù vào MongoDB chưa được — ${e.message}`); }
  }, 5000);
  tasks.registerTicker("threads-radar", 30 * 60_000, () => autoTick().catch(() => {}));
}
