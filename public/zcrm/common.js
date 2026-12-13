/* Phần dùng chung cho các màn Quản lý Zalo (hộp thoại, danh bạ, cài đặt, chiến dịch):
   bộ nhớ đệm dữ liệu (Repository nhỏ), khung hộp thoại, chọn tài khoản. */
const { api, esc, modal, closeModal } = window.__app;
export { ico, avatar, shortTime } from "../zchat/util.js";
import { ico } from "../zchat/util.js";

/** Tài khoản Zalo đã thêm vào app. */
export const zaloAccounts = () => (window.__app.state.accounts || []).filter((a) => a.platform === "zalo");
export const accLabel = (id) => zaloAccounts().find((a) => a.id === id)?.label || id || "";

export function accSelect(id, selected = "", { all = false } = {}) {
  const accs = zaloAccounts();
  return `<select id="${id}" aria-label="Tài khoản Zalo">${all ? `<option value="">Tất cả tài khoản</option>` : ""}${accs.map((a) => `<option value="${esc(a.id)}" ${a.id === selected ? "selected" : ""}>${esc(a.label || a.id)}</option>`).join("")}</select>`;
}

/* --------------------- Bộ nhớ đệm: mỗi loại dữ liệu nạp một lần, làm mới khi cần --------------------- */
const cache = new Map();
async function cached(key, url, { fresh = false } = {}) {
  if (!fresh && cache.has(key)) return cache.get(key);
  const v = await api("GET", url);
  cache.set(key, v);
  return v;
}
export const store = {
  tags: (o) => cached("tags", "/api/zcrm/tags", o),
  staff: (o) => cached("staff", "/api/zcrm/staff", o),
  templates: (o) => cached("templates", "/api/zcrm/templates", o),
  library: async (o) => { const v = await cached("library", "/api/zcrm/library", o); window.__zcrm && (window.__zcrm.libCache = v); return v; },
  contacts: (accId, o) => cached(`ct:${accId}`, `/api/inbox/zalo-contacts/${encodeURIComponent(accId)}`, o),
  forget(...keys) { for (const k of keys) cache.delete(k); },
};

/** Khung hộp thoại thống nhất: tiêu đề + nút đóng + thân. Trả phần tử #modal. */
export function dialog(title, body, { cls = "", foot = "" } = {}) {
  const m = modal(`<div class="zd ${cls}"><div class="zd-head"><h3>${title}</h3><button type="button" class="ghost sm" data-close aria-label="Đóng">${ico("x")}</button></div><div class="zd-body">${body}</div>${foot ? `<div class="modal-actions">${foot}</div>` : ""}</div>`);
  // #modal được dùng lại cho mọi hộp thoại: xoá trình xử lý của hộp thoại trước, gắn nút đóng một lần.
  m.onclick = m.onchange = m.oninput = m.onsubmit = m.onkeydown = null;
  if (!m.dataset.zdBound) {
    m.dataset.zdBound = "1";
    m.addEventListener("click", (e) => { if (e.target.closest(".zd [data-close]")) closeModal(); });
    document.addEventListener("keydown", (e) => { if (e.key === "Escape" && m.querySelector(".zd") && document.querySelector("#modal-host.open")) closeModal(); });
  }
  return m;
}
export { closeModal };

/** Đọc tệp thành base64 (dataURL) để gửi lên máy chủ. */
export const readB64 = (f) => new Promise((ok, bad) => { const r = new FileReader(); r.onload = () => ok(String(r.result)); r.onerror = () => bad(new Error(`không đọc được ${f.name}`)); r.readAsDataURL(f); });

export const fmtDate = (iso) => (iso ? new Date(iso).toLocaleString("vi-VN", { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }) : "--");
export const tagChip = (t) => `<span data-no-i18n class="zc-tag" style="--tg:${esc(t.color)}">${t.kind === "chi-dinh" ? "* " : ""}${esc(t.name)}</span>`;
