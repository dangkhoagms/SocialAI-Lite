/* Vẽ khung "Thông tin hội thoại" bên phải: thông tin, đơn hàng, ghi chú, ảnh/tài liệu/liên kết. */
const { esc } = window.__app;
import { ico, avatar, shortTime, mediaOf } from "./util.js";
import { S, tagsOf, chip, pinned, muted } from "./state.js";

/* ------------------------ Khung "Thông tin hội thoại" ------------------------ */
export const URL_RE = /https?:\/\/[^\s<>"]+/g;

export function mediaLists(t) {
  const photos = [], files = [], links = [];
  for (const it of t?.items || []) {
    const m = mediaOf(it);
    if (m?.type === "photo" || m?.type === "video") photos.push({ ...m, at: it.at });
    else if (m?.type === "file") files.push({ ...m, at: it.at });
    else if (!m) for (const u of String(it.text || "").match(URL_RE) || []) links.push({ url: u, at: it.at });
    if (it.reply) for (const u of String(it.reply.text || "").match(URL_RE) || []) links.push({ url: u, at: it.reply.at });
  }
  return { photos: photos.reverse(), files: files.reverse(), links: links.reverse() };
}

export function panelHtml(cur) {
  if (!S.panel || !cur) return "";
  const key = cur.key, ex = S.extra[key] || {}, tab = S.panelTab;
  const tabs = [["info", "Thông tin"], ["orders", `Đơn hàng${ex.orders?.length ? ` (${ex.orders.length})` : ""}`], ["notes", `Ghi chú${ex.notes?.length ? ` (${ex.notes.length})` : ""}`]];
  let body = "";
  if (tab === "info") {
    const { photos, files, links } = mediaLists(cur.thread);
    const tags = tagsOf(key);
    const sched = (S.sched[key] || []).filter((x) => x.status === "cho");
    body = `<div class="zp-who">${avatar(cur.name, cur.avatar, 72)}<b>${esc(cur.name)}${!cur.group ? ` <button type="button" class="zc-ibtn" data-zc="alias" aria-label="Đổi biệt danh">${ico("pen")}</button>` : ""}</b>
        <div class="zp-acts">
          <button type="button" data-zc="mute">${ico(muted(key) ? "bell-off" : "bell")}<span>${muted(key) ? "Bật thông báo" : "Tắt thông báo"}</span></button>
          <button type="button" data-zc="pin" class="${pinned(key) ? "on" : ""}">${ico("pin")}<span>${pinned(key) ? "Bỏ ghim" : "Ghim hội thoại"}</span></button>
          <button type="button" data-zc="mkgroup">${ico("users")}<span>Tạo nhóm trò chuyện</span></button>
        </div></div>
      <details class="zp-sec" open><summary>Thẻ</summary><div class="zp-tags">${tags.length ? tags.map((x) => chip(x)).join("") : `<span class="muted">Chưa gắn thẻ — chọn ở thanh thẻ dưới ô soạn tin.</span>`}</div></details>
      ${sched.length ? `<details class="zp-sec" open id="zp-sched"><summary>Tin hẹn giờ (${sched.length})</summary>${sched.map((x) => `<div class="zp-row"><span><b>${new Date(x.at).toLocaleString("vi-VN")}</b><br><span class="muted">${esc(x.text.slice(0, 120))}</span></span><button type="button" class="sm ghost" data-sched-x="${esc(x.id)}">Huỷ</button></div>`).join("")}</details>` : ""}
      <details class="zp-sec" open><summary>Ảnh / Video</summary>${photos.length ? `<div class="zp-grid">${photos.slice(0, 6).map((p) => p.type === "photo" ? `<a href="${esc(p.url)}" target="_blank" rel="noopener"><img src="${esc(p.thumb || p.url)}" alt="" referrerpolicy="no-referrer" loading="lazy"></a>` : `<a href="${esc(p.url)}" target="_blank" rel="noopener" class="zp-vid">${p.thumb ? `<img src="${esc(p.thumb)}" alt="" referrerpolicy="no-referrer" loading="lazy">` : ""}${ico("play")}</a>`).join("")}</div><button type="button" class="zp-all" data-zc="media-all">Xem tất cả (${photos.length}) · tải thêm ảnh cũ</button>` : `<p class="muted zp-empty">Chưa có Ảnh/Video được chia sẻ trong hội thoại này</p><button type="button" class="zp-all" data-zc="media-all">Tải ảnh cũ từ Zalo</button>`}</details>
      <details class="zp-sec" open><summary>Tài liệu</summary>${files.length ? files.slice(0, 20).map((f) => `<a class="zp-row zp-link" href="${esc(f.url)}" target="_blank" rel="noopener">${ico("download")}<span>${esc(f.name || "Tệp")}<br><span class="muted">${shortTime(f.at)}</span></span></a>`).join("") : `<p class="muted zp-empty">Chưa có Tài liệu được chia sẻ trong hội thoại này</p>`}</details>
      <details class="zp-sec" open><summary>Liên kết</summary>${links.length ? links.slice(0, 20).map((l) => `<a class="zp-row zp-link" href="${esc(l.url)}" target="_blank" rel="noopener">${ico("link")}<span>${esc(l.url.replace(/^https?:\/\//, "").slice(0, 60))}<br><span class="muted">${shortTime(l.at)}</span></span></a>`).join("") : `<p class="muted zp-empty">Chưa có Liên kết được chia sẻ trong hội thoại này</p>`}</details>
      ${!cur.group ? `<div class="zp-danger"><button type="button" class="sm ghost" data-zc="block">${ico("ban")} Chặn tin nhắn</button></div>` : ""}`;
  } else if (tab === "orders") {
    const st = S.crm?.orderStatus || {};
    body = `<form class="zp-form" data-form="order">
        <input name="title" placeholder="Tên đơn (vd: Áo đội FC Lê Tấn)" required>
        <textarea name="items" rows="2" placeholder="Sản phẩm, size, số lượng…"></textarea>
        <div class="zp-2"><input name="qty" type="number" min="0" placeholder="Số lượng"><input name="amount" inputmode="numeric" placeholder="Thành tiền (đ)"></div>
        <select name="status">${Object.entries(st).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join("")}</select>
        <button class="sm primary" type="submit">${ico("plus")} Thêm đơn</button></form>
      ${(ex.orders || []).map((o) => `<div class="zp-card"><div class="zp-card-h"><b>${esc(o.title)}</b><select data-order-st="${esc(o.id)}" aria-label="Trạng thái đơn">${Object.entries(st).map(([k, v]) => `<option value="${k}" ${k === o.status ? "selected" : ""}>${esc(v)}</option>`).join("")}</select></div>
        ${o.items ? `<p>${esc(o.items)}</p>` : ""}<p class="muted">${o.qty ? `${o.qty} sp · ` : ""}${o.amount ? `${o.amount.toLocaleString("vi-VN")}đ · ` : ""}${new Date(o.at).toLocaleDateString("vi-VN")}${o.by ? ` · ${esc(o.by)}` : ""}</p>
        <button type="button" class="sm ghost" data-order-x="${esc(o.id)}">Xoá</button></div>`).join("") || `<p class="muted zp-empty">Chưa có đơn nào cho khách này.</p>`}`;
  } else {
    body = `<form class="zp-form" data-form="note"><textarea name="text" rows="3" placeholder="Ghi chú nội bộ (khách không thấy): size, hẹn gọi lại…" required></textarea><button class="sm primary" type="submit">${ico("plus")} Lưu ghi chú</button></form>
      ${(ex.notes || []).map((n) => `<div class="zp-card"><p>${esc(n.text)}</p><p class="muted">${new Date(n.at).toLocaleString("vi-VN")}${n.by ? ` · ${esc(n.by)}` : ""}</p><button type="button" class="sm ghost" data-note-x="${esc(n.id)}">Xoá</button></div>`).join("") || `<p class="muted zp-empty">Chưa có ghi chú.</p>`}`;
  }
  return `<aside class="zc-panel" aria-label="Thông tin hội thoại">
    <div class="zp-head"><b>Thông tin hội thoại</b><button type="button" class="ghost sm" data-zc="panel" aria-label="Đóng">${ico("x")}</button></div>
    <div class="zp-tabs">${tabs.map(([id, l]) => `<button type="button" class="${tab === id ? "on" : ""}" data-ptab="${id}">${l}</button>`).join("")}</div>
    <div class="zp-body">${body}</div></aside>`;
}
