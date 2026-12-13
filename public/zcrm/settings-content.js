/* Quản lý Zalo → Tin nhắn mẫu, Thư viện hình ảnh, Lọc từ khoá cấm. */
const { api, esc, toast } = window.__app;
import { ico, store, dialog, closeModal } from "./common.js";
import { pickLibrary, uploadLibrary } from "./dialogs-compose.js";

const thumb = (id) => `<img class="zs-thumb" src="/api/zcrm/library/${esc(id)}/file" alt="" loading="lazy">`;

/* ----------------------------- Tin nhắn mẫu ----------------------------- */
function templateForm(t, onDone) {
  t ||= { imageIds: [] };
  let imgs = [...(t.imageIds || [])];
  const m = dialog(t.id ? "Sửa tin nhắn mẫu" : "Thêm tin nhắn mẫu", `<form id="tp">
    <div class="zp-2"><label class="field"><span>Tên mẫu</span><input name="title" maxlength="80" value="${esc(t.title || "")}" placeholder="vd: Chào khách mới" required></label>
    <label class="field"><span>Phím tắt (gõ /phím-tắt trong ô soạn)</span><input name="key" maxlength="30" value="${esc(t.key || "")}" placeholder="vd: chao"></label></div>
    <label class="field"><span>Nội dung</span><textarea name="text" rows="6" maxlength="4000" placeholder="Dạ em chào {{ten}} ạ…">${esc(t.text || "")}</textarea><span class="hint">{{ten}} = tên khách. **đậm**, __nghiêng__ khi gửi qua Zalo. Chiến dịch còn dùng được {a|b|c} để đổi câu ngẫu nhiên.</span></label>
    <p class="zd-lbl">Ảnh gửi kèm</p><div class="zs-imgs" id="tp-imgs"></div><button type="button" class="sm" id="tp-pick">${ico("image")} Chọn ảnh từ thư viện</button></form>`, { foot: `<button type="button" data-close>Huỷ</button><button type="button" class="primary" id="tp-ok">Lưu</button>` });
  const draw = () => { m.querySelector("#tp-imgs").innerHTML = imgs.map((id) => thumb(id)).join("") || `<span class="muted">Không có ảnh.</span>`; };
  draw();
  m.querySelector("#tp-pick").onclick = () => {
    const keep = Object.fromEntries(new FormData(m.querySelector("#tp")));
    pickLibrary({ selected: imgs, onPick: (items) => { templateForm({ ...t, ...keep, imageIds: items.map((x) => x.id) }, onDone); } });
  };
  m.querySelector("#tp-ok").onclick = async () => {
    const fd = Object.fromEntries(new FormData(m.querySelector("#tp")));
    try { await api("POST", "/api/zcrm/templates", { ...fd, id: t.id, imageIds: imgs }); store.forget("templates"); toast("Đã lưu mẫu", "ok"); closeModal(); onDone(); }
    catch (err) { toast(err.message, "bad"); }
  };
}
export const templatesSection = {
  id: "templates", label: "Tin nhắn mẫu",
  async render(el) {
    const list = await store.templates({ fresh: true });
    const q = (el.dataset.q || "").toLowerCase();
    const shown = list.filter((t) => !q || `${t.key} ${t.title} ${t.text}`.toLowerCase().includes(q));
    el.innerHTML = `<div class="zs-bar"><h2>Tin nhắn mẫu</h2><span class="spacer"></span><input type="search" data-f="q" placeholder="Tìm mẫu…" value="${esc(el.dataset.q || "")}"><button type="button" class="primary" data-a="new">${ico("plus")} Thêm mẫu</button></div>
      <p class="muted">Trong khung chat, gõ <b>/</b> hoặc bấm biểu tượng sách để chèn mẫu. Ảnh của mẫu được đính kèm sẵn.</p>
      <div class="zs-cards">${shown.map((t) => `<article class="zs-card"><div class="zs-card-h"><b>${esc(t.title)}</b>${t.key ? `<code>/${esc(t.key)}</code>` : ""}<span class="spacer"></span><span class="muted">dùng ${t.used || 0} lần</span></div>
        <p class="zs-pre">${esc(t.text)}</p>${t.imageIds?.length ? `<div class="zs-imgs">${t.imageIds.map(thumb).join("")}</div>` : ""}
        <div class="zs-acts"><button type="button" class="sm" data-edit="${esc(t.id)}">${ico("pen")} Sửa</button><button type="button" class="sm ghost" data-del="${esc(t.id)}">${ico("trash")} Xoá</button></div></article>`).join("") || `<p class="muted">Chưa có mẫu. Ví dụ: lời chào, bảng giá, thông tin chuyển khoản, thời gian sản xuất.</p>`}</div>`;
    const again = () => { window.__zchat?.reloadCrm(); this.render(el); };
    el.oninput = (e) => { if (e.target.dataset.f === "q") { el.dataset.q = e.target.value; clearTimeout(el._t); el._t = setTimeout(() => this.render(el), 250); } };
    el.onchange = null;
    el.onclick = async (e) => {
      if (e.target.closest("[data-a=new]")) return templateForm(null, again);
      const ed = e.target.closest("[data-edit]");
      if (ed) return templateForm(list.find((t) => t.id === ed.dataset.edit), again);
      const del = e.target.closest("[data-del]");
      if (del && confirm("Xoá mẫu này?")) { try { await api("DELETE", `/api/zcrm/templates/${del.dataset.del}`); again(); } catch (err) { toast(err.message, "bad"); } }
    };
  },
};

/* ----------------------------- Thư viện hình ảnh ----------------------------- */
export const librarySection = {
  id: "library", label: "Thư viện hình ảnh",
  async render(el) {
    const lib = await store.library({ fresh: true });
    const folders = [...new Set(lib.map((x) => x.folder).filter(Boolean))];
    const f = el.dataset.folder || "";
    const shown = lib.filter((x) => !f || x.folder === f);
    el.innerHTML = `<div class="zs-bar"><h2>Thư viện hình ảnh</h2><span class="spacer"></span><select data-f="folder" aria-label="Thư mục"><option value="">Tất cả thư mục</option>${folders.map((x) => `<option ${x === f ? "selected" : ""}>${esc(x)}</option>`).join("")}</select>
        <button type="button" class="primary" data-a="up">${ico("upload")} Tải ảnh lên</button></div>
      <p class="muted">Ảnh lưu trên máy này (thư mục data/zlib). Dùng trong khung chat (biểu tượng ảnh), tin nhắn mẫu và chiến dịch. Mỗi ảnh tối đa 20MB.</p>
      <div class="zd-lib">${shown.map((x) => `<figure class="zs-fig"><img src="/api/zcrm/library/${esc(x.id)}/file" alt="${esc(x.name)}" loading="lazy"><figcaption><span title="${esc(x.name)}">${esc(x.name)}</span>${x.folder ? `<small class="muted">${esc(x.folder)}</small>` : ""}
        <span class="zs-acts"><button type="button" class="sm ghost" data-ren="${esc(x.id)}" aria-label="Đổi tên">${ico("pen")}</button><button type="button" class="sm ghost" data-del="${esc(x.id)}" aria-label="Xoá">${ico("trash")}</button></span></figcaption></figure>`).join("") || `<p class="muted">Chưa có ảnh.</p>`}</div>`;
    el.oninput = null;
    el.onchange = (e) => { if (e.target.dataset.f === "folder") { el.dataset.folder = e.target.value; this.render(el); } };
    el.onclick = async (e) => {
      if (e.target.closest("[data-a=up]")) {
        const folder = prompt("Thư mục (để trống nếu không cần), vd: Mẫu áo bóng đá", f);
        if (folder === null) return;
        const inp = Object.assign(document.createElement("input"), { type: "file", multiple: true, accept: "image/*" });
        inp.onchange = async () => { try { toast("Đang tải ảnh lên…", "info"); const r = await uploadLibrary([...inp.files], folder); toast(`Đã thêm ${r.length} ảnh`, "ok"); this.render(el); } catch (err) { toast(err.message, "bad"); } };
        return inp.click();
      }
      const ren = e.target.closest("[data-ren]");
      if (ren) {
        const it = lib.find((x) => x.id === ren.dataset.ren);
        const name = prompt("Tên ảnh", it.name); if (name === null) return;
        const folder = prompt("Thư mục", it.folder || ""); if (folder === null) return;
        try { await api("PATCH", `/api/zcrm/library/${it.id}`, { name, folder }); this.render(el); } catch (err) { toast(err.message, "bad"); }
        return;
      }
      const del = e.target.closest("[data-del]");
      if (del && confirm("Xoá ảnh này khỏi thư viện? Mẫu tin đang dùng ảnh sẽ bỏ ảnh này.")) { try { await api("DELETE", `/api/zcrm/library/${del.dataset.del}`); this.render(el); } catch (err) { toast(err.message, "bad"); } }
    };
  },
};

/* ----------------------------- Lọc từ khoá cấm ----------------------------- */
export const bannedSection = {
  id: "banned", label: "Lọc từ khóa cấm",
  async render(el) {
    const list = await api("GET", "/api/zcrm/banned");
    el.innerHTML = `<div class="zs-bar"><h2>Lọc từ khoá cấm</h2></div>
      <p class="muted">Mọi tin gửi đi qua Zalo và Messenger (bạn gõ, AI soạn, hẹn giờ, chiến dịch) có chứa từ khoá dưới đây sẽ bị chặn lại. Không phân biệt hoa thường.</p>
      <form class="zs-bar" id="bw"><input name="w" placeholder="Nhập từ khoá, nhiều từ cách nhau bằng dấu phẩy" required><button class="primary" type="submit">${ico("plus")} Thêm</button></form>
      <div class="zs-words">${list.map((b) => `<span class="zd-chip">${esc(b.word)} <button type="button" data-del="${esc(b.id)}" aria-label="Bỏ ${esc(b.word)}">×</button></span>`).join("") || `<span class="muted">Chưa có từ khoá nào.</span>`}</div>`;
    const again = () => { window.__zchat?.reloadCrm(); this.render(el); };
    el.oninput = el.onchange = null;
    el.onsubmit = async (e) => { e.preventDefault(); try { await api("POST", "/api/zcrm/banned", { words: e.target.w.value }); again(); } catch (err) { toast(err.message, "bad"); } };
    el.onclick = async (e) => { const d = e.target.closest("[data-del]"); if (d) { try { await api("DELETE", `/api/zcrm/banned/${d.dataset.del}`); again(); } catch (err) { toast(err.message, "bad"); } } };
  },
};
