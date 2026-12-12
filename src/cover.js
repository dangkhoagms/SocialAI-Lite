import { getDb, saveDb, log } from "./store.js";
import { id, nowIso } from "./util.js";
import { readPagePosts } from "./browser.js";
import { enqueueTask } from "./publisher.js";
import { withReader } from "./pool.js";
import { checkQuota, useQuota, agentSettings } from "./agent.js";
import * as revid from "./revid.js";
import * as tasks from "./tasks.js";
import * as fbg from "./fbgraph.js";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFile } from "node:child_process";

const HERE = path.dirname(fileURLToPath(import.meta.url));
/** Page được phép đăng từ Radar: đã nối Graph API, đang bật, không phải AMAC. */
export const radarPage = (pid) => { const p = pid && fbg.getPage(pid); return p && p.enabled !== false && !/amac/i.test(p.name || "") ? p : null; };

/**
 * Radar bài viết: theo dõi trang cá nhân / fanpage người khác, đọc bài mới,
 * AI viết lại ("cover") thành bài của bạn rồi đưa sang Lịch đăng.
 *
 * Chỉ ĐỌC trang nguồn (như người xem bình thường). Việc đăng đi qua Lịch đăng
 * nên vẫn có giờ hẹn, giới hạn an toàn và ghi Lịch sử hoạt động như mọi bài khác.
 */
const AUTO_EVERY = 6 * 3600_000; // tự quét nguồn bật "tự quét": 6 giờ/lần
const MAX_ITEMS = 500;
const headless = () => getDb().settings.browserHeadless !== false;

function db() {
  const d = getDb();
  d.cover ||= {};
  d.cover.sources ||= [];
  d.cover.items ||= [];
  return d;
}
const src = (sid) => {
  const s = db().cover.sources.find((x) => x.id === sid);
  if (!s) throw new Error("không tìm thấy nguồn");
  return s;
};
const fbAccounts = () => db().accounts.filter((a) => a.platform === "facebook" && a.cookies && Object.keys(a.cookies).length);

/** Chuẩn hoá link trang cá nhân / fanpage. */
export function normalizeSourceUrl(raw) {
  let u = String(raw || "").trim();
  if (!u) throw new Error("nhập link trang cá nhân hoặc fanpage");
  if (!/^https?:\/\//.test(u)) u = /^(www\.|m\.|web\.)?facebook\.com\//i.test(u) ? "https://" + u : "https://www.facebook.com/" + u.replace(/^\/+/, "");
  let url;
  try { url = new URL(u); } catch { throw new Error("link không hợp lệ"); }
  if (!/(^|\.)facebook\.com$/.test(url.hostname)) throw new Error("chỉ nhận link facebook.com");
  if (/^\/groups\//.test(url.pathname)) throw new Error("đây là link nhóm — Radar chỉ đọc trang cá nhân / fanpage");
  if (url.pathname === "/profile.php") {
    const pid = url.searchParams.get("id");
    if (!/^\d+$/.test(pid || "")) throw new Error("link profile.php thiếu id");
    return `https://www.facebook.com/profile.php?id=${pid}`;
  }
  const name = url.pathname.split("/").filter(Boolean)[0];
  if (!name || /^(posts|watch|reel|photo|permalink\.php|story\.php|share)$/.test(name)) throw new Error("dán link trang (vd facebook.com/tentrang), không phải link một bài");
  return `https://www.facebook.com/${name}`;
}

export function listCover({ sourceId = "", status = "" } = {}) {
  const d = db();
  const items = d.cover.items.filter((x) => (!sourceId || x.sourceId === sourceId) && (!status || x.status === status));
  const pages = (fbg.store().pages || []).filter((p) => radarPage(p.id)).map((p) => ({ id: p.id, name: p.name, category: p.category || "", purpose: p.purpose || "", purposeAuto: !!p.purposeAuto }));
  return { sources: d.cover.sources, items: items.slice(0, 200), pages };
}

export function addSource({ url, accountId, name = "" } = {}) {
  const d = db();
  const u = normalizeSourceUrl(url);
  if (d.cover.sources.some((s) => s.url === u)) throw new Error("nguồn này đã có trong Radar");
  if (!fbAccounts().length) throw new Error("cần ít nhất một tài khoản Facebook đã đăng nhập để đọc bài");
  const acc = { id: fbAccounts().some((a) => a.id === accountId) ? accountId : "" }; // "" = tự xoay vòng
  const s = { id: id("src"), url: u, name: String(name || "").trim().slice(0, 80) || decodeURIComponent(u.replace(/^https:\/\/www\.facebook\.com\/(profile\.php\?id=)?/, "")), accountId: acc.id, auto: false, createdAt: nowIso(), lastScanAt: null, error: "" };
  d.cover.sources.push(s);
  saveDb();
  log("info", `Radar: thêm nguồn ${s.name}`);
  return s;
}

export function updateSource(sid, patch = {}) {
  const s = src(sid);
  if (patch.auto !== undefined) s.auto = Boolean(patch.auto);
  if (patch.name !== undefined) s.name = String(patch.name).trim().slice(0, 80) || s.name;
  if (patch.accountId !== undefined && (patch.accountId === "" || fbAccounts().some((a) => a.id === patch.accountId))) s.accountId = patch.accountId;
  saveDb();
  return s;
}

export function removeSource(sid) {
  const d = db();
  src(sid);
  d.cover.sources = d.cover.sources.filter((x) => x.id !== sid);
  d.cover.items = d.cover.items.filter((x) => x.sourceId !== sid || x.status === "posted");
  saveDb();
  return { ok: true };
}

/** Đọc bài mới nhất của nguồn (chạy nối tiếp với việc đăng bài để không mở 2 trình duyệt cùng lúc). */
export function scanSource(sid, { limit = 10 } = {}) {
  const s = src(sid);
  if (s.scanning) throw new Error("nguồn này đang được quét");
  s.scanning = true;
  saveDb();
  return new Promise((resolve, reject) => {
    enqueueTask(async () => {
      try {
        const got = await withReader("facebook", s.accountId, (acc) => readPagePosts(acc, s.url, { limit, headless: headless() }), { label: `Radar ${s.name}` });
        const d = db();
        let added = 0;
        for (const p of got.reverse()) {
          if (!String(p.text || "").trim()) continue; // bỏ bài không có chữ (chỉ ảnh/video)
          const key = p.url || "";
          const head = String(p.text).trim().slice(0, 120);
          if (d.cover.items.some((x) => (key && x.url === key) || (x.sourceId === s.id && x.text.slice(0, 120) === head))) continue;
          d.cover.items.unshift({ id: id("cv"), sourceId: s.id, url: p.url || s.url, author: p.author || s.name, text: String(p.text).trim(), image: p.image || "", foundAt: nowIso(), status: "new", cover: "" });
          added++;
        }
        if (d.cover.items.length > MAX_ITEMS) d.cover.items.length = MAX_ITEMS;
        Object.assign(s, { lastScanAt: nowIso(), error: got.length ? "" : "không thấy bài nào — trang có thể riêng tư hoặc tài khoản đọc chưa xem được" });
        if (!s.name || s.name === s.url) s.name = got.find((p) => p.author)?.author || s.name;
        log("info", `Radar: ${s.name} — ${added} bài mới`);
        resolve({ added, found: got.length });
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

/** Mẫu bài bạn đã tự đăng → để AI viết đúng giọng của bạn. */
function myPostSamples(limit = 6) {
  return db().posts
    .filter((p) => p.kind === "post" && p.content && (p.status === "published" || p.status === "partial") && p.source !== "cover")
    .slice(-limit)
    .map((p) => p.content.slice(0, 600));
}

/** Bối cảnh Page để AI viết đúng mục đích: tên, lĩnh vực, mục đích, giọng, trụ cột và vài bài gần đây. */
function pageBrief(p) {
  const recent = fbg.store().posts.filter((x) => x.pageIds.includes(p.id) && x.text && x.source !== "cover").slice(0, 5).map((x) => String(x.text).slice(0, 400));
  return { recent, text: [`Tên Page: ${p.name}`, p.category ? `Lĩnh vực: ${p.category}` : "", p.purpose ? `Mục đích Page (chủ Page ghi): ${p.purpose}` : "Mục đích Page: chưa ghi, hãy tự suy từ tên, lĩnh vực và bài gần đây.", p.voice ? `Giọng văn: ${p.voice}` : "", p.brain?.pillars ? `Trụ cột nội dung: ${p.brain.pillars}` : ""].filter(Boolean).join("\n") };
}

const parseJson = (raw) => { const m = String(raw).replace(/^```(?:json)?|```$/gm, "").match(/\{[\s\S]*\}/); return m ? JSON.parse(m[0]) : null; };

/** AI viết lại bài gốc thành bài của bạn; có pageId thì viết cho đúng mục đích Page đó. */
export async function coverItem(iid, { extra = "", pageId } = {}) {
  const it = db().cover.items.find((x) => x.id === iid);
  if (!it) throw new Error("không tìm thấy bài");
  if (pageId !== undefined) { if (pageId && !radarPage(pageId)) throw new Error("Page không đăng được từ Radar"); it.pageId = String(pageId || ""); }
  const p = radarPage(it.pageId);
  checkQuota(null, 0, 1);
  const M = await import("./models.js");
  const RULES = `- Giữ ý chính / thông tin hữu ích, nhưng viết lại hoàn toàn bằng lời mới: đổi câu mở đầu, đổi cấu trúc, không chép nguyên câu nào dài quá 6 chữ.
- Không nhắc tới tác giả hay trang gốc, không ghi "nguồn", không xưng là người khác.
- Không bịa giá, số liệu, cam kết không có trong bài gốc. Bỏ số điện thoại, link, tên shop của bài gốc.
- Giữ xuống dòng, emoji, hashtag ở mức tự nhiên.`;
  const userMsg = `Bài gốc:\n${it.text}${extra ? `\n\nYêu cầu thêm: ${String(extra).slice(0, 300)}` : ""}`;
  let out;
  if (p) {
    const b = pageBrief(p);
    const { text, credits } = await revid.chat([
      { role: "system", content: `Bạn là người viết nội dung cho Fanpage. Viết lại một bài Facebook của người khác thành bài MỚI để đăng lên Page dưới đây, phục vụ đúng mục đích của Page: chọn góc nhìn, câu mở đầu, ví dụ và lời kết (câu hỏi tương tác hoặc kêu gọi) hợp với người theo dõi Page này.
${RULES}
- Độ dài vừa phải cho Facebook (thường 80–250 chữ), dễ đọc trên điện thoại.

${b.text}${b.recent.length ? `\n\nVài bài gần đây của Page (để bắt giọng):\n${b.recent.map((t) => "---\n" + t).join("\n")}` : ""}

Trả về JSON thuần, không giải thích:
{"text":"nội dung bài","fit":"hop|vua|khong","fitNote":"1 câu: bài gốc hợp mục đích Page tới đâu, nếu không hợp thì nên làm gì","purpose":"${p.purpose ? "" : "1 câu mục đích Page bạn suy ra"}","headline":"tiêu đề ngắn 4–10 chữ để in lên ảnh","sub":"1 câu phụ ngắn cho ảnh"}` },
      { role: "user", content: userMsg },
    ], await M.resolveChat(agentSettings().model));
    useQuota(null, 0, credits);
    let j = null;
    try { j = parseJson(text); } catch { /* AI trả chữ thường */ }
    out = j?.text ? j : { text };
    it.fit = ["hop", "vua", "khong"].includes(out.fit) ? out.fit : "";
    it.fitNote = String(out.fitNote || "").slice(0, 300);
    it.headline = String(out.headline || "").slice(0, 120);
    it.sub = String(out.sub || "").slice(0, 200);
    if (!p.purpose && out.purpose) fbg.updatePage(p.id, { purpose: out.purpose, purposeAuto: true });
  } else {
    const brief = (await import("./javis.js")).context();
    const samples = myPostSamples();
    const { text, credits } = await revid.chat([
      { role: "system", content: `Bạn viết lại một bài Facebook của người khác thành bài MỚI của chủ tài khoản để họ đăng lên trang của mình.
${RULES}
- Độ dài tương đương bài gốc.
- Chỉ trả về nội dung bài, không giải thích.${samples.length ? `\n\nViết theo GIỌNG của chủ tài khoản — đây là vài bài họ đã đăng:\n${samples.map((t) => "---\n" + t).join("\n")}` : ""}${brief ? `\n\nThông tin doanh nghiệp của chủ tài khoản (dùng khi hợp với bài):\n${brief}` : ""}` },
      { role: "user", content: userMsg },
    ], await M.resolveChat(agentSettings().model));
    useQuota(null, 0, credits);
    out = { text };
    it.fit = ""; it.fitNote = ""; it.headline = ""; it.sub = "";
  }
  it.cover = String(out.text).trim().replace(/^["“]|["”]$/g, "");
  delete it.card; // ảnh thiết kế cũ không còn khớp nội dung mới
  if (it.status === "new") it.status = "covered";
  saveDb();
  return it;
}

export function updateItem(iid, patch = {}) {
  const it = db().cover.items.find((x) => x.id === iid);
  if (!it) throw new Error("không tìm thấy bài");
  if (patch.cover !== undefined) it.cover = String(patch.cover).slice(0, 8000);
  if (patch.status && ["new", "covered", "posted", "skipped"].includes(patch.status)) it.status = patch.status;
  if (patch.pageId !== undefined) { if (patch.pageId && !radarPage(patch.pageId)) throw new Error("Page không đăng được từ Radar"); it.pageId = String(patch.pageId || ""); }
  if (patch.headline !== undefined) { it.headline = String(patch.headline).slice(0, 120); delete it.card; }
  if (patch.sub !== undefined) { it.sub = String(patch.sub).slice(0, 200); delete it.card; }
  saveDb();
  return it;
}

async function fetchOriginal(it) {
  if (!it?.image) throw new Error("bài gốc không có ảnh");
  const u = new URL(it.image);
  if (!/(^|\.)fbcdn\.net$/.test(u.hostname)) throw new Error("ảnh không phải từ Facebook");
  const r = await fetch(u, { signal: AbortSignal.timeout(20_000) });
  if (!r.ok) throw new Error(`không tải được ảnh (${r.status}) — quét lại nguồn để lấy link ảnh mới`);
  const type = r.headers.get("content-type") || "image/jpeg";
  if (!/^image\//.test(type)) throw new Error("link ảnh không trả về ảnh");
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length > 12 * 1024 * 1024) throw new Error("ảnh quá lớn");
  return { type, buf };
}

/** Tải ảnh của bài gốc (chỉ ảnh Facebook) → data URL để đính kèm vào bài. */
export async function itemImage(iid) {
  const { type, buf } = await fetchOriginal(db().cover.items.find((x) => x.id === iid));
  return { name: "anh-radar.jpg", type, dataUrl: `data:${type};base64,${buf.toString("base64")}` };
}

const MEDIA_DIR = path.join(revid.MEDIA_DIR);
const run = (cmd, args, input) => new Promise((resolve, reject) => {
  const ch = execFile(cmd, args, { timeout: 60_000 }, (err, stdout, stderr) => (err ? reject(new Error(String(stderr || err.message).trim().split("\n").pop())) : resolve(stdout)));
  ch.stdin.end(input);
});

/** Ảnh thiết kế (vẽ trên máy, không gửi đi đâu): tiêu đề + câu phụ + tên Page. */
export async function makeCard(iid, { headline, sub } = {}) {
  const it = db().cover.items.find((x) => x.id === iid);
  if (!it) throw new Error("không tìm thấy bài");
  if (headline !== undefined) it.headline = String(headline).slice(0, 120);
  if (sub !== undefined) it.sub = String(sub).slice(0, 200);
  const first = String(it.cover || it.text).split("\n").map((x) => x.trim()).find(Boolean) || "";
  const head = it.headline || first.split(/\s+/).slice(0, 12).join(" ");
  if (!head) throw new Error("bài đang trống");
  const p = radarPage(it.pageId);
  fs.mkdirSync(MEDIA_DIR, { recursive: true });
  const name = `card_${it.id}_${Date.now().toString(36)}.png`;
  const { python } = await import("./storyvideo.js");
  await run(await python(), [path.join(HERE, "post_card.py")], JSON.stringify({ out: path.join(MEDIA_DIR, name), headline: head, sub: it.sub || "", page: p?.name || "", seed: [...it.id].reduce((a, c) => a + c.charCodeAt(0), 0) }));
  if (it.card?.startsWith("/media/card_")) fs.rmSync(path.join(MEDIA_DIR, it.card.slice(7)), { force: true });
  it.card = `/media/${name}`;
  saveDb();
  return it;
}

/** Đưa bài lên lịch của Fanpage (Graph API). image: none | original | card. Người dùng bấm nút mới gọi tới đây. */
export async function schedulePage(iid, { pageId, scheduledAt = null, image = "none", text } = {}) {
  const it = db().cover.items.find((x) => x.id === iid);
  if (!it) throw new Error("không tìm thấy bài");
  const p = radarPage(pageId || it.pageId);
  if (!p) throw new Error("chọn Page để đăng");
  if (text !== undefined) it.cover = String(text).slice(0, 8000);
  if (!String(it.cover || "").trim()) throw new Error("bài đang trống");
  let media = [];
  if (image === "original") {
    const { type, buf } = await fetchOriginal(it);
    const name = `radar_${it.id}.${/png/.test(type) ? "png" : /webp/.test(type) ? "webp" : "jpg"}`;
    fs.mkdirSync(MEDIA_DIR, { recursive: true });
    fs.writeFileSync(path.join(MEDIA_DIR, name), buf);
    media = [{ url: `/media/${name}` }];
  } else if (image === "card") {
    if (!it.card || !fs.existsSync(path.join(MEDIA_DIR, it.card.slice(7)))) await makeCard(iid);
    media = [{ url: it.card }];
  }
  const post = fbg.createPost({ text: it.cover, media, pageIds: [p.id], scheduledAt: scheduledAt || null, topic: `Radar: ${String(it.cover).split("\n")[0].slice(0, 80)}`, approve: true });
  post.source = "cover";
  Object.assign(it, { pageId: p.id, status: "posted", postId: post.id, postedAt: nowIso() });
  saveDb();
  log("info", `Radar: đưa bài lên lịch ${p.name}${scheduledAt ? ` lúc ${scheduledAt}` : " (đăng ngay)"}`);
  return { item: it, post };
}

async function autoTick() {
  for (const s of db().cover.sources) {
    if (!s.auto || s.scanning) continue;
    if (s.lastScanAt && Date.now() - Date.parse(s.lastScanAt) < AUTO_EVERY) continue;
    await scanSource(s.id).catch((e) => log("error", `Radar tự quét ${s.name}: ${e.message}`));
  }
}

export function startCover() {
  for (const s of db().cover.sources) delete s.scanning; // app vừa khởi động lại
  // Tên tác giả cũ có thể dính chú thích huy hiệu xác minh: chỉ giữ dòng đầu.
  for (const it of db().cover.items) if (/\n/.test(it.author || "")) it.author = String(it.author).split("\n").map((x) => x.trim()).find(Boolean) || "";
  saveDb();
  tasks.registerTicker("cover", 30 * 60_000, () => autoTick().catch(() => {}));
}
