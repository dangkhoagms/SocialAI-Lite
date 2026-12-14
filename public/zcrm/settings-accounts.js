/* Quản lý Zalo → Liên kết tài khoản + Đồng bộ dữ liệu. Mỗi mục: { id, label, render(el) }. */
const { api, esc, toast } = window.__app;
import { ico, avatar, fmtDate } from "./common.js";

async function syncNow(id, what, label) {
  toast(`Đang đồng bộ ${label}…`, "info");
  const r = await api("POST", `/api/zcrm/sync/${encodeURIComponent(id)}`, { what });
  const bits = [];
  if (r.contacts) bits.push(`${r.contacts.friends} bạn, ${r.contacts.groups} nhóm`);
  if (r.labels) bits.push(`${r.labels.labels} thẻ Zalo (${r.labels.made} thẻ mới)`);
  if (r.info) bits.push("thông tin tài khoản");
  if (r.pins) bits.push(`${r.pins.pins} hội thoại ghim`);
  toast(`Đã đồng bộ: ${bits.join(" · ") || "xong"}`, "ok");
}

/* ----------------------------- Liên kết tài khoản ----------------------------- */
export const accountsSection = {
  id: "accounts", label: "Liên kết tài khoản",
  async render(el) {
    const list = await api("GET", "/api/zcrm/sync");
    const st = el.dataset.st || "", q = (el.dataset.q || "").toLowerCase();
    const shown = list.filter((a) => (!st || (st === "on" ? a.live : !a.live)) && (!q || `${a.label} ${a.phone}`.toLowerCase().includes(q)));
    el.innerHTML = `<div class="zs-head"><div><h2>Liên kết tài khoản</h2><p class="muted">Các tài khoản Zalo đang nối với app. Đăng nhập / xoá tài khoản ở mục <a href="#" data-goto="accounts">Tài khoản</a>.</p></div></div>
      <div class="zs-bar"><select data-f="st" aria-label="Trạng thái"><option value="">Tất cả trạng thái</option><option value="on" ${st === "on" ? "selected" : ""}>Đang kết nối</option><option value="off" ${st === "off" ? "selected" : ""}>Chưa kết nối</option></select>
        <input type="search" data-f="q" placeholder="Tìm tên tài khoản" value="${esc(el.dataset.q || "")}"><span class="spacer"></span>
        <a class="btn primary" href="/api/zcrm/accounts.csv" download>${ico("download")} Xuất Excel</a>
        <button type="button" data-a="add">${ico("plus")} Thêm liên kết</button></div>
      <table class="zs-table"><thead><tr><th>STT</th><th>Tên đăng nhập</th><th class="num">Bạn bè</th><th class="num">Nhóm</th><th>Trạng thái</th><th>Hành động</th></tr></thead><tbody>
      ${shown.map((a, i) => `<tr><td>${i + 1}</td><td><div class="zs-acc">${avatar(a.label, a.avatar, 40)}<div><b>${esc(a.label)}</b><div class="muted">${a.phone ? `Số điện thoại: +${esc(a.phone)}` : "Chưa có số — bấm Đồng bộ"}</div><div class="muted">Cập nhật lúc: ${fmtDate(a.lastAt)}</div></div></div></td>
        <td class="num">${a.friends}</td><td class="num">${a.groups}</td>
        <td>${a.live ? `<span class="pill ok">${ico("tick")} Đang kết nối</span>` : `<span class="pill">Chưa kết nối</span>`}${a.error ? `<div class="err">${esc(a.error)}</div>` : ""}</td>
        <td><button type="button" class="sm" data-sync="${esc(a.id)}" ${a.live && !a.busy ? "" : "disabled"} title="${a.live ? "Đồng bộ thông tin, danh bạ, thẻ" : "Zalo chưa kết nối"}">${ico("refresh")} Đồng bộ</button></td></tr>`).join("") || `<tr><td colspan="6" class="muted">Chưa có tài khoản Zalo nào.</td></tr>`}
      </tbody></table>`;
    el.oninput = (e) => { const f = e.target.dataset.f; if (f) { el.dataset[f] = e.target.value; clearTimeout(el._t); el._t = setTimeout(() => this.render(el), 250); } };
    el.onchange = el.oninput;
    el.onclick = async (e) => {
      if (e.target.closest("[data-a=add]")) return window.__app.openAddAccount();
      const b = e.target.closest("[data-sync]");
      if (!b) return;
      b.disabled = true;
      try { await syncNow(b.dataset.sync, "all", "tài khoản"); } catch (err) { toast(err.message, "bad"); }
      this.render(el);
    };
  },
};

/* ----------------------------- Đồng bộ dữ liệu ----------------------------- */
const PARTS = [
  { id: "contacts", label: "Danh sách bạn bè", part: "contacts" },
  { id: "groups", label: "Danh sách nhóm", part: "contacts" },
  { id: "labels", label: "Đồng bộ tag", part: "labels" },
  { id: "info", label: "Thông tin tài khoản", part: "info" },
  { id: "pins", label: "Ghim & tắt thông báo", part: "pins" },
];
export const syncSection = {
  id: "sync", label: "Đồng bộ dữ liệu",
  async render(el) {
    const tab = PARTS.find((p) => p.id === el.dataset.syncTab) || PARTS[0];
    const q = (el.dataset.q || "").toLowerCase();
    const [all, cfg] = await Promise.all([api("GET", "/api/zcrm/sync"), api("GET", "/api/zcrm/sync-settings").catch(() => ({}))]);
    const list = all.filter((a) => !q || `${a.label} ${a.phone}`.toLowerCase().includes(q));
    el.innerHTML = `<div class="zs-split"><nav class="zs-subnav">${PARTS.map((p) => `<button type="button" class="${p.id === tab.id ? "on" : ""}" data-tab="${p.id}">${p.label}</button>`).join("")}</nav>
      <div class="zs-main"><div class="zs-card"><label class="zs-card-h"><input type="checkbox" data-cfg="autoPhoneSync" ${cfg.autoPhoneSync ? "checked" : ""}> <b>Tự xin điện thoại đồng bộ tin chat riêng khi mở lại app</b></label>
        <p class="muted">Tắt (mặc định): giống Zalo Web, khi mở lại app sẽ tự lấy bù tin bị lỡ từ máy chủ Zalo, không hỏi điện thoại. Bật: nếu app tắt quá 10 phút, điện thoại sẽ hiện hộp hỏi đồng bộ — chỉ nên bật khi thấy thiếu tin chat riêng. Khi app tắt nhiều ngày, bấm nút đồng bộ tin nhắn trong màn Tin nhắn để lấy đủ.</p></div>
      <div class="zs-bar"><h2>Danh sách đồng bộ</h2><span class="spacer"></span><input type="search" data-f="q" placeholder="Tìm theo tên hoặc số điện thoại" value="${esc(el.dataset.q || "")}"></div>
      <p class="muted">${tab.part === "labels" ? "Lấy thẻ \"Phân loại\" đã đặt trên Zalo điện thoại / Zalo PC về thành thẻ trong app (không xoá thẻ đang có)." : "Lấy dữ liệu mới nhất từ Zalo về app. Tài khoản đã đồng bộ một lần sẽ tự đồng bộ lại mỗi 24 giờ khi đang kết nối."}</p>
      <table class="zs-table"><thead><tr><th>Tài khoản</th><th>Lần cập nhật cuối</th><th>Đồng bộ tiếp theo</th><th>${tab.id === "groups" ? "Số nhóm" : tab.id === "contacts" ? "Số bạn bè" : "Trạng thái"}</th><th>Thao tác</th></tr></thead><tbody>
      ${list.map((a) => {
        const at = a.parts[tab.part];
        const next = !a.live ? "Zalo chưa kết nối" : a.busy ? "Đang đồng bộ…" : !at ? "Sẵn sàng đồng bộ" : `Tự động lúc ${fmtDate(new Date(Date.parse(at) + 864e5).toISOString())}`;
        const col = tab.id === "groups" ? a.groups : tab.id === "contacts" ? a.friends : at ? "Đã đồng bộ" : "--";
        return `<tr><td><b>${esc(a.label)}</b></td><td>${fmtDate(at)}</td><td>${next}</td><td>${col}</td><td><button type="button" class="sm primary" data-sync="${esc(a.id)}" ${a.live && !a.busy ? "" : "disabled"}>Đồng bộ</button></td></tr>`;
      }).join("") || `<tr><td colspan="5" class="muted">Chưa có tài khoản Zalo nào.</td></tr>`}
      </tbody></table></div></div>`;
    el.oninput = (e) => { if (e.target.dataset.f === "q") { el.dataset.q = e.target.value; clearTimeout(el._t); el._t = setTimeout(() => this.render(el), 250); } };
    el.onchange = async (e) => {
      const c = e.target.closest("[data-cfg]");
      if (!c) return;
      try {
        const r = await api("PATCH", "/api/zcrm/sync-settings", { [c.dataset.cfg]: c.checked });
        toast(r.autoPhoneSync ? "Đã bật tự xin điện thoại đồng bộ" : "Đã tắt tự xin điện thoại đồng bộ", "ok");
      } catch (err) { c.checked = !c.checked; toast(err.message, "bad"); }
    };
    el.onclick = async (e) => {
      // el cũng mang data-tab của khung trang: chỉ tính nút trong menu con, không thì bấm đâu cũng vẽ lại.
      const t = e.target.closest(".zs-subnav [data-tab]");
      if (t) { el.dataset.syncTab = t.dataset.tab; return this.render(el); }
      const b = e.target.closest("[data-sync]");
      if (!b) return;
      b.disabled = true;
      try { await syncNow(b.dataset.sync, tab.part, tab.label.toLowerCase()); } catch (err) { toast(err.message, "bad"); }
      this.render(el);
    };
  },
};
