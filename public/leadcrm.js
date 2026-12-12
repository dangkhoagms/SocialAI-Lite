/* Khách hàng (Lead) B2B + Não săn khách: tìm cửa hàng trên Google Maps / Fanpage, theo dõi từng khách tới khi chốt. */
const { $, api, esc, toast, modal, closeModal } = window.__app;

const f = { status: "open", q: "", area: "", source: "", due: false };
const STAGE_TONE = { new: "info", contacted: "", interested: "warn", won: "ok", lost: "bad", skipped: "unknown" };
const SRC = { gmaps: "Google Maps", fbpage: "Fanpage", manual: "Tự thêm" };
let B = null, timer = null, runPoll = null, preview = null;

const opt = (v, l, cur) => `<option value="${esc(v)}" ${v === cur ? "selected" : ""}>${esc(l)}</option>`;
const ext = (href, label) => `<a href="${esc(href)}" target="_blank" rel="noopener">${esc(label)}<svg class="ico" aria-hidden="true"><use href="/icons.svg#i-external"/></svg></a>`;
const query = () => new URLSearchParams(Object.entries({ ...f, due: f.due ? "1" : "" }).filter(([, v]) => v)).toString();
const act = async (fn, ok) => { try { const r = await fn(); if (ok) toast(ok, "ok"); return r; } catch (e) { toast(e.message, "bad"); return null; } };

function brainCard(b) {
  const empty = !b.product;
  return `<div class="card lc-brain">
    <div class="lc-h"><b>Não săn khách</b><span class="grow"></span>
      <button class="sm" id="lc-edit">Sửa não</button>
      <button class="sm primary" id="lc-run" ${b.runs[0]?.status === "running" ? "disabled" : ""}>${b.runs[0]?.status === "running" ? `<span class="spin"></span> Đang quét ${esc(b.runs[0].area)}…` : `Chạy não${b.next ? `: ${esc(b.next.name)}` : ""}`}</button>
    </div>
    <dl class="lc-dl">
      <dt>Mình bán</dt><dd>${empty ? `<span class="warn-t">chưa điền — bấm "Sửa não"</span>` : esc(b.product)}</dd>
      <dt>Khách nhắm tới</dt><dd>${esc(b.customer)}</dd>
      <dt>Từ khoá</dt><dd>${b.queries.map((q) => `<span class="pill">${esc(q)}</span>`).join(" ")}</dd>
    </dl>
    ${runLine(b.runs[0])}
    <div class="lc-sub">Việc hôm nay</div>
    <ul class="lc-todo">${b.today.map((t) => `<li>${esc(t.text)} ${t.kind === "scan" ? `<button class="sm ghost" data-scan="${esc(t.area)}">Quét</button>` : t.kind === "setup" ? `<button class="sm ghost" data-edit>Điền</button>` : `<button class="sm ghost" data-todo="${esc(t.kind)}">Xem</button>`}</li>`).join("") || `<li class="muted">Không có việc gấp.</li>`}</ul>
    <div class="lc-sub">Não học được</div>
    <ul class="lc-lessons">${b.lessons.map((l) => `<li>${esc(l)}</li>`).join("")}</ul>
  </div>`;
}

function runLine(r) {
  if (!r) return "";
  if (r.status === "running") return `<div class="lc-run muted"><span class="spin"></span> Đang quét <b>${esc(r.area)}</b>: đã thấy ${r.found} nơi…</div>`;
  if (r.status === "failed") return `<div class="lc-run bad-t">Lượt quét ${esc(r.area)} lỗi: ${esc(r.error || "")}</div>`;
  const rej = Object.entries(r.rejected || {}).map(([k, v]) => `${k} ${v}`).join(" · ");
  return `<div class="lc-run muted">Lần quét gần nhất: <b>${esc(r.area)}</b> — thấy ${r.found} nơi, <b>thêm ${r.added} khách mới</b>${rej ? ` · đã loại: ${esc(rej)}` : ""}</div>`;
}

function areasCard(b) {
  return `<div class="card lc-areas">
    <div class="lc-h"><b>Khu vực</b><span class="muted">${b.areas.filter((a) => a.status === "Đủ số").length}/${b.areas.length} đủ số · mục tiêu ${b.target}/khu vực</span></div>
    <div class="lc-arealist">${b.areas.map((a) => `<div class="lc-area ${b.next?.name === a.name ? "is-next" : ""}">
      <button class="ghost sm lc-aname" data-area="${esc(a.name)}" title="Xem khách ở ${esc(a.name)}">${esc(a.name)}</button>
      <span class="lc-bar"><i style="width:${Math.min(100, Math.round((a.count / a.target) * 100))}%"></i></span>
      <span class="lc-n">${a.count}/${a.target}</span>
      <span class="pill ${a.status === "Đủ số" ? "ok" : a.status === "Đang quét" ? "warn" : ""}">${a.status}</span>
      <button class="sm ghost" data-scan="${esc(a.name)}" title="Quét Google Maps khu vực này">Quét</button>
    </div>`).join("")}</div>
  </div>`;
}

function searchCard() {
  return `<details class="card lc-search" ${preview ? "open" : ""}>
    <summary><b>Tìm thử trên Google Maps</b> <span class="muted">— xem trước rồi chọn khách để lưu</span></summary>
    <div class="row" style="margin-top:10px">
      <input class="grow" id="lc-sq" placeholder='vd "minimart Dĩ An", "tiệm đồ ăn vặt Ninh Kiều"' value="${esc(preview?.q || "")}">
      <select id="lc-sa" aria-label="Gắn vào khu vực"><option value="">Khu vực…</option>${B.areas.map((a) => opt(a.name, a.name, preview?.area || "")).join("")}</select>
      <button class="primary" id="lc-sgo">Tìm</button>
    </div>
    <div id="lc-sres">${previewHtml()}</div>
  </details>`;
}

function previewHtml() {
  if (!preview) return "";
  if (preview.loading) return `<p class="muted"><span class="spin"></span> Đang tìm trên Google Maps…</p>`;
  const rej = Object.entries(preview.rejected || {}).map(([k, v]) => `${k} ${v}`).join(" · ");
  return `<p class="muted">Thấy ${preview.found} nơi · giữ ${preview.results.length}${rej ? ` · đã loại: ${esc(rej)}` : ""}</p>
    ${preview.results.length ? `<table class="lc-table"><thead><tr><th><input type="checkbox" id="lc-sall" checked aria-label="Chọn tất cả"></th><th>Cửa hàng</th><th>SĐT</th><th>Map</th></tr></thead><tbody>
    ${preview.results.map((r, i) => `<tr><td><input type="checkbox" data-pick="${i}" checked></td><td><b>${esc(r.name)}</b><div class="muted">${esc(r.address)}</div>${r.areaWarn ? `<div class="warn-t">${esc(r.areaWarn)}</div>` : ""}</td><td>${esc(r.phone)}</td><td>${ext(r.mapLink, "Map")}</td></tr>`).join("")}
    </tbody></table><div class="row" style="margin-top:8px"><button class="primary" id="lc-ssave">Lưu khách đã chọn</button></div>` : ""}`;
}

function leadRow(l) {
  const tel = l.phone ? `<a href="tel:${esc(l.phone)}">${esc(l.phone)}</a> <a class="lc-zalo" href="https://zalo.me/${esc(l.phone)}" target="_blank" rel="noopener" title="Mở Zalo số này">Zalo</a>` : `<span class="muted">—</span>`;
  const due = l.nextAt && Date.parse(l.nextAt) <= Date.now() + 864e5 - 1 && ["new", "contacted", "interested"].includes(l.status);
  return `<tr data-id="${esc(l.id)}" class="${due ? "is-due" : ""}">
    <td><b>${esc(l.name)}</b><div class="muted">${esc(l.address || l.category || "")}</div>${l.followers ? `<div class="muted">${esc(l.followers)}</div>` : ""}</td>
    <td class="lc-tel">${tel}</td>
    <td>${esc(l.area || "—")}<div><span class="pill">${esc(SRC[l.source] || l.source)}</span></div></td>
    <td><select data-f="status" aria-label="Trạng thái">${Object.entries(B.stageNames).map(([k, v]) => opt(k, v, l.status)).join("")}</select><span class="lc-dot ${STAGE_TONE[l.status]}"></span></td>
    <td><input type="date" data-f="nextAt" value="${esc(l.nextAt || "")}" aria-label="Hẹn gọi lại"></td>
    <td><textarea data-f="note" rows="1" placeholder="Ghi chú: nhu cầu, lý do…" aria-label="Ghi chú">${esc(l.note || "")}</textarea></td>
    <td class="lc-acts">${l.mapLink ? ext(l.mapLink, "Map") : ""} ${l.fbUrl ? ext(l.fbUrl, "FB") : ""} <button class="sm ghost" data-pitch title="AI soạn tin chào hàng">${l.pitch ? "Tin đã soạn" : "Soạn tin"}</button></td>
  </tr>`;
}

async function listHtml() {
  const d = await api("GET", `/api/lead/list?${query()}`);
  const s = B.stages, open = s.new + s.contacted + s.interested;
  const tabs = [["open", `Đang theo (${open})`], ...Object.entries(B.stageNames).map(([k, v]) => [k, `${v} (${s[k] || 0})`]), ["", `Tất cả (${B.total})`]];
  return `<div class="tabs lc-tabs">${tabs.map(([k, l]) => `<button data-st="${k}" class="${f.status === k ? "on" : ""}">${esc(l)}</button>`).join("")}</div>
    <div class="row lc-filters">
      <input type="search" id="lc-q" class="grow" placeholder="Tìm tên, SĐT, địa chỉ, ghi chú…" value="${esc(f.q)}">
      <select id="lc-area" aria-label="Khu vực"><option value="">Mọi khu vực</option>${B.areas.filter((a) => a.count).map((a) => opt(a.name, `${a.name} (${a.count})`, f.area)).join("")}</select>
      <select id="lc-src" aria-label="Nguồn"><option value="">Mọi nguồn</option>${Object.entries(SRC).map(([k, v]) => opt(k, v, f.source)).join("")}</select>
      <label class="muted"><input type="checkbox" id="lc-due" ${f.due ? "checked" : ""}> Đến hạn gọi</label>
      <button class="sm" id="lc-add">+ Thêm khách</button>
      <a class="btn sm ghost" href="/api/lead/export.csv?${query()}" download>Tải CSV</a>
    </div>
    <div class="muted lc-count">${d.total} khách${d.total > d.leads.length ? ` · hiện ${d.leads.length}` : ""}</div>
    ${d.leads.length ? `<div class="lc-scroll"><table class="lc-table lc-leads"><thead><tr><th>Cửa hàng</th><th>SĐT</th><th>Khu vực · nguồn</th><th>Trạng thái</th><th>Hẹn gọi lại</th><th>Ghi chú</th><th></th></tr></thead><tbody>${d.leads.map(leadRow).join("")}</tbody></table></div>`
      : `<div class="empty big">${B.total ? "Không có khách khớp bộ lọc." : "Chưa có khách. Điền não rồi bấm \"Chạy não\" để quét khu vực đầu tiên, hoặc tìm thử trên Google Maps ở trên."}</div>`}`;
}

async function render() {
  const root = $("#lead-root");
  if (!root) return;
  try { B = await api("GET", "/api/lead/brain"); } catch (e) { root.innerHTML = `<div class="alert err">${esc(e.message)}</div>`; return; }
  let list;
  try { list = await listHtml(); } catch (e) { list = `<div class="alert err">${esc(e.message)}</div>`; }
  const focus = document.activeElement?.id;
  root.innerHTML = `
    <p class="muted">Tìm cửa hàng làm khách (minimart, đại lý…) trên <b>Google Maps</b> và <b>Fanpage</b>, rồi theo từng khách tới khi chốt. Não nhớ mình bán gì, quét lần lượt từng khu vực, bỏ chuỗi lớn và khách trùng, và học từ kết quả bạn ghi lại. Tool chỉ đọc dữ liệu công khai; gọi hay nhắn khách là bạn làm.</p>
    <div class="lc-top">${brainCard(B)}${areasCard(B)}</div>
    ${searchCard()}
    <div class="card lc-list">${list}</div>`;
  bind(root);
  if (focus && $(`#${focus}`, root)) { const el = $(`#${focus}`, root); el.focus(); if (el.setSelectionRange) el.setSelectionRange(el.value.length, el.value.length); }
  if (B.runs[0]?.status === "running") pollRun(B.runs[0].id);
}

function pollRun(rid) {
  clearTimeout(runPoll);
  runPoll = setTimeout(async () => {
    const r = await api("GET", `/api/lead/runs/${rid}`).catch(() => null);
    if (r?.status === "running") { const el = $(".lc-run"); if (el) el.innerHTML = `<span class="spin"></span> Đang quét <b>${esc(r.area)}</b>: đã thấy ${r.found} nơi…`; pollRun(rid); return; }
    if (r?.status === "done") toast(`${r.area}: thêm ${r.added} khách mới`, "ok");
    if (r?.status === "failed") toast(r.error || "lượt quét lỗi", "bad");
    render();
  }, 4000);
}

async function runBrain(area) {
  const r = await act(() => api("POST", "/api/lead/brain/run", area ? { area } : {}));
  if (r) { toast(`Đang quét ${r.area} (${r.queries.length} từ khoá)`, "ok"); render(); }
}

function editBrain() {
  const areas = B.areas.map((a) => [a.name, a.target !== B.target ? a.target : "", a.aliases.join(", ")].join(" | ").replace(/( \| )+$/, "")).join("\n");
  const m = modal(`<h3>Não săn khách</h3>
    <div class="lc-form">
      <label>Mình bán gì <span class="muted">(AI dùng để soạn tin chào hàng)</span><textarea id="b-product" rows="2" placeholder="vd: Đồ ăn vặt Hàn Quốc, soju, rong biển — giao sỉ cho cửa hàng, chiết khấu 15–25%">${esc(B.product)}</textarea></label>
      <label>Khách nhắm tới<input id="b-customer" value="${esc(B.customer)}"></label>
      <label>Từ khoá tìm <span class="muted">(mỗi dòng một mẫu, {area} = tên khu vực)</span><textarea id="b-queries" rows="3">${esc(B.queries.join("\n"))}</textarea></label>
      <label>Tên phải có một trong các chữ <span class="muted">(để trống = không lọc)</span><textarea id="b-include" rows="2">${esc(B.include.join(", "))}</textarea></label>
      <label><input type="checkbox" id="b-grocery" ${B.skipGrocery ? "checked" : ""}> Bỏ tiệm tạp hoá</label>
      <label>Chuỗi lớn — loại bỏ<textarea id="b-chains" rows="2">${esc(B.chains.join(", "))}</textarea></label>
      <label>Ngành không phải khách — loại bỏ<textarea id="b-deny" rows="2">${esc(B.deny.join(", "))}</textarea></label>
      <div class="row"><label>Mục tiêu mỗi khu vực<input id="b-target" type="number" min="1" value="${B.target}" style="width:90px"></label><label>Gọi lại sau (ngày)<input id="b-fu" type="number" min="1" value="${B.followUpDays}" style="width:90px"></label></div>
      <label>Hàng đợi khu vực <span class="muted">(theo thứ tự quét; mỗi dòng: Tên | mục tiêu riêng | tên khác)</span><textarea id="b-areas" rows="8">${esc(areas)}</textarea></label>
      <label>Mẫu tin chào hàng <span class="muted">(tuỳ chọn)</span><textarea id="b-pitch" rows="3" placeholder="Em chào anh/chị, bên em chuyên…">${esc(B.pitch)}</textarea></label>
    </div>
    <div class="row" style="justify-content:flex-end;margin-top:12px"><button id="b-cancel">Huỷ</button><button class="primary" id="b-save">Lưu não</button></div>`);
  $("#b-cancel", m).onclick = closeModal;
  $("#b-save", m).onclick = async () => {
    const v = (id) => $(id, m).value;
    const r = await act(() => api("PUT", "/api/lead/brain", { product: v("#b-product"), customer: v("#b-customer"), queries: v("#b-queries").split("\n"), include: v("#b-include").split(","), skipGrocery: $("#b-grocery", m).checked, chains: v("#b-chains").split(","), deny: v("#b-deny").split(","), target: v("#b-target"), followUpDays: v("#b-fu"), areas: v("#b-areas"), pitch: v("#b-pitch") }), "Đã lưu não");
    if (r) { closeModal(); render(); }
  };
}

function addLead() {
  const m = modal(`<h3>Thêm khách</h3><div class="lc-form">
    <label>Tên cửa hàng<input id="a-name"></label><label>SĐT<input id="a-phone"></label><label>Địa chỉ<input id="a-addr"></label>
    <label>Khu vực<select id="a-area"><option value="">—</option>${B.areas.map((a) => opt(a.name, a.name, "")).join("")}</select></label><label>Ghi chú<textarea id="a-note" rows="2"></textarea></label></div>
    <div class="row" style="justify-content:flex-end;margin-top:12px"><button id="a-cancel">Huỷ</button><button class="primary" id="a-save">Thêm</button></div>`);
  $("#a-cancel", m).onclick = closeModal;
  $("#a-save", m).onclick = async () => {
    const r = await act(() => api("POST", "/api/lead", { name: $("#a-name", m).value, phone: $("#a-phone", m).value, address: $("#a-addr", m).value, area: $("#a-area", m).value, note: $("#a-note", m).value }), "Đã thêm khách");
    if (r) { closeModal(); render(); }
  };
}

async function showPitch(lid, force) {
  const row = await api("GET", `/api/lead/list?status=&limit=2000`).then((d) => d.leads.find((l) => l.id === lid));
  let text = row?.pitch || "";
  const m = modal(`<h3>Tin chào hàng · ${esc(row?.name || "")}</h3><p class="muted">AI soạn theo Não. Chỉnh rồi copy gửi qua Zalo${row?.phone ? ` (${esc(row.phone)})` : ""}. Tool không tự gửi.</p>
    <textarea id="p-text" rows="6" style="width:100%">${esc(text)}</textarea>
    <div class="row" style="justify-content:flex-end;margin-top:10px"><button id="p-ai">${text ? "AI viết lại" : "AI soạn"}</button><button id="p-save">Lưu</button>${row?.phone ? `<a class="btn" href="https://zalo.me/${esc(row.phone)}" target="_blank" rel="noopener">Mở Zalo</a>` : ""}<button class="primary" id="p-copy">Copy</button></div>`);
  const ta = $("#p-text", m);
  const gen = async () => { $("#p-ai", m).disabled = true; ta.value = "AI đang soạn…"; const r = await act(() => api("POST", `/api/lead/${lid}/pitch`)); ta.value = r?.pitch || text; $("#p-ai", m).disabled = false; };
  $("#p-ai", m).onclick = gen;
  $("#p-save", m).onclick = () => act(() => api("PATCH", `/api/lead/${lid}`, { pitch: ta.value }), "Đã lưu");
  $("#p-copy", m).onclick = async () => { await navigator.clipboard.writeText(ta.value).catch(() => {}); toast("Đã copy", "ok"); api("PATCH", `/api/lead/${lid}`, { pitch: ta.value }).catch(() => {}); };
  if (!text || force) gen();
}

function bind(root) {
  $("#lc-edit", root).onclick = editBrain;
  root.querySelectorAll("[data-edit]").forEach((b) => (b.onclick = editBrain));
  $("#lc-run", root).onclick = () => runBrain("");
  root.querySelectorAll("[data-scan]").forEach((b) => (b.onclick = () => runBrain(b.dataset.scan)));
  root.querySelectorAll("[data-area]").forEach((b) => (b.onclick = () => { f.area = b.dataset.area; f.status = ""; render(); }));
  root.querySelectorAll("[data-todo]").forEach((b) => (b.onclick = () => { Object.assign(f, { area: "", q: "", source: "" }); if (b.dataset.todo === "due") { f.due = true; f.status = "open"; } else if (b.dataset.todo === "fresh") { f.due = false; f.status = "new"; } else { f.due = false; f.status = "contacted"; } render(); }));
  // Tìm thử
  const go = async () => {
    const q = $("#lc-sq", root).value.trim(), area = $("#lc-sa", root).value;
    if (!q) return toast("Nhập từ khoá", "bad");
    preview = { q, area, loading: true };
    $("#lc-sres", root).innerHTML = previewHtml();
    const r = await act(() => api("POST", "/api/lead/maps-search", { q, area }));
    preview = r ? { ...r, area } : null;
    render();
  };
  $("#lc-sgo", root).onclick = go;
  $("#lc-sq", root).onkeydown = (e) => { if (e.key === "Enter") go(); };
  const all = $("#lc-sall", root);
  if (all) all.onchange = () => root.querySelectorAll("[data-pick]").forEach((c) => (c.checked = all.checked));
  const save = $("#lc-ssave", root);
  if (save) save.onclick = async () => {
    const picked = [...root.querySelectorAll("[data-pick]:checked")].map((c) => preview.results[Number(c.dataset.pick)]);
    if (!picked.length) return toast("Chưa chọn khách nào", "bad");
    const r = await act(() => api("POST", "/api/lead/save-results", { results: picked, area: preview.area }));
    if (r) { toast(`Đã lưu ${r.added} khách${r.skipped ? `, bỏ ${r.skipped} trùng` : ""}`, "ok"); preview = null; render(); }
  };
  // Danh sách
  root.querySelectorAll("[data-st]").forEach((b) => (b.onclick = () => { f.status = b.dataset.st; f.due = false; render(); }));
  let t;
  $("#lc-q", root).oninput = (e) => { clearTimeout(t); t = setTimeout(() => { f.q = e.target.value.trim(); render(); }, 350); };
  $("#lc-area", root).onchange = (e) => { f.area = e.target.value; render(); };
  $("#lc-src", root).onchange = (e) => { f.source = e.target.value; render(); };
  $("#lc-due", root).onchange = (e) => { f.due = e.target.checked; render(); };
  $("#lc-add", root).onclick = addLead;
  root.querySelectorAll(".lc-leads tr[data-id]").forEach((tr) => {
    const lid = tr.dataset.id;
    tr.querySelectorAll("[data-f]").forEach((el) => {
      el.onchange = async () => {
        const r = await act(() => api("PATCH", `/api/lead/${lid}`, { [el.dataset.f]: el.value }));
        if (r && el.dataset.f === "status") { toast(`${r.name}: ${B.stageNames[r.status]}${r.nextAt ? ` · hẹn ${r.nextAt}` : ""}`, "ok"); render(); }
      };
    });
    const p = tr.querySelector("[data-pitch]");
    if (p) p.onclick = () => showPitch(lid);
  });
}

window.__leadcrm = {
  onTab(tab) {
    clearInterval(timer);
    clearTimeout(runPoll);
    if (tab !== "lead") return;
    render();
    timer = setInterval(() => { if (!document.activeElement?.matches("textarea, input, select") && !document.querySelector("#modal-host.open")) render(); }, 30_000);
  },
};
