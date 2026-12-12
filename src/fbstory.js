import { getDb, saveDb, log } from "./store.js";
import { id, nowIso } from "./util.js";
import * as fbg from "./fbgraph.js";
let ytMod = null;
import("./youtube.js").then((m) => { ytMod = m; }).catch(() => {});

/**
 * Truyện dài kỳ cho Fanpage (vd kênh truyện khoa học viễn tưởng về AI).
 *
 *  - Tạo truyện: AI viết "kinh thánh" (logline, thế giới, nhân vật, mạch lớn) + dàn ý từng tập.
 *  - Mỗi tập: AI đọc kinh thánh, dàn ý tập đó, tóm tắt mọi tập trước và đoạn kết tập liền trước,
 *    rồi viết tập mới nối tiếp, kết bằng câu móc. Tập được đặt lịch đăng đều (perWeek tập/tuần,
 *    vào giờ đã chọn). auto=true: tập viết xong được duyệt đăng luôn; không thì vào Chờ duyệt.
 *  - Tương tác (interactive): cuối tập hỏi độc giả chọn A hay B; tập sau chỉ được viết khi tập
 *    trước đã lên sóng, app đếm bình luận A/B trên Facebook rồi viết theo lựa chọn nhiều hơn.
 *  - Không tương tác: luôn viết sẵn trước `ahead` tập.
 */

const TZ = "Asia/Ho_Chi_Minh";
const HOUR = 3600_000, DAY = 24 * HOUR;
const list = () => (fbg.store().series ||= []);
const find = (sid) => { const s = list().find((x) => x.id === sid); if (!s) throw Object.assign(new Error("không tìm thấy truyện"), { status: 404 }); return s; };
const parseJson = (raw) => JSON.parse(String(raw).replace(/^[\s\S]*?```(?:json)?\s*|```[\s\S]*$/g, "").trim().replace(/^[^{[]*/, ""));

export const DEFAULT_GENRE = "Khoa học viễn tưởng về AI";
const isHorror = (g) => /ma|kinh dị|tâm linh|horror/i.test(g);
const isScifi = (g) => /viễn tưởng|\bAI\b|robot|sci-?fi/i.test(g);
/** Lời dặn nhà văn theo thể loại. */
function craft(s) {
  if (isHorror(s.genre)) return "Truyện ma Việt Nam: sợ bằng không khí, âm thanh, chi tiết đời thường lệch đi một chút và điều không được nói ra; nhịp chậm rồi dồn dập. Không máu me hay bạo lực chi tiết, không xúc phạm tín ngưỡng hay tôn giáo có thật, không dựa vào vụ án hay người có thật. Bối cảnh Việt (làng quê, chung cư cũ, bệnh viện, ký túc xá, nghĩa trang, ca đêm…), tên nhân vật Việt.";
  if (isScifi(s.genre)) return "Khoa học trong truyện nghe hợp lý (AI, robot, mạng nơ-ron, ý thức máy, đạo đức AI…), không sến, không giảng đạo. Tên nhân vật và bối cảnh có thể là Việt Nam tương lai.";
  return "Văn hấp dẫn, nhân vật Việt, bối cảnh cụ thể, không sến, không giảng đạo.";
}
const where = (s) => (s.video?.on ? "làm thành video có giọng đọc đăng YouTube/TikTok/Facebook" : "đăng Facebook");
/** Viết cho tai nghe khi làm video. */
const forEar = (s) => (s.video?.on ? " Đây là LỜI KỂ ĐỂ ĐỌC THÀNH TIẾNG: câu rõ ràng, không emoji, không ký hiệu, không chú thích trong ngoặc, thoại luôn nói rõ ai nói, kể ở ngôi thứ nhất hoặc thứ ba nhất quán." : " Câu ngắn dễ đọc trên điện thoại, đoạn ngắn 1-3 câu.");
const VIDEO_DEFAULT = { on: false, youtube: true, shorts: true, facebook: true, rate: 165 };

/* ------------------------------ tạo truyện ------------------------------ */

export async function createSeries(input = {}) {
  const video = input.video?.on ? { ...VIDEO_DEFAULT, ...pickVideo(input.video), on: true } : null;
  const p = input.pageId ? fbg.getPage(input.pageId) : null;
  if (input.pageId && !p) throw new Error("không tìm thấy Page");
  if (!p && !video) throw new Error("chọn Page đăng truyện (hoặc bật làm video để đăng YouTube/TikTok)");
  const episodes = Math.min(100, Math.max(3, Math.round(Number(input.episodes) || 20)));
  const s = {
    id: id("srs"), pageId: p?.id || "", video, status: "draft", createdAt: nowIso(),
    genre: String(input.genre || DEFAULT_GENRE).slice(0, 120),
    idea: String(input.idea || "").slice(0, 2000),
    tone: String(input.tone || "").slice(0, 300),
    episodes, perWeek: Math.min(7, Math.max(1, Math.round(Number(input.perWeek) || 3))),
    hour: Number.isInteger(Number(input.hour)) && input.hour !== "" && input.hour !== null && input.hour !== undefined ? Math.min(23, Math.max(0, Number(input.hour))) : (fbg.store().insights[p?.id]?.topHours?.[0] ?? 20),
    words: Math.min(maxWords(video), Math.max(250, Math.round(Number(input.words) || (video ? 1200 : 600)))),
    interactive: !!input.interactive, auto: !!input.auto, ahead: 2,
    hashtags: String(input.hashtags || (isHorror(input.genre || "") ? "#TruyenMa #KinhDi #TruyenMaVietNam" : isScifi(input.genre || DEFAULT_GENRE) ? "#TruyenAI #KhoaHocVienTuong" : "#TruyenDaiKy")).slice(0, 200),
    eps: [], log: [],
  };
  await planSeries(s, input.title);
  list().unshift(s);
  saveDb();
  slog(s, `Đã lập dàn ý ${s.outline.length} tập`);
  return s;
}

/** AI viết kinh thánh + dàn ý. Gọi lại để lập lại dàn ý cho các tập chưa viết. */
async function planSeries(s, title = "") {
  const done = s.eps.filter((e) => e.text);
  const raw = await fbg.aiText(
    `Bạn là nhà văn người Việt, viết truyện dài kỳ ${where(s)}. Thể loại: ${s.genre}. Truyện phải có thế giới nhất quán, nhân vật có động cơ rõ, mỗi tập có xung đột và kết bằng câu móc khiến người đọc chờ tập sau. ${craft(s)}
Trả về JSON thuần, không markdown:
{"title":"tên truyện ngắn, gợi tò mò","logline":"1-2 câu","world":"bối cảnh, năm, công nghệ, luật chơi của thế giới (3-5 câu)","characters":[{"name":"","role":"","desc":"ngoại hình, tính cách, bí mật, động cơ"}],"arcs":"mạch truyện lớn: mở đầu, các bước ngoặt, cao trào, kết (4-6 câu)","outline":[{"n":1,"title":"tên tập","beats":"2-3 câu: chuyện gì xảy ra, bước ngoặt, câu móc cuối tập"}]}
outline phải đủ ${s.episodes} tập${done.length ? `, giữ nguyên tinh thần các tập 1-${done.length} đã đăng` : ""}.`,
    `${title ? `Tên truyện mong muốn: ${title}\n` : ""}${s.idea ? `Ý tưởng của tác giả: ${s.idea}\n` : "Tự nghĩ một ý tưởng độc đáo.\n"}${s.tone ? `Giọng văn: ${s.tone}\n` : ""}${done.length ? `Các tập đã đăng:\n${done.map((e) => `Tập ${e.n} "${e.title}": ${e.summary}`).join("\n")}` : ""}`,
  );
  let j;
  try { j = parseJson(raw); } catch { throw new Error("AI trả dàn ý không đúng dạng, bấm lập lại"); }
  if (!Array.isArray(j.outline) || !j.outline.length) throw new Error("AI chưa lập được dàn ý, thử lại");
  s.title = String(title || j.title || s.title || "Truyện chưa đặt tên").slice(0, 120);
  s.bible = { logline: String(j.logline || "").slice(0, 600), world: String(j.world || "").slice(0, 2000), arcs: String(j.arcs || "").slice(0, 2000),
    characters: (j.characters || []).slice(0, 12).map((c) => ({ name: String(c.name || "").slice(0, 60), role: String(c.role || "").slice(0, 80), desc: String(c.desc || "").slice(0, 500) })) };
  const keep = new Map((s.outline || []).filter((o) => done.some((e) => e.n === o.n)).map((o) => [o.n, o]));
  s.outline = j.outline.slice(0, s.episodes).map((o, i) => keep.get(i + 1) || { n: i + 1, title: String(o.title || `Tập ${i + 1}`).slice(0, 120), beats: String(o.beats || "").slice(0, 800) });
  s.episodes = s.outline.length;
}

export async function replan(sid) { const s = find(sid); await planSeries(s); saveDb(); slog(s, "Đã lập lại dàn ý các tập chưa viết"); return s; }

export function updateSeries(sid, patch = {}) {
  const s = find(sid);
  for (const k of ["idea", "tone", "hashtags", "genre"]) if (patch[k] !== undefined) s[k] = String(patch[k]).slice(0, k === "idea" ? 2000 : 300);
  if (patch.title) s.title = String(patch.title).slice(0, 120);
  if (patch.perWeek !== undefined) s.perWeek = Math.min(7, Math.max(1, Math.round(Number(patch.perWeek) || 3)));
  if (patch.hour !== undefined) s.hour = Math.min(23, Math.max(0, Math.round(Number(patch.hour) || 0)));
  if (patch.words !== undefined) s.words = Math.min(maxWords(s.video), Math.max(250, Math.round(Number(patch.words) || 600)));
  if (patch.interactive !== undefined) s.interactive = !!patch.interactive;
  if (patch.video !== undefined) {
    if (patch.video === false || patch.video?.on === false) s.video = s.video ? { ...s.video, on: false } : null;
    else s.video = { ...VIDEO_DEFAULT, ...(s.video || {}), ...pickVideo(patch.video), on: true };
  }
  if (patch.ep && typeof patch.ep === "object") {
    // Sửa tên/lời một tập chưa lên sóng (video thì dựng lại sau khi sửa).
    const e = s.eps.find((x) => x.n === Number(patch.ep.n));
    if (!e) throw new Error("không có tập này");
    const post = e.postId && fbg.store().posts.find((x) => x.id === e.postId);
    if (e.yt?.long || ["published", "publishing", "scheduled"].includes(post?.status)) throw new Error("tập này đã gửi lên nền tảng, không sửa ở đây");
    if (patch.ep.title !== undefined) e.title = epTitle(s, patch.ep.title, e.n).slice(0, 120);
    if (patch.ep.text !== undefined && String(patch.ep.text).trim()) e.text = String(patch.ep.text).slice(0, 20_000);
    if (patch.ep.teaser !== undefined) e.teaser = String(patch.ep.teaser).slice(0, 1500);
    if (e.video) { if (post) { fbg.store().posts = fbg.store().posts.filter((x) => x.id !== post.id); e.postId = undefined; } e.video = { status: "queued" }; e.approved = false; if (e.yt) e.yt = null; setTimeout(() => processVideos().catch(() => {}), 100); }
    else if (post) post.text = formatPost(s, e, e.poll);
    slog(s, `Đã sửa tập ${e.n}${e.video ? ", đang dựng lại video" : ""}`);
  }
  if (patch.pageId !== undefined) {
    if (patch.pageId && !fbg.getPage(patch.pageId)) throw new Error("không tìm thấy Page");
    if (!patch.pageId && !s.video?.on) throw new Error("truyện không làm video thì phải có Page");
    s.pageId = String(patch.pageId || "");
  }
  if (patch.auto !== undefined) { s.auto = !!patch.auto; slog(s, s.auto ? "Bật tự đăng tập mới" : "Tắt tự đăng: tập mới vào Chờ duyệt"); }
  if (patch.outline && Array.isArray(patch.outline)) for (const o of patch.outline) { const x = s.outline.find((y) => y.n === Number(o.n)); if (x && !s.eps.some((e) => e.n === x.n && e.text)) { if (o.title !== undefined) x.title = String(o.title).slice(0, 120); if (o.beats !== undefined) x.beats = String(o.beats).slice(0, 800); } }
  if (patch.status && ["running", "paused"].includes(patch.status)) {
    if (patch.status === "running" && fbg.getPage(s.pageId)?.enabled === false) throw new Error("Page đang tắt trong app");
    s.status = patch.status; s.nextAt = null; slog(s, s.status === "running" ? "Bắt đầu chạy truyện" : "Tạm dừng truyện");
  }
  saveDb();
  return s;
}
export function deleteSeries(sid) { const g = fbg.store(); g.series = list().filter((x) => x.id !== sid); saveDb(); return { ok: true }; }

function slog(s, text) { s.log ||= []; s.log.unshift({ at: nowIso(), text: String(text).slice(0, 300) }); s.log.length = Math.min(s.log.length, 40); saveDb(); log("info", `Truyện "${s.title}": ${text}`); }

/* ------------------------------ lịch đăng ------------------------------ */

/** Giờ đăng của tập kế tiếp: cách tập trước 7/perWeek ngày, đúng giờ s.hour (giờ VN). */
export function nextSlot(s, now = Date.now()) {
  const last = s.eps.filter((e) => e.at).map((e) => Date.parse(e.at)).sort((a, b) => b - a)[0];
  const gap = Math.max(1, Math.round(7 / s.perWeek));
  let base = last ? last + gap * DAY : now;
  let slot = fbg.vnSlot(base, `${String(s.hour).padStart(2, "0")}:00`);
  while (slot.getTime() < now + 30 * 60_000) slot = new Date(slot.getTime() + DAY);
  return slot;
}

/* ------------------------------ bình chọn ------------------------------ */

const fold = (t) => String(t || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/đ/g, "d").toLowerCase();
/** Đếm phiếu A/B trong bình luận: "A", "chọn A", "a nha", "1"… Mỗi người một phiếu (lấy bình luận đầu). */
export function countVotes(comments) {
  const seen = new Set(); const v = { A: 0, B: 0 };
  for (const c of comments) {
    const who = c.from?.id || c.id;
    if (seen.has(who)) continue;
    const t = ` ${fold(c.message).replace(/[^a-z0-9]+/g, " ")} `;
    const a = / (a|1|chon a|phuong an a) /.test(t), b = / (b|2|chon b|phuong an b) /.test(t);
    if (a === b) continue;
    seen.add(who); a ? v.A++ : v.B++;
  }
  return v;
}

async function readVotes(s, ep) {
  const all = [];
  const post = fbg.store().posts.find((x) => x.id === ep.postId);
  const fbId = post?.results?.[s.pageId]?.fbId;
  const p = s.pageId ? fbg.getPage(s.pageId) : null;
  if (fbId && p) { const r = await fbg.graph("GET", `${fbId}/comments`, { token: p.token, params: { limit: 200, fields: "id,message,from{id}", filter: "toplevel" } }).catch(() => null); all.push(...(r?.data || [])); }
  // Video: đếm cả bình luận trên YouTube (video dài và Shorts).
  const yt = s.video?.on ? await import("./youtube.js") : null;
  for (const k of ["long", "short"]) {
    const ref = ep.yt?.[k]?.ref, st = ref && yt?.uploadStatus(ref), vid = st?.url?.match(/[?&]v=([\w-]+)/)?.[1];
    if (vid) all.push(...(await yt.videoComments(vid).catch(() => [])).map((c) => ({ ...c, from: { id: `yt:${c.from.id}` } })));
  }
  return fbId || all.length ? countVotes(all) : null;
}

/* ------------------------------ viết tập ------------------------------ */

function formatPost(s, ep, poll) {
  const first = s.eps.find((e) => e.n === 1);
  const firstUrl = first && ep.n > 1 ? fbg.store().posts.find((x) => x.id === first.postId)?.results?.[s.pageId]?.url : "";
  return [
    `📖 ${s.title.toUpperCase()} — Tập ${ep.n}/${s.episodes}: ${ep.title}`,
    "",
    ep.text.trim(),
    "",
    poll ? `🗳️ Bạn chọn hướng nào cho tập sau?\nA. ${poll.a}\nB. ${poll.b}\n👉 Bình luận A hoặc B — lựa chọn nhiều hơn sẽ thành sự thật ở tập ${ep.n + 1}.` : ep.n < s.episodes ? `⏭️ Tập ${ep.n + 1} lên sóng ${new Intl.DateTimeFormat("vi-VN", { timeZone: TZ, weekday: "long", hour: "2-digit", minute: "2-digit" }).format(nextSlotAfter(s, ep))}. Theo dõi Page để không lỡ!` : "— HẾT —\nCảm ơn bạn đã đồng hành cùng truyện! 💙",
    firstUrl ? `📚 Đọc từ tập 1: ${firstUrl}` : "",
    s.hashtags,
  ].filter((x, i, a) => x !== "" || (i > 0 && a[i - 1] !== "")).join("\n").trim();
}
const nextSlotAfter = (s, ep) => { const gap = Math.max(1, Math.round(7 / s.perWeek)); return fbg.vnSlot(Date.parse(ep.at) + gap * DAY, `${String(s.hour).padStart(2, "0")}:00`); };

/** AI hay lặp tên truyện và "Tập n" trong tên tập: bỏ đi cho gọn. */
export function epTitle(s, raw, n) {
  let t = String(raw || "").trim();
  const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  t = t.replace(new RegExp(`^${esc(s.title)}\\s*[-–—:|]*\\s*`, "i"), "").replace(new RegExp(`^(tập|tap)\\s*${n}\\s*(\\/\\s*\\d+)?\\s*[-–—:|.]*\\s*`, "i"), "").trim();
  return t || `Tập ${n}`;
}

/** Viết tập n (mặc định tập kế tiếp) và đặt lịch đăng. */
export async function writeEpisode(sid, { now = Date.now() } = {}) {
  const s = find(sid);
  const n = (s.eps.filter((e) => e.text).map((e) => e.n).sort((a, b) => b - a)[0] || 0) + 1;
  if (n > s.episodes) { s.status = "done"; saveDb(); throw new Error("truyện đã viết đủ tập"); }
  const o = s.outline.find((x) => x.n === n) || { n, title: `Tập ${n}`, beats: "" };
  const prev = s.eps.filter((e) => e.text).sort((a, b) => a.n - b.n);
  const last = prev.at(-1);
  let voteNote = "";
  if (s.interactive && last?.poll) {
    const v = last.votes || (await readVotes(s, last).catch(() => null)) || { A: 0, B: 0 };
    last.votes = v;
    const pick = v.A === v.B ? (Math.random() < 0.5 ? "A" : "B") : v.A > v.B ? "A" : "B";
    last.choice = pick;
    voteNote = `\nĐỘC GIẢ ĐÃ CHỌN ${pick} (${v.A} phiếu A, ${v.B} phiếu B): "${pick === "A" ? last.poll.a : last.poll.b}". Tập này PHẢI đi theo lựa chọn đó, điều chỉnh dàn ý nếu cần.`;
  }
  const isLast = n === s.episodes;
  const askPoll = s.interactive && !isLast;
  const raw = await fbg.aiText(
    `Bạn là nhà văn người Việt, đang viết truyện dài kỳ "${s.title}" (${s.genre}) ${where(s)}. ${craft(s)} Viết TẬP ${n}/${s.episodes} bằng tiếng Việt, khoảng ${s.words} chữ: văn sinh động, có thoại, giữ nhất quán thế giới và tính cách nhân vật, không tóm tắt lại tập trước dài dòng.${forEar(s)} ${isLast ? "Đây là TẬP CUỐI: khép lại mọi mạch truyện, cái kết đọng lại." : "Kết tập bằng câu móc gây tò mò."}${s.tone ? `\nGiọng văn: ${s.tone}` : ""}
Trả về JSON thuần, không markdown: {"title":"tên tập","text":"nội dung tập (dùng \\n xuống dòng)","summary":"tóm tắt 2-3 câu các sự kiện chính của tập này, để nhớ cho tập sau"${s.video?.on && s.video.shorts ? ',"teaser":"lời đọc 70-110 chữ cho video ngắn dọc (TikTok/Shorts): mở bằng một câu gây rợn ngay giây đầu, kể đoạn căng nhất của tập nhưng không lộ kết, kết bằng câu mời nghe trọn tập trên kênh"' : ""}${askPoll ? ',"poll":{"a":"lựa chọn A, 1 câu ngắn","b":"lựa chọn B, 1 câu ngắn"}' : ""}}`,
    `KINH THÁNH TRUYỆN
Logline: ${s.bible.logline}
Thế giới: ${s.bible.world}
Nhân vật:\n${s.bible.characters.map((c) => `- ${c.name} (${c.role}): ${c.desc}`).join("\n")}
Mạch lớn: ${s.bible.arcs}

DÀN Ý TẬP ${n} "${o.title}": ${o.beats}
${s.outline.find((x) => x.n === n + 1) ? `(Tập sau dự kiến: ${s.outline.find((x) => x.n === n + 1).beats})` : ""}

CÁC TẬP ĐÃ ĐĂNG:\n${prev.map((e) => `Tập ${e.n} "${e.title}": ${e.summary}${e.choice ? ` [độc giả chọn ${e.choice}]` : ""}`).join("\n") || "(đây là tập đầu)"}
${last ? `\nĐOẠN KẾT TẬP ${last.n} (viết nối tiếp từ đây):\n${last.text.slice(-700)}` : ""}${voteNote}`,
  );
  let j;
  try { j = parseJson(raw); } catch { j = { title: o.title, text: raw, summary: o.beats }; }
  if (!String(j.text || "").trim()) throw new Error("AI chưa viết được tập này, thử lại");
  const at = nextSlot(s, now);
  const ep = { n, title: epTitle(s, j.title || o.title, n).slice(0, 120), text: String(j.text).slice(0, 12_000), summary: String(j.summary || o.beats).slice(0, 600), at: at.toISOString(), writtenAt: nowIso(),
    ...(askPoll && j.poll?.a && j.poll?.b ? { poll: { a: String(j.poll.a).slice(0, 160), b: String(j.poll.b).slice(0, 160) } } : {}) };
  if (s.video?.on) {
    ep.teaser = String(j.teaser || "").slice(0, 1500);
    ep.video = { status: "queued" };
    s.eps = s.eps.filter((e) => e.n !== n).concat(ep).sort((a, b) => a.n - b.n);
    if (n === s.episodes) s.status = "done";
    saveDb();
    slog(s, `Đã viết tập ${n} "${ep.title}" (${ep.text.split(/\s+/).length} chữ), đang dựng video, lịch ${new Date(ep.at).toLocaleString("vi-VN", { timeZone: TZ })}`);
    setTimeout(() => processVideos().catch(() => {}), 100);
    return ep;
  }
  s.eps = s.eps.filter((e) => e.n !== n).concat(ep).sort((a, b) => a.n - b.n);
  const post = fbg.createPost({ text: formatPost(s, ep, ep.poll), pageIds: [s.pageId], scheduledAt: ep.at, topic: `${s.title} — Tập ${n}`, status: "review", approve: s.auto });
  post.series = s.id; post.episode = n;
  ep.postId = post.id;
  if (n === s.episodes) s.status = "done";
  saveDb();
  slog(s, `Đã viết tập ${n} "${ep.title}" (${ep.text.split(/\s+/).length} chữ), ${s.auto ? "tự đăng" : "chờ duyệt"} lúc ${new Date(ep.at).toLocaleString("vi-VN", { timeZone: TZ })}`);
  if (s.auto) setTimeout(() => fbg.publishDue().catch(() => {}), 500);
  return ep;
}

/** Bao nhiêu tập đã viết mà chưa lên sóng. */
const queued = (s, now = Date.now()) => s.eps.filter((e) => e.text && Date.parse(e.at) > now).length;

/** Một vòng cho mọi truyện đang chạy: viết thêm tập khi cần. */
export async function tickSeries(now = Date.now()) {
  let n = 0;
  for (const s of list().filter((x) => x.status === "running")) {
    if (s.nextAt && Date.parse(s.nextAt) > now) continue;
    s.nextAt = new Date(now + HOUR).toISOString();
    const p = s.pageId ? fbg.getPage(s.pageId) : null;
    if (s.pageId && (!p || p.enabled === false)) continue;
    try {
      if (s.interactive) {
        // Chờ tập trước lên sóng ít nhất 12 giờ để có phiếu bầu, và chỉ viết khi giờ đăng tập sau còn dưới 10 giờ.
        const last = s.eps.filter((e) => e.text).at(-1);
        if (last && (Date.parse(last.at) > now - 12 * HOUR || nextSlot(s, now).getTime() > now + 10 * HOUR)) continue;
        if (queued(s, now) === 0) { await writeEpisode(s.id, { now }); n++; }
      } else {
        while (queued(s, now) < s.ahead && s.status === "running") { await writeEpisode(s.id, { now }); n++; }
      }
    } catch (e) { slog(s, `Lỗi: ${e.message}`); }
  }
  await processVideos(now).catch((e) => log("warn", `Video truyện: ${e.message}`));
  return n;
}

export function seriesView(s) {
  const posts = fbg.store().posts;
  return { ...s, page: s.pageId ? fbg.getPage(s.pageId)?.name || s.pageId : "",
    eps: s.eps.map((e) => {
      const post = posts.find((x) => x.id === e.postId); const r = post?.results?.[s.pageId];
      const yt = e.yt ? { ...e.yt, long: e.yt.long && { ...e.yt.long, ...(ytMod?.uploadStatus(e.yt.long.ref) || {}) }, short: e.yt.short && { ...e.yt.short, ...(ytMod?.uploadStatus(e.yt.short.ref) || {}) } } : null;
      const video = e.video ? { status: e.video.status, error: e.video.error || "", long: e.video.long || "", short: e.video.short || "", duration: e.video.duration || 0 } : null;
      return { ...e, video, yt, captions: e.video?.status === "ready" ? captions(s, e) : null, postStatus: post?.status || "", url: r?.url || "", error: post?.error || "" };
    }) };
}
export const listSeries = () => list().map(seriesView);
export const getSeries = (sid) => seriesView(find(sid));

/* ------------------------------ video (YouTube / TikTok / Facebook) ------------------------------ */

const maxWords = (video) => (video?.on ? 2500 : 1500);
function pickVideo(v = {}) {
  const o = {};
  for (const k of ["youtube", "shorts", "facebook"]) if (v[k] !== undefined) o[k] = !!v[k];
  if (v.rate !== undefined) o.rate = Math.min(220, Math.max(120, Math.round(Number(v.rate) || 165)));
  return o;
}
const fmtVn = (iso) => new Intl.DateTimeFormat("vi-VN", { timeZone: TZ, weekday: "long", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }).format(new Date(iso));
const pollText = (ep, n) => (ep.poll ? `🗳️ Tập ${n + 1} đi theo hướng nào? Bình luận A hoặc B:\nA. ${ep.poll.a}\nB. ${ep.poll.b}` : "");

/** Chữ đi kèm từng nền tảng. */
export function captions(s, ep) {
  const head = `${s.title} — Tập ${ep.n}/${s.episodes}: ${ep.title}`;
  const next = ep.n < s.episodes ? `⏭️ Tập ${ep.n + 1}: ${fmtVn(nextSlotAfter(s, ep).toISOString())}` : "— HẾT —";
  const note = "Truyện hư cấu, lời đọc bằng giọng máy.";
  return {
    ytTitle: [...head].slice(0, 100).join(""),
    ytDesc: [ep.summary, "", s.bible?.logline || "", "", pollText(ep, ep.n), next, "", note, s.hashtags].filter((x, i, a) => x !== "" || a[i - 1] !== "").join("\n").slice(0, 4900),
    shortTitle: [...`${s.title} #${ep.n} ${isHorror(s.genre) ? "😱" : ""} #Shorts`].slice(0, 100).join(""),
    facebook: [`🎧 ${head.toUpperCase()}`, "", ep.summary, "", pollText(ep, ep.n), next, s.hashtags].filter((x, i, a) => x !== "" || a[i - 1] !== "").join("\n"),
    tiktok: `${s.title} — Tập ${ep.n} 👀 Nghe trọn tập trên YouTube. ${pollText(ep, ep.n) ? "Bình luận A hay B cho tập sau!" : ""} ${s.hashtags} #fyp`.replace(/\s+/g, " ").trim(),
  };
}

let busy = false;
/** Dựng video cho các tập đang chờ, rồi đăng những tập đã được duyệt. Gọi lại an toàn (chạy một luồng). */
export async function processVideos(now = Date.now()) {
  if (busy) return;
  busy = true;
  try {
    for (const s of list().filter((x) => x.video?.on)) {
      for (const ep of s.eps.filter((e) => e.video)) {
        if (ep.video.status === "rendering" && !ep.video.pid) ep.video.status = "queued"; // app khởi động lại giữa lúc dựng
        if (ep.video.status === "queued") await renderEpisode(s, ep).catch((e) => { ep.video = { status: "failed", error: e.message }; saveDb(); slog(s, `Tập ${ep.n}: dựng video lỗi: ${e.message}`); });
        if (ep.video.status === "ready") await maybeUpload(s, ep, now).catch((e) => slog(s, `Tập ${ep.n}: lỗi đăng YouTube: ${e.message}`));
      }
    }
  } finally { busy = false; }
}

async function renderEpisode(s, ep) {
  const sv = await import("./storyvideo.js");
  ep.video = { status: "rendering", pid: process.pid, startedAt: nowIso() };
  saveDb();
  const base = `story_${s.id.slice(4, 12)}_${String(ep.n).padStart(3, "0")}`;
  const title = `${s.title.toUpperCase()} — Tập ${ep.n}`;
  const intro = `${s.title}. Tập ${ep.n}. ${ep.title}.`;
  const outro = ep.n < s.episodes ? (ep.poll ? `Bạn chọn hướng nào cho tập sau? A: ${ep.poll.a}. Hay B: ${ep.poll.b}. Hãy bình luận A hoặc B.` : "Hẹn gặp lại bạn ở tập sau.") : "Hết truyện. Cảm ơn bạn đã lắng nghe.";
  const long = await sv.render({ text: `${intro}\n${ep.text}\n${outro}`, title, sub: ep.title, rate: s.video.rate, seed: ep.n, name: base });
  let short = null;
  if (s.video.shorts && ep.teaser) short = await sv.render({ text: ep.teaser, title, sub: "Nghe trọn tập trên YouTube", vertical: true, rate: s.video.rate, seed: ep.n + 7, name: `${base}_short` });
  ep.video = { status: "ready", long: long.url, longFile: long.file, duration: long.duration, ...(short ? { short: short.url, shortFile: short.file, shortDuration: short.duration } : {}), renderedAt: nowIso() };
  // Facebook: bài video theo lịch, qua hàng duyệt như bài thường.
  if (s.video.facebook && s.pageId && fbg.getPage(s.pageId)?.enabled !== false) {
    const post = fbg.createPost({ text: captions(s, ep).facebook, media: [{ type: "video", url: long.url }], pageIds: [s.pageId], scheduledAt: Date.parse(ep.at) > Date.now() + 15 * 60_000 ? ep.at : "", topic: `${s.title} — Tập ${ep.n}`, status: "review", approve: s.auto });
    post.series = s.id; post.episode = ep.n; ep.postId = post.id;
    if (s.auto) setTimeout(() => fbg.publishDue().catch(() => {}), 500);
  }
  if (s.video.youtube) ep.yt = { status: s.auto ? "approved" : "waiting" };
  saveDb();
  slog(s, `Tập ${ep.n}: đã dựng video ${Math.round(long.duration / 60)} phút${short ? ` + video ngắn ${short.duration} giây` : ""}${s.auto ? "" : ", chờ duyệt"}`);
}

/** Đã được duyệt chưa: tự đăng, duyệt trong tab Truyện, hoặc bài Facebook của tập đã được duyệt. */
function approved(s, ep) {
  if (s.auto || ep.approved) return true;
  const post = ep.postId && fbg.store().posts.find((x) => x.id === ep.postId);
  return !!post && ["approved", "scheduled", "published", "publishing"].includes(post.status);
}

async function maybeUpload(s, ep, now = Date.now()) {
  if (!s.video.youtube || !ep.yt || ep.yt.long || !approved(s, ep)) return;
  const yt = await import("./youtube.js");
  if (!yt.connected()) { if (ep.yt.status !== "no-channel") { ep.yt.status = "no-channel"; saveDb(); slog(s, "Chưa nối kênh YouTube: video nằm sẵn, nối kênh xong app sẽ tự đăng"); } return; }
  const c = captions(s, ep);
  const at = Date.parse(ep.at);
  const sched = at > now + 5 * 60_000 ? { publishAt: new Date(at).toISOString(), privacy: "private" } : { privacy: "public" };
  const tags = s.hashtags.replace(/#/g, "").split(/\s+/).filter(Boolean).join(",");
  const up = yt.publishLocal(ep.video.longFile, { title: c.ytTitle, description: c.ytDesc, tags, ...sched });
  ep.yt = { status: "uploading", long: { ref: up.id } };
  if (ep.video.shortFile) {
    // Shorts lên trước giờ tập chính 2 tiếng để kéo người xem.
    const sat = at - 2 * HOUR;
    const ssched = sat > now + 5 * 60_000 ? { publishAt: new Date(sat).toISOString(), privacy: "private" } : { privacy: "public" };
    try { const su = yt.publishLocal(ep.video.shortFile, { title: c.shortTitle, description: `${c.ytDesc}`, tags, ...ssched }); ep.yt.short = { ref: su.id }; } catch (e) { slog(s, `Tập ${ep.n}: lỗi đăng Shorts: ${e.message}`); }
  }
  saveDb();
  slog(s, `Tập ${ep.n}: đang tải lên YouTube${sched.publishAt ? `, hẹn công khai ${fmtVn(sched.publishAt)}` : ""}`);
}

/** Duyệt một tập video: duyệt bài Facebook (nếu có) và cho phép đăng YouTube. */
export async function approveEpisode(sid, n) {
  const s = find(sid);
  const ep = s.eps.find((e) => e.n === Number(n));
  if (!ep) throw Object.assign(new Error("không có tập này"), { status: 404 });
  if (ep.video && ep.video.status !== "ready") throw new Error("video tập này chưa dựng xong");
  ep.approved = true;
  if (ep.postId) { const post = fbg.store().posts.find((x) => x.id === ep.postId); if (post && ["review", "draft"].includes(post.status)) await fbg.approvePost(post.id); }
  if (ep.yt && ep.yt.status === "waiting") ep.yt.status = "approved";
  saveDb();
  slog(s, `Đã duyệt tập ${ep.n}`);
  if (ep.video) await maybeUpload(s, ep).catch((e) => slog(s, `Tập ${ep.n}: lỗi đăng YouTube: ${e.message}`));
  return seriesView(s);
}

/** Dựng lại video một tập (vd sau khi sửa lời). */
export function rerender(sid, n) {
  const s = find(sid);
  const ep = s.eps.find((e) => e.n === Number(n));
  if (!ep?.video) throw new Error("tập này không làm video");
  if (ep.yt?.long) throw new Error("tập này đã đăng YouTube, không dựng lại");
  ep.video = { status: "queued" };
  saveDb();
  setTimeout(() => processVideos().catch(() => {}), 100);
  return seriesView(s);
}
