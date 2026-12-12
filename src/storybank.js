import fs from "node:fs";
import { getDb, saveDb, log } from "./store.js";
import { id, nowIso } from "./util.js";
import * as fbg from "./fbgraph.js";
import * as tasks from "./tasks.js";

/**
 * Kho truyện → video → đăng Facebook / YouTube / TikTok.
 *
 *  1. Viết trước hàng loạt: AI nghĩ N cốt truyện khác nhau, rồi viết từng truyện theo từng phần (giữ mạch),
 *     chạy nền, app khởi động lại thì viết tiếp chỗ dở.
 *  2. Người dùng đọc, chọn truyện nào làm video và theo FORMAT nào. Format học từ các kênh truyện ma đang làm tốt
 *     (số liệu công khai qua YouTube API, xem REFS): video dài kể chuyện đêm khuya, và/hoặc chia tập ngắn dọc.
 *  3. Dựng video trên máy (storyvideo.js). Duyệt xong mới lên lịch:
 *     - YouTube: tải lên dần (trước giờ đăng ≤ 36 giờ, tối đa ytPerDay lượt/ngày vì quota), hẹn giờ công khai.
 *     - Facebook: video dài thành bài video, tập ngắn thành Reels, qua lịch đăng của Fanpage.
 *     - TikTok: không có đăng tự động; app làm sẵn file + chú thích + ngày đăng, người dùng tự đăng rồi bấm "Đã đăng".
 */

const TZ = "Asia/Ho_Chi_Minh";
const HOUR = 3600_000, DAY = 24 * HOUR;
const parseJson = (raw) => JSON.parse(String(raw).replace(/^[\s\S]*?```(?:json)?\s*|```[\s\S]*$/g, "").trim().replace(/^[^{[]*/, ""));

/** Kênh tham khảo (số liệu YouTube Data API ngày 06/12/2026). Chỉ học format, không lấy nội dung. */
export const REFS = [
  { name: "CHUYỆN MA CHÚ 3 DUY", subs: 1_850_000, format: "Video dài 60–120 phút, một người kể, truyện nhiều phần", title: "CHUYỆN MA CHÚ 3 DUY | TẬP 626: PHẦN 1: ĐỘC TƯỚNG LỖ BAN", cadence: "2–3 video/tuần", median: 473_860 },
  { name: "NoSleep-VN", subs: 126_000, format: "Video 16–25 phút, gom vài chuyện hoặc địa điểm ma ám", title: "Thanh Niên Thuê Trọ MA Chỉ Vì Giá Rẻ", cadence: "2–3 video/tuần", median: 94_989 },
  { name: "Tiểu Khang", subs: 73_200, format: "Shorts 25–80 giây, đánh số liên tục", title: "Truyện ma … 134 #khangai", cadence: "gần như mỗi ngày", median: 48_482, note: "kênh mở 10/2025, video cao nhất 9,4 triệu lượt" },
  { name: "Nhà có ma", subs: 119_000, format: "Shorts 1–2,5 phút: “chuyện ma phần N - tên truyện”", title: "chuyện ma phần 144 - ông lão và con trâu", cadence: "mỗi 1–2 ngày", median: 41_462 },
  { name: "KHÔI NGUYỄN - Truyện Tâm Linh", subs: 125_000, format: "Một truyện chia 4–10 tập ngắn 1,5–3 phút, đăng tập liền ngày", title: "Gọi hồn - Tập 1 #chuyentamlinh", cadence: "mỗi ngày", median: 12_447, note: "kênh mở 06/2025, video cao nhất 9,9 triệu lượt" },
];

export const FORMATS = [
  { id: "combo", name: "Video dài + chia tập ngắn", desc: "Mỗi truyện thành 1 video dài kể chuyện đêm khuya (YouTube, Facebook) và được cắt thành các tập dọc 1,5–2 phút (TikTok, Shorts, Reels), mỗi ngày một tập, kéo người xem về video dài.", long: true, parts: true, words: 3500, partWords: 300,
    longTitle: "{TITLE} | Truyện Ma Đêm Khuya", partTitle: "{Title} - Tập {n} #truyenma #chuyentamlinh" },
  { id: "shorts", name: "Chỉ tập ngắn dọc", desc: "Kiểu “Tên truyện - Tập N”: một truyện chia 5–8 tập dọc 1,5–2 phút, đăng liền mỗi ngày trên TikTok, Shorts, Reels.", long: false, parts: true, words: 2000, partWords: 300,
    partTitle: "{Title} - Tập {n} #truyenma #chuyentamlinh" },
  { id: "long", name: "Chỉ video dài", desc: "Kể chuyện đêm khuya 20–35 phút cho YouTube và Facebook.", long: true, parts: false, words: 4500,
    longTitle: "{TITLE} | Truyện Ma Đêm Khuya" },
];
const fmt = (fid) => FORMATS.find((f) => f.id === fid) || FORMATS[0];

const SETTINGS_DEFAULT = { channel: "", pageId: "", hourShorts: 19, hourLong: 20, longPerWeek: 2, ytPerDay: 4, rate: 165, auto: false, genre: "Truyện ma Việt Nam" };
export function store() {
  const db = getDb();
  db.storybank ||= {};
  const b = db.storybank;
  b.stories ||= [];
  b.settings = { ...SETTINGS_DEFAULT, ...(b.settings || {}) };
  return b;
}
const find = (sid) => { const s = store().stories.find((x) => x.id === sid); if (!s) throw Object.assign(new Error("không tìm thấy truyện"), { status: 404 }); return s; };
function slog(s, text) { s.log ||= []; s.log.unshift({ at: nowIso(), text: String(text).slice(0, 300) }); s.log.length = Math.min(s.log.length, 30); saveDb(); log("info", `Kho truyện "${s.title}": ${text}`); }

export function setSettings(patch = {}) {
  const st = store().settings;
  if (patch.channel !== undefined) st.channel = String(patch.channel).slice(0, 80);
  if (patch.genre !== undefined) st.genre = String(patch.genre).slice(0, 120);
  if (patch.pageId !== undefined) { if (patch.pageId && !fbg.getPage(patch.pageId)) throw new Error("không tìm thấy Page"); st.pageId = String(patch.pageId || ""); }
  for (const [k, lo, hi] of [["hourShorts", 0, 23], ["hourLong", 0, 23], ["longPerWeek", 1, 7], ["ytPerDay", 1, 6], ["rate", 120, 220]]) if (patch[k] !== undefined) st[k] = Math.min(hi, Math.max(lo, Math.round(Number(patch[k]) || st[k])));
  if (patch.auto !== undefined) st.auto = !!patch.auto;
  saveDb();
  return st;
}

/* ------------------------------ 1. viết hàng loạt ------------------------------ */

const CRAFT = "Truyện ma Việt Nam để KỂ THÀNH TIẾNG trên video: sợ bằng không khí, âm thanh, chi tiết đời thường lệch đi và điều không được nói ra; nhịp chậm rồi dồn dập. Không máu me hay bạo lực chi tiết, không xúc phạm tín ngưỡng hay tôn giáo có thật, không dựa vào vụ án hay người có thật, không khẳng định là chuyện có thật. Bối cảnh Việt (làng quê, chung cư cũ, bệnh viện, ký túc xá, nghĩa trang, chợ đêm, công trường, ca đêm…), tên nhân vật Việt. Câu rõ ràng, không emoji, không ký hiệu, thoại luôn nói rõ ai nói.";

/** Tạo một mẻ truyện: AI nghĩ `count` cốt truyện khác nhau rồi viết dần ở nền. */
export async function createBatch({ count = 5, genre, idea = "", words, formatId = "combo" } = {}) {
  const st = store().settings;
  const f = fmt(formatId);
  count = Math.min(20, Math.max(1, Math.round(Number(count) || 5)));
  words = Math.min(9000, Math.max(800, Math.round(Number(words) || f.words)));
  genre = String(genre || st.genre).slice(0, 120);
  const have = store().stories.map((s) => s.title).slice(0, 80);
  const raw = await fbg.aiText(
    `Bạn là biên kịch truyện ma Việt Nam cho kênh kể chuyện trên YouTube/TikTok. Thể loại: ${genre}. ${CRAFT}
Nghĩ ${count} cốt truyện KHÁC HẲN NHAU (bối cảnh, kiểu ma, nhân vật, cú lật khác nhau), mỗi truyện tự trọn vẹn.
Trả về JSON thuần: {"stories":[{"title":"tên truyện ngắn 2-6 chữ, gợi rợn","logline":"1-2 câu","setting":"bối cảnh cụ thể","hook":"câu mở đầu khiến người nghe không lướt qua","twist":"cú lật cuối"}]}`,
    `${idea ? `Định hướng: ${idea}\n` : ""}${have.length ? `Tránh trùng các truyện đã có: ${have.join("; ")}` : ""}`,
  );
  let j;
  try { j = parseJson(raw); } catch { throw new Error("AI trả danh sách truyện không đúng dạng, thử lại"); }
  const out = [];
  for (const p of (j.stories || []).slice(0, count)) {
    const s = { id: id("stb"), status: "writing", genre, words, formatId: f.id, createdAt: nowIso(), title: String(p.title || "Truyện chưa đặt tên").slice(0, 100), logline: String(p.logline || "").slice(0, 500), setting: String(p.setting || "").slice(0, 300), hook: String(p.hook || "").slice(0, 300), twist: String(p.twist || "").slice(0, 300), beats: [], sections: [], log: [] };
    store().stories.unshift(s);
    out.push(s);
  }
  if (!out.length) throw new Error("AI chưa nghĩ được truyện nào, thử lại");
  saveDb();
  log("info", `Kho truyện: thêm ${out.length} truyện, đang viết ở nền`);
  setTimeout(() => runWriter().catch(() => {}), 100);
  return out.map(view);
}

let writing = false;
/** Viết lần lượt các truyện đang ở trạng thái "writing" (mỗi lượt AI một phần). */
export async function runWriter() {
  if (writing) return;
  writing = true;
  try {
    for (;;) {
      const s = store().stories.filter((x) => x.status === "writing").at(-1); // truyện cũ nhất trước
      if (!s) break;
      try { await writeStep(s); } catch (e) { s.status = "failed"; s.error = e.message; saveDb(); slog(s, `Lỗi khi viết: ${e.message}`); }
    }
  } finally { writing = false; }
}

/** Một bước: lập dàn ý (nếu chưa có) hoặc viết phần kế tiếp. */
async function writeStep(s) {
  const k = Math.max(2, Math.ceil(s.words / 700));
  if (!s.beats.length) {
    const raw = await fbg.aiText(`Bạn là nhà văn truyện ma Việt Nam. ${CRAFT}\nLập dàn ý ${k} phần cho truyện, phần 1 mở bằng câu hook, phần cuối có cú lật và cái kết đọng lại. Trả về JSON thuần: {"beats":["phần 1: chuyện gì xảy ra (2-3 câu)", "..."]}`,
      `Tên: ${s.title}\nLogline: ${s.logline}\nBối cảnh: ${s.setting}\nHook: ${s.hook}\nCú lật: ${s.twist}`);
    let j; try { j = parseJson(raw); } catch { throw new Error("AI trả dàn ý không đúng dạng"); }
    s.beats = (j.beats || []).slice(0, k).map((b) => String(b).slice(0, 600));
    if (!s.beats.length) throw new Error("AI chưa lập được dàn ý");
    saveDb();
    return;
  }
  const i = s.sections.length;
  const per = Math.round(s.words / s.beats.length);
  const raw = await fbg.aiText(`Bạn là nhà văn truyện ma Việt Nam. ${CRAFT}\nViết PHẦN ${i + 1}/${s.beats.length} của truyện, khoảng ${per} chữ, nối liền mạch phần trước (không chào, không tóm tắt lại, không đặt tiêu đề). ${i === 0 ? "Câu đầu tiên phải là câu hook khiến người nghe dừng lại." : ""}${i === s.beats.length - 1 ? "Đây là phần cuối: cú lật và cái kết đọng lại." : "Kết phần bằng một nhịp căng."}\nChỉ trả về lời kể, xuống dòng giữa các đoạn ngắn.`,
    `Tên: ${s.title}\nLogline: ${s.logline}\nBối cảnh: ${s.setting}\nCú lật: ${s.twist}\nDàn ý:\n${s.beats.map((b, n) => `${n + 1}. ${b}`).join("\n")}\n\nPHẦN CẦN VIẾT: ${s.beats[i]}${i ? `\n\nĐOẠN CUỐI PHẦN TRƯỚC (viết tiếp từ đây):\n${s.sections[i - 1].slice(-900)}` : ""}`);
  const text = String(raw).replace(/^```[\s\S]*?\n|```$/g, "").replace(/^\s*(PHẦN|Phần)\s*\d+[^\n]*\n/, "").trim();
  if (text.length < 100) throw new Error("AI viết quá ngắn");
  s.sections.push(text.slice(0, 20_000));
  if (s.sections.length >= s.beats.length) {
    s.text = s.sections.join("\n\n");
    s.wordCount = s.text.split(/\s+/).length;
    s.status = "draft";
    slog(s, `Viết xong ${s.wordCount} chữ (~${Math.round(s.wordCount / 170)} phút đọc)`);
  }
  saveDb();
}

/* ------------------------------ 2. chọn truyện → video ------------------------------ */

/** Cắt truyện thành các tập ngắn ở ranh giới đoạn văn. */
export function splitParts(text, partWords = 300) {
  const paras = String(text).split(/\n+/).map((x) => x.trim()).filter(Boolean);
  const parts = []; let cur = [], n = 0;
  for (const p of paras) {
    const w = p.split(/\s+/).length;
    if (n && n + w > partWords * 1.3) { parts.push(cur.join("\n")); cur = []; n = 0; }
    cur.push(p); n += w;
    if (n >= partWords) { parts.push(cur.join("\n")); cur = []; n = 0; }
  }
  if (cur.length) { if (parts.length && n < partWords * 0.4) parts[parts.length - 1] += `\n${cur.join("\n")}`; else parts.push(cur.join("\n")); }
  return parts;
}

const fill = (tpl, s, n) => String(tpl || "").replace(/\{TITLE\}/g, s.title.toUpperCase()).replace(/\{Title\}/g, s.title).replace(/\{n\}/g, n ?? "");

/** Chọn truyện làm video theo format (đưa vào hàng dựng). */
export function choose(sid, { formatId } = {}) {
  const s = find(sid);
  if (!s.text) throw new Error("truyện chưa viết xong");
  if (["rendering", "scheduled", "published"].includes(s.status)) throw new Error("truyện này đã làm video");
  s.formatId = fmt(formatId || s.formatId).id;
  s.status = "queued"; s.error = ""; s.video = null; s.items = [];
  saveDb();
  slog(s, `Chọn làm video: ${fmt(s.formatId).name}`);
  setTimeout(() => runRender().catch(() => {}), 100);
  return view(s);
}
export function unchoose(sid) { const s = find(sid); if (!["queued", "ready", "failed"].includes(s.status)) throw new Error("không bỏ chọn được lúc này"); s.status = s.text ? "draft" : "writing"; s.video = null; saveDb(); return view(s); }

let rendering = false;
export async function runRender() {
  if (rendering) return;
  rendering = true;
  try {
    for (;;) {
      const s = store().stories.find((x) => x.status === "queued" || (x.status === "rendering" && x.renderPid !== process.pid));
      if (!s) break;
      try { await renderStory(s); } catch (e) { s.status = "failed"; s.error = e.message; saveDb(); slog(s, `Dựng video lỗi: ${e.message}`); }
    }
  } finally { rendering = false; }
}

async function renderStory(s) {
  const sv = await import("./storyvideo.js");
  const f = fmt(s.formatId), st = store().settings;
  s.status = "rendering"; s.renderPid = process.pid; saveDb();
  const base = `bank_${s.id.slice(4, 12)}`;
  const video = { long: null, parts: [] };
  const channel = st.channel || (await import("./youtube.js").then((m) => m.state().channel?.title).catch(() => "")) || "kênh";
  if (f.long) {
    const intro = `Chào mừng bạn đến với ${channel}. Đêm nay, mời bạn nghe câu chuyện: ${s.title}.`;
    const outro = "Câu chuyện đến đây là hết. Nếu thấy hay, hãy đăng ký kênh và để lại bình luận, bạn muốn nghe chuyện gì vào đêm mai.";
    const r = await sv.render({ text: `${intro}\n${s.text}\n${outro}`, title: s.title.toUpperCase(), sub: "Truyện ma đêm khuya · truyện hư cấu", rate: st.rate, seed: s.title.length, name: `${base}_long` });
    video.long = { url: r.url, file: r.file, duration: r.duration };
  }
  if (f.parts) {
    const parts = splitParts(s.text, f.partWords);
    for (let i = 0; i < parts.length; i++) {
      const n = i + 1, last = n === parts.length;
      const text = `${s.title}. Tập ${n}.\n${parts[i]}\n${last ? "Hết truyện." : `Còn tiếp ở tập ${n + 1}.`}${f.long ? " Nghe trọn truyện trên kênh YouTube." : ""}`;
      const r = await sv.render({ text, title: `${s.title.toUpperCase()} — Tập ${n}`, sub: `${n}/${parts.length}`, vertical: true, rate: st.rate, seed: s.title.length + n, name: `${base}_p${String(n).padStart(2, "0")}` });
      video.parts.push({ n, of: parts.length, url: r.url, file: r.file, duration: r.duration });
      s.video = video; saveDb();
    }
  }
  s.video = video;
  s.status = "ready";
  slog(s, `Đã dựng${video.long ? ` video dài ${Math.round(video.long.duration / 60)} phút` : ""}${video.parts.length ? ` + ${video.parts.length} tập dọc` : ""}${st.auto ? "" : ", chờ duyệt"}`);
  if (st.auto) approve(s.id);
}

/* ------------------------------ 3. duyệt → lên lịch đăng ------------------------------ */

const vnSlot = (t, hour) => fbg.vnSlot(t, `${String(hour).padStart(2, "0")}:00`);
const allItems = () => store().stories.flatMap((s) => (s.items || []).map((it) => ({ ...it, sid: s.id })));
/** Ngày trống kế tiếp cho tập ngắn: mỗi ngày một tập, nối tiếp các truyện đã lên lịch. */
function nextShortSlot(now, taken) {
  const st = store().settings;
  const last = Math.max(0, ...allItems().filter((x) => x.kind === "part").map((x) => Date.parse(x.at)), ...taken);
  let t = vnSlot(last ? last + DAY : now, st.hourShorts).getTime();
  while (t < now + HOUR) t += DAY;
  return t;
}
function nextLongSlot(now, notBefore) {
  const st = store().settings;
  const gap = Math.max(1, Math.round(7 / st.longPerWeek)) * DAY;
  const last = Math.max(0, ...allItems().filter((x) => x.kind === "long").map((x) => Date.parse(x.at)));
  let t = vnSlot(Math.max(last ? last + gap : now, notBefore || 0), st.hourLong).getTime();
  while (t < now + HOUR) t += DAY;
  return t;
}

export function captions(s, kind, n, of) {
  const f = fmt(s.formatId);
  const tags = "#truyenma #chuyentamlinh #kinhdi #truyenmavietnam";
  if (kind === "long") return { title: [...fill(f.longTitle, s)].slice(0, 100).join(""), desc: `${s.logline}\n\nTruyện hư cấu, lời đọc bằng giọng máy. Đăng ký kênh để nghe truyện mới mỗi tuần.\n\n${tags}`, fb: `🎧 ${s.title.toUpperCase()}\n\n${s.logline}\n\nTruyện hư cấu. ${tags}` };
  const t = fill(f.partTitle, s, n);
  return { title: [...`${t}${/#shorts/i.test(t) ? "" : " #shorts"}`].slice(0, 100).join(""), desc: `${s.title} — Tập ${n}/${of}. ${s.logline}\nTruyện hư cấu, lời đọc bằng giọng máy.\n${tags}`, fb: `${s.title} — Tập ${n}/${of} 👀\n${n < of ? `Tập ${n + 1} lên vào ngày mai.` : "Tập cuối!"}\n${tags}`, tiktok: `${s.title} - Tập ${n}/${of} 😱 ${n < of ? "Theo dõi để xem tập tiếp." : "Tập cuối!"} ${tags} #fyp #xuhuong` };
}

/** Duyệt truyện đã dựng: lên lịch đăng cho mọi nền tảng. */
export function approve(sid, now = Date.now()) {
  const s = find(sid);
  if (s.status !== "ready") throw new Error(s.status === "scheduled" ? "truyện đã lên lịch" : "video chưa dựng xong");
  const st = store().settings;
  const page = st.pageId ? fbg.getPage(st.pageId) : null;
  const items = [];
  const taken = [];
  for (const p of s.video.parts || []) {
    const at = nextShortSlot(now, taken); taken.push(at);
    const c = captions(s, "part", p.n, p.of);
    items.push({ key: `yt:p${p.n}`, platform: "youtube", kind: "part", n: p.n, at: new Date(at).toISOString(), status: "waiting", title: c.title });
    items.push({ key: `tt:p${p.n}`, platform: "tiktok", kind: "part", n: p.n, at: new Date(at).toISOString(), status: "manual", caption: c.tiktok });
    if (page && page.enabled !== false) items.push({ key: `fb:p${p.n}`, platform: "facebook", kind: "part", n: p.n, at: new Date(at).toISOString(), status: "waiting" });
  }
  if (s.video.long) {
    const at = nextLongSlot(now, taken[0]);
    const c = captions(s, "long");
    items.push({ key: "yt:long", platform: "youtube", kind: "long", at: new Date(at).toISOString(), status: "waiting", title: c.title });
    if (page && page.enabled !== false) items.push({ key: "fb:long", platform: "facebook", kind: "long", at: new Date(at).toISOString(), status: "waiting" });
  }
  // Facebook: tạo bài theo lịch ngay (Fanpage tự đăng đúng giờ).
  for (const it of items.filter((x) => x.platform === "facebook")) {
    const c = captions(s, it.kind, it.n, s.video.parts?.length);
    const url = it.kind === "long" ? s.video.long.url : s.video.parts.find((p) => p.n === it.n).url;
    try {
      const post = fbg.createPost({ text: c.fb, media: [{ type: "video", url }], format: it.kind === "part" ? "reel" : "post", pageIds: [page.id], scheduledAt: it.at, topic: `${s.title}${it.n ? ` — Tập ${it.n}` : ""}`, approve: true });
      Object.assign(it, { postId: post.id, status: "scheduled" });
    } catch (e) { Object.assign(it, { status: "failed", error: e.message }); }
  }
  s.items = items; s.status = "scheduled"; s.approvedAt = nowIso();
  saveDb();
  const first = items.map((x) => x.at).sort()[0];
  slog(s, `Đã duyệt: ${items.length} lượt đăng, bắt đầu ${new Date(first).toLocaleString("vi-VN", { timeZone: TZ })}`);
  setTimeout(() => runUploads().catch(() => {}), 200);
  return view(s);
}

/** TikTok: người dùng tự đăng xong thì đánh dấu. */
export function markManual(sid, key, done = true) {
  const s = find(sid);
  const it = (s.items || []).find((x) => x.key === key && x.platform === "tiktok");
  if (!it) throw new Error("không có lượt đăng này");
  it.status = done ? "done" : "manual"; it.doneAt = done ? nowIso() : undefined;
  saveDb(); finish(s);
  return view(s);
}

let uploading = false;
/** YouTube: tải dần các video sắp tới giờ (≤ 36 giờ), tôn trọng quota ytPerDay. Cập nhật trạng thái mọi lượt đăng. */
export async function runUploads(now = Date.now()) {
  if (uploading) return;
  uploading = true;
  try {
    const st = store().settings;
    const yt = await import("./youtube.js");
    for (const s of store().stories.filter((x) => x.status === "scheduled")) {
      for (const it of s.items || []) {
        if (it.platform === "youtube" && it.ref) { const u = yt.uploadStatus(it.ref); if (u) Object.assign(it, { status: u.status === "ok" ? "ok" : u.status === "failed" ? "failed" : "uploading", url: u.url || it.url, error: u.error || "" }); }
        if (it.platform === "facebook" && it.postId) { const p = fbg.store().posts.find((x) => x.id === it.postId); if (p) { const r = p.results?.[st.pageId]; it.status = p.status === "published" ? "ok" : p.status === "failed" ? "failed" : "scheduled"; it.url = r?.url || it.url; it.error = p.error || r?.error || ""; } }
      }
    }
    if (!yt.connected()) return;
    const usedToday = allItems().filter((x) => x.platform === "youtube" && x.uploadedAt && now - Date.parse(x.uploadedAt) < DAY).length;
    let budget = st.ytPerDay - usedToday;
    const due = store().stories.filter((x) => x.status === "scheduled").flatMap((s) => (s.items || []).filter((it) => it.platform === "youtube" && it.status === "waiting" && Date.parse(it.at) - now < 36 * HOUR).map((it) => ({ s, it }))).sort((a, b) => Date.parse(a.it.at) - Date.parse(b.it.at));
    for (const { s, it } of due) {
      if (budget <= 0) break;
      const file = it.kind === "long" ? s.video.long?.file : s.video.parts?.find((p) => p.n === it.n)?.file;
      if (!file || !fs.existsSync(file)) { Object.assign(it, { status: "failed", error: "không còn file video" }); continue; }
      const c = captions(s, it.kind, it.n, s.video.parts?.length);
      const at = Date.parse(it.at);
      try {
        const up = yt.publishLocal(file, { title: c.title, description: c.desc, tags: "truyện ma,chuyện tâm linh,kinh dị,truyện ma việt nam", ...(at > now + 5 * 60_000 ? { publishAt: new Date(at).toISOString(), privacy: "private" } : { privacy: "public" }) });
        Object.assign(it, { ref: up.id, status: "uploading", uploadedAt: nowIso() });
        budget--;
        slog(s, `YouTube: đang tải ${it.kind === "long" ? "video dài" : `tập ${it.n}`}, công khai ${new Date(at).toLocaleString("vi-VN", { timeZone: TZ })}`);
      } catch (e) { Object.assign(it, { status: "failed", error: e.message }); slog(s, `YouTube lỗi: ${e.message}`); }
    }
    saveDb();
    for (const s of store().stories.filter((x) => x.status === "scheduled")) finish(s);
  } finally { uploading = false; }
}
function finish(s) {
  if (s.status === "scheduled" && (s.items || []).length && s.items.every((x) => ["ok", "done"].includes(x.status))) { s.status = "published"; slog(s, "Đã đăng xong mọi nền tảng"); }
}

/** Lịch TikTok cần tự đăng (hôm nay và quá hạn trước, rồi sắp tới). */
export function tiktokQueue(now = Date.now()) {
  return store().stories.flatMap((s) => (s.items || []).filter((x) => x.platform === "tiktok" && x.status === "manual").map((it) => ({ sid: s.id, key: it.key, title: s.title, n: it.n, at: it.at, due: Date.parse(it.at) <= now + 12 * HOUR, caption: it.caption, url: s.video?.parts?.find((p) => p.n === it.n)?.url || "" }))).sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

/* ------------------------------ xem / sửa / xoá ------------------------------ */

export function view(s) {
  const strip = (v) => v && { url: v.url, duration: v.duration, ...(v.n ? { n: v.n, of: v.of } : {}) };
  return { id: s.id, status: s.status, title: s.title, logline: s.logline, setting: s.setting, hook: s.hook, twist: s.twist, genre: s.genre, words: s.words, wordCount: s.wordCount || 0, formatId: s.formatId,
    progress: s.status === "writing" ? `${s.sections.length}/${s.beats.length || "?"} phần` : "", text: s.text || "", error: s.error || "", createdAt: s.createdAt,
    video: s.video ? { long: strip(s.video.long), parts: (s.video.parts || []).map(strip) } : null, items: (s.items || []).map((x) => ({ ...x })), log: (s.log || []).slice(0, 10) };
}
export function state() {
  const b = store();
  return { settings: b.settings, formats: FORMATS, refs: REFS, stories: b.stories.map(view), tiktok: tiktokQueue(), writing, rendering };
}
export function update(sid, patch = {}) {
  const s = find(sid);
  if (!["draft", "failed"].includes(s.status)) throw new Error("chỉ sửa được truyện chưa làm video");
  if (patch.title) s.title = String(patch.title).slice(0, 100);
  if (patch.text !== undefined && String(patch.text).trim()) { s.text = String(patch.text).slice(0, 80_000); s.wordCount = s.text.split(/\s+/).length; s.sections = [s.text]; }
  if (patch.formatId) s.formatId = fmt(patch.formatId).id;
  if (s.status === "failed" && s.text) s.status = "draft";
  saveDb();
  return view(s);
}
/** Viết lại truyện bị lỗi giữa chừng (giữ phần đã viết). */
export function retry(sid) {
  const s = find(sid);
  if (s.status !== "failed") throw new Error("truyện không bị lỗi");
  s.error = "";
  if (!s.text) { s.status = "writing"; setTimeout(() => runWriter().catch(() => {}), 100); }
  else { s.status = s.video ? "queued" : "draft"; if (s.video) setTimeout(() => runRender().catch(() => {}), 100); }
  saveDb();
  return view(s);
}
export async function remove(sid) {
  const s = find(sid);
  for (const it of s.items || []) if (it.postId && it.status !== "ok") await fbg.deletePost(it.postId).catch(() => {});
  for (const v of [s.video?.long, ...(s.video?.parts || [])]) if (v?.file && !(s.items || []).some((x) => x.platform === "youtube" && x.status === "uploading")) fs.rmSync(v.file, { force: true });
  store().stories = store().stories.filter((x) => x.id !== sid);
  saveDb();
  return { ok: true };
}

export function start() {
  tasks.registerTicker("storybank", 5 * 60_000, async () => {
    await runWriter().catch((e) => log("warn", `Kho truyện viết: ${e.message}`));
    await runRender().catch((e) => log("warn", `Kho truyện dựng: ${e.message}`));
    await runUploads().catch((e) => log("warn", `Kho truyện đăng: ${e.message}`));
  });
  setTimeout(() => { runWriter().catch(() => {}); runRender().catch(() => {}); }, 20_000);
}
