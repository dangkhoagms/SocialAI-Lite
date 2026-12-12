/**
 * API Săn khách Facebook cho Claude (MCP socialai-leads). Dùng chung khoá X-API-KEY (data/claude-api.json).
 * Bọc các công cụ có sẵn: tìm nhóm, quét từ khoá trong nhóm (src/marketing.js), radar bình luận có AI chấm điểm,
 * danh sách khách tiềm năng (db.leads). Không lộ cookie tài khoản.
 * Đọc / tìm / lưu lead: an toàn (chỉ đọc Facebook). Trả lời bình luận của khách: MCP phải hỏi user trước.
 */
import { getDb, saveDb } from "./store.js";
import { id, nowIso } from "./util.js";
import * as mk from "./marketing.js";
import { listJoinedGroups } from "./accounts.js";
import { detectIntent } from "./outreach.js";
import { searchPages as fbSearchPages } from "./browser.js";
import { enqueueTask } from "./publisher.js";

const db = () => getDb();
const fold = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/đ/g, "d").replace(/Đ/g, "D").toLowerCase().trim();
const fbAccounts = () => (db().accounts || []).filter((a) => a.platform === "facebook" && !String(a.id).startsWith("fbp_"));
const INTENT_VI = { buy: "cần mua", sell: "người bán", hire: "tuyển người", job: "tìm việc", invest: "gọi vốn/đối tác", share: "chia sẻ", ask: "hỏi tư vấn", promote: "quảng cáo", other: "khác" };

/** accountId hoặc tên tài khoản (khớp không dấu); bỏ trống khi chỉ có 1 tài khoản Facebook. */
export function resolveAccount(ref) {
  const accs = fbAccounts();
  const r = String(ref || "").trim();
  if (!r) {
    if (accs.length === 1) return accs[0];
    throw new Error(`cần chọn tài khoản Facebook: ${accs.map((a) => `${a.label || a.id} (${a.id})`).join(", ") || "(chưa có tài khoản)"}`);
  }
  const byId = accs.find((a) => a.id === r);
  if (byId) return byId;
  const hits = accs.filter((a) => fold(`${a.label} ${a.pagesCache?.profile?.name || ""}`).includes(fold(r)));
  if (hits.length === 1) return hits[0];
  if (!hits.length) throw Object.assign(new Error(`không có tài khoản Facebook "${r}"`), { status: 404 });
  throw new Error(`"${r}" khớp nhiều tài khoản: ${hits.map((a) => a.label || a.id).join(", ")}`);
}

export function accounts() {
  return fbAccounts().map((a) => ({ id: a.id, label: a.label || a.id, name: a.pagesCache?.profile?.name || "", status: a.status || "unknown", statusText: a.statusText || "", groups: a.groupsCache?.groups?.length ?? null }));
}

/** Nhóm tài khoản đã tham gia (từ bộ nhớ; refresh=true đọc lại Facebook). q lọc theo tên. */
export async function groups({ account, q = "", refresh = false, limit = 100 }) {
  const acc = resolveAccount(account);
  let gs = acc.groupsCache?.groups;
  if (refresh || !gs) gs = (await listJoinedGroups(acc.id)).groups || [];
  if (q) gs = gs.filter((g) => fold(g.name).includes(fold(q)));
  return { account: acc.label || acc.id, accountId: acc.id, total: gs.length, groups: gs.slice(0, Math.min(500, Number(limit) || 100)).map((g) => ({ id: String(g.id), name: g.name, members: g.members || g.memberCount || null })) };
}

/** Tìm nhóm Facebook theo từ khoá (chạy nền trong trình duyệt). Trả job, xem kết quả bằng job(). */
export function searchGroups({ account, q }) {
  const acc = resolveAccount(account);
  const j = mk.startGroupSearch(acc.id, q);
  return { jobId: j.id, status: j.status, note: "Đang tìm trong trình duyệt (thường 20–60 giây). Gọi leads_job để xem kết quả." };
}

/** Tìm Fanpage (cửa hàng, doanh nghiệp) theo từ khoá, vd "mini mart Thủ Đức". Chạy nền, trả job → job(). */
export function searchPages({ account, q, limit = 30 }) {
  const acc = resolveAccount(account);
  q = String(q || "").trim();
  if (q.length < 2) throw new Error("nhập từ khoá tìm Fanpage");
  const d = db();
  d.groupScans ??= [];
  const j = { id: id("gs"), kind: "pages", accountId: acc.id, q, status: "running", at: nowIso(), items: [] };
  d.groupScans.unshift(j);
  d.groupScans = d.groupScans.slice(0, 30);
  saveDb();
  enqueueTask(async () => {
    try { j.items = await fbSearchPages(acc, q, { limit: Math.min(60, Number(limit) || 30), headless: getDb().settings?.browserHeadless !== false }); j.status = "done"; }
    catch (err) { j.status = "failed"; j.error = err.message; }
    saveDb();
  });
  return { jobId: j.id, status: j.status, note: "Đang tìm Fanpage trong trình duyệt (thường 30–60 giây). Gọi leads_job để xem kết quả." };
}

const scoreItem = (it) => {
  const d = detectIntent(it.text);
  const buy = d.intent === "buy" || d.intent === "ask";
  return { ...it, intent: INTENT_VI[d.intent] || d.intent, intentKey: d.intent, likelyBuyer: buy || !!it.phone, signals: d.matched.slice(0, 5) };
};

/** Quét bài mới trong các nhóm, lọc theo từ khoá (chạy nền). groups: id nhóm hoặc tên (khớp trong nhóm đã tham gia). */
export async function scanGroups({ account, groups: refs = [], keywords = [] }) {
  const acc = resolveAccount(account);
  const joined = acc.groupsCache?.groups || [];
  const gs = refs.map((r) => {
    const s = String(r).trim();
    if (/^\d+$/.test(s)) return { id: s, name: joined.find((g) => String(g.id) === s)?.name || s };
    const hit = joined.filter((g) => fold(g.name).includes(fold(s)));
    if (hit.length !== 1) throw new Error(hit.length ? `"${s}" khớp nhiều nhóm: ${hit.slice(0, 8).map((g) => g.name).join(", ")}` : `không thấy nhóm "${s}" trong nhóm đã tham gia (dùng id nhóm, hoặc leads_groups refresh=true)`);
    return { id: String(hit[0].id), name: hit[0].name };
  });
  const j = mk.startKeywordScan(acc.id, gs, keywords);
  return { jobId: j.id, groups: gs.map((g) => g.name), keywords: j.q, status: j.status, note: "Mỗi nhóm đọc khoảng 20 bài mới nhất (mất 20–60 giây mỗi nhóm). Gọi leads_job để xem kết quả, rồi leads_save để lưu khách." };
}

/** Xem một job tìm nhóm / quét từ khoá. Kết quả quét có thêm ý định (cần mua / người bán…). */
export function job({ jobId, buyersOnly = false }) {
  const j = mk.listGroupScans().find((x) => x.id === jobId);
  if (!j) throw Object.assign(new Error("không tìm thấy job (chỉ giữ 30 job gần nhất)"), { status: 404 });
  const base = { jobId: j.id, kind: j.kind === "search" ? "tìm nhóm" : "quét từ khoá", status: j.status, q: j.q, at: j.at, error: j.error || "", errors: j.errors || [] };
  if (j.kind === "pages") return { ...base, kind: "tìm Fanpage", pages: (j.items || []).map((p) => ({ name: p.name, url: p.url, info: p.info || [] })) };
  if (j.kind === "search") return { ...base, groups: (j.items || []).map((g) => ({ id: String(g.id), name: g.name, members: g.members || null, privacy: g.privacy || "", joined: !!g.joined, url: g.url || `https://www.facebook.com/groups/${g.id}` })) };
  let items = (j.items || []).map(scoreItem);
  const total = items.length;
  if (buyersOnly) items = items.filter((x) => x.likelyBuyer);
  const saved = new Set((db().leads || []).map((l) => l.postUrl));
  return { ...base, progress: `${j.progress || 0}/${(j.groups || []).length}`, groupsScanned: j.groups, total, buyers: items.filter((x) => x.likelyBuyer).length,
    items: items.map((x) => ({ url: x.url, group: x.group, author: x.author, text: x.text, hit: x.hit, phone: x.phone || "", intent: x.intent, likelyBuyer: x.likelyBuyer, signals: x.signals, saved: saved.has(x.url) })) };
}

/** Lưu kết quả quét thành khách tiềm năng (db.leads, trùng link bài thì bỏ qua). urls bỏ trống = lưu mọi bài "có vẻ cần mua". */
export function save({ jobId, urls = [], note = "" }) {
  const j = mk.listGroupScans().find((x) => x.id === jobId && x.kind === "scan");
  if (!j) throw Object.assign(new Error("không tìm thấy job quét từ khoá"), { status: 404 });
  const want = new Set(urls);
  const pick = (j.items || []).map(scoreItem).filter((x) => (want.size ? want.has(x.url) : x.likelyBuyer));
  const d = db();
  d.leads ??= [];
  const seen = new Set(d.leads.map((l) => l.postUrl));
  let added = 0;
  for (const x of pick) {
    if (!x.url || seen.has(x.url)) continue;
    seen.add(x.url);
    d.leads.unshift({ id: id("lead"), at: nowIso(), source: "claude-scan", scanId: j.id, accountId: j.accountId, group: x.group, author: String(x.author || "").replace(/\s*[·\n].*$/s, "").trim(), text: x.text, postUrl: x.url, phone: x.phone || "", phones: x.phone ? [x.phone] : [], intent: x.intent, keywords: x.hit, note: String(note || "").slice(0, 500), status: "new" });
    added++;
  }
  d.leads = d.leads.slice(0, 2000);
  saveDb();
  return { added, skipped: pick.length - added, total: d.leads.length };
}

/* ---------------------------- radar bình luận ---------------------------- */

const radarOut = (r) => ({ id: r.id, name: r.name, account: fbAccounts().find((a) => a.id === r.accountId)?.label || r.accountId, product: r.product, posts: r.posts.length, sources: r.sources, latestN: r.latestN, minScore: r.minScore, intervalMin: r.intervalMin, active: r.active, running: r.running, leadsNew: r.leadsNew, lastRunAt: r.lastRunAt || null, last: (r.history || []).slice(-1)[0] || null });
export const radars = () => mk.listRadars().map(radarOut);

/** Tạo radar: đọc bình luận trên bài / trang (fanpage đối thủ, KOL…), AI chấm ai muốn mua. active=false mặc định (chỉ chạy khi gọi run). */
export function createRadar({ account, name = "", product = "", posts = [], sources = [], latestN = 5, minScore = 60, intervalMin = 60, active = false }) {
  const acc = resolveAccount(account);
  const r = mk.saveRadar({ accountId: acc.id, name: name || "Radar Claude", product, posts, sources, latestN, minScore, intervalMin, active: !!active });
  return radarOut(r);
}
export function updateRadar(rid, patch = {}) {
  const prev = mk.listRadars().find((r) => r.id === rid);
  if (!prev) throw Object.assign(new Error("không tìm thấy radar"), { status: 404 });
  const allow = ["name", "product", "posts", "sources", "latestN", "minScore", "intervalMin", "active"];
  return radarOut(mk.saveRadar({ id: rid, ...Object.fromEntries(Object.entries(patch).filter(([k]) => allow.includes(k))) }));
}
export function runRadar(rid) { mk.runRadarNow(rid); return { ok: true, note: "Radar đang chạy trong trình duyệt (vài phút). Gọi leads_list radarId=… để xem khách mới." }; }
export function deleteRadar(rid) { return mk.deleteRadar(rid); }

/* ------------------------------ danh sách khách ------------------------------ */

const leadOut = (l) => ({ id: l.id, at: l.at, status: l.status || "new", score: l.score ?? null, intent: l.intent || "", author: l.author || "", text: String(l.text || "").slice(0, 600), phone: l.phone || (l.phones || [])[0] || "", postUrl: l.postUrl || "", commentUrl: l.commentUrl || "", group: l.group || "", radar: l.radarName || "", reason: l.reason || "", reply: l.reply || "", note: l.note || "", error: l.error || "" });

/** Khách tiềm năng đã lưu (radar + quét nhóm), mới nhất trước. */
export function list({ status = "", q = "", minScore = 0, radarId = "", limit = 50 } = {}) {
  let out = mk.listLeads({ status });
  if (radarId) out = out.filter((l) => l.radarId === radarId);
  if (Number(minScore) > 0) out = out.filter((l) => (l.score ?? 0) >= Number(minScore));
  if (q) out = out.filter((l) => fold(`${l.author} ${l.text} ${l.phone || ""} ${(l.phones || []).join(" ")} ${l.group || ""}`).includes(fold(q)));
  const all = db().leads || [];
  const count = (s) => all.filter((l) => (l.status || "new") === s).length;
  return { counts: { new: count("new"), saved: count("saved"), sent: count("sent"), skipped: count("skipped") }, total: out.length, leads: out.slice(0, Math.min(300, Number(limit) || 50)).map(leadOut) };
}

/** Đổi trạng thái / sửa câu trả lời nháp / ghi chú của một khách. */
export function update(lid, patch = {}) { return leadOut(mk.updateLead(lid, patch)); }

/** AI viết lại câu trả lời nháp (chỉ khách đến từ radar). */
export async function rewrite(lid) { const l = await mk.rewriteLead(lid); return leadOut(l); }

/** GỬI câu trả lời dưới bình luận của khách bằng tài khoản đã quét. dryRun=true chỉ chụp thử, không gửi. */
export function reply(lid, { text, dryRun = false } = {}) {
  if (text !== undefined) mk.updateLead(lid, { reply: text });
  mk.sendLeadReply(lid, { dryRun: !!dryRun });
  return { ok: true, dryRun: !!dryRun, note: "Đã xếp vào hàng đợi trình duyệt. Gọi leads_list để xem trạng thái (sent / error)." };
}

/** CSV khách tiềm năng (để đưa vào Google Sheet / CRM). */
export function csv({ status = "" } = {}) {
  const rows = mk.listLeads({ status }).map(leadOut);
  const cols = ["at", "status", "score", "intent", "author", "phone", "group", "radar", "text", "postUrl", "commentUrl", "note"];
  const esc = (v) => `"${String(v ?? "").replace(/"/g, '""').replace(/\r?\n/g, " ")}"`;
  return { rows: rows.length, csv: [cols.join(","), ...rows.map((r) => cols.map((c) => esc(r[c])).join(","))].join("\n") };
}
