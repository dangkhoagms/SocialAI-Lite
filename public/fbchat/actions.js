/* Messenger — nút bấm và sự kiện của phần quản lý chat. Mẫu Command: data-fbx="<lệnh>" → một hàm.
   Hộp thoại (tạo thẻ, thư viện, hẹn giờ, xem ảnh) dùng chung với Zalo qua window.__zcrm. */
const { $, api, toast } = window.__app;
import { readB64 } from "../zcrm/common.js";
import { C, ctx, current, canImage, loadCrm, loadExtra, bannedHit } from "./crm.js";
import { photosOf } from "./views.js";

const Z = () => window.__zcrm;
const by = () => (C.crm?.staff || []).find((s) => s.id === C.staff)?.name || "";
const draft = () => $("#fbc-input");
function setDraft(text) {
  const ta = draft();
  if (!ta) return;
  ta.value = text;
  ctx.S.drafts[ctx.S.sel] = text;
  ta.dispatchEvent(new Event("input", { bubbles: true }));
}

function applyTemplate(id) {
  const t = current(), tp = (C.crm?.templates || []).find((x) => x.id === id);
  if (!t || !tp) return;
  const text = tp.text.replace(/\{\{\s*(ten|name)\s*\}\}/gi, t.name || "");
  const cur = draft()?.value || "";
  C.pop = null;
  setDraft(/^\/\S*$/.test(cur.trim()) ? text : cur ? `${cur.replace(/\/\S*$/, "")}${text}` : text);
  api("POST", `/api/zcrm/templates/${id}/used`).catch(() => {});
  if (tp.imageIds?.length) {
    if (canImage(t)) for (const lib of tp.imageIds) C.files.push({ lib, name: (Z()?.libCache || []).find((l) => l.id === lib)?.name || "Ảnh mẫu" });
    else toast("Mẫu có ảnh nhưng nick Facebook cá nhân chưa gửi được ảnh — chỉ chèn chữ", "info");
  }
  ctx.repaint();
  draft()?.focus();
}

function pickFiles() {
  const inp = Object.assign(document.createElement("input"), { type: "file", multiple: true, accept: "image/jpeg,image/png,image/webp,image/gif" });
  inp.onchange = () => {
    for (const file of [...inp.files].slice(0, 10 - C.files.length)) {
      if (file.size > 20 * 1024 * 1024) { toast(`Ảnh quá 20MB: ${file.name}`, "bad"); continue; }
      C.files.push({ file, name: file.name, url: URL.createObjectURL(file) });
    }
    ctx.repaint();
  };
  inp.click();
}
export function clearFiles() { for (const f of C.files) if (f.url) URL.revokeObjectURL(f.url); C.files = []; }

async function removeExtra(key, kind, id) {
  C.extra[key] = { ...(C.extra[key] || {}), [kind]: await api("POST", `/api/zcrm/${kind}/delete`, { key, id }) };
  await loadCrm();
  ctx.repaint();
}

const COMMANDS = {
  tag: async (t, el) => {
    const r = await api("POST", "/api/zcrm/thread-tag", { key: t.key, tagId: el.dataset.id });
    C.crm.threadTags[t.key] = r.tags;
    ctx.repaint();
  },
  newtag: () => Z().tagForm({ onSaved: async () => { await loadCrm(); ctx.repaint(); } }),
  tagbar: () => { C.tagBarHidden = !C.tagBarHidden; localStorage.setItem("zc.tagbar", C.tagBarHidden ? "1" : "0"); ctx.repaint(); },
  find: () => { C.findOn = !C.findOn; C.find = ""; ctx.repaint(); $("#fbx-find")?.focus(); },
  panel: (t) => { C.panel = !C.panel; localStorage.setItem("fbc.panel", C.panel ? "1" : "0"); ctx.repaint(); if (C.panel) loadExtra(t.key); },
  "panel-info": (t) => { C.panel = true; C.panelTab = "info"; localStorage.setItem("fbc.panel", "1"); ctx.repaint(); loadExtra(t.key); },
  ptab: (_t, el) => { C.panelTab = el.dataset.id; ctx.repaint(); },
  tpl: () => { C.pop = C.pop ? null : { type: "tpl", q: "" }; ctx.repaint(); },
  "tpl-use": (_t, el) => applyTemplate(el.dataset.id),
  lib: () => Z().pickLibrary({ onPick: (items) => { for (const it of items.slice(0, 10 - C.files.length)) C.files.push({ lib: it.id, name: it.name }); ctx.repaint(); } }),
  file: () => pickFiles(),
  rmfile: (_t, el) => { const [f] = C.files.splice(Number(el.dataset.i), 1); if (f?.url) URL.revokeObjectURL(f.url); ctx.repaint(); },
  sched: (t) => Z().schedule({ key: t.key, platform: "facebook", name: t.name, text: draft()?.value || "", onDone: () => { setDraft(""); loadExtra(t.key); } }),
  unsched: async (t, el) => { await api("DELETE", `/api/zcrm/scheduled/${el.dataset.id}`); toast("Đã huỷ tin hẹn giờ", "ok"); await loadExtra(t.key); },
  "note-x": (t, el) => removeExtra(t.key, "notes", el.dataset.id),
  "order-x": (t, el) => removeExtra(t.key, "orders", el.dataset.id),
  "media-all": (t) => Z().mediaAll(photosOf(t), t.name),
};

/** Bấm nút có data-fbx. Trả true nếu đã xử lý. */
export async function onCrmClick(e) {
  const el = e.target.closest("[data-fbx]");
  if (!el) return false;
  const t = current(), cmd = COMMANDS[el.dataset.fbx];
  if (!t || !cmd) return true;
  try { await cmd(t, el); } catch (err) { toast(err.message, "bad"); }
  return true;
}

export async function onCrmChange(e) {
  const k = e.target.dataset.fbxChange;
  if (!k) return;
  if (k === "tag-filter") { C.tagFilter = e.target.value; return ctx.repaint(); }
  if (k === "staff") { C.staff = e.target.value; localStorage.setItem("zc.staff", C.staff); return ctx.repaint(); }
  const t = current();
  if (k === "order-st" && t) {
    const o = (C.extra[t.key]?.orders || []).find((x) => x.id === e.target.dataset.id);
    if (!o) return;
    try { C.extra[t.key].orders = await api("POST", "/api/zcrm/orders", { key: t.key, ...o, status: e.target.value }); toast("Đã cập nhật trạng thái đơn", "ok"); }
    catch (err) { toast(err.message, "bad"); }
  }
}

export async function onCrmSubmit(e) {
  const f = e.target.closest("form[data-fbx-form]");
  if (!f) return;
  e.preventDefault();
  const t = current();
  if (!t) return;
  const fd = Object.fromEntries(new FormData(f));
  try {
    const kind = f.dataset.fbxForm === "note" ? "notes" : "orders";
    const body = kind === "notes" ? { key: t.key, text: fd.text, by: by() } : { key: t.key, ...fd, by: by() };
    C.extra[t.key] = { ...(C.extra[t.key] || {}), [kind]: await api("POST", `/api/zcrm/${kind}`, body) };
    await loadCrm();
    toast("Đã lưu", "ok");
    ctx.repaint();
  } catch (err) { toast(err.message, "bad"); }
}

/** Gõ chữ: ô tìm trong cuộc trò chuyện, và "/" ở ô soạn để gọi tin mẫu. */
export function onCrmInput(e) {
  if (e.target.id === "fbx-find") { C.find = e.target.value; ctx.repaint(); return; }
  if (e.target.id === "fbc-input") {
    const m = e.target.value.match(/(?:^|\s)\/(\S*)$/);
    const next = m ? { type: "tpl", q: m[1] } : null;
    if (JSON.stringify(next) !== JSON.stringify(C.pop)) { C.pop = next; ctx.repaint(); }
  }
}
/** Phím trong ô soạn khi đang mở danh sách mẫu. Trả true nếu đã dùng phím (khung chat gốc bỏ qua). */
export function onCrmKey(e) {
  if (!C.pop || e.target.id !== "fbc-input") return false;
  if (e.key === "Escape") { e.stopPropagation(); C.pop = null; ctx.repaint(); return true; }
  if (e.key === "Enter" && !e.shiftKey) {
    const first = document.querySelector('.zc-pop [data-fbx="tpl-use"]');
    if (first) { e.preventDefault(); applyTemplate(first.dataset.id); return true; }
  }
  return false;
}

/** Gửi: có ảnh chờ thì gửi ảnh (kèm chữ) qua Page; không thì để khung chat gốc gửi chữ. Trả true nếu đã gửi. */
export async function sendWithCrm(text) {
  const hit = bannedHit(text);
  if (hit) { toast(`Tin có từ khoá cấm "${hit}" — sửa lại rồi gửi`, "bad"); throw new Error("banned"); }
  if (!C.files.length) return false;
  const t = current();
  const files = [];
  for (const f of C.files) if (f.file) files.push({ name: f.name, data: await readB64(f.file) });
  toast(`Đang gửi ${C.files.length} ảnh…`, "info");
  await api("POST", "/api/zcrm/messenger/images", { key: t.key, imageIds: C.files.filter((f) => f.lib).map((f) => f.lib), files, text });
  clearFiles();
  return true;
}
