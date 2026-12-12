import fs from "node:fs";
import { addActivity, currentActor } from "./activity.js";
import path from "node:path";
import { getDb, saveDb, log } from "./store.js";
import { id, nowIso } from "./util.js";
import * as tasks from "./tasks.js";
import { createPost, engagePost, readPostComments, readGroupFeed, readTimelinePosts, findMyGroupPosts, checkGroupApproval, replyToComment, bumpPost, searchGroups, joinGroup, isSensitiveQuestion, questionReadable, spin, sleep } from "./browser.js";
import { enqueueTask } from "./publisher.js";
import * as revid from "./revid.js";
import { MEDIA_DIR } from "./revid.js";
import { agentSettings } from "./agent.js";
import { checkAccount, recordAction, noteFailure } from "./guard.js";

/**
 * Marketing tools for Facebook groups. Everything that touches the browser goes
 * through the shared publisher queue (one browser action at a time).
 *  - rotations: post one message (≤4 variants + spintax) to many groups, one
 *    group per step with a random gap, skipping groups that hold posts for approval
 *  - radars: watch posts, let AI pick real buyers among new comments → leads
 *  - bumps: comment on your own post at set times (delete the previous bump)
 *  - group search + keyword scan of group feeds
 */

const headless = () => getDb().settings.browserHeadless !== false;
const running = new Set();
let timer = null;

function db() {
  const d = getDb();
  d.rotations ||= [];
  d.radars ||= [];
  d.leads ||= [];
  d.bumps ||= [];
  d.groupScans ||= [];
  d.joinQa ||= [];
  return d;
}
const account = (aid) => getDb().accounts.find((a) => a.id === aid);
const list = (v) => (Array.isArray(v) ? v : String(v || "").split("\n")).map((x) => String(x).trim()).filter(Boolean);
const num = (v, def, min, max) => { const n = Number(v); return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : def; };
const pushHist = (o, entry, max = 200) => { o.history = [{ at: nowIso(), ...entry }, ...(o.history || [])].slice(0, max); };
const norm = (s) => String(s || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/đ/g, "d");

function queueOnce(key, fn) {
  if (running.has(key)) return { queued: true, already: true };
  running.add(key);
  enqueueTask(() => fn().catch((err) => log("error", `[marketing] ${key}: ${err.message}`)).finally(() => running.delete(key)));
  return { queued: true };
}

function toMedia(url) {
  const file = path.join(MEDIA_DIR, path.basename(String(url)));
  if (!fs.existsSync(file)) return null;
  const ext = path.extname(file).slice(1).toLowerCase();
  const type = ext === "mp4" ? "video/mp4" : `image/${ext === "jpg" ? "jpeg" : ext || "png"}`;
  return { name: path.basename(file), type, dataUrl: `data:${type};base64,${fs.readFileSync(file).toString("base64")}` };
}

/* ───────────────────────── group approval memory ───────────────────────── */

export function groupApproval(acc, gid) {
  return acc?.groupMeta?.[gid]?.approval || "unknown";
}
function setApproval(acc, gid, approval, why) {
  acc.groupMeta ||= {};
  acc.groupMeta[gid] = { ...(acc.groupMeta[gid] || {}), approval, why, at: nowIso() };
  saveDb();
}

/** Check several groups for "posts need approval" (queued, read-only). */
export function checkApprovals(accountId, groupIds) {
  const acc = account(accountId);
  if (!acc) throw new Error("không tìm thấy tài khoản");
  const ids = list(groupIds).slice(0, 40);
  return queueOnce(`approval:${accountId}`, async () => {
    for (const gid of ids) {
      if (groupApproval(acc, gid) === "required") continue;
      try {
        const r = await checkGroupApproval(acc, gid, { headless: headless() });
        if (r.approval === "required" || groupApproval(acc, gid) === "unknown") setApproval(acc, gid, r.approval, r.why);
      } catch (err) {
        if (err.fatal) return;
      }
      await sleep(2000 + Math.random() * 3000);
    }
  });
}

/* ───────────────────────────── 1. rotations ───────────────────────────── */

function cleanRotation(input, prev = {}) {
  const pick = (k, def) => (input[k] !== undefined ? input[k] : prev[k] !== undefined ? prev[k] : def);
  const groups = (pick("groups", []) || []).map((g) => ({ id: String(g.id || "").trim(), name: String(g.name || g.id || "").trim() })).filter((g) => g.id);
  const r = {
    name: String(pick("name", "") || "").trim() || `Đăng nhóm ${new Date().toLocaleDateString("vi-VN")}`,
    accountId: String(pick("accountId", "")),
    groups: [...new Map(groups.map((g) => [g.id, g])).values()],
    variants: (Array.isArray(input.variants) ? input.variants : prev.variants || []).map((x) => String(x).trim()).filter(Boolean).slice(0, 4),
    images: list(pick("images", [])).slice(0, 10),
    link: String(pick("link", "") || "").trim(),
    format: ["status", "background", "link", "photo", "video"].includes(pick("format", "")) ? pick("format", "") : "",
    background: Math.min(8, Math.max(1, parseInt(pick("background", 1), 10) || 1)),
    skipApproval: pick("skipApproval", true) !== false,
    autoLike: !!pick("autoLike", false),
    firstComment: String(pick("firstComment", "") || "").trim(),
    gapMin: num(pick("gapMin", 60), 60, 30, 3600),
    gapMax: num(pick("gapMax", 120), 120, 30, 7200),
    startAt: pick("startAt", "") || "",
    dryRun: !!pick("dryRun", false),
  };
  if (r.gapMax < r.gapMin) r.gapMax = r.gapMin;
  if (!account(r.accountId)) throw new Error("chưa chọn tài khoản");
  if (!r.groups.length) throw new Error("chưa chọn nhóm nào");
  if (!r.variants.length) throw new Error("chưa có nội dung bài");
  // Bản cũ chưa có loại bài: suy từ ảnh/link như trước.
  if (!r.format) r.format = r.images.length ? (r.images.some((u) => /\.mp4$/i.test(u)) ? "video" : "photo") : r.link ? "link" : "status";
  if (r.format === "background") {
    const long = r.variants.findIndex((v) => v.length > 130);
    if (long >= 0) throw new Error(`chữ nền màu tối đa 130 ký tự — bản ${long + 1} đang ${r.variants[long].length} ký tự`);
  }
  if (r.format === "link" && !/^https?:\/\//i.test(r.link)) throw new Error("loại bài Chữ + link cần một link bắt đầu bằng http");
  if (r.format === "photo") r.images = r.images.filter((u) => !/\.mp4$/i.test(u));
  if (r.format === "video") r.images = r.images.filter((u) => /\.mp4$/i.test(u)).slice(0, 1);
  if ((r.format === "photo" || r.format === "video") && !r.images.length) throw new Error(r.format === "video" ? "chưa tải video lên" : "chưa chọn ảnh nào");
  return r;
}

function rotationView(r) {
  const res = Object.values(r.results || {});
  const count = (s) => res.filter((x) => x.status === s).length;
  const left = r.groups.filter((g) => !r.results?.[g.id]).length;
  const avg = (r.gapMin + r.gapMax) / 2;
  const eta = r.status === "running" && left ? new Date(Math.max(Date.now(), Date.parse(r.nextAt || 0) || Date.now()) + (left - 1) * avg * 1000 + left * 45_000).toISOString() : null;
  return { ...r, stats: { total: r.groups.length, ok: count("ok"), pending: count("pending"), skipped: count("skipped"), failed: count("failed"), dry: count("dry"), left }, eta, running: running.has(`rot:${r.id}`) };
}

export const listRotations = () => db().rotations.map(rotationView);

export function saveRotation(input) {
  const d = db();
  const prev = input.id ? d.rotations.find((x) => x.id === input.id) : null;
  if (prev && prev.status === "running") throw new Error("đang chạy — tạm dừng trước khi sửa");
  const r = cleanRotation(input, prev || {});
  if (prev) Object.assign(prev, r);
  else d.rotations.unshift({ id: id("rot"), createdAt: nowIso(), status: "draft", results: {}, history: [], ...r });
  saveDb();
  return rotationView(prev || d.rotations[0]);
}

export function deleteRotation(rid) {
  const d = db();
  d.rotations = d.rotations.filter((x) => x.id !== rid);
  saveDb();
  return { ok: true };
}

export function controlRotation(rid, action) {
  const r = db().rotations.find((x) => x.id === rid);
  if (!r) throw new Error("không tìm thấy lượt đăng");
  if (action === "start") {
    if (!r.groups.some((g) => !r.results?.[g.id])) throw new Error("đã đăng hết các nhóm — bấm Đăng lại để chạy từ đầu");
    r.status = "running";
    const start = Date.parse(r.startAt || "");
    r.nextAt = new Date(Number.isFinite(start) && start > Date.now() ? start : Date.now()).toISOString();
  } else if (action === "pause") r.status = "paused";
  else if (action === "reset") { r.status = "draft"; r.results = {}; r.nextAt = null; }
  else if (action === "retry") {
    for (const [gid, x] of Object.entries(r.results || {})) if (x.status === "failed") delete r.results[gid];
    r.status = "running"; r.nextAt = nowIso();
  } else throw new Error("thao tác không hợp lệ");
  pushHist(r, { status: "info", note: { start: "bắt đầu chạy", pause: "tạm dừng", reset: "đặt lại từ đầu", retry: "chạy lại các nhóm lỗi" }[action] });
  saveDb();
  if (r.status === "running") tick();
  return rotationView(r);
}

async function rotationStep(r) {
  const acc = account(r.accountId);
  if (!acc) { r.status = "paused"; pushHist(r, { status: "failed", error: "tài khoản đã bị xoá" }); saveDb(); return; }
  if (acc.blockedUntil && Date.parse(acc.blockedUntil) > Date.now()) {
    r.nextAt = acc.blockedUntil;
    pushHist(r, { status: "wait", note: `tài khoản tạm nghỉ tới ${new Date(acc.blockedUntil).toLocaleString("vi-VN")}` });
    saveDb();
    return;
  }
  // Skip known approval groups without spending a browser run on them.
  let g;
  for (;;) {
    g = r.groups.find((x) => !r.results?.[x.id]);
    if (!g) break;
    if (r.skipApproval && groupApproval(acc, g.id) === "required") {
      r.results[g.id] = { status: "skipped", at: nowIso(), note: "nhóm cần duyệt bài" };
      pushHist(r, { status: "skipped", group: g.name, note: "nhóm cần duyệt bài — bỏ qua" });
      continue;
    }
    break;
  }
  if (!g) { r.status = "done"; r.nextAt = null; pushHist(r, { status: "info", note: "đã chạy hết các nhóm" }); saveDb(); return; }

  const done = Object.keys(r.results || {}).length;
  const vIndex = done % r.variants.length;
  const text = spin(r.variants[vIndex]);
  const fmt = r.format || (r.images.length ? "photo" : r.link ? "link" : "status");
  const media = fmt === "photo" || fmt === "video" ? r.images.map(toMedia).filter(Boolean) : [];
  if ((fmt === "photo" || fmt === "video") && !media.length) throw new Error("tệp ảnh/video của bài đã bị xoá khỏi máy — sửa lượt đăng và tải lại");
  const entry = { at: nowIso(), variant: vIndex + 1, text: text.slice(0, 300) };
  try {
    const res = await createPost(acc, { type: "group", targetId: g.id }, { text, media, link: fmt === "link" ? r.link : "", background: fmt === "background" ? r.background || 1 : 0, dryRun: r.dryRun, headless: headless() });
    if (r.dryRun) { Object.assign(entry, { status: "dry", shot: res.shot }); }
    else if (res.pending) {
      Object.assign(entry, { status: "pending", url: res.url });
      setApproval(acc, g.id, "required", "bài vừa đăng bị giữ chờ duyệt");
    } else {
      Object.assign(entry, { status: "ok", url: res.url });
      if (groupApproval(acc, g.id) !== "required") setApproval(acc, g.id, "instant", "bài đăng lên ngay");
    }
  } catch (err) {
    Object.assign(entry, { status: "failed", error: err.message, shot: err.shot });
    if (noteFailure(acc.id, err)) {
      r.status = "paused";
      r.results[g.id] = entry;
      pushHist(r, { status: "failed", group: g.name, error: `${err.message} — Facebook chặn, đã dừng và cho tài khoản nghỉ 24 giờ` });
      saveDb();
      return;
    }
  }
  r.results[g.id] = entry;
  pushHist(r, { status: entry.status, group: g.name, variant: entry.variant, url: entry.url, error: entry.error, shot: entry.shot });
  saveDb();

  // Like + first comment on the real post (only when it went live).
  if (entry.status === "ok" && (r.autoLike || r.firstComment)) {
    try {
      await sleep(8000 + Math.random() * 7000);
      const mine = await findMyGroupPosts(acc, g.id, { headless: headless(), limit: 3 });
      const postUrl = mine.posts[0]?.url;
      if (!postUrl) throw new Error("chưa tìm thấy link bài vừa đăng");
      entry.postUrl = postUrl;
      const comment = r.firstComment ? spin(r.firstComment) : "";
      if (comment) checkAccount(acc.id);
      const e = await engagePost(acc, postUrl, { reaction: r.autoLike ? "like" : "", comment, headless: headless() });
      if (comment) recordAction(acc.id, postUrl, { comment: true });
      entry.engaged = { liked: !!e.reacted || !!e.already, commented: !!e.commented };
      pushHist(r, { status: "ok", group: g.name, url: postUrl, note: [r.autoLike && "đã thích", comment && "đã bình luận đầu"].filter(Boolean).join(", ") });
    } catch (err) {
      noteFailure(acc.id, err);
      pushHist(r, { status: "warn", group: g.name, note: `đăng được nhưng thích/bình luận lỗi: ${err.message}` });
    }
    saveDb();
  }

  const left = r.groups.some((x) => !r.results?.[x.id]);
  if (!left) { r.status = "done"; r.nextAt = null; pushHist(r, { status: "info", note: "đã chạy hết các nhóm" }); }
  else r.nextAt = new Date(Date.now() + (r.gapMin + Math.random() * (r.gapMax - r.gapMin)) * 1000).toISOString();
  saveDb();
}

/* ───────────────────────────── 2. comment radar ───────────────────────────── */

const RADAR_PROMPT = `Bạn lọc bình luận Facebook để tìm KHÁCH MUA THẬT cho người bán.
Sản phẩm/dịch vụ của người bán: {product}

Với mỗi bình luận, chấm điểm 0-100 khả năng là người muốn mua (hỏi giá, hỏi ship, xin tư vấn, để lại SĐT, "ib", "check inbox"...).
Điểm THẤP cho: người bán khác chào hàng/quảng cáo chéo, spam link, tag bạn bè vô nghĩa, khen chê chung chung, chủ bài tự trả lời.
Viết sẵn câu trả lời ngắn (1-2 câu, thân thiện, tự nhiên, tiếng Việt, không hứa điều không biết) cho người có điểm >= 50.

Trả về DUY NHẤT JSON: {"items":[{"i":<số thứ tự>,"score":<0-100>,"reason":"<lý do ngắn>","reply":"<câu trả lời hoặc rỗng>"}]}`;

const PHONE_RE = /(?:\+?84|0)(?:[\s.-]?\d){8,10}/g;
const findPhone = (t) => (String(t).match(PHONE_RE) || []).map((x) => x.replace(/[\s.-]/g, "")).find((x) => x.replace(/^\+?84/, "0").length >= 10 && x.replace(/^\+?84/, "0").length <= 11) || "";

function cleanRadar(input, prev = {}) {
  const pick = (k, def) => (input[k] !== undefined ? input[k] : prev[k] !== undefined ? prev[k] : def);
  const posts = (Array.isArray(pick("posts", [])) ? pick("posts", []) : list(pick("posts", "")).map((url) => ({ url })))
    .map((p) => (typeof p === "string" ? { url: p } : p))
    .map((p) => ({ url: String(p.url || "").trim(), title: String(p.title || "").trim() }))
    .filter((p) => /^https?:\/\/(www\.|m\.)?facebook\.com\//.test(p.url));
  const r = {
    name: String(pick("name", "") || "").trim() || "Radar bình luận",
    accountId: String(pick("accountId", "")),
    posts: [...new Map(posts.map((p) => [p.url, p])).values()].slice(0, 30),
    // Trang cá nhân / fanpage: mỗi lượt quét tự lấy N bài mới nhất rồi đọc bình luận.
    sources: [...new Set(list(Array.isArray(pick("sources", [])) ? pick("sources", []).join("\n") : pick("sources", ""))
      .map((u) => String(u).trim()).filter((u) => /^https?:\/\/(www\.|m\.)?facebook\.com\/.+/.test(u) && !/\/(posts|permalink|videos|reel)\b|story_fbid=/.test(u)))].slice(0, 5),
    latestN: num(pick("latestN", 5), 5, 1, 20),
    actAs: String(pick("actAs", "") || ""),
    product: String(pick("product", "") || "").trim(),
    intervalMin: num(pick("intervalMin", 15), 15, 10, 1440),
    minScore: num(pick("minScore", 60), 60, 0, 100),
    model: String(pick("model", "") || ""),
    active: !!pick("active", false),
  };
  if (!account(r.accountId)) throw new Error("chưa chọn tài khoản");
  if (!r.posts.length && !r.sources.length) throw new Error("hãy dán link bài viết, hoặc link trang cá nhân/fanpage để tự theo dõi bài mới");
  if (!r.product) {
    // Bỏ trống thì lấy từ hồ sơ doanh nghiệp đã khai ở Bộ não, đỡ phải gõ lại.
    const b = getDb().brain?.business || {};
    r.product = [b.name, b.industry].filter(Boolean).join(" — ");
  }
  if (!r.product) throw new Error("hãy mô tả ngắn sản phẩm (hoặc khai hồ sơ doanh nghiệp) để AI biết ai là khách");
  return r;
}

const radarView = (r) => ({ ...r, seen: undefined, seenCount: Object.keys(r.seen || {}).length, leadsNew: db().leads.filter((l) => l.radarId === r.id && l.status === "new").length, running: running.has(`radar:${r.id}`) });
export const listRadars = () => db().radars.map(radarView);

export function saveRadar(input) {
  const d = db();
  const prev = input.id ? d.radars.find((x) => x.id === input.id) : null;
  const r = cleanRadar(input, prev || {});
  if (prev) Object.assign(prev, r);
  else d.radars.unshift({ id: id("rad"), createdAt: nowIso(), seen: {}, history: [], ...r });
  saveDb();
  return radarView(prev || d.radars[0]);
}
export function deleteRadar(rid) {
  const d = db();
  d.radars = d.radars.filter((x) => x.id !== rid);
  saveDb();
  return { ok: true };
}

function parseJson(text) {
  const m = String(text).match(/\{[\s\S]*\}/);
  if (!m) throw new Error("AI không trả JSON");
  return JSON.parse(m[0]);
}

async function runRadar(r) {
  const acc = account(r.accountId);
  if (!acc) throw new Error("tài khoản đã bị xoá");
  if (revid.needsKey()) throw new Error("chưa có OpenAI API key — vào Cài đặt nhập key để AI lọc khách");
  r.lastRunAt = nowIso();
  r.seen ||= {};
  saveDb();
  let found = 0, read = 0, credits = 0;
  const auto = [];
  for (const src of r.sources || []) {
    try {
      const got = await readTimelinePosts(acc, src, { limit: r.latestN || 5, headless: headless(), actAs: r.actAs || "" });
      for (const p of got) auto.push({ url: p.url, title: (p.text || "").slice(0, 80), auto: true });
    } catch (err) {
      pushHist(r, { status: "failed", url: src, error: `đọc bài mới của trang lỗi: ${err.message}` });
      if (err.fatal) { saveDb(); return; }
    }
  }
  const watch = [...new Map([...r.posts, ...auto].map((p) => [p.url, p])).values()];
  for (const p of watch) {
    let comments;
    try {
      comments = await readPostComments(acc, p.url, { headless: headless(), limit: 60, actAs: r.actAs || "" });
    } catch (err) {
      pushHist(r, { status: "failed", url: p.url, error: `đọc bình luận lỗi: ${err.message}` });
      if (err.fatal) break;
      continue;
    }
    const fresh = comments.filter((c) => c.text && !c.reply && !r.seen[c.link || `${c.author}|${c.text.slice(0, 80)}`]);
    read += comments.length;
    for (const c of fresh) r.seen[c.link || `${c.author}|${c.text.slice(0, 80)}`] = nowIso();
    if (!fresh.length) continue;
    const batch = fresh.slice(0, 40);
    let items = [];
    try {
      const input = batch.map((c, i) => `${i + 1}. ${c.author || "?"}: ${c.text.slice(0, 400)}`).join("\n");
      const res = await revid.chat([{ role: "system", content: RADAR_PROMPT.replace("{product}", r.product) }, { role: "user", content: input }], r.model || agentSettings().model);
      credits += res.credits || 0;
      items = parseJson(res.text).items || [];
    } catch (err) {
      for (const c of batch) delete r.seen[c.link || `${c.author}|${c.text.slice(0, 80)}`];
      pushHist(r, { status: "failed", url: p.url, error: `AI lỗi: ${err.message}` });
      continue;
    }
    for (const it of items) {
      const c = batch[Number(it.i) - 1];
      if (!c) continue;
      const phone = findPhone(c.text);
      const score = Math.max(Number(it.score) || 0, phone ? 70 : 0);
      if (score < r.minScore) continue;
      db().leads.unshift({ id: id("lead"), radarId: r.id, accountId: r.accountId, actAs: r.actAs || "", postUrl: p.url, postTitle: p.title, commentUrl: c.link || "", author: c.author || "", text: c.text.slice(0, 1000), phone, score, reason: String(it.reason || "").slice(0, 200), reply: String(it.reply || "").trim(), status: "new", at: nowIso() });
      found++;
    }
  }
  db().leads = db().leads.slice(0, 2000);
  const keys = Object.entries(r.seen).sort((a, b) => (a[1] < b[1] ? 1 : -1)).slice(0, 5000);
  r.seen = Object.fromEntries(keys);
  pushHist(r, { status: "ok", note: `${auto.length ? `${auto.length} bài mới từ trang · ` : ""}đọc ${read} bình luận, thêm ${found} khách tiềm năng`, credits });
  saveDb();
}

export function runRadarNow(rid) {
  const r = db().radars.find((x) => x.id === rid);
  if (!r) throw new Error("không tìm thấy radar");
  return queueOnce(`radar:${rid}`, () => runRadar(r).catch((err) => { pushHist(r, { status: "failed", error: err.message }); saveDb(); }));
}

export function listLeads({ status = "" } = {}) {
  // db.leads dùng chung với leads.js: lead của radar có score/reason, lead của bộ
  // quét group thì không. Chuẩn hoá để giao diện không phải đoán.
  const radars = Object.fromEntries(db().radars.map((r) => [r.id, r.name]));
  return db()
    .leads.filter((l) => !status || (l.status || "new") === status)
    .slice(0, 500)
    .map((l) => ({ ...l, status: l.status || "new", radarName: radars[l.radarId] || "", score: Number.isFinite(Number(l.score)) ? Number(l.score) : null }));
}

export function updateLead(lid, patch) {
  const l = db().leads.find((x) => x.id === lid);
  if (!l) throw new Error("không tìm thấy khách");
  if (patch.status && ["new", "saved", "skipped", "sent"].includes(patch.status)) l.status = patch.status;
  if (patch.reply !== undefined) l.reply = String(patch.reply).slice(0, 1000);
  if (patch.note !== undefined) l.note = String(patch.note).slice(0, 500);
  saveDb();
  return l;
}

export async function rewriteLead(lid) {
  const l = db().leads.find((x) => x.id === lid);
  if (!l) throw new Error("không tìm thấy khách");
  const r = db().radars.find((x) => x.id === l.radarId);
  const res = await revid.chat([
    { role: "system", content: `Viết lại câu trả lời bình luận Facebook cho người bán "${r?.product || ""}". 1-2 câu, tự nhiên, khác câu cũ, tiếng Việt. Chỉ trả câu trả lời.` },
    { role: "user", content: `Bình luận của khách: ${l.text}\nCâu cũ: ${l.reply}` },
  ], r?.model || agentSettings().model);
  l.reply = res.text.trim().replace(/^["“]|["”]$/g, "");
  saveDb();
  return { ...l, credits: res.credits };
}

export function sendLeadReply(lid, { dryRun = false } = {}) {
  const l = db().leads.find((x) => x.id === lid);
  if (!l) throw new Error("không tìm thấy khách");
  if (!l.commentUrl) throw new Error("bình luận này không có link riêng — mở bài để trả lời tay");
  if (!l.reply.trim()) throw new Error("chưa có câu trả lời");
  const acc = account(l.accountId);
  if (!acc) throw new Error("tài khoản đã bị xoá");
  if (!dryRun) checkAccount(acc.id);
  l.sending = true;
  saveDb();
  return queueOnce(`lead:${lid}`, async () => {
    try {
      const res = await replyToComment(acc, l.commentUrl, l.reply, { dryRun, headless: headless(), actAs: l.actAs || "" });
      if (dryRun) l.lastDry = { at: nowIso(), shot: res.shot };
      else { l.status = "sent"; l.sentAt = nowIso(); recordAction(acc.id, l.commentUrl); }
      delete l.error;
    } catch (err) {
      l.error = err.message;
      noteFailure(acc.id, err);
    } finally {
      delete l.sending;
      saveDb();
    }
  });
}

/* ───────────────────────────── 3. bumps ───────────────────────────── */

const bumpCap = () => num(getDb().settings.bumpDailyCap, 30, 1, 200);
const bumpsToday = () => {
  const day = new Date().toDateString();
  return db().bumps.reduce((n, b) => n + (b.history || []).filter((h) => (h.status === "ok") && new Date(h.at).toDateString() === day).length, 0);
};

function cleanBump(input, prev = {}) {
  const pick = (k, def) => (input[k] !== undefined ? input[k] : prev[k] !== undefined ? prev[k] : def);
  const times = list(pick("times", [])).flatMap((t) => String(t).split(/[,;\s]+/)).filter(Boolean).map((t) => t.trim().replace(/^(\d{1,2})\s*[hH]$/, "$1:00").replace(/^(\d{1,2})\s*[hH.:]\s*(\d{2})$/, "$1:$2")).filter((t) => /^([01]?\d|2[0-3]):[0-5]\d$/.test(t)).map((t) => t.padStart(5, "0"));
  const b = {
    label: String(pick("label", "") || "").trim(),
    accountId: String(pick("accountId", "")),
    postUrl: String(pick("postUrl", "") || "").trim(),
    times: [...new Set(times)].sort().slice(0, 12),
    comments: list(pick("comments", [])).slice(0, 20),
    deleteOld: pick("deleteOld", true) !== false,
    active: !!pick("active", false),
    dryRun: !!pick("dryRun", false),
  };
  if (!account(b.accountId)) throw new Error("chưa chọn tài khoản");
  if (!/^https?:\/\/(www\.|m\.)?facebook\.com\//.test(b.postUrl)) throw new Error("link bài viết Facebook không hợp lệ");
  if (!b.times.length) throw new Error("chưa có giờ úp (dạng 08:30)");
  if (!b.comments.length) throw new Error("chưa có mẫu bình luận úp");
  b.label ||= b.postUrl.replace(/^https?:\/\/(www\.)?facebook\.com\//, "").slice(0, 60);
  return b;
}

const bumpView = (b) => ({ ...b, running: running.has(`bump:${b.id}`) });
export const listBumps = () => ({ items: db().bumps.map(bumpView), today: bumpsToday(), cap: bumpCap() });

export function saveBump(input) {
  const d = db();
  const prev = input.id ? d.bumps.find((x) => x.id === input.id) : null;
  const b = cleanBump(input, prev || {});
  if (prev) Object.assign(prev, b);
  else d.bumps.unshift({ id: id("bump"), createdAt: nowIso(), history: [], lastSlot: "", ...b });
  if (input.bumpDailyCap !== undefined) getDb().settings.bumpDailyCap = num(input.bumpDailyCap, 30, 1, 200);
  saveDb();
  return bumpView(prev || d.bumps[0]);
}
export function deleteBump(bid) {
  const d = db();
  d.bumps = d.bumps.filter((x) => x.id !== bid);
  saveDb();
  return { ok: true };
}

async function runBump(b, slot = "") {
  const acc = account(b.accountId);
  if (!acc) throw new Error("tài khoản đã bị xoá");
  if (!b.dryRun) {
    if (bumpsToday() >= bumpCap()) { pushHist(b, { status: "skip", note: `đã đủ ${bumpCap()} lượt úp hôm nay` }); saveDb(); return; }
    try { checkAccount(acc.id); } catch (err) { pushHist(b, { status: "skip", note: err.message }); saveDb(); return; }
  }
  const used = (b.history || []).filter((h) => h.text).slice(0, Math.max(0, b.comments.length - 1)).map((h) => h.template);
  const pool = b.comments.map((c, i) => ({ c, i })).filter((x) => !used.includes(x.i));
  const pickT = (pool.length ? pool : b.comments.map((c, i) => ({ c, i })))[Math.floor(Math.random() * (pool.length || b.comments.length))];
  const text = spin(pickT.c);
  try {
    const res = await bumpPost(acc, b.postUrl, { text, deleteText: b.deleteOld ? b.lastComment || "" : "", dryRun: b.dryRun, headless: headless() });
    if (!b.dryRun) { b.lastComment = text; recordAction(acc.id, b.postUrl); }
    pushHist(b, { status: b.dryRun ? "dry" : "ok", slot, text, template: pickT.i, deleted: res.deleted, foundOld: res.found, shot: res.shot });
  } catch (err) {
    pushHist(b, { status: "failed", slot, error: err.message, shot: err.shot });
    if (noteFailure(acc.id, err)) { b.active = false; log("warn", `Úp bài ${b.label}: Facebook chặn, đã tắt và cho tài khoản nghỉ 24 giờ`); }
  }
  saveDb();
}

export function runBumpNow(bid) {
  const b = db().bumps.find((x) => x.id === bid);
  if (!b) throw new Error("không tìm thấy lịch úp");
  return queueOnce(`bump:${bid}`, () => runBump(b, "chạy tay"));
}

/* ───────────────────────── 4. group search + keyword scan ───────────────────────── */

export function startGroupSearch(accountId, q) {
  const acc = account(accountId);
  if (!acc) throw new Error("chưa chọn tài khoản");
  q = String(q || "").trim();
  if (q.length < 2) throw new Error("nhập từ khoá tìm nhóm");
  const job = { id: id("gs"), kind: "search", accountId, q, status: "running", at: nowIso(), items: [] };
  db().groupScans.unshift(job);
  db().groupScans = db().groupScans.slice(0, 30);
  saveDb();
  enqueueTask(async () => {
    try {
      const joined = new Set((acc.groupsCache?.groups || []).map((g) => String(g.id)));
      job.items = (await searchGroups(acc, q, { headless: headless() })).map((g) => ({ ...g, joined: joined.has(String(g.id)), approval: groupApproval(acc, g.id) }));
      job.status = "done";
    } catch (err) { job.status = "failed"; job.error = err.message; }
    saveDb();
  });
  return job;
}

export function startKeywordScan(accountId, groups, keywords) {
  const acc = account(accountId);
  if (!acc) throw new Error("chưa chọn tài khoản");
  const gs = (groups || []).map((g) => ({ id: String(g.id), name: String(g.name || g.id) })).filter((g) => g.id).slice(0, 20);
  const kws = list(keywords);
  if (!gs.length) throw new Error("chưa chọn nhóm");
  if (!kws.length) throw new Error("nhập ít nhất một từ khoá (vd: cần mua, báo giá)");
  const job = { id: id("gs"), kind: "scan", accountId, q: kws.join(", "), groups: gs.map((g) => g.name), status: "running", at: nowIso(), items: [], progress: 0 };
  db().groupScans.unshift(job);
  db().groupScans = db().groupScans.slice(0, 30);
  saveDb();
  const nk = kws.map(norm);
  enqueueTask(async () => {
    try {
      for (const g of gs) {
        try {
          const posts = await readGroupFeed(acc, g.id, { limit: 20, headless: headless() });
          for (const p of posts) {
            const t = norm(`${p.text} ${p.imgAlt || ""}`);
            const hit = kws.filter((k, i) => t.includes(nk[i]));
            if (hit.length) job.items.push({ group: g.name, url: p.url, author: p.author, text: String(p.text || "").slice(0, 400), hit, phone: findPhone(p.text) });
          }
        } catch (err) {
          job.errors = [...(job.errors || []), `${g.name}: ${err.message}`];
          if (err.fatal) break;
        }
        job.progress++;
        saveDb();
      }
      job.status = "done";
    } catch (err) { job.status = "failed"; job.error = err.message; }
    saveDb();
  });
  return job;
}

export const listGroupScans = () => db().groupScans;

/* ───────────────────────── 4b. tham gia nhóm ───────────────────────── */

export const JOIN_DAILY = 10;

/** Số nhóm tài khoản đã xin vào trong 24 giờ qua (giữ trần riêng, FB khoá nhanh nếu vào ồ ạt). */
export function joinsToday(acc, now = Date.now()) {
  return (acc.joinLog || []).filter((t) => now - Date.parse(t) < 86400_000).length;
}

/** Ghi trạng thái nhóm vào mọi lượt săn nhóm + groupsCache để thẻ hiện đúng. */
export function markGroup(acc, gid, state, extra = {}, jobId = "") {
  gid = String(gid);
  for (const j of db().groupScans) {
    // Lượt tìm của chính tài khoản này, và lượt bạn bấm "Tham gia" (có thể bằng tài khoản khác).
    if (j.kind !== "search" || (j.accountId !== acc.id && j.id !== jobId)) continue;
    for (const g of j.items) if (String(g.id) === gid) Object.assign(g, { joinState: state, joined: state === "joined", joinAt: nowIso(), joinAcc: acc.id }, extra);
  }
  if (state === "joined" && extra.joinAs) {
    // Trang vừa vào nhóm → thêm vào danh sách nhóm của trang (cho chiến dịch bình luận bằng trang).
    acc.pageGroupsCache ||= {};
    const pc = (acc.pageGroupsCache[extra.joinAs] ||= { groups: [], hasMore: false, at: nowIso() });
    if (!pc.groups.some((g) => String(g.id) === gid)) {
      const src = db().groupScans.flatMap((j) => j.items || []).find((g) => String(g.id) === gid);
      pc.groups.push({ id: gid, name: src?.name || gid, url: src?.url || `https://www.facebook.com/groups/${gid}` });
    }
  } else if (state === "joined") {
    acc.groupsCache ||= { groups: [] };
    acc.groupsCache.groups ||= [];
    if (!acc.groupsCache.groups.some((g) => String(g.id) === gid)) {
      const src = db().groupScans.flatMap((j) => j.items || []).find((g) => String(g.id) === gid);
      acc.groupsCache.groups.push({ id: gid, name: src?.name || gid, url: src?.url || `https://www.facebook.com/groups/${gid}` });
    }
  }
  saveDb();
}

/**
 * Xin vào một hay nhiều nhóm. Chạy nền, cách nhau 40–90 giây, tối đa JOIN_DAILY/ngày
 * mỗi tài khoản. dryRun: chỉ mở trang kiểm có nút, không bấm.
 */
export function joinGroups(accountId, groups, { dryRun = false, jobId = "", actAs = "" } = {}) {
  const acc = account(accountId);
  if (!acc) throw new Error("tài khoản này không còn — chọn tài khoản Facebook khác");
  // Lượt săn nhóm của tài khoản đã xoá: gán sang tài khoản mới để thẻ nhóm cập nhật trạng thái.
  const job = jobId ? db().groupScans.find((j) => j.id === jobId && j.kind === "search") : null;
  if (job && job.accountId !== acc.id && !account(job.accountId)) { job.accountId = acc.id; saveDb(); }
  const gs = (Array.isArray(groups) ? groups : [groups]).map((g) => (typeof g === "object" ? g : { id: g }))
    .map((g) => ({ id: String(g.id || "").trim(), url: g.url || "" })).filter((g) => /^[\w.]+$/.test(g.id)).slice(0, 20);
  if (!gs.length) throw new Error("chưa chọn nhóm");
  if (!dryRun) {
    checkAccount(acc.id);
    const left = JOIN_DAILY - joinsToday(acc);
    if (left <= 0) throw new Error(`hôm nay tài khoản đã xin vào ${JOIN_DAILY} nhóm, mai làm tiếp để tránh bị khoá`);
    gs.splice(left);
  }
  const asPage = actAs ? (acc.pagesCache?.pages || []).find((p) => String(p.id) === actAs) : null;
  if (actAs && !asPage) throw new Error("trang này không thuộc tài khoản đã chọn");
  const who = asPage ? { joinAs: actAs, joinAsName: asPage.name } : { joinAs: "", joinAsName: "" };
  for (const g of gs) markGroup(acc, g.id, "queued", who, jobId);
  const by = currentActor() || "he-thong";
  const r = queueOnce(`join:${acc.id}`, async () => {
    for (const [i, g] of gs.entries()) {
      if (i) await sleep((40 + Math.random() * 50) * 1000);
      try {
        const res = await joinGroup(acc, g.url || g.id, { dryRun, headless: headless(), actAs });
        if (!dryRun && !res.already) { acc.joinLog = [nowIso(), ...(acc.joinLog || [])].slice(0, 100); recordAction(acc.id, `join:${g.id}`, { kind: "join", log: { by, url: g.url || `https://www.facebook.com/groups/${g.id}`, target: g.name || g.id, note: { joined: "Đã vào nhóm", pending: "Chờ admin duyệt", questions: "Nhóm có câu hỏi — chờ trả lời ở Bàn trực" }[res.state] || res.state } }); }
        markGroup(acc, g.id, res.state, { joinError: "", ...who }, jobId);
        log("info", `Tham gia nhóm ${g.id}: ${res.state}${dryRun ? " (thử)" : ""}`);
        if (res.state === "questions") await draftJoinAnswers(acc, g, res.form || []).catch((err) => log("warn", `Soạn câu trả lời nhóm ${g.id}: ${err.message}`));
      } catch (err) {
        addActivity({ type: "join", status: "failed", by, accountId: acc.id, url: g.url, target: g.name || g.id, error: err.message });
        markGroup(acc, g.id, "failed", { joinError: err.message.slice(0, 200), ...who }, jobId);
        if (noteFailure(acc.id, err)) { log("warn", "Tham gia nhóm: Facebook chặn, dừng và cho tài khoản nghỉ 24 giờ"); break; }
      }
    }
  });
  if (r.already) throw new Error("tài khoản này đang xin vào nhóm, chờ lượt trước xong");
  return { queued: gs.length, dryRun, left: dryRun ? null : JOIN_DAILY - joinsToday(acc) - gs.length };
}


/* ─────────────────── câu hỏi thành viên khi xin vào nhóm ─────────────────── */

const JOIN_QA_PROMPT = `Bạn đang giúp một tài khoản Facebook xin vào nhóm. Admin nhóm đặt câu hỏi thành viên; hãy trả lời thay chủ tài khoản.
- Tiếng Việt tự nhiên, lịch sự, ngắn (1–2 câu, tối đa 300 ký tự mỗi câu trả lời), đúng sự thật theo hồ sơ bên dưới. Không bịa số liệu, không quảng cáo lộ liễu, không chèn link.
- Mỗi nhóm hỏi khác nhau: trả lời đúng câu được hỏi, không lặp một câu cho mọi nhóm.
- type "radio": chọn ĐÚNG MỘT chuỗi trong options (chép y nguyên). type "checkbox": mảng các chuỗi trong options. type "rules": true (đồng ý quy tắc nhóm).
- Câu hỏi đòi số điện thoại, email, Zalo, địa chỉ, giấy tờ cá nhân: để chuỗi rỗng "" — chủ tài khoản sẽ tự điền.
- Câu hỏi trống hoặc không rõ nghĩa: để "" — không đoán.
Chỉ trả JSON: {"answers":[...]} — đúng thứ tự và đúng số phần tử như danh sách câu hỏi.`;

/** Ép câu trả lời AI về đúng kiểu từng câu hỏi; câu nhạy cảm luôn để trống. */
export function normalizeJoinAnswers(form = [], raw = []) {
  return form.map((q, k) => {
    const a = Array.isArray(raw) ? raw[k] : undefined;
    if (q.type === "rules") return a !== false;
    if (!questionReadable(q)) return q.type === "checkbox" ? [] : "";
    if (q.type === "radio") return q.options.includes(a) ? a : "";
    if (q.type === "checkbox") return (Array.isArray(a) ? a : [a]).filter((x) => q.options.includes(x));
    if (isSensitiveQuestion(q.question) || !questionReadable(q)) return "";
    const v = String(a ?? "").replace(/https?:\/\/\S+/g, "").trim().slice(0, 500);
    return /^(on|off|true|false|null|undefined|-|\.)$/i.test(v) ? "" : v;
  });
}

/** Còn câu phải để người điền (nhạy cảm hoặc AI chưa trả lời được)? */
export function joinNeedsHuman(form = [], answers = []) {
  return form.some((q, k) => {
    if (!questionReadable(q)) return true; // không đọc được câu hỏi thì không để AI gửi mò
    const a = answers[k];
    if (q.type === "text") return isSensitiveQuestion(q.question) || (q.required && !String(a || "").trim());
    if (q.type === "radio") return !a;
    return false;
  });
}

async function draftJoinAnswers(acc, g, form) {
  const d = db();
  const { getCareMode } = await import("./cham-soc.js");
  const mode = getCareMode();
  const src = d.groupScans.flatMap((j) => j.items || []).find((x) => String(x.id) === String(g.id));
  const name = src?.name || g.name || g.id;
  d.joinQa = d.joinQa.filter((x) => !(x.accountId === acc.id && x.groupId === String(g.id) && x.status === "draft"));
  const qa = { id: id("jq"), accountId: acc.id, groupId: String(g.id), groupName: name, url: g.url || src?.url || "", form, answers: form.map((q) => (q.type === "rules" ? true : q.type === "checkbox" ? [] : "")), status: "draft", at: nowIso(), error: "" };
  d.joinQa.unshift(qa);
  d.joinQa = d.joinQa.slice(0, 300);
  if (mode === "tay") { qa.note = "Chế độ Tự tay: AI không soạn, bạn tự điền rồi duyệt"; saveDb(); return qa; }
  try {
    if (revid.needsKey()) throw new Error("chưa có OpenAI API key — vào Cài đặt chọn cách kết nối AI");
    const b = d.brain?.business || {};
    const profile = Object.entries({ "Tên": b.name, "Ngành": b.industry, "Sản phẩm/dịch vụ": b.products, "Khách hàng": b.audience, "Điểm khác biệt": b.usp, "Giọng văn": b.tone, "Tránh": b.avoid }).filter(([, v]) => v).map(([k, v]) => `${k}: ${v}`).join("\n") || "(chưa khai hồ sơ doanh nghiệp — trả lời chung chung, trung thực)";
    const input = JSON.stringify({ nhom: name, tai_khoan: acc.profileName || acc.label, cau_hoi: form.map(({ type, question, options }) => ({ type, question, options })) });
    const res = await revid.chat([{ role: "system", content: `${JOIN_QA_PROMPT}\n\nHỒ SƠ:\n${profile}` }, { role: "user", content: input }], agentSettings().model);
    qa.answers = normalizeJoinAnswers(form, parseJson(res.text).answers);
  } catch (err) {
    qa.error = `AI chưa soạn được: ${err.message}`.slice(0, 200);
  }
  saveDb();
  if (mode === "tu-dong" && !qa.error && !joinNeedsHuman(form, qa.answers)) {
    // Đang ở trong lượt xin vào nhóm nên không gửi ngay; vòng tự chăm sóc (≤2 phút) sẽ gửi.
    log("info", `Nhóm ${name}: AI đã trả lời câu hỏi thành viên, sẽ tự gửi trong vòng tự chăm sóc kế tiếp`);
  } else if (mode === "tu-dong") {
    log("warn", `Nhóm ${name}: câu hỏi thành viên cần bạn xem (đọc chưa rõ câu hỏi hoặc hỏi thông tin riêng) — chờ ở Bàn trực`);
  } else {
    log("info", `Nhóm ${name}: có câu hỏi thành viên, AI đã soạn câu trả lời — chờ duyệt ở Bàn trực`);
  }
  return qa;
}

export const listJoinQa = (status = "draft") => db().joinQa.filter((x) => !status || x.status === status);

/** Duyệt xong → mở lại nhóm, bấm Tham gia, điền đúng câu trả lời, bấm Gửi. */
export function answerJoin(qaId, answers) {
  const qa = db().joinQa.find((x) => x.id === qaId);
  if (!qa) throw new Error("không tìm thấy câu trả lời xin vào nhóm");
  if (qa.status !== "draft" && qa.status !== "failed") throw new Error("mục này đã được xử lý");
  const acc = account(qa.accountId);
  if (!acc) throw new Error("tài khoản đã bị xoá");
  qa.answers = normalizeJoinAnswersForSend(qa.form, Array.isArray(answers) ? answers : qa.answers);
  checkAccount(acc.id);
  qa.status = "sending"; qa.error = "";
  markGroup(acc, qa.groupId, "queued");
  const r = queueOnce(`join:${acc.id}`, async () => {
    try {
      const res = await joinGroup(acc, qa.url || qa.groupId, { headless: headless(), answers: qa.answers });
      if (res.state === "questions") throw new Error("Facebook vẫn hiện hộp câu hỏi — câu hỏi có thể đã đổi, hãy xin lại");
      qa.status = "sent"; qa.doneAt = nowIso();
      markGroup(acc, qa.groupId, res.state, { joinError: "" });
      log("info", `Tham gia nhóm ${qa.groupName}: đã gửi câu trả lời → ${res.state}`);
    } catch (err) {
      qa.status = "failed"; qa.error = err.message.slice(0, 200);
      markGroup(acc, qa.groupId, "failed", { joinError: qa.error });
      noteFailure(acc.id, err);
    }
    saveDb();
  });
  if (r.already) { qa.status = "draft"; saveDb(); throw new Error("tài khoản này đang xin vào nhóm, chờ lượt trước xong rồi duyệt lại"); }
  saveDb();
  return { queued: true };
}

/** Bản người đã duyệt: giữ chữ người gõ (kể cả SĐT/email họ tự điền), chỉ ép kiểu lựa chọn. */
function normalizeJoinAnswersForSend(form, answers) {
  return form.map((q, k) => {
    const a = answers[k];
    if (q.type === "rules") return a !== false;
    if (q.type === "radio") return q.options.includes(a) ? a : "";
    if (q.type === "checkbox") return (Array.isArray(a) ? a : [a]).filter((x) => q.options.includes(x));
    return String(a ?? "").trim().slice(0, 1000);
  });
}

export function skipJoin(qaId) {
  const qa = db().joinQa.find((x) => x.id === qaId);
  if (!qa) throw new Error("không tìm thấy mục");
  qa.status = "skipped"; qa.doneAt = nowIso();
  saveDb();
  return { ok: true };
}

/* ───────────────────────────── scheduler ───────────────────────────── */

function hhmm(d = new Date()) { return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; }

function tick() {
  const now = Date.now();
  const d = db();
  for (const r of d.rotations) {
    if (r.status !== "running") continue;
    if (Date.parse(r.nextAt || 0) <= now) queueOnce(`rot:${r.id}`, () => rotationStep(r));
  }
  for (const r of d.radars) {
    if (!r.active) continue;
    if (!r.lastRunAt || now - Date.parse(r.lastRunAt) >= r.intervalMin * 60_000) runRadarNow(r.id);
  }
  const t = hhmm();
  const day = new Date().toDateString();
  for (const b of d.bumps) {
    if (!b.active) continue;
    // Fire each slot once per day, within 20 minutes after its time (survives short restarts).
    for (const slot of b.times) {
      const [h, m] = slot.split(":").map(Number);
      const due = new Date(); due.setHours(h, m, 0, 0);
      const key = `${day}|${slot}`;
      if (now >= due.getTime() && now - due.getTime() < 20 * 60_000 && b.lastSlot !== key && t >= slot) {
        b.lastSlot = key;
        saveDb();
        queueOnce(`bump:${b.id}`, () => runBump(b, slot));
        break;
      }
    }
  }
  // Clear stale "running" scan jobs after a restart.
  for (const j of d.groupScans) if (j.status === "running" && now - Date.parse(j.at) > 2 * 3600_000) { j.status = "failed"; j.error = "bị gián đoạn"; }
}

/** Counts for nav badges. */
export function marketingBadges() {
  const d = db();
  return {
    rotate: d.rotations.filter((r) => r.status === "running").length,
    leads: d.leads.filter((l) => l.status === "new").length,
    bump: d.bumps.filter((b) => b.active).length,
  };
}

export function startMarketing() {
  // Nhịp do src/tasks.js giữ. Rotations bị gián đoạn lúc khởi động lại vẫn giữ
  // nextAt nên tự chạy tiếp ở nhịp kế tiếp.
  tasks.registerTicker("marketing", 15_000, () => {
    try { tick(); } catch (err) { log("error", `[marketing] tick: ${err.message}`); }
  });
}
