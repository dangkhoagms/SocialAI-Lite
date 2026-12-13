/** Thẻ (tag) màu gắn lên cuộc trò chuyện + nhập thẻ "Phân loại" từ Zalo. */
import { saveDb } from "../store.js";
import { id, nowIso } from "../util.js";
import { z, clean, needKey, api, TAG_COLORS } from "./core.js";

/* ===================================== Thẻ ===================================== */

export function listTags() {
  const c = z();
  const n = {};
  for (const ids of Object.values(c.threadTags)) for (const t of ids || []) n[t] = (n[t] || 0) + 1;
  return [...c.tags].sort((a, b) => (a.order ?? 0) - (b.order ?? 0)).map((t) => ({ ...t, count: n[t.id] || 0 }));
}
function tagInput(b, old = {}) {
  const name = clean(b.name ?? old.name, 60);
  if (!name) throw new Error("tên thẻ đang trống");
  const kind = (b.kind ?? old.kind) === "chi-dinh" ? "chi-dinh" : "thuong";
  const color = /^#[0-9a-f]{6}$/i.test(b.color || "") ? b.color : old.color || TAG_COLORS[z().tags.length % TAG_COLORS.length];
  const staffIds = Array.isArray(b.staffIds) ? b.staffIds.map(String).filter((s) => z().staff.some((x) => x.id === s)) : old.staffIds || [];
  return { name, kind, color, staffIds: kind === "chi-dinh" ? staffIds : [] };
}
/** Tạo một hoặc nhiều thẻ: { name } hoặc { names: [...] } (cùng màu / loại). */
export function createTags(b = {}) {
  const c = z();
  const names = (Array.isArray(b.names) ? b.names : [b.name]).map((x) => clean(x, 60)).filter(Boolean);
  if (!names.length) throw new Error("tên thẻ đang trống");
  const out = [];
  for (const name of names) {
    if (c.tags.some((t) => t.name.toLowerCase() === name.toLowerCase())) throw new Error(`thẻ "${name}" đã có`);
    const t = { id: id("tag"), ...tagInput({ ...b, name }), order: c.tags.length, createdAt: nowIso() };
    c.tags.push(t); out.push(t);
  }
  saveDb();
  return out;
}
export function updateTag(tagId, b = {}) {
  const c = z();
  const t = c.tags.find((x) => x.id === tagId);
  if (!t) throw new Error("không tìm thấy thẻ");
  const v = tagInput(b, t);
  if (c.tags.some((x) => x.id !== tagId && x.name.toLowerCase() === v.name.toLowerCase())) throw new Error(`thẻ "${v.name}" đã có`);
  Object.assign(t, v);
  saveDb();
  return t;
}
export function deleteTag(tagId) {
  const c = z();
  const before = c.tags.length;
  c.tags = c.tags.filter((x) => x.id !== tagId);
  if (c.tags.length === before) throw new Error("không tìm thấy thẻ");
  for (const k of Object.keys(c.threadTags)) { c.threadTags[k] = c.threadTags[k].filter((x) => x !== tagId); if (!c.threadTags[k].length) delete c.threadTags[k]; }
  saveDb();
  return { ok: true };
}
/** Sắp xếp: ids theo thứ tự mới. */
export function reorderTags(ids = []) {
  const c = z();
  ids.forEach((tid, i) => { const t = c.tags.find((x) => x.id === tid); if (t) t.order = i; });
  saveDb();
  return listTags();
}
/** Chuyển thẻ: mọi cuộc trò chuyện đang gắn thẻ `from` chuyển sang thẻ `to` (gỡ `from`). */
export function moveTag(from, to) {
  const c = z();
  if (from === to || !c.tags.some((t) => t.id === from) || !c.tags.some((t) => t.id === to)) throw new Error("chọn hai thẻ khác nhau");
  let n = 0;
  for (const k of Object.keys(c.threadTags)) {
    const a = c.threadTags[k];
    if (!a.includes(from)) continue;
    c.threadTags[k] = [...new Set(a.map((x) => (x === from ? to : x)))];
    n++;
  }
  saveDb();
  return { moved: n };
}
/** Gắn / gỡ một thẻ trên một cuộc trò chuyện (on = true/false; bỏ trống = đảo). */
export function toggleThreadTag(key, tagId, on) {
  const c = z();
  needKey(key);
  if (!c.tags.some((t) => t.id === tagId)) throw new Error("không tìm thấy thẻ");
  const cur = new Set(c.threadTags[key] || []);
  const want = on === undefined ? !cur.has(tagId) : !!on;
  want ? cur.add(tagId) : cur.delete(tagId);
  if (cur.size) c.threadTags[key] = [...cur]; else delete c.threadTags[key];
  saveDb();
  return { key, tags: c.threadTags[key] || [] };
}

/** Nhập thẻ "Phân loại" của Zalo (đặt trên điện thoại / Zalo PC) thành thẻ trong app. */
export async function importZaloLabels(accId) {
  const r = await api(accId).getLabels();
  const c = z();
  let made = 0, linked = 0;
  for (const l of r?.labelData || []) {
    const name = clean(l.text, 60);
    if (!name) continue;
    let t = c.tags.find((x) => x.name.toLowerCase() === name.toLowerCase());
    if (!t) {
      const color = /^#[0-9a-f]{6}$/i.test(l.color || "") ? l.color : TAG_COLORS[c.tags.length % TAG_COLORS.length];
      t = { id: id("tag"), name, kind: "thuong", color, staffIds: [], order: c.tags.length, createdAt: nowIso(), zalo: true };
      c.tags.push(t); made++;
    }
    for (const conv of l.conversations || []) {
      const tid = String(conv).replace(/^[gu]/, "");
      if (!/^\d+$/.test(tid)) continue;
      const key = `${accId}|${tid}`;
      const set = new Set(c.threadTags[key] || []);
      if (!set.has(t.id)) { set.add(t.id); c.threadTags[key] = [...set]; linked++; }
    }
  }
  saveDb();
  return { labels: (r?.labelData || []).length, made, linked };
}
