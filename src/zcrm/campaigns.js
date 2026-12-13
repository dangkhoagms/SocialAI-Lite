/** Chiến dịch Remarketing có giới hạn an toàn (gửi theo nhịp, hạn mức giờ/ngày, tự dừng khi lỗi). */
import { getDb, saveDb, log } from "../store.js";
import { id, nowIso } from "../util.js";
import * as inbox from "../inbox.js";
import { render as spinRender } from "../spin.js";
import { z, clean, splitKey, tType, addLog } from "./core.js";
import { libraryPath } from "./content.js";

/* ============================== Chiến dịch Remarketing ============================== */
// An toàn: chỉ gửi cho người/nhóm đã có trong danh bạ hoặc đã từng nhắn; tối đa 30 tin/giờ,
// 150 tin/ngày mỗi tài khoản; mỗi tin cách nhau ngẫu nhiên; lỗi 3 lần liên tiếp thì tự dừng.
export const CAMPAIGN_LIMITS = { perHourMax: 30, perDayMax: 150, gapMinSec: 40 };

function threadType(accId, tid) {
  const d = getDb();
  if (d.zaloContacts?.[accId]?.groups?.some((g) => g.id === tid)) return true;
  const it = d.inbox?.find((x) => x.accountId === accId && String(x.threadId) === tid);
  return it ? Number(it.threadType) === 1 : false;
}
function nameOf(accId, tid, group) { return getDb().zaloNames?.[`${group ? "g" : "u"}:${tid}`]?.name || ""; }
/** Danh sách người nhận theo bộ lọc: thẻ (bất kỳ / tất cả), loại (cá nhân / nhóm), từ khoá tên. */
export function campaignAudience(b = {}) {
  const c = z(), d = getDb();
  const accId = String(b.accountId || "");
  if (!d.accounts.some((a) => a.id === accId && a.platform === "zalo")) throw new Error("chọn tài khoản Zalo gửi");
  const tagIds = (b.tagIds || []).map(String);
  const kind = ["personal", "group", "all"].includes(b.kind) ? b.kind : "personal";
  const q = clean(b.q, 60).toLowerCase();
  const seen = new Map();
  const add = (tid, group, name) => { if (!seen.has(tid)) seen.set(tid, { tid, group, name }); };
  if (tagIds.length) {
    for (const [key, ids] of Object.entries(c.threadTags)) {
      const [a, tid] = key.split("|");
      if (a !== accId) continue;
      const ok = b.match === "all" ? tagIds.every((t) => ids.includes(t)) : tagIds.some((t) => ids.includes(t));
      if (ok) { const g = threadType(a, tid); add(tid, g, nameOf(a, tid, g)); }
    }
  } else {
    const ct = d.zaloContacts?.[accId] || {};
    for (const f of ct.friends || []) add(f.id, false, f.name);
    for (const g of ct.groups || []) add(g.id, true, g.name);
  }
  return [...seen.values()]
    .filter((x) => kind === "all" || (kind === "group" ? x.group : !x.group))
    .filter((x) => !q || (x.name || "").toLowerCase().includes(q))
    .map((x) => ({ key: `${accId}|${x.tid}`, group: x.group, name: x.name || x.tid }));
}
function campaignView(cp) {
  const n = (s) => cp.targets.filter((t) => t.status === s).length;
  const { targets, ...rest } = cp;
  return { ...rest, total: targets.length, sent: n("da-gui"), failed: n("loi"), pending: n("cho"), skipped: n("bo-qua"), targets: targets.slice(0, 2000), replied: targets.filter((t) => t.replied).length };
}
export function listCampaigns() { return z().campaigns.map(campaignView); }
export function getCampaign(cid) { const cp = z().campaigns.find((x) => x.id === cid); if (!cp) throw new Error("không tìm thấy chiến dịch"); return campaignView(cp); }
export function saveCampaign(b = {}) {
  const c = z();
  const name = clean(b.name, 100);
  if (!name) throw new Error("đặt tên chiến dịch");
  const text = String(b.text || "").trim().slice(0, 3000);
  const imageIds = (b.imageIds || []).map(String).filter((x) => c.library.some((l) => l.id === x)).slice(0, 5);
  if (!text && !imageIds.length) throw new Error("soạn nội dung tin hoặc chọn ảnh");
  if (text) inbox.checkBanned(text);
  const perHour = Math.min(CAMPAIGN_LIMITS.perHourMax, Math.max(1, Math.round(Number(b.perHour) || 15)));
  const filter = { accountId: String(b.accountId || ""), tagIds: (b.tagIds || []).map(String), kind: b.kind || "personal", match: b.match === "all" ? "all" : "any", q: clean(b.q, 60) };
  let cp = b.id && c.campaigns.find((x) => x.id === b.id);
  if (cp && cp.status === "running") throw new Error("dừng chiến dịch trước khi sửa");
  const targets = campaignAudience(filter).map((t) => ({ ...t, status: "cho" }));
  if (!targets.length) throw new Error("bộ lọc không ra người nhận nào");
  if (targets.length > 2000) throw new Error(`quá nhiều người nhận (${targets.length}) — lọc lại, tối đa 2000`);
  const v = { name, text, imageIds, perHour, filter, accountId: filter.accountId, targets, updatedAt: nowIso() };
  if (cp) Object.assign(cp, v, { status: "nhap" });
  else c.campaigns.unshift((cp = { id: id("cp"), ...v, status: "nhap", createdAt: nowIso(), log: [] }));
  saveDb();
  return campaignView(cp);
}
export function deleteCampaign(cid) { const c = z(); const cp = c.campaigns.find((x) => x.id === cid); if (cp?.status === "running") throw new Error("dừng chiến dịch trước khi xoá"); c.campaigns = c.campaigns.filter((x) => x.id !== cid); saveDb(); return { ok: true }; }
export function setCampaignStatus(cid, action) {
  const cp = z().campaigns.find((x) => x.id === cid);
  if (!cp) throw new Error("không tìm thấy chiến dịch");
  if (action === "start") {
    if (!cp.targets.some((t) => t.status === "cho")) throw new Error("đã gửi hết người nhận");
    if (!inbox.zaloApi(cp.accountId)) throw new Error("tài khoản Zalo gửi chưa kết nối");
    cp.status = "running"; cp.startedAt ||= nowIso(); cp.nextAt = nowIso(); cp.fails = 0; cp.error = "";
  } else if (action === "pause") { cp.status = "tam-dung"; }
  else if (action === "retry") { for (const t of cp.targets) if (t.status === "loi") { t.status = "cho"; delete t.error; } if (cp.status === "xong") cp.status = "tam-dung"; }
  else throw new Error("thao tác không hợp lệ");
  saveDb();
  return campaignView(cp);
}
function sentInWindow(accId, ms) {
  let n = 0;
  for (const cp of z().campaigns) if (cp.accountId === accId) for (const t of cp.targets) if (t.status === "da-gui" && Date.now() - Date.parse(t.at) < ms) n++;
  return n;
}
let cpBusy = false;
export async function runCampaigns() {
  if (cpBusy) return;
  cpBusy = true;
  try {
    for (const cp of z().campaigns.filter((x) => x.status === "running")) {
      if (Date.parse(cp.nextAt || 0) > Date.now()) continue;
      const t = cp.targets.find((x) => x.status === "cho");
      if (!t) { cp.status = "xong"; cp.doneAt = nowIso(); log("info", `Zalo: chiến dịch "${cp.name}" đã gửi xong`); saveDb(); continue; }
      if (!inbox.zaloApi(cp.accountId)) { cp.nextAt = new Date(Date.now() + 5 * 60_000).toISOString(); cp.error = "Zalo chưa kết nối — chờ kết nối lại"; continue; }
      // Hạn mức an toàn theo tài khoản (gộp mọi chiến dịch).
      if (sentInWindow(cp.accountId, 3600_000) >= cp.perHour) { cp.nextAt = new Date(Date.now() + 10 * 60_000).toISOString(); cp.error = `Đủ ${cp.perHour} tin/giờ — tự gửi tiếp sau`; continue; }
      if (sentInWindow(cp.accountId, 864e5) >= CAMPAIGN_LIMITS.perDayMax) { cp.nextAt = new Date(Date.now() + 3600_000).toISOString(); cp.error = `Đủ ${CAMPAIGN_LIMITS.perDayMax} tin/ngày — tự gửi tiếp ngày mai`; continue; }
      const { threadId } = splitKey(t.key);
      const text = cp.text ? spinRender(cp.text, { ten: t.name, name: t.name }) : "";
      try {
        if (cp.imageIds.length) {
          const files = cp.imageIds.map((i) => { try { return { path: libraryPath(i).file }; } catch { return null; } }).filter(Boolean);
          await inbox.sendZaloMedia(cp.accountId, threadId, tType(t.group), files, text, { target: t.name, note: `Chiến dịch: ${cp.name}` });
        } else await inbox.sendZaloTo(cp.accountId, threadId, t.group, text);
        t.status = "da-gui"; t.at = nowIso(); cp.fails = 0; cp.error = "";
        addLog(cp.accountId, "chien-dich", t.name, `${cp.name}: ${text.slice(0, 120)}`);
      } catch (e) {
        t.status = /từ khoá cấm/.test(e.message) ? "bo-qua" : "loi"; t.error = e.message; t.at = nowIso();
        cp.fails = (cp.fails || 0) + 1;
        if (cp.fails >= 3) { cp.status = "tam-dung"; cp.error = `Lỗi 3 lần liên tiếp nên tự dừng: ${e.message}`; log("warn", `Zalo: chiến dịch "${cp.name}" tự dừng: ${e.message}`); }
      }
      // Giãn cách ngẫu nhiên: trung bình đúng nhịp/giờ đã chọn, không dưới 40 giây.
      const base = Math.max(CAMPAIGN_LIMITS.gapMinSec, 3600 / cp.perHour);
      cp.nextAt = new Date(Date.now() + (base * (0.7 + Math.random() * 0.6)) * 1000).toISOString();
      saveDb();
    }
    // Đánh dấu người nhận đã trả lời (khách nhắn lại sau khi nhận tin chiến dịch).
    const inboxItems = getDb().inbox || [];
    for (const cp of z().campaigns) for (const t of cp.targets) {
      if (t.status !== "da-gui" || t.replied) continue;
      const { accountId, threadId } = splitKey(t.key);
      if (inboxItems.some((x) => x.accountId === accountId && String(x.threadId) === threadId && !x.fromMe && x.at > t.at)) t.replied = true;
    }
  } finally { cpBusy = false; }
}
