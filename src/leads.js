import { getDb, saveDb, log } from "./store.js";
import { id, nowIso } from "./util.js";
import { readGroupFeed, readPostComments } from "./browser.js";
import { getAccount } from "./accounts.js";

// Săn khách — bản rút gọn của "Lead Radar" (fbaimkt): quét feed nhóm theo thứ tự
// thời gian, lọc bài theo từ khoá, trích SĐT Việt Nam, lưu lead + xuất CSV.

const VN_PHONE = /(?:\+84|84|0)(?:3|5|7|8|9)\d{8}\b/g;

/** Chuẩn hoá SĐT VN về dạng 0xxxxxxxxx, loại số trùng kiểu 09xx... và 849xx. */
function normPhones(text) {
  const out = new Set();
  for (const raw of String(text || "").match(VN_PHONE) || []) {
    let d = raw.replace(/\D/g, "");
    if (d.startsWith("84")) d = "0" + d.slice(2);
    if (/^0[35789]\d{8}$/.test(d)) out.add(d);
  }
  return [...out];
}

/**
 * Chuẩn hoá link hồ sơ khách. Chỉ nhận link facebook/instagram/tiktok hợp lệ;
 * loại link bài viết, ảnh, video, và các link rác mà GraphQL hay trả kèm.
 */
function normProfileUrl(u) {
  if (typeof u !== "string") return null;
  const s = u.trim();
  if (!/^https?:\/\//i.test(s)) return null;
  let parsed;
  try {
    parsed = new URL(s);
  } catch {
    return null;
  }
  const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
  const okHost =
    host === "facebook.com" ||
    host === "fb.com" ||
    host.endsWith(".facebook.com") ||
    host === "instagram.com" ||
    host.endsWith(".instagram.com") ||
    host === "tiktok.com" ||
    host.endsWith(".tiktok.com");
  if (!okHost) return null;

  const seg = parsed.pathname.replace(/^\/+|\/+$/g, "");
  // Trang chủ trần (facebook.com/, m.facebook.com/) không phải hồ sơ của ai cả.
  if (!seg) return null;
  if (/^(posts|permalink|photo|watch|reel|video|groups|messages|hashtag|explore|share)(\/|$)/i.test(seg)) return null;
  if (/sha256/i.test(parsed.pathname)) return null;
  // profile.php cần id đi kèm mới là hồ sơ.
  if (/^profile\.php$/i.test(seg) && !parsed.searchParams.get("id")) return null;
  return `https://${parsed.hostname}${parsed.pathname}${parsed.search}`.split("#")[0];
}

function matches(post, keywords) {  if (!keywords?.length) return true;
  const hay = `${post.text || ""} ${post.author || ""}`.toLowerCase();
  return keywords.some((k) => hay.includes(k.toLowerCase().trim()));
}

/**
 * Quét một nhóm: đọc feed → lọc từ khoá → (tuỳ chọn) đọc bình luận tìm SĐT → lưu lead.
 * input: { accountId, groupId, keywords?: string[], readComments?: boolean, limit?: number }
 */
export async function scanGroup(input) {
  const db = getDb();
  const account = getAccount(input.accountId);
  if (!account) throw new Error("không tìm thấy account");
  if (account.platform !== "facebook") throw new Error("Săn khách hiện chỉ hỗ trợ Facebook");

  const scanId = id("scan");
  const scan = {
    id: scanId,
    at: nowIso(),
    accountId: account.id,
    groupId: input.groupId,
    keywords: input.keywords || [],
    status: "running",
    scanned: 0,
    found: 0,
    newLeads: 0,
  };
  db.leads ??= [];
  db.leadScans ??= [];
  db.leadScans.unshift(scan);
  db.leadScans = db.leadScans.slice(0, 100);
  saveDb();

  try {
    const posts = await readGroupFeed(account, input.groupId, { limit: input.limit || 20, headless: true });
    scan.scanned = posts.length;
    const seenUrl = new Set(db.leads.map((l) => l.postUrl));
    let found = 0;
    let fresh = 0;

    for (const p of posts) {
      if (!matches(p, input.keywords)) continue;
      found++;
      let phones = normPhones(`${p.text} ${p.imgAlt || ""}`);
      let commentTexts = [];
      if (input.readComments && phones.length === 0) {
        try {
          const cs = await readPostComments(account, p.url, { limit: 30 });
          commentTexts = cs.map((c) => c.text || "");
          phones = normPhones([p.text, ...commentTexts].join(" "));
        } catch { /* bài bị khoá bình luận thì bỏ qua */ }
      }
      const isNew = !seenUrl.has(p.url);
      const lead = {
        id: id("lead"),
        at: nowIso(),
        scanId,
        accountId: account.id,
        groupId: input.groupId,
        author: String(p.author || "").replace(/\s*[·\n].*$/s, "").replace(/\s+Theo dõi.*$/s, "").trim(),
        text: (p.text || "").slice(0, 800),
        postUrl: p.url,
        phones,
        inComments: phones.length > 0 && commentTexts.length > 0,
        status: "new", // new | contacted | saved | ignored
      };
      if (isNew) {
        db.leads.unshift(lead);
        seenUrl.add(p.url);
        fresh++;
      } else {
        // cập nhật SĐT cho lead cũ nếu lần này bắt được thêm
        const old = db.leads.find((l) => l.postUrl === p.url);
        if (old) { old.phones ??= []; for (const ph of phones) if (!old.phones.includes(ph)) old.phones.push(ph); }
      }
    }
    db.leads = db.leads.slice(0, 2000);
    scan.status = "done";
    scan.found = found;
    scan.newLeads = fresh;
    saveDb();
    log("info", `Săn khách nhóm ${input.groupId}: quét ${scan.scanned} bài, khớp ${found}, lead mới ${fresh}`);
    return scan;
  } catch (err) {
    scan.status = "error";
    scan.error = err.message;
    saveDb();
    log("error", `Săn khách lỗi: ${err.message}`);
    throw err;
  }
}

export function listLeads({ status, q } = {}) {
  const db = getDb();
  let out = (db.leads || []).map((l) => {
    // lead từ radar cũ (fbaimkt-style) có schema khác — chuẩn hoá về schema mới
    if (!Array.isArray(l.phones)) l.phones = l.phone ? [l.phone] : [];
    l.author = String(l.author || "").replace(/\s*[·\n].*$/s, "").replace(/\s+Theo dõi.*$/s, "").trim();
    l.status ??= "new";
    return l;
  });
  if (status) out = out.filter((l) => l.status === status);
  if (q) {
    const s = q.toLowerCase();
    out = out.filter((l) => `${l.author} ${l.text} ${l.phones.join(" ")}`.toLowerCase().includes(s));
  }
  return out.slice(0, 300);
}

export function updateLead(leadId, patch) {
  const db = getDb();
  const lead = (db.leads || []).find((l) => l.id === leadId);
  if (!lead) throw new Error("không tìm thấy lead");
  if (!["new", "contacted", "saved", "ignored"].includes(patch.status)) delete patch.status;
  Object.assign(lead, patch);
  saveDb();
  return lead;
}

export function deleteLead(leadId) {
  const db = getDb();
  db.leads = (db.leads || []).filter((l) => l.id !== leadId);
  saveDb();
  return { deleted: true };
}

export function listScans() {
  return (getDb().leadScans || []).slice(0, 50);
}

/**
 * Nhận lead do EXTENSION đẩy về (extension quét ngay trong tab đang đăng nhập
 * nên không cần Playwright). Dedupe theo postUrl, gộp SĐT mới vào lead cũ.
 */
export function ingestLeads(input = {}) {
  const db = getDb();
  db.leads ??= [];
  db.leadScans ??= [];

  const scanId = id("scan");
  const incoming = Array.isArray(input.leads) ? input.leads : [];
  const seen = new Map();
  for (const l of db.leads) if (l.postUrl) seen.set(l.postUrl, l);
  let created = 0;
  let enriched = 0;
  let skipped = 0;

  for (const raw of incoming) {
    const url = raw.postUrl || "";
    const phones = normPhones((raw.phones || []).join(" "));
    const text = String(raw.text || "").slice(0, 800);
    if (!url && !text) { skipped++; continue; }
    const key = url || `nourl:${text.slice(0, 80)}`;
    const existing = seen.get(key);
    const authorUrl = normProfileUrl(raw.authorUrl);
    if (existing) {
      let touched = false;
      existing.phones ??= [];
      for (const p of phones) if (!existing.phones.includes(p)) { existing.phones.push(p); touched = true; }
      // lead cũ có thể chưa có link hồ sơ — bổ sung khi lần quét này bắt được
      if (!existing.authorUrl && authorUrl) { existing.authorUrl = authorUrl; touched = true; }
      if (touched) enriched++; else skipped++;
      continue;
    }
    const lead = {
      id: id("lead"),
      at: nowIso(),
      scanId,
      accountId: raw.accountId || null,
      groupId: raw.groupId || input.groupId || null,
      author: String(raw.author || "").replace(/\s*[·\n].*$/s, "").replace(/\s+Theo dõi.*$/s, "").trim(),
      authorUrl,
      text,
      postUrl: url,
      phones,
      inComments: !!raw.inComments,
      intent: raw.intent || "unknown",
      source: input.source || raw.source || "extension",
      status: "new",
    };
    db.leads.unshift(lead);
    seen.set(key, lead);
    created++;
  }

  db.leads = db.leads.slice(0, 2000);
  const scan = {
    id: scanId,
    at: nowIso(),
    source: input.source || "extension",
    groupId: input.groupId || null,
    status: "done",
    scanned: input.stats?.scanned ?? incoming.length,
    found: incoming.length,
    newLeads: created,
    enriched,
    skipped,
  };
  db.leadScans.unshift(scan);
  db.leadScans = db.leadScans.slice(0, 100);
  saveDb();
  if (created) log("info", `Extension đẩy ${created} lead mới (${input.source || "extension"})`);
  return { ok: true, scanId, received: incoming.length, created, enriched, skipped, scan };
}

/** Xuất CSV để mở thẳng trong Excel (có BOM UTF-8). */
export function leadsCsv() {
  const rows = [["Ngày", "Nhóm", "Tác giả", "SĐT", "Trong bình luận", "Trạng thái", "Nội dung", "Link"]];
  for (const l of listLeads({})) {
    rows.push([
      l.at, l.groupId, l.author, (l.phones||[]).join("; "),
      l.inComments ? "có" : "", l.status, (l.text || "").replace(/\s+/g, " ").slice(0, 200), l.postUrl,
    ]);
  }
  const esc = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  return "\uFEFF" + rows.map((r) => r.map(esc).join(",")).join("\r\n");
}
