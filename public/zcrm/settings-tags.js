/* Quản lý Zalo → Quản lý thẻ + Quản lý nhân viên. */
const { api, esc, toast } = window.__app;
import { ico, store, dialog, closeModal, tagChip } from "./common.js";
import { tagForm } from "./dialogs-compose.js";

/* ----------------------------- Quản lý thẻ ----------------------------- */
function moveDialog(tags, onDone) {
  const opts = tags.map((t) => `<option value="${esc(t.id)}">${esc(t.name)} (${t.count})</option>`).join("");
  const m = dialog("Chuyển thẻ", `<p class="muted">Mọi cuộc trò chuyện đang gắn thẻ nguồn sẽ chuyển sang thẻ đích (gỡ thẻ nguồn). Dùng khi đổi người phụ trách hoặc gộp thẻ.</p>
    <label class="field"><span>Từ thẻ</span><select id="mv-from">${opts}</select></label><label class="field"><span>Sang thẻ</span><select id="mv-to">${opts}</select></label>`, { foot: `<button type="button" data-close>Huỷ</button><button type="button" class="primary" id="mv-ok">${ico("swap")} Chuyển</button>` });
  m.querySelector("#mv-ok").onclick = async () => {
    try { const r = await api("POST", "/api/zcrm/tags/move", { from: m.querySelector("#mv-from").value, to: m.querySelector("#mv-to").value }); toast(`Đã chuyển ${r.moved} cuộc trò chuyện`, "ok"); closeModal(); onDone(); }
    catch (err) { toast(err.message, "bad"); }
  };
}
export const tagsSection = {
  id: "tags", label: "Quản lý thẻ",
  async render(el) {
    const tags = await store.tags({ fresh: true });
    const q = (el.dataset.q || "").toLowerCase(), sorting = el.dataset.sort === "1";
    const shown = tags.filter((t) => !q || t.name.toLowerCase().includes(q));
    el.innerHTML = `<div class="zs-bar"><h2>Quản lý thẻ</h2><span class="spacer"></span><input type="search" data-f="q" placeholder="Tìm kiếm thẻ…" value="${esc(el.dataset.q || "")}">
        <button type="button" class="primary" data-a="new">${ico("plus")} Tạo thẻ mới</button><button type="button" data-a="move" ${tags.length > 1 ? "" : "disabled"}>${ico("swap")} Chuyển thẻ</button><button type="button" class="${sorting ? "on" : ""}" data-a="sort">${ico("sort")} ${sorting ? "Xong sắp xếp" : "Sắp xếp"}</button></div>
      <table class="zs-table"><thead><tr><th>Tên thẻ</th><th class="num">Số hội thoại đã gắn</th><th>Ngày</th><th>Màu sắc</th><th>Phân loại</th><th>Hành động</th></tr></thead><tbody>
      ${shown.map((t, i) => `<tr><td>${tagChip(t)}</td><td class="num">${t.count}</td><td>${t.createdAt ? new Date(t.createdAt).toLocaleDateString("vi-VN") : ""}</td><td><span class="zs-swatch" style="background:${esc(t.color)}"></span></td>
        <td>${t.kind === "chi-dinh" ? `<span class="zs-chidinh">Chỉ định</span>` : `<span class="muted">Thường</span>`}</td>
        <td class="zs-acts">${sorting ? `<button type="button" class="sm ghost" data-up="${i}" ${i ? "" : "disabled"} aria-label="Lên">▲</button><button type="button" class="sm ghost" data-down="${i}" ${i < shown.length - 1 ? "" : "disabled"} aria-label="Xuống">▼</button>`
          : `<button type="button" class="sm primary" data-edit="${esc(t.id)}" aria-label="Sửa ${esc(t.name)}">${ico("pen")}</button><button type="button" class="sm" data-del="${esc(t.id)}" aria-label="Xoá ${esc(t.name)}">${ico("trash")}</button>`}</td></tr>`).join("") || `<tr><td colspan="6" class="muted">Chưa có thẻ. Bấm "Tạo thẻ mới" — ví dụ: tên sale, Chờ báo giá, Đang sản xuất, Chờ lên đơn.</td></tr>`}
      </tbody></table>`;
    const again = () => { window.__zchat?.reloadCrm(); this.render(el); };
    el.oninput = (e) => { if (e.target.dataset.f === "q") { el.dataset.q = e.target.value; clearTimeout(el._t); el._t = setTimeout(() => this.render(el), 250); } };
    el.onchange = null;
    el.onclick = async (e) => {
      const a = e.target.closest("[data-a]")?.dataset.a;
      if (a === "new") return tagForm({ onSaved: again });
      if (a === "move") return moveDialog(tags, again);
      if (a === "sort") { el.dataset.sort = sorting ? "" : "1"; el.dataset.q = ""; return this.render(el); }
      const ed = e.target.closest("[data-edit]");
      if (ed) return tagForm({ tag: tags.find((t) => t.id === ed.dataset.edit), onSaved: again });
      const del = e.target.closest("[data-del]");
      if (del) {
        const t = tags.find((x) => x.id === del.dataset.del);
        if (!confirm(`Xoá thẻ "${t.name}"? Thẻ sẽ bị gỡ khỏi ${t.count} cuộc trò chuyện.`)) return;
        try { await api("DELETE", `/api/zcrm/tags/${t.id}`); toast("Đã xoá thẻ", "ok"); again(); } catch (err) { toast(err.message, "bad"); }
        return;
      }
      const up = e.target.closest("[data-up],[data-down]");
      if (up) {
        const ids = tags.map((t) => t.id), i = Number(up.dataset.up ?? up.dataset.down), j = up.dataset.up !== undefined ? i - 1 : i + 1;
        [ids[i], ids[j]] = [ids[j], ids[i]];
        try { await api("POST", "/api/zcrm/tags/reorder", { ids }); again(); } catch (err) { toast(err.message, "bad"); }
      }
    };
  },
};

/* ----------------------------- Quản lý nhân viên ----------------------------- */
async function staffForm(s, onDone) {
  const tags = (await store.tags({ fresh: true })).filter((t) => t.kind === "chi-dinh");
  s ||= { tags: [] };
  const m = dialog(s.id ? "Sửa nhân viên" : "Thêm nhân viên", `<form id="sf"><label class="field"><span>Tên</span><input name="name" maxlength="60" value="${esc(s.name || "")}" required></label>
    <label class="field"><span>Số điện thoại</span><input name="phone" maxlength="20" value="${esc(s.phone || "")}"></label>
    <label class="field"><span>Vai trò</span><select name="role"><option value="sale">Sale</option><option value="quan-ly" ${s.role === "quan-ly" ? "selected" : ""}>Quản lý</option></select></label>
    <p class="zd-lbl">Thẻ chỉ định giao cho người này</p><div class="zd-staff">${tags.length ? tags.map((t) => `<label><input type="checkbox" value="${esc(t.id)}" ${(s.tags || []).includes(t.id) ? "checked" : ""}> ${tagChip(t)}</label>`).join("") : `<span class="muted">Chưa có thẻ loại "Chỉ định".</span>`}</div>
    <label class="field"><span>Ghi chú</span><input name="note" maxlength="200" value="${esc(s.note || "")}"></label></form>`, { foot: `<button type="button" data-close>Huỷ</button><button type="button" class="primary" id="sf-ok">Lưu</button>` });
  m.querySelector("#sf-ok").onclick = async () => {
    const fd = Object.fromEntries(new FormData(m.querySelector("#sf")));
    try { await api("POST", "/api/zcrm/staff", { ...fd, id: s.id, tags: [...m.querySelectorAll(".zd-staff input:checked")].map((x) => x.value) }); store.forget("staff", "tags"); toast("Đã lưu nhân viên", "ok"); closeModal(); onDone(); }
    catch (err) { toast(err.message, "bad"); }
  };
}
export const staffSection = {
  id: "staff", label: "Quản lý nhân viên",
  async render(el) {
    const [staff, tags] = await Promise.all([store.staff({ fresh: true }), store.tags()]);
    el.innerHTML = `<div class="zs-bar"><h2>Quản lý nhân viên</h2><span class="spacer"></span><button type="button" class="primary" data-a="new">${ico("plus")} Thêm nhân viên</button></div>
      <p class="muted">Ở khung Tin nhắn, chọn "Bạn là: tên nhân viên" để chỉ thấy thẻ Thường và thẻ Chỉ định giao cho người đó. Đây là cách chia việc trên cùng một máy, không phải mật khẩu.</p>
      <table class="zs-table"><thead><tr><th>Tên</th><th>Số điện thoại</th><th>Vai trò</th><th>Thẻ chỉ định</th><th>Hành động</th></tr></thead><tbody>
      ${staff.map((s) => `<tr><td><b>${esc(s.name)}</b>${s.note ? `<div class="muted">${esc(s.note)}</div>` : ""}</td><td>${esc(s.phone || "")}</td><td>${s.role === "quan-ly" ? "Quản lý" : "Sale"}</td>
        <td><div class="zp-tags">${tags.filter((t) => s.tags.includes(t.id)).map(tagChip).join("") || `<span class="muted">—</span>`}</div></td>
        <td class="zs-acts"><button type="button" class="sm primary" data-edit="${esc(s.id)}" aria-label="Sửa ${esc(s.name)}">${ico("pen")}</button><button type="button" class="sm" data-del="${esc(s.id)}" aria-label="Xoá ${esc(s.name)}">${ico("trash")}</button></td></tr>`).join("") || `<tr><td colspan="5" class="muted">Chưa có nhân viên.</td></tr>`}
      </tbody></table>`;
    const again = () => { window.__zchat?.reloadCrm(); this.render(el); };
    el.oninput = el.onchange = null;
    el.onclick = async (e) => {
      if (e.target.closest("[data-a=new]")) return staffForm(null, again);
      const ed = e.target.closest("[data-edit]");
      if (ed) return staffForm(staff.find((s) => s.id === ed.dataset.edit), again);
      const del = e.target.closest("[data-del]");
      if (del && confirm("Xoá nhân viên này? Thẻ chỉ định của họ sẽ không còn người phụ trách.")) {
        try { await api("DELETE", `/api/zcrm/staff/${del.dataset.del}`); store.forget("staff"); toast("Đã xoá", "ok"); again(); } catch (err) { toast(err.message, "bad"); }
      }
    };
  },
};
