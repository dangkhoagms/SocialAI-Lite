/** Con người: nhân viên (thẻ chỉ định), ghi chú + đơn hàng theo khách, danh bạ app, nhật ký liên hệ. */
import { saveDb } from "../store.js";
import { id, nowIso } from "../util.js";
import { z, clean, needKey, ORDER_STATUS } from "./core.js";

/* ================================ Nhân viên ================================ */

export function listStaff() {
  const c = z();
  return c.staff.map((s) => ({ ...s, tags: c.tags.filter((t) => t.kind === "chi-dinh" && t.staffIds.includes(s.id)).map((t) => t.id) }));
}
export function saveStaff(b = {}) {
  const c = z();
  const name = clean(b.name, 60);
  if (!name) throw new Error("tên nhân viên đang trống");
  const v = { name, phone: clean(b.phone, 20), role: b.role === "quan-ly" ? "quan-ly" : "sale", note: clean(b.note, 200) };
  let s = b.id && c.staff.find((x) => x.id === b.id);
  if (s) Object.assign(s, v); else c.staff.push((s = { id: id("nv"), ...v, createdAt: nowIso() }));
  // Thẻ chỉ định giao cho nhân viên này.
  if (Array.isArray(b.tags)) for (const t of c.tags) {
    if (t.kind !== "chi-dinh") continue;
    const has = t.staffIds.includes(s.id), want = b.tags.includes(t.id);
    if (want && !has) t.staffIds.push(s.id);
    if (!want && has) t.staffIds = t.staffIds.filter((x) => x !== s.id);
  }
  saveDb();
  return s;
}
export function deleteStaff(sid) {
  const c = z();
  c.staff = c.staff.filter((x) => x.id !== sid);
  for (const t of c.tags) t.staffIds = (t.staffIds || []).filter((x) => x !== sid);
  saveDb();
  return { ok: true };
}
/* ============================ Ghi chú + đơn hàng theo khách ============================ */

export function threadExtra(key) { needKey(key); const c = z(); return { notes: c.notes[key] || [], orders: c.orders[key] || [], tags: c.threadTags[key] || [] }; }
export function addNote(key, text, by = "") {
  needKey(key);
  text = String(text || "").trim().slice(0, 2000);
  if (!text) throw new Error("ghi chú đang trống");
  const c = z();
  (c.notes[key] ||= []).unshift({ id: id("nt"), text, by: clean(by, 60), at: nowIso() });
  saveDb();
  return c.notes[key];
}
export function deleteNote(key, nid) { needKey(key); const c = z(); c.notes[key] = (c.notes[key] || []).filter((x) => x.id !== nid); if (!c.notes[key].length) delete c.notes[key]; saveDb(); return c.notes[key] || []; }
export function saveOrder(key, b = {}) {
  needKey(key);
  const c = z();
  const title = clean(b.title, 120);
  if (!title) throw new Error("tên đơn đang trống");
  const v = {
    title, items: String(b.items || "").trim().slice(0, 2000), qty: Math.max(0, Math.round(Number(b.qty) || 0)),
    amount: Math.max(0, Math.round(Number(String(b.amount ?? "").replace(/[^\d]/g, "")) || 0)),
    status: ORDER_STATUS[b.status] ? b.status : "moi", note: clean(b.note, 300), by: clean(b.by, 60),
  };
  const list = (c.orders[key] ||= []);
  let o = b.id && list.find((x) => x.id === b.id);
  if (o) Object.assign(o, v, { updatedAt: nowIso() }); else list.unshift((o = { id: id("od"), ...v, at: nowIso() }));
  saveDb();
  return list;
}
export function deleteOrder(key, oid) { needKey(key); const c = z(); c.orders[key] = (c.orders[key] || []).filter((x) => x.id !== oid); if (!c.orders[key].length) delete c.orders[key]; saveDb(); return c.orders[key] || []; }
/* ================================ Danh bạ app ================================ */

export function listAppContacts() { return z().contacts; }
export function saveAppContact(b = {}) {
  const c = z();
  const name = clean(b.name, 80);
  if (!name) throw new Error("tên liên hệ đang trống");
  const v = { name, phone: clean(b.phone, 20).replace(/[^\d+]/g, ""), note: clean(b.note, 300), accountId: clean(b.accountId, 60), zaloId: /^\d{1,30}$/.test(b.zaloId || "") ? b.zaloId : "" };
  let x = b.id && c.contacts.find((y) => y.id === b.id);
  if (x) Object.assign(x, v); else c.contacts.unshift((x = { id: id("ct"), ...v, at: nowIso() }));
  saveDb();
  return x;
}
export function deleteAppContact(cid) { const c = z(); c.contacts = c.contacts.filter((x) => x.id !== cid); saveDb(); return { ok: true }; }
export function contactLog({ accountId = "", limit = 300 } = {}) { return z().contactLog.filter((x) => !accountId || x.accountId === accountId).slice(0, Math.min(1000, Number(limit) || 300)); }
