/* Màn "Chiến dịch Remarketing": lọc khách theo thẻ → soạn tin → gửi dần theo nhịp an toàn → xem kết quả. */
const { api, esc, toast } = window.__app;
import { ico, zaloAccounts, accLabel, accSelect, store, dialog, closeModal, fmtDate, tagChip } from "./common.js";
import { pickLibrary } from "./dialogs-compose.js";

const STATUS = { nhap: ["Nháp", ""], running: ["Đang gửi", "info"], "tam-dung": ["Tạm dừng", "warn"], xong: ["Đã xong", "ok"] };
const T_STATUS = { cho: "Chờ gửi", "da-gui": "Đã gửi", loi: "Lỗi", "bo-qua": "Bỏ qua" };
let timer = null;

const intro = () => `<div class="zm-intro"><h3>Bắt đầu với chiến dịch đầu tiên</h3><p class="muted">Chỉ 3 bước để chăm sóc khách hàng hàng loạt:</p>
  <div class="zm-steps">
    <div class="zm-step">${ico("sliders")}<b>1. Tiếp cận đúng khách hàng</b><span class="muted">Lọc liên hệ theo thẻ hoặc từ khoá để chọn đúng nhóm khách.</span></div>
    <div class="zm-step">${ico("send")}<b>2. Truyền tải thông điệp</b><span class="muted">Soạn nội dung, chèn tên khách, đổi câu ngẫu nhiên, kèm ảnh mẫu.</span></div>
    <div class="zm-step">${ico("check")}<b>3. Hiệu quả chiến dịch</b><span class="muted">Theo dõi đã gửi, lỗi, khách nhắn lại để chăm sóc tiếp.</span></div>
  </div></div>`;

function editor(cp, onDone) {
  cp ||= { filter: { accountId: window.__acc || zaloAccounts()[0]?.id, tagIds: [], kind: "personal", match: "any", q: "" }, perHour: 15, imageIds: [] };
  let imgs = [...(cp.imageIds || [])];
  store.tags({ fresh: true }).then((tags) => {
    const f = cp.filter;
    const m = dialog(cp.id ? "Sửa chiến dịch" : "Tạo chiến dịch", `<form id="cp">
      <label class="field"><span>Tên chiến dịch</span><input name="name" maxlength="100" value="${esc(cp.name || "")}" placeholder="vd: Chúc Tết khách đã chốt 2026" required></label>
      <h4>1. Người nhận</h4>
      <div class="zp-2"><label class="field"><span>Gửi từ tài khoản</span>${accSelect("cp-acc", f.accountId)}</label>
        <label class="field"><span>Loại</span><select name="kind"><option value="personal">Cá nhân</option><option value="group" ${f.kind === "group" ? "selected" : ""}>Nhóm</option><option value="all" ${f.kind === "all" ? "selected" : ""}>Cả hai</option></select></label></div>
      <p class="zd-lbl">Thẻ (bỏ trống = toàn bộ danh bạ của tài khoản)</p>
      <div class="zd-tagpick">${tags.map((t) => `<label class="zm-tag"><input type="checkbox" value="${esc(t.id)}" ${f.tagIds.includes(t.id) ? "checked" : ""}>${tagChip(t)}<small class="muted">${t.count}</small></label>`).join("") || `<span class="muted">Chưa có thẻ.</span>`}</div>
      <div class="zp-2"><label class="field"><span>Khớp thẻ</span><select name="match"><option value="any">Có bất kỳ thẻ nào đã chọn</option><option value="all" ${f.match === "all" ? "selected" : ""}>Có đủ mọi thẻ đã chọn</option></select></label>
        <label class="field"><span>Tên chứa (tuỳ chọn)</span><input name="q" maxlength="60" value="${esc(f.q || "")}"></label></div>
      <div class="zm-aud"><button type="button" class="sm" id="cp-aud">${ico("users")} Xem người nhận</button><span class="muted" id="cp-aud-n"></span></div>
      <h4>2. Nội dung</h4>
      <textarea name="text" rows="5" maxlength="3000" placeholder="{Dạ em chào|Em chào} {{ten}} ạ, bên em vừa ra mẫu áo mới…">${esc(cp.text || "")}</textarea>
      <p class="hint">{{ten}} = tên người nhận · {a|b|c} = chọn ngẫu nhiên một câu để mỗi tin khác nhau (giảm bị Zalo đánh dấu spam).</p>
      <div class="zs-imgs" id="cp-imgs"></div><button type="button" class="sm" id="cp-pick">${ico("image")} Ảnh kèm (tối đa 5)</button>
      <h4>3. Nhịp gửi an toàn</h4>
      <label class="field"><span>Tối đa <b id="cp-ph-v">${cp.perHour}</b> tin mỗi giờ (mỗi tài khoản)</span><input type="range" name="perHour" min="1" max="30" value="${cp.perHour}"></label>
      <p class="muted">Giới hạn cứng: 30 tin/giờ, 150 tin/ngày mỗi tài khoản; tin cách nhau ngẫu nhiên; lỗi 3 lần liên tiếp thì tự dừng. App phải đang mở để gửi. Nên gửi cho khách đã từng nhắn hoặc đã là bạn bè.</p>
    </form>`, { cls: "zd-wide", foot: `<button type="button" data-close>Huỷ</button><button type="button" class="primary" id="cp-ok">Lưu chiến dịch</button>` });
    const body = () => { const fd = Object.fromEntries(new FormData(m.querySelector("#cp"))); return { ...fd, id: cp.id, accountId: m.querySelector("#cp-acc").value, tagIds: [...m.querySelectorAll(".zm-tag input:checked")].map((x) => x.value), imageIds: imgs }; };
    const drawImgs = () => { m.querySelector("#cp-imgs").innerHTML = imgs.map((id) => `<img class="zs-thumb" src="/api/zcrm/library/${esc(id)}/file" alt="">`).join(""); };
    drawImgs();
    m.oninput = (e) => { if (e.target.name === "perHour") m.querySelector("#cp-ph-v").textContent = e.target.value; };
    m.querySelector("#cp-pick").onclick = () => { const keep = body(); pickLibrary({ selected: imgs, onPick: (items) => editor({ ...cp, ...keep, filter: { ...cp.filter, ...keep, accountId: keep.accountId }, imageIds: items.slice(0, 5).map((x) => x.id) }, onDone) }); };
    m.querySelector("#cp-aud").onclick = async () => {
      try { const r = await api("POST", "/api/zcrm/campaigns/audience", body()); m.querySelector("#cp-aud-n").innerHTML = `<b>${r.total}</b> người nhận${r.total ? `: ${r.sample.slice(0, 8).map((x) => esc(x.name)).join(", ")}${r.total > 8 ? "…" : ""}` : ""}`; }
      catch (err) { toast(err.message, "bad"); }
    };
    m.querySelector("#cp-ok").onclick = async (e) => {
      e.target.disabled = true;
      try { const r = await api("POST", "/api/zcrm/campaigns", body()); toast(`Đã lưu: ${r.total} người nhận. Bấm Bắt đầu để gửi.`, "ok"); closeModal(); onDone(); }
      catch (err) { toast(err.message, "bad"); e.target.disabled = false; }
    };
  });
}

async function detail(id) {
  const cp = await api("GET", `/api/zcrm/campaigns/${id}`);
  dialog(`Chiến dịch: ${esc(cp.name)}`, `<p class="muted">${esc(accLabel(cp.accountId))} · ${cp.sent}/${cp.total} đã gửi · ${cp.replied} khách nhắn lại · ${cp.failed} lỗi</p>
    <table class="zs-table"><thead><tr><th>Người nhận</th><th>Trạng thái</th><th>Lúc</th><th>Ghi chú</th></tr></thead><tbody>
    ${cp.targets.map((t) => `<tr><td>${esc(t.name)}${t.group ? ` <span class="pill">Nhóm</span>` : ""}</td><td>${T_STATUS[t.status] || t.status}${t.replied ? ` <span class="pill ok">Đã nhắn lại</span>` : ""}</td><td>${t.at ? fmtDate(t.at) : ""}</td><td class="muted">${esc(t.error || "")}</td></tr>`).join("")}</tbody></table>`, { cls: "zd-wide" });
}

export async function renderCampaigns(root) {
  clearTimeout(timer);
  const list = await api("GET", "/api/zcrm/campaigns");
  root.innerHTML = `<div class="zm"><div class="zm-head"><div><h2>Chiến dịch Remarketing</h2><p class="muted">Tiếp cận đúng tệp khách hàng, lan toả thông điệp và tăng cơ hội chuyển đổi.</p></div>
      <button type="button" class="primary" data-new>${ico("plus")} Tạo chiến dịch</button></div>
    ${list.length ? `<table class="zs-table"><thead><tr><th>Chiến dịch</th><th>Tài khoản</th><th>Trạng thái</th><th>Tiến độ</th><th class="num">Nhắn lại</th><th>Hành động</th></tr></thead><tbody>
      ${list.map((c) => { const [l, k] = STATUS[c.status] || [c.status, ""]; const pct = c.total ? Math.round(((c.sent + c.failed + c.skipped) / c.total) * 100) : 0; return `<tr>
        <td><b>${esc(c.name)}</b><div class="muted">${c.perHour} tin/giờ · tạo ${fmtDate(c.createdAt)}</div>${c.error ? `<div class="err">${esc(c.error)}</div>` : ""}</td>
        <td>${esc(accLabel(c.accountId))}</td><td><span class="pill ${k}">${l}</span>${c.status === "running" && c.nextAt ? `<div class="muted">tin kế: ${new Date(c.nextAt).toLocaleTimeString("vi-VN")}</div>` : ""}</td>
        <td><div class="zm-bar"><span style="width:${pct}%"></span></div><span class="muted">${c.sent}/${c.total} đã gửi${c.failed ? ` · ${c.failed} lỗi` : ""}</span></td><td class="num">${c.replied}</td>
        <td class="zs-acts">${c.status === "running" ? `<button type="button" class="sm" data-act="pause" data-id="${c.id}">Tạm dừng</button>` : c.pending ? `<button type="button" class="sm primary" data-act="start" data-id="${c.id}" data-n="${c.pending}">Bắt đầu</button>` : ""}
          ${c.failed && c.status !== "running" ? `<button type="button" class="sm" data-act="retry" data-id="${c.id}">Gửi lại lỗi</button>` : ""}
          <button type="button" class="sm ghost" data-view="${c.id}">Chi tiết</button>
          ${c.status !== "running" ? `<button type="button" class="sm ghost" data-edit="${c.id}" aria-label="Sửa">${ico("pen")}</button><button type="button" class="sm ghost" data-del="${c.id}" aria-label="Xoá">${ico("trash")}</button>` : ""}</td></tr>`; }).join("")}
      </tbody></table>` : intro()}
    ${list.length ? "" : `<button type="button" class="primary zm-cta" data-new>${ico("plus")} Tạo chiến dịch</button>`}</div>`;
  const again = () => renderCampaigns(root);
  root.onclick = async (e) => {
    const d = (k) => e.target.closest(`[data-${k}]`);
    try {
      if (d("new")) return editor(null, again);
      if (d("view")) return detail(d("view").dataset.view);
      if (d("edit")) { const c = await api("GET", `/api/zcrm/campaigns/${d("edit").dataset.edit}`); return editor(c, again); }
      if (d("del") && confirm("Xoá chiến dịch này?")) { await api("DELETE", `/api/zcrm/campaigns/${d("del").dataset.del}`); return again(); }
      const a = d("act");
      if (a) {
        if (a.dataset.act === "start" && !confirm(`Bắt đầu gửi tới ${a.dataset.n} người nhận? App sẽ gửi dần theo nhịp đã chọn, bạn tạm dừng được bất cứ lúc nào.`)) return;
        await api("POST", `/api/zcrm/campaigns/${a.dataset.id}/${a.dataset.act}`);
        toast({ start: "Đã bắt đầu gửi", pause: "Đã tạm dừng", retry: "Đã đưa các tin lỗi vào hàng chờ" }[a.dataset.act], "ok");
        return again();
      }
    } catch (err) { toast(err.message, "bad"); }
  };
  // Đang có chiến dịch chạy: làm mới tiến độ mỗi 15 giây khi màn này còn mở.
  if (list.some((c) => c.status === "running")) timer = setTimeout(() => { if (root.isConnected && root.closest(".tab.active") && !document.querySelector("#modal-host.open")) again(); else timer = setTimeout(again, 15000); }, 15000);
}
