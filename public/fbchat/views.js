/* Messenger — các mảnh HTML cho phần quản lý chat: thẻ, thanh công cụ, tin mẫu, ảnh chờ gửi,
   tin hẹn giờ, khung "Thông tin hội thoại". Chỉ dựng HTML từ trạng thái C, không gọi API. */
const { esc } = window.__app;
import { ico } from "../zchat/util.js";
import { C, canCrm, canImage, visibleTags, tagsOf, chip, counts } from "./crm.js";

const URL_RE = /https?:\/\/[^\s<>"]+/g;
const when = (iso) => new Date(iso).toLocaleString("vi-VN", { hour: "2-digit", minute: "2-digit", day: "2-digit", month: "2-digit" });

/* ------------------------------ Danh sách ------------------------------ */
export const listTags = (key) => {
  const tags = tagsOf(key);
  return tags.length ? `<span class="zc-tags">${tags.slice(0, 3).map(chip).join("")}${tags.length > 3 ? `<span class="muted">+${tags.length - 3}</span>` : ""}</span>` : "";
};
/** Lọc theo thẻ + chọn "Bạn là" (thẻ chỉ định), đặt dưới ô tìm kiếm. */
export function listFilters() {
  const tags = visibleTags(), staff = C.crm?.staff || [];
  if (!tags.length && !staff.length) return "";
  return `<div class="fbx-filters">
    ${tags.length ? `<select data-fbx-change="tag-filter" aria-label="Lọc theo thẻ"><option value="">Tất cả thẻ</option><option value="__none" ${C.tagFilter === "__none" ? "selected" : ""}>Chưa gắn thẻ</option>${tags.map((t) => `<option value="${esc(t.id)}" ${t.id === C.tagFilter ? "selected" : ""}>${esc(t.name)}</option>`).join("")}</select>` : ""}
    ${staff.length ? `<select data-fbx-change="staff" title="Thẻ chỉ định chỉ hiện với nhân viên được giao" aria-label="Bạn là"><option value="">Quản lý (thấy mọi thẻ)</option>${staff.map((s) => `<option value="${esc(s.id)}" ${s.id === C.staff ? "selected" : ""}>${esc(s.name)}</option>`).join("")}</select>` : ""}
  </div>`;
}
/** Cuộc trò chuyện có khớp bộ lọc thẻ không. */
export function tagMatch(key) {
  if (!C.tagFilter) return true;
  const ids = C.crm?.threadTags?.[key] || [];
  return C.tagFilter === "__none" ? !ids.length : ids.includes(C.tagFilter);
}

/* ------------------------------ Đầu khung chat ------------------------------ */
export function headButtons(t) {
  if (!canCrm(t.key)) return "";
  const n = counts(t.key);
  return `<button type="button" class="fbc-ib ${C.findOn ? "on" : ""}" data-fbx="find" title="Tìm tin nhắn trong cuộc trò chuyện" aria-label="Tìm tin nhắn">${ico("search")}</button>
    <button type="button" class="fbc-ib ${C.panel ? "on" : ""}" data-fbx="panel" title="Thông tin hội thoại${n.notes || n.orders ? ` · ${n.notes || 0} ghi chú, ${n.orders || 0} đơn` : ""}" aria-label="Thông tin hội thoại">${ico("panel")}</button>`;
}
export const findBar = (total, shown) => (C.findOn ? `<div class="zc-find fbx-find"><input id="fbx-find" type="search" placeholder="Tìm trong ${total} tin…" value="${esc(C.find)}"><span class="muted">${C.find ? `${shown} kết quả` : ""}</span><button type="button" class="sm ghost" data-fbx="find">Đóng</button></div>` : "");
/** Tô vàng chữ đang tìm trong một đoạn HTML đã escape. */
export function highlight(html) {
  if (!C.find) return html;
  const q = esc(C.find).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return html.replace(new RegExp(`(${q})(?![^<]*>)`, "gi"), "<mark>$1</mark>");
}

/* ------------------------------ Ô soạn tin ------------------------------ */
export function schedBar(key) {
  const s = C.sched[key] || [];
  return s.length ? `<div class="zc-schedbar">${ico("clock")}<span>${s.length} tin hẹn giờ: ${s.map((x) => when(x.at)).join(", ")}</span><button type="button" class="sm ghost" data-fbx="panel-info">Xem</button></div>` : "";
}
export function tagBar(key) {
  if (!canCrm(key)) return "";
  const on = new Set(C.crm?.threadTags?.[key] || []);
  const tags = visibleTags();
  return `<div class="zc-tagbar ${C.tagBarHidden ? "min" : ""}">
    <button type="button" class="zc-tb-btn" data-fbx="tagbar" title="${C.tagBarHidden ? "Hiện thanh thẻ" : "Thu gọn thanh thẻ"}" aria-label="Thu gọn / hiện thanh thẻ">${ico("chevron")}</button>
    <button type="button" class="zc-tb-btn" data-fbx="newtag" title="Tạo thẻ mới" aria-label="Tạo thẻ mới">${ico("plus")}</button>
    <div class="zc-tb-list">${tags.length ? tags.map((t) => `<button type="button" data-no-i18n class="zc-tbt ${on.has(t.id) ? "on" : ""}" style="--tg:${esc(t.color)}" data-fbx="tag" data-id="${esc(t.id)}" title="${on.has(t.id) ? "Bấm để gỡ thẻ" : "Bấm để gắn thẻ"}">${t.kind === "chi-dinh" ? "* " : ""}${esc(t.name)}</button>`).join("") : `<span class="muted">Chưa có thẻ — bấm + để tạo (ví dụ: Chờ báo giá, Đang sản xuất, Đã chốt).</span>`}</div>
  </div>`;
}
export function tools(t) {
  if (!canCrm(t.key)) return "";
  const img = canImage(t);
  const noImg = "Nick Facebook cá nhân chưa gửi được ảnh từ app — chỉ Page (Kết nối Fanpage) gửi được";
  return `<div class="zc-tools fbx-tools">
    <button type="button" class="zc-tool" data-fbx="tpl" title="Tin nhắn mẫu (hoặc gõ / trong ô soạn)" aria-label="Tin nhắn mẫu">${ico("book")}</button>
    <button type="button" class="zc-tool" data-fbx="lib" ${img ? "" : "disabled"} title="${img ? "Ảnh từ thư viện" : noImg}" aria-label="Ảnh từ thư viện">${ico("image")}</button>
    <button type="button" class="zc-tool" data-fbx="file" ${img ? "" : "disabled"} title="${img ? "Gửi ảnh từ máy (tối đa 10, mỗi ảnh ≤ 20MB)" : noImg}" aria-label="Gửi ảnh từ máy">${ico("clip")}</button>
    <button type="button" class="zc-tool" data-fbx="sched" title="Hẹn giờ gửi" aria-label="Hẹn giờ gửi">${ico("clock")}</button>
    <span class="zc-hint">Enter gửi · Shift+Enter xuống dòng · / chèn mẫu</span>
  </div>`;
}
export function popHtml(name = "") {
  if (C.pop?.type !== "tpl") return "";
  const q = (C.pop.q || "").toLowerCase();
  const list = (C.crm?.templates || []).filter((t) => !q || `${t.key} ${t.title} ${t.text}`.toLowerCase().includes(q)).slice(0, 8);
  return `<div class="zc-pop" role="listbox" aria-label="Tin nhắn mẫu">${list.length ? list.map((t, i) => `<button type="button" data-no-i18n class="zc-pop-it ${i ? "" : "on"}" data-fbx="tpl-use" data-id="${esc(t.id)}"><b>${t.key ? `/${esc(t.key)} · ` : ""}${esc(t.title)}</b><span class="muted">${esc(t.text.replace(/\{\{\s*(ten|name)\s*\}\}/gi, name).slice(0, 90))}${t.imageIds?.length ? ` · ${t.imageIds.length} ảnh` : ""}</span></button>`).join("") : `<p class="muted zc-pop-empty">Chưa có mẫu khớp. <a href="#" data-goto="zl-settings" data-sub="templates">Tạo tin nhắn mẫu</a></p>`}</div>`;
}
export function filesHtml() {
  if (!C.files.length) return "";
  return `<div class="zc-files fbx-files">${C.files.map((f, i) => `<span class="zc-file">${f.lib ? `<img src="/api/zcrm/library/${esc(f.lib)}/file" alt="">` : f.url ? `<img src="${esc(f.url)}" alt="">` : ""}<span>${esc(f.name)}</span><button type="button" data-fbx="rmfile" data-i="${i}" aria-label="Bỏ ${esc(f.name)}">×</button></span>`).join("")}</div>`;
}

/* ------------------------------ Khung Thông tin hội thoại ------------------------------ */
function mediaLists(t) {
  const photos = [], links = [];
  for (const it of t.items) {
    if (it.media?.url && (it.media.type === "photo" || it.media.type === "video")) photos.push({ ...it.media, at: it.at });
    for (const u of String(it.text || "").match(URL_RE) || []) links.push({ url: u, at: it.at });
    if (it.reply) for (const u of String(it.reply.text || "").match(URL_RE) || []) links.push({ url: u, at: it.reply.at });
  }
  return { photos: photos.reverse(), links: links.reverse() };
}
export const photosOf = (t) => mediaLists(t).photos;

export function panelHtml(t, avatarHtml) {
  if (!C.panel || !t || !canCrm(t.key)) return "";
  const key = t.key, ex = C.extra[key] || {}, tab = C.panelTab;
  const tabs = [["info", "Thông tin"], ["orders", `Đơn hàng${ex.orders?.length ? ` (${ex.orders.length})` : ""}`], ["notes", `Ghi chú${ex.notes?.length ? ` (${ex.notes.length})` : ""}`]];
  let body;
  if (tab === "info") {
    const { photos, links } = mediaLists(t);
    const tags = tagsOf(key), sched = C.sched[key] || [];
    body = `<div class="zp-who">${avatarHtml}<b>${esc(t.name)}</b>${t.url ? `<a class="sm" href="${esc(t.url)}" target="_blank" rel="noopener">Mở trên Facebook</a>` : ""}</div>
      <details class="zp-sec" open><summary>Thẻ</summary><div class="zp-tags">${tags.length ? tags.map(chip).join("") : `<span class="muted">Chưa gắn thẻ — chọn ở thanh thẻ dưới ô soạn tin.</span>`}</div></details>
      ${sched.length ? `<details class="zp-sec" open><summary>Tin hẹn giờ (${sched.length})</summary>${sched.map((x) => `<div class="zp-row"><span><b>${new Date(x.at).toLocaleString("vi-VN")}</b><br><span class="muted">${esc(x.text.slice(0, 120))}</span></span><button type="button" class="sm ghost" data-fbx="unsched" data-id="${esc(x.id)}">Huỷ</button></div>`).join("")}</details>` : ""}
      <details class="zp-sec" open><summary>Ảnh / Video</summary>${photos.length ? `<div class="zp-grid">${photos.slice(0, 6).map((p) => `<a href="${esc(p.url)}" target="_blank" rel="noopener">${p.type === "photo" ? `<img src="${esc(p.url)}" alt="" referrerpolicy="no-referrer" loading="lazy">` : ico("play")}</a>`).join("")}</div>${photos.length > 6 ? `<button type="button" class="zp-all" data-fbx="media-all">Xem tất cả (${photos.length})</button>` : ""}` : `<p class="muted zp-empty">Chưa có Ảnh/Video được chia sẻ trong hội thoại này</p>`}</details>
      <details class="zp-sec" open><summary>Liên kết</summary>${links.length ? links.slice(0, 20).map((l) => `<a class="zp-row zp-link" href="${esc(l.url)}" target="_blank" rel="noopener">${ico("link")}<span>${esc(l.url.replace(/^https?:\/\//, "").slice(0, 60))}<br><span class="muted">${when(l.at)}</span></span></a>`).join("") : `<p class="muted zp-empty">Chưa có Liên kết được chia sẻ trong hội thoại này</p>`}</details>`;
  } else if (tab === "orders") {
    const st = C.crm?.orderStatus || {};
    const opts = (sel) => Object.entries(st).map(([k, v]) => `<option value="${k}" ${k === sel ? "selected" : ""}>${esc(v)}</option>`).join("");
    body = `<form class="zp-form" data-fbx-form="order">
        <input name="title" placeholder="Tên đơn (vd: Áo đội FC Lê Tấn)" required>
        <textarea name="items" rows="2" placeholder="Sản phẩm, size, số lượng…"></textarea>
        <div class="zp-2"><input name="qty" type="number" min="0" placeholder="Số lượng"><input name="amount" inputmode="numeric" placeholder="Thành tiền (đ)"></div>
        <select name="status">${opts("")}</select>
        <button class="sm primary" type="submit">${ico("plus")} Thêm đơn</button></form>
      ${(ex.orders || []).map((o) => `<div class="zp-card"><div class="zp-card-h"><b>${esc(o.title)}</b><select data-fbx-change="order-st" data-id="${esc(o.id)}" aria-label="Trạng thái đơn">${opts(o.status)}</select></div>
        ${o.items ? `<p>${esc(o.items)}</p>` : ""}<p class="muted">${o.qty ? `${o.qty} sp · ` : ""}${o.amount ? `${o.amount.toLocaleString("vi-VN")}đ · ` : ""}${new Date(o.at).toLocaleDateString("vi-VN")}${o.by ? ` · ${esc(o.by)}` : ""}</p>
        <button type="button" class="sm ghost" data-fbx="order-x" data-id="${esc(o.id)}">Xoá</button></div>`).join("") || `<p class="muted zp-empty">Chưa có đơn nào cho khách này.</p>`}`;
  } else {
    body = `<form class="zp-form" data-fbx-form="note"><textarea name="text" rows="3" placeholder="Ghi chú nội bộ (khách không thấy): size, hẹn gọi lại…" required></textarea><button class="sm primary" type="submit">${ico("plus")} Lưu ghi chú</button></form>
      ${(ex.notes || []).map((n) => `<div class="zp-card"><p>${esc(n.text)}</p><p class="muted">${new Date(n.at).toLocaleString("vi-VN")}${n.by ? ` · ${esc(n.by)}` : ""}</p><button type="button" class="sm ghost" data-fbx="note-x" data-id="${esc(n.id)}">Xoá</button></div>`).join("") || `<p class="muted zp-empty">Chưa có ghi chú.</p>`}`;
  }
  return `<aside class="zc-panel fbx-panel" aria-label="Thông tin hội thoại">
    <div class="zp-head"><b>Thông tin hội thoại</b><button type="button" class="ghost sm" data-fbx="panel" aria-label="Đóng">${ico("x")}</button></div>
    <div class="zp-tabs">${tabs.map(([id, l]) => `<button type="button" class="${tab === id ? "on" : ""}" data-fbx="ptab" data-id="${id}">${l}</button>`).join("")}</div>
    <div class="zp-body">${body}</div></aside>`;
}
