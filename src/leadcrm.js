/**
 * Khách hàng (Lead) B2B + NÃO săn khách.
 *
 * Não giữ: mình bán gì, loại khách nhắm tới, từ khoá tìm, bộ lọc (chuỗi lớn, sai ngành),
 * hàng đợi khu vực (mỗi nơi một mục tiêu số lead), và tự rút bài học từ kết quả thật
 * (nguồn / khu vực / từ khoá nào ra khách quan tâm, chốt được).
 * Chạy não = quét Google Maps theo khu vực tiếp theo → lọc → bỏ trùng → lưu thành lead "mới".
 * Chỉ ĐỌC kết quả tìm kiếm công khai; không nhắn, không gọi ai. Liên hệ là việc của sale.
 */
import { getDb, saveDb } from "./store.js";
import { id, nowIso } from "./util.js";
import { searchMaps, rejectReason, inArea, DEFAULT_CHAINS, DEFAULT_DENY, normPhone, compactKey } from "./gmaps.js";

export const STAGES = { new: "Mới", contacted: "Đã liên hệ", interested: "Quan tâm", won: "Chốt đơn", lost: "Không mua", skipped: "Bỏ qua" };
const OPEN = ["new", "contacted", "interested"];
const SOURCES = { gmaps: "Google Maps", fbpage: "Fanpage FB", manual: "Tự thêm" };

const SOUTH = ["Quảng Bình", "Quảng Trị", "Huế", "Đà Nẵng", "Quảng Nam", "Quảng Ngãi", "Kon Tum", "Bình Định", "Gia Lai", "Phú Yên", "Đắk Lắk",
  "Đắk Nông", "Khánh Hòa", "Ninh Thuận", "Lâm Đồng", "Bình Thuận", "Đồng Nai", "Bình Phước", "Bà Rịa - Vũng Tàu", "TP.HCM", "Tây Ninh", "Bình Dương",
  "Long An", "Tiền Giang", "Bến Tre", "Trà Vinh", "Vĩnh Long", "Đồng Tháp", "An Giang", "Kiên Giang", "Cần Thơ", "Hậu Giang", "Sóc Trăng", "Bạc Liêu", "Cà Mau"];

const DEFAULT_BRAIN = () => ({
  product: "",
  customer: "Minimart, siêu thị mini, cửa hàng tiện lợi độc lập (không phải chuỗi)",
  include: ["siêu thị", "mini", "mart", "tiện lợi", "bách hóa", "cửa hàng", "market", "tạp hóa", "ăn vặt", "đồ hàn", "thực phẩm", "bánh kẹo"],
  skipGrocery: true,
  queries: ["siêu thị mini {area}", "minimart {area}", "cửa hàng tiện lợi {area}"],
  chains: DEFAULT_CHAINS,
  deny: DEFAULT_DENY,
  target: 30,
  areas: SOUTH.map((name) => ({ name, target: 0, aliases: [] })),
  pitch: "",
  followUpDays: 3,
  runs: [],
  updatedAt: "",
});

const d = () => {
  const db = getDb();
  db.leads ||= [];
  db.leadBrain = { ...DEFAULT_BRAIN(), ...(db.leadBrain || {}) };
  return db;
};
const b2b = () => d().leads.filter((l) => l.kind === "b2b");
const nAscii = (v) => compactKey(v);
const lines = (v) => (Array.isArray(v) ? v : String(v || "").split(/\n|,(?=\s*\S)/)).map((x) => String(x).trim()).filter(Boolean);

/* ─────────────────────────────── NÃO ─────────────────────────────── */

const areaCount = (name) => b2b().filter((l) => nAscii(l.area) === nAscii(name) && l.status !== "skipped").length;

function areaView(a, brain) {
  const target = a.target || brain.target;
  const count = areaCount(a.name);
  const ran = brain.runs.filter((r) => nAscii(r.area) === nAscii(a.name));
  const status = count >= target ? "Đủ số" : ran.length ? "Đang quét" : "Chưa quét";
  return { name: a.name, target, count, status, aliases: a.aliases || [], lastRun: ran[0]?.at || "" };
}

/** Khu vực tiếp theo cần quét: nơi đang quét dở trước, rồi tới nơi chưa quét theo thứ tự hàng đợi. */
export function nextArea() {
  const brain = d().leadBrain;
  const v = brain.areas.map((a) => areaView(a, brain));
  return v.find((a) => a.status === "Đang quét") || v.find((a) => a.status === "Chưa quét") || null;
}

const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);

/** Bài học rút từ lead thật: nguồn, khu vực, từ khoá nào ra khách quan tâm/chốt. */
export function lessons() {
  const all = b2b();
  const worked = (l) => ["interested", "won"].includes(l.status);
  const touched = (l) => !["new", "skipped"].includes(l.status);
  const group = (key) => {
    const m = {};
    for (const l of all) { const k = key(l) || "—"; (m[k] ||= { n: 0, touched: 0, good: 0, won: 0 }); m[k].n++; if (touched(l)) m[k].touched++; if (worked(l)) m[k].good++; if (l.status === "won") m[k].won++; }
    return Object.entries(m).map(([k, v]) => ({ key: k, ...v, rate: pct(v.good, v.touched) })).sort((a, b) => b.rate - a.rate || b.n - a.n);
  };
  const out = [];
  const bySource = group((l) => SOURCES[l.source] || l.source);
  const byArea = group((l) => l.area);
  const byQuery = group((l) => l.query);
  const t = all.filter(touched).length;
  if (!all.length) out.push("Chưa có lead nào. Bấm \"Chạy não\" để quét khu vực đầu tiên.");
  else if (t < 5) out.push(`Có ${all.length} lead nhưng mới liên hệ ${t}. Cần cập nhật trạng thái (đã gọi, quan tâm, chốt…) thì não mới học được nguồn nào tốt.`);
  else {
    out.push(`Đã liên hệ ${t}/${all.length} lead · quan tâm hoặc chốt ${all.filter(worked).length} (${pct(all.filter(worked).length, t)}%) · chốt ${all.filter((l) => l.status === "won").length}.`);
    const src = bySource.filter((x) => x.touched >= 3);
    if (src.length > 1) out.push(`Nguồn tốt nhất: ${src[0].key} (${src[0].rate}% quan tâm), kém nhất: ${src.at(-1).key} (${src.at(-1).rate}%).`);
    const ar = byArea.filter((x) => x.touched >= 3);
    if (ar.length) out.push(`Khu vực phản hồi tốt: ${ar.slice(0, 3).map((x) => `${x.key} ${x.rate}%`).join(", ")}.`);
    const q = byQuery.filter((x) => x.touched >= 3 && x.key !== "—");
    if (q.length > 1) out.push(`Từ khoá ra khách tốt: "${q[0].key}" (${q[0].rate}%). Từ khoá kém: "${q.at(-1).key}" (${q.at(-1).rate}%).`);
    const lostNotes = all.filter((l) => l.status === "lost" && l.note).slice(0, 30).map((l) => l.note.toLowerCase());
    const common = ["giá", "đã có nhà cung cấp", "không bán", "chưa cần", "nhỏ", "không nghe máy", "sai số"].map((w) => [w, lostNotes.filter((n) => n.includes(w)).length]).filter(([, c]) => c >= 2).sort((a, b) => b[1] - a[1]);
    if (common.length) out.push(`Lý do không mua hay gặp: ${common.map(([w, c]) => `"${w}" (${c})`).join(", ")}.`);
  }
  const noPhone = all.filter((l) => !l.phone && l.status === "new").length;
  if (noPhone >= 5) out.push(`${noPhone} lead chưa có SĐT (thường từ Fanpage): nhắn qua Page hoặc tìm thêm trên Google Maps.`);
  return { lines: out, bySource, byArea: byArea.slice(0, 10), byQuery: byQuery.slice(0, 10) };
}

/** Việc hôm nay: gọi lại đến hạn, lead mới chưa gọi, khu vực cần quét. */
export function today() {
  const now = Date.now();
  const all = b2b();
  const due = all.filter((l) => OPEN.includes(l.status) && l.nextAt && Date.parse(l.nextAt) <= now + 864e5 - 1).sort((a, b) => Date.parse(a.nextAt) - Date.parse(b.nextAt));
  const fresh = all.filter((l) => l.status === "new" && l.phone);
  const stale = all.filter((l) => l.status === "contacted" && !l.nextAt && Date.parse(l.updatedAt || l.at) < now - (d().leadBrain.followUpDays || 3) * 864e5);
  const todo = [];
  if (due.length) todo.push({ kind: "due", text: `Gọi lại ${due.length} khách đã hẹn`, ids: due.slice(0, 30).map((l) => l.id) });
  if (stale.length) todo.push({ kind: "stale", text: `${stale.length} khách đã liên hệ hơn ${d().leadBrain.followUpDays || 3} ngày chưa có hẹn: hỏi lại`, ids: stale.slice(0, 30).map((l) => l.id) });
  if (fresh.length) todo.push({ kind: "fresh", text: `Gọi ${Math.min(fresh.length, 20)} lead mới có SĐT (còn ${fresh.length})`, ids: fresh.slice(0, 20).map((l) => l.id) });
  const na = nextArea();
  if (na) todo.push({ kind: "scan", text: `Quét tiếp ${na.name}: ${na.count}/${na.target} lead`, area: na.name });
  if (!d().leadBrain.product) todo.unshift({ kind: "setup", text: "Điền \"Mình bán gì\" trong Não để AI soạn tin chào hàng đúng sản phẩm" });
  return todo;
}

export function brain() {
  const db = d(), b = db.leadBrain;
  const all = b2b();
  const stages = Object.fromEntries(Object.keys(STAGES).map((k) => [k, all.filter((l) => l.status === k).length]));
  return {
    product: b.product, customer: b.customer, include: b.include, skipGrocery: b.skipGrocery, queries: b.queries,
    chains: b.chains, deny: b.deny, target: b.target, pitch: b.pitch, followUpDays: b.followUpDays,
    areas: b.areas.map((a) => areaView(a, b)), next: nextArea(), total: all.length, stages, stageNames: STAGES,
    lessons: lessons().lines, today: today(), runs: b.runs.slice(0, 10), updatedAt: b.updatedAt,
  };
}

export function setBrain(patch = {}) {
  const b = d().leadBrain;
  for (const k of ["product", "customer", "pitch"]) if (patch[k] !== undefined) b[k] = String(patch[k]).slice(0, 2000);
  for (const k of ["include", "queries", "chains", "deny"]) if (patch[k] !== undefined) b[k] = lines(patch[k]).slice(0, 200);
  if (patch.skipGrocery !== undefined) b.skipGrocery = !!patch.skipGrocery;
  if (patch.target !== undefined) b.target = Math.max(1, Math.min(1000, Number(patch.target) || 30));
  if (patch.followUpDays !== undefined) b.followUpDays = Math.max(1, Math.min(60, Number(patch.followUpDays) || 3));
  if (patch.areas !== undefined) {
    // Nhận mảng {name,target,aliases} hoặc chữ: mỗi dòng "Tên | mục tiêu | tên khác 1, tên khác 2"
    const arr = Array.isArray(patch.areas) ? patch.areas : String(patch.areas).split("\n").map((x) => x.trim()).filter(Boolean);
    b.areas = arr.map((a) => {
      if (typeof a === "object") return { name: String(a.name || "").trim(), target: Number(a.target) || 0, aliases: lines(a.aliases) };
      const [name, target, aliases] = String(a).split("|").map((x) => x.trim());
      return { name, target: Number(target) || 0, aliases: lines(aliases) };
    }).filter((a) => a.name).slice(0, 200);
  }
  b.updatedAt = nowIso();
  saveDb();
  return brain();
}

/* ─────────────────────────── TÌM & CHẠY NÃO ─────────────────────────── */

function dupKeys() {
  const k = new Set();
  for (const l of d().leads) {
    if (l.phone) k.add("p" + normPhone(l.phone));
    if (l.cid) k.add("c" + l.cid);
    if (l.fbUrl) k.add("f" + l.fbUrl.replace(/\/$/, "").toLowerCase());
    if (l.name && l.address) k.add("n" + nAscii(l.name) + nAscii(l.address).slice(0, 30));
  }
  return k;
}

function rulesFor(area) {
  const b = d().leadBrain;
  const a = b.areas.find((x) => nAscii(x.name) === nAscii(area));
  const deny = [...b.deny, ...(b.skipGrocery ? ["tap hoa"] : [])];
  return { chains: b.chains, deny, include: b.include.filter((w) => !(b.skipGrocery && nAscii(w) === "taphoa")), area, aliases: a?.aliases || [] };
}

/** Lọc + gắn lý do. Trả { keep[], rejected{lý do: số} } — không lưu gì. */
function sift(raw, area) {
  const rules = rulesFor(area);
  const keys = dupKeys(), seen = new Set();
  const keep = [], rejected = {};
  for (const c of raw) {
    let why = rejectReason(c, rules);
    const ks = [c.phone && "p" + c.phone, c.cid && "c" + c.cid, "n" + nAscii(c.name) + nAscii(c.address).slice(0, 30)].filter(Boolean);
    if (!why && ks.some((k) => keys.has(k))) why = "đã có trong danh sách";
    if (!why && ks.some((k) => seen.has(k))) why = "trùng trong lần quét";
    if (why) { rejected[why] = (rejected[why] || 0) + 1; continue; }
    ks.forEach((k) => seen.add(k));
    keep.push({ ...c, areaWarn: inArea(c, rules) ? "" : "địa chỉ không ghi khu vực này, xem lại" });
  }
  return { keep, rejected };
}

/** Tìm thử trên Google Maps (xem trước, chưa lưu). */
export async function mapsSearch({ q, area = "", max = 20 }) {
  q = String(q || "").trim();
  if (q.length < 2) throw new Error("nhập từ khoá, vd \"minimart Dĩ An\"");
  const raw = await searchMaps(q, { max: Math.min(40, Number(max) || 20) });
  const { keep, rejected } = sift(raw, area);
  return { q, area, found: raw.length, results: keep, rejected };
}

function addLead(x, extra = {}) {
  const l = {
    id: id("lead"), kind: "b2b", source: x.source || "manual", name: String(x.name || "").trim().slice(0, 200), phone: normPhone(x.phone) || String(x.phone || "").trim().slice(0, 30),
    address: String(x.address || "").slice(0, 300), ward: x.ward || "", area: x.area || "", mapLink: x.mapLink || "", cid: x.cid || "", fbUrl: x.fbUrl || "",
    category: x.category || "", followers: x.followers || "", query: x.query || "", areaWarn: x.areaWarn || "",
    status: "new", note: String(x.note || "").slice(0, 1000), nextAt: "", pitch: "", history: [], at: nowIso(), updatedAt: nowIso(), ...extra,
  };
  d().leads.unshift(l);
  return l;
}

/** Lưu kết quả đã xem (từ mapsSearch) thành lead. */
export function saveResults({ results = [], area = "" }) {
  const { keep } = sift(results.map((r) => ({ ...r, permanentlyClosed: false })), area);
  const added = keep.map((c) => addLead({ ...c, source: "gmaps", area: area || c.area || "" }));
  saveDb();
  return { added: added.length, skipped: results.length - added.length };
}

const running = { id: "" };

/** Chạy não: quét Google Maps cho khu vực (mặc định khu vực tiếp theo) → lưu lead mới. Chạy nền. */
export function runBrain({ area = "", max = 20, queries = [] } = {}) {
  const b = d().leadBrain;
  if (running.id) throw new Error("não đang chạy một lượt, chờ xong đã");
  const target = area ? { name: area } : nextArea();
  if (!target) throw new Error("mọi khu vực đã đủ số. Thêm khu vực hoặc tăng mục tiêu trong Não");
  const qs = (queries.length ? queries : b.queries).map((q) => (q.includes("{area}") ? q.replaceAll("{area}", target.name) : `${q} ${target.name}`));
  const run = { id: id("lrun"), area: target.name, queries: qs, status: "running", at: nowIso(), found: 0, added: 0, rejected: {}, names: [] };
  b.runs.unshift(run);
  b.runs = b.runs.slice(0, 50);
  running.id = run.id;
  saveDb();
  (async () => {
    try {
      const raw = [];
      for (const q of qs) {
        raw.push(...(await searchMaps(q, { max: Math.min(40, Number(max) || 20) }).catch((e) => { run.errors = [...(run.errors || []), `${q}: ${e.message}`]; return []; })));
        run.found = raw.length;
        await new Promise((r) => setTimeout(r, 700));
      }
      const { keep, rejected } = sift(raw, target.name);
      const added = keep.map((c) => addLead({ ...c, source: "gmaps", area: target.name }));
      Object.assign(run, { status: "done", added: added.length, rejected, names: added.slice(0, 40).map((l) => l.name), doneAt: nowIso() });
    } catch (e) {
      Object.assign(run, { status: "failed", error: e.message });
    } finally {
      running.id = "";
      saveDb();
    }
  })();
  return { runId: run.id, area: target.name, queries: qs, note: "Đang quét Google Maps (khoảng 20–60 giây mỗi từ khoá). Xem kết quả ở run()." };
}

export function run(rid) {
  const r = d().leadBrain.runs.find((x) => x.id === rid) || (rid ? null : d().leadBrain.runs[0]);
  if (!r) throw new Error("không tìm thấy lượt chạy");
  return r;
}

/** Lưu Fanpage tìm được (job "tìm Fanpage" của leads_search_pages) thành lead. */
export function savePages({ jobId, urls = [], area = "" }) {
  const j = (getDb().groupScans || []).find((x) => x.id === jobId && x.kind === "pages");
  if (!j) throw new Error("không tìm thấy kết quả tìm Fanpage");
  if (j.status !== "done") throw new Error("lượt tìm Fanpage chưa xong");
  const want = new Set(urls.map((u) => String(u).replace(/\/$/, "").toLowerCase()));
  const keys = dupKeys();
  let added = 0;
  for (const p of j.items || []) {
    const u = String(p.url || "").replace(/\/$/, "").toLowerCase();
    if (want.size && !want.has(u)) continue;
    if (keys.has("f" + u)) continue;
    const info = p.info || [];
    const followers = info.find((x) => /theo dõi|followers/i.test(x)) || "";
    const address = info.find((x) => /,/.test(x) && !/theo dõi|đề xuất|đánh giá/i.test(x)) || "";
    addLead({ source: "fbpage", name: p.name, fbUrl: p.url, category: info[0] || "", followers, address, area, query: j.q });
    keys.add("f" + u);
    added++;
  }
  saveDb();
  return { added };
}

/* ─────────────────────────── DANH SÁCH KHÁCH ─────────────────────────── */

export function list({ status = "", q = "", area = "", source = "", due = false, limit = 300 } = {}) {
  const s = nAscii(q);
  let out = b2b();
  if (status === "open") out = out.filter((l) => OPEN.includes(l.status));
  else if (status) out = out.filter((l) => l.status === status);
  if (area) out = out.filter((l) => nAscii(l.area) === nAscii(area));
  if (source) out = out.filter((l) => l.source === source);
  if (due) out = out.filter((l) => l.nextAt && Date.parse(l.nextAt) <= Date.now() + 864e5);
  if (s) out = out.filter((l) => nAscii(`${l.name} ${l.address} ${l.phone} ${l.note}`).includes(s));
  return { total: out.length, leads: out.slice(0, Math.min(2000, Number(limit) || 300)), stages: STAGES, sources: SOURCES };
}

export function add(x) {
  if (!String(x?.name || "").trim()) throw new Error("nhập tên khách");
  const keys = dupKeys(), p = normPhone(x.phone);
  if (p && keys.has("p" + p)) throw new Error("số này đã có trong danh sách");
  const l = addLead({ ...x, source: "manual" });
  saveDb();
  return l;
}

export function update(lid, patch = {}) {
  const l = b2b().find((x) => x.id === lid);
  if (!l) throw new Error("không tìm thấy khách");
  if (patch.status && patch.status !== l.status) {
    if (!STAGES[patch.status]) throw new Error("trạng thái không hợp lệ");
    l.history = [{ at: nowIso(), from: l.status, to: patch.status, note: patch.note ? String(patch.note).slice(0, 200) : "" }, ...(l.history || [])].slice(0, 30);
    l.status = patch.status;
    if (["won", "lost", "skipped"].includes(l.status)) l.nextAt = "";
    else if (l.status === "contacted" && !patch.nextAt && !l.nextAt) l.nextAt = new Date(Date.now() + (d().leadBrain.followUpDays || 3) * 864e5).toISOString().slice(0, 10);
  }
  for (const k of ["note", "pitch", "name", "address", "area", "category"]) if (patch[k] !== undefined) l[k] = String(patch[k]).slice(0, 1000);
  if (patch.phone !== undefined) l.phone = normPhone(patch.phone) || String(patch.phone).trim().slice(0, 30);
  if (patch.nextAt !== undefined) l.nextAt = String(patch.nextAt || "").slice(0, 10);
  l.updatedAt = nowIso();
  saveDb();
  return l;
}

/** AI soạn tin/kịch bản gọi chào hàng cho một lead, theo Não (sản phẩm + mẫu + bài học). */
export async function pitch(lid) {
  const l = b2b().find((x) => x.id === lid);
  if (!l) throw new Error("không tìm thấy khách");
  const b = d().leadBrain;
  if (!b.product) throw new Error("điền \"Mình bán gì\" trong Não trước");
  const revid = await import("./revid.js");
  const { agentSettings } = await import("./agent.js");
  const wins = b2b().filter((x) => x.status === "won" && x.note).slice(0, 5).map((x) => `- ${x.note}`).join("\n");
  const sys = `Bạn là nhân viên sale B2B ở Việt Nam. Sản phẩm: ${b.product}.
Khách mục tiêu: ${b.customer}.
${b.pitch ? `Mẫu tin chào hàng của công ty (giữ ý, đổi cho hợp khách):\n${b.pitch}\n` : ""}${wins ? `Ghi chú từ các khách đã chốt:\n${wins}\n` : ""}
Viết 1 tin nhắn Zalo đầu tiên gửi chủ cửa hàng: 2-4 câu, xưng "em", lịch sự, nêu 1 lợi ích cụ thể cho loại cửa hàng này, kết bằng 1 câu hỏi dễ trả lời. Không bịa giá, không hứa hẹn quá. Chỉ trả nội dung tin.`;
  const user = `Cửa hàng: ${l.name}\nĐịa chỉ: ${l.address || l.area}\nLoại: ${l.category || ""}\nGhi chú: ${l.note || ""}`;
  const res = await revid.chat([{ role: "system", content: sys }, { role: "user", content: user }], agentSettings().model);
  l.pitch = String(res.text || "").trim().replace(/^["“]|["”]$/g, "");
  l.updatedAt = nowIso();
  saveDb();
  return { id: l.id, pitch: l.pitch };
}

const csvCell = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
export function csv(filter = {}) {
  const rows = list({ ...filter, limit: 2000 }).leads;
  const head = ["STT", "Tên", "SĐT", "Địa chỉ", "Phường/Xã", "Khu vực", "Nguồn", "Trạng thái", "Hẹn gọi lại", "Ghi chú", "Link Map", "Link Facebook", "Ngày thêm"];
  const body = rows.map((l, i) => [i + 1, l.name, l.phone, l.address, l.ward, l.area, SOURCES[l.source] || l.source, STAGES[l.status], l.nextAt, l.note, l.mapLink, l.fbUrl, l.at.slice(0, 10)].map(csvCell).join(","));
  return "\uFEFF" + [head.map(csvCell).join(","), ...body].join("\n");
}
