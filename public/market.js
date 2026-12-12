/* Radar nhóm: theo dõi bài mới trong nhóm Facebook theo từ khoá → MongoDB → báo cáo thị trường. */
const { state, $, $$, api, esc, toast, modal, closeModal } = window.__app;

const S = { sel: "", view: "report", days: "7", repDays: "1", q: "", statRange: "7", repKind: "", data: { topics: [], mongo: {} } };
const YEAR = new Date().getFullYear();
let timer = null;

const fbAccs = () => (state.accounts || []).filter((a) => a.platform === "facebook");
const ago = (iso) => {
  if (!iso) return "chưa quét";
  const m = Math.round((Date.now() - Date.parse(iso)) / 60000);
  return m < 1 ? "vừa xong" : m < 60 ? `${m} phút trước` : m < 1440 ? `${Math.round(m / 60)} giờ trước` : new Date(iso).toLocaleDateString("vi-VN");
};
const dmy = (day) => (day ? day.split("-").reverse().slice(0, 2).join("/") : "");
const sel = () => S.data.topics.find((t) => t.id === S.sel);

/* --------------------------- báo cáo (## / - / [n]) --------------------------- */
function reportHtml(rep) {
  const ref = (n) => rep.refs?.find((r) => r.n === Number(n));
  const inline = (s) => esc(s)
    .replace(/\*\*(.+?)\*\*/g, "<b>$1</b>")
    .replace(/\[(\d+)\]/g, (m, n) => { const r = ref(n); return r ? `<a class="mk-ref" href="${esc(r.url)}" target="_blank" rel="noopener" title="${esc(`${r.author || ""}${r.groupName ? " · " + r.groupName : ""}`)}">${n}</a>` : m; });
  let html = "", open = false;
  for (const line of String(rep.text || "").split("\n")) {
    const l = line.trim();
    if (!l) continue;
    if (/^#{1,3} /.test(l)) { if (open) { html += "</ul>"; open = false; } html += `<h4>${inline(l.replace(/^#+ /, ""))}</h4>`; }
    else if (/^[-*•] /.test(l)) { if (!open) { html += "<ul>"; open = true; } html += `<li>${inline(l.replace(/^[-*•] /, ""))}</li>`; }
    else { if (open) { html += "</ul>"; open = false; } html += `<p>${inline(l)}</p>`; }
  }
  return html + (open ? "</ul>" : "");
}

/* --------------------------------- khung trang -------------------------------- */
function topicCard(t) {
  const p = t.progress;
  return `<button type="button" class="mk-topic ${t.id === S.sel ? "on" : ""}" data-tid="${t.id}">
    <span class="mk-topic-top"><b>${esc(t.name)}</b>${t.auto ? `<span class="pill ok">Tự quét ${t.everyHours}h</span>` : ""}</span>
    <span class="mk-kws">${t.keywords.map((k) => `<span class="chip">${esc(k)}</span>`).join("")}</span>
    <span class="muted">${t.groups.length ? `${t.groups.length} nhóm` : "Toàn Facebook"} · ${p ? `đang quét ${p.step}/${p.total}` : `quét ${ago(t.lastScanAt)}`}</span>
    ${p ? `<span class="mk-bar"><i style="width:${Math.round((p.step / Math.max(1, p.total)) * 100)}%"></i></span>` : ""}
    ${t.error ? `<span class="mk-err">${esc(t.error)}</span>` : ""}
  </button>`;
}

async function paint() {
  const root = $("#market-root");
  if (!root) return;
  try { S.data = await api("GET", "/api/market"); } catch (e) { root.innerHTML = `<div class="alert err">${esc(e.message)}</div>`; return; }
  if (!sel()) S.sel = S.data.topics[0]?.id || "";
  const m = S.data.mongo || {};
  const t = sel();
  root.innerHTML = `
    <div class="mk-head">
      <p class="muted">Theo dõi bài mới trong các nhóm Facebook theo từ khoá. Tool chỉ đọc (không bình luận, không bấm gì), lưu từng bài vào MongoDB trên máy, rồi AI tổng hợp: hôm nay thị trường bàn gì, cần gì, nhắc tới sản phẩm nào, cơ hội cho bạn.</p>
      <span class="pill ${m.ok ? "ok" : "bad"}" title="${esc(m.url || "")}">${m.ok ? `MongoDB · ${esc(m.db)} · ${m.posts} bài` : `MongoDB lỗi: ${esc(m.error || "")}`}</span>
    </div>
    <div class="mk-layout">
      <aside class="mk-side">
        ${S.data.topics.map(topicCard).join("")}
        <button type="button" class="mk-add" data-act="new"><svg class="ico" aria-hidden="true"><use href="/icons.svg#i-plus"/></svg> Thêm chủ đề theo dõi</button>
      </aside>
      <section class="mk-main">${t ? mainHtml(t) : `<div class="empty big">Thêm một chủ đề (vd từ khoá "vibe code") và chọn các nhóm cần theo dõi.</div>`}</section>
    </div>`;
  if (t) loadView(t);
}

function mainHtml(t) {
  const p = t.progress;
  return `<div class="card">
    <div class="mk-bar-top">
      <h3>${esc(t.name)}</h3><span class="spacer"></span>
      <button type="button" class="sm" data-act="scan" ${p ? "disabled" : ""}><svg class="ico" aria-hidden="true"><use href="/icons.svg#i-refresh"/></svg> ${p ? `Đang quét ${p.step}/${p.total}…` : "Quét ngay"}</button>
      <button type="button" class="sm" data-act="scan-year" ${p ? "disabled" : ""} title="Tìm lại toàn bộ bài đăng trong năm ${YEAR} theo từ khoá của chủ đề (chạy nền, lâu)"><svg class="ico" aria-hidden="true"><use href="/icons.svg#i-calendar"/></svg> Quét cả năm ${YEAR}</button>
      <button type="button" class="sm ghost" data-act="edit"><svg class="ico" aria-hidden="true"><use href="/icons.svg#i-pen"/></svg> Sửa</button>
    </div>
    ${p ? `<div class="mk-prog muted">${esc(p.label)} · đọc ${p.found} bài, ${p.added} bài mới${p.year ? ` · quét cả năm mất khoảng 2–5 phút mỗi lượt, cứ để chạy nền` : ""}</div>` : t.lastScanAt ? `<div class="mk-prog muted">Lần quét cuối ${ago(t.lastScanAt)}: ${t.lastAdded || 0} bài mới${t.auto ? ` · tự quét ${t.everyHours} giờ/lần, quét xong tự viết báo cáo` : ""}</div>` : ""}
    ${t.yearScan ? `<div class="mk-prog muted">Đã quét cả năm ${t.yearScan.year} ${ago(t.yearScan.at)}: đọc ${t.yearScan.found} bài, thêm ${t.yearScan.added} bài mới vào MongoDB${t.yearScan.errors ? ` · ${t.yearScan.errors} lượt lỗi` : ""}</div>` : ""}
    <div class="seg mk-tabs" role="tablist">
      <button type="button" class="${S.view === "report" ? "on" : ""}" data-view="report">Báo cáo</button>
      <button type="button" class="${S.view === "posts" ? "on" : ""}" data-view="posts">Bài đã lưu</button>
      <button type="button" class="${S.view === "stats" ? "on" : ""}" data-view="stats">Thống kê</button>
    </div>
    <div id="mk-view"><div class="muted">Đang tải…</div></div>
  </div>`;
}

async function loadView(t) {
  const box = $("#mk-view");
  if (!box) return;
  try {
    if (S.view === "report") {
      const { items } = await api("GET", `/api/market/reports?topicId=${t.id}&kind=${S.repKind}`);
      const rep = items[0];
      box.innerHTML = `<div class="mk-rep-bar">
          <select id="mk-rep-kind" aria-label="Loại báo cáo">${[["", "Báo cáo thị trường"], ["shorts", "Ý tưởng YouTube Shorts"]].map(([k, l]) => `<option value="${k}" ${k === S.repKind ? "selected" : ""}>${l}</option>`).join("")}</select>
          <select id="mk-rep-days" aria-label="Khoảng thời gian">${[["1", "Hôm nay"], ["3", "3 ngày"], ["7", "7 ngày"], ["30", "30 ngày"], ["90", "90 ngày"], ["year", `Cả năm ${YEAR}`]].map(([k, l]) => `<option value="${k}" ${k === S.repDays ? "selected" : ""}>${l}</option>`).join("")}</select>
          <button type="button" class="sm primary" data-act="report"><svg class="ico" aria-hidden="true"><use href="/icons.svg#i-spark"/></svg> AI tổng hợp</button>
          ${items.length > 1 ? `<select id="mk-rep-old" aria-label="Báo cáo cũ">${items.map((r, i) => `<option value="${i}">${esc(r.range || r.day)} · ${r.postCount} bài</option>`).join("")}</select>` : ""}
        </div>
        <div id="mk-rep">${rep ? repBlock(rep) : `<div class="empty">Chưa có báo cáo. Chọn khoảng thời gian rồi bấm AI tổng hợp.</div>`}</div>`;
      const old = $("#mk-rep-old");
      if (old) old.onchange = () => { $("#mk-rep").innerHTML = repBlock(items[Number(old.value)]); };
    } else if (S.view === "posts") {
      const r = await api("GET", `/api/market/posts?topicId=${t.id}&days=${S.days}&q=${encodeURIComponent(S.q)}&limit=200`);
      box.innerHTML = `<div class="mk-rep-bar">
          <select id="mk-days" aria-label="Đăng trong">${[["1", "Đăng hôm nay"], ["3", "3 ngày"], ["7", "7 ngày"], ["30", "30 ngày"], ["90", "90 ngày"], ["year", `Từ đầu năm ${YEAR}`], ["0", "Tất cả"]].map(([k, l]) => `<option value="${k}" ${k === S.days ? "selected" : ""}>${l}</option>`).join("")}</select>
          <input id="mk-q" type="search" placeholder="Tìm trong bài đã lưu…" value="${esc(S.q)}">
          <span class="muted">${r.total} bài</span>
        </div>
        <ol class="mk-posts">${r.items.map((p) => `<li>
          <div class="mk-post-meta"><b>${esc(p.author || "Ẩn danh")}</b>${p.groupName ? `<span class="muted">trong ${esc(p.groupName)}</span>` : ""}<span class="muted">${p.postedAt ? new Date(p.postedAt).toLocaleString("vi-VN", { hour: "2-digit", minute: "2-digit", day: "2-digit", month: "2-digit" }) : dmy(p.day)}</span>
            ${(p.keywords || []).map((k) => `<span class="chip">${esc(k)}</span>`).join("")}<a href="${esc(p.url)}" target="_blank" rel="noopener">Mở bài <svg class="ico" aria-hidden="true"><use href="/icons.svg#i-external"/></svg></a></div>
          <div class="mk-post-text">${esc(p.text)}</div></li>`).join("") || `<div class="empty">Không có bài nào trong khoảng này.</div>`}</ol>`;
    } else {
      const yr = S.statRange === "year";
      const s = await api("GET", `/api/market/stats?topicId=${t.id}&range=${yr ? "year" : "7"}`);
      // 7 ngày: cột theo ngày; cả năm: cột theo tháng (T1 → tháng hiện tại).
      const days = [];
      if (yr) for (let m = 1; m <= new Date().getMonth() + 1; m++) days.push(`${YEAR}-${String(m).padStart(2, "0")}`);
      else for (let i = 6; i >= 0; i--) { const d = new Date(); d.setDate(d.getDate() - i); days.push(d.toLocaleDateString("sv-SE")); }
      const colLabel = (d) => (yr ? `T${Number(d.slice(5, 7))}` : dmy(d));
      const max = Math.max(1, ...s.byDay.map((x) => x.n));
      const bar = (rows, key) => { const mx = Math.max(1, ...rows.map((x) => x.n)); return rows.map((x) => `<div class="mk-hrow"><span>${esc(x[key])}</span><i style="width:${Math.round((x.n / mx) * 100)}%"></i><b>${x.n}</b></div>`).join("") || `<div class="muted">Chưa có dữ liệu</div>`; };
      box.innerHTML = `<div class="mk-stats">
        <div><h4>Bài theo ${yr ? "tháng" : "ngày"} đăng <select id="mk-stat-range" aria-label="Khoảng thống kê" style="width:auto;margin-left:6px">${[["7", "7 ngày"], ["year", `Cả năm ${YEAR}`]].map(([k, l]) => `<option value="${k}" ${k === S.statRange ? "selected" : ""}>${l}</option>`).join("")}</select></h4><div class="mk-cols">${days.map((d) => { const n = s.byDay.find((x) => x.day === d)?.n || 0; return `<div class="mk-col" title="${n} bài"><b>${n || ""}</b><i style="height:${Math.round((n / max) * 100)}%"></i><span>${colLabel(d)}</span></div>`; }).join("")}</div></div>
        <div><h4>Từ khoá</h4>${bar(s.byKeyword, "keyword")}</div>
        <div><h4>Nhóm sôi nổi nhất</h4>${bar(s.byGroup, "group")}</div>
      </div>`;
    }
  } catch (e) { box.innerHTML = `<div class="alert err">${esc(e.message)}</div>`; }
}

const repBlock = (rep) => `<div class="mk-rep-meta muted">${esc(rep.range || rep.day)} · ${rep.postCount} bài · viết lúc ${new Date(rep.at).toLocaleString("vi-VN")}</div><div class="mk-rep">${reportHtml(rep)}</div>`;

/* ------------------------------- thêm / sửa chủ đề ------------------------------- */
async function editTopic(t) {
  const accs = fbAccs();
  if (!accs.length) return toast("Cần đăng nhập ít nhất một tài khoản Facebook (mục Tài khoản)", "bad");
  const picked = new Map((t?.groups || []).map((g) => [g.id, g]));
  const m = modal(`
    <h3>${t ? "Sửa chủ đề" : "Thêm chủ đề theo dõi"}</h3>
    <label class="field"><span>Từ khoá (cách nhau bằng dấu phẩy, tối đa 6)</span><input id="mt-kw" placeholder="vd: vibe code, vibe coding, cursor ai" value="${esc((t?.keywords || []).join(", "))}"></label>
    <label class="field"><span>Tên chủ đề (không bắt buộc)</span><input id="mt-name" placeholder="vd: Vibe code" value="${esc(t?.name || "")}"></label>
    <label class="field"><span>Đọc bằng tài khoản</span><select id="mt-acc"><option value="">Tự xoay vòng (chia đều các tài khoản)</option>${accs.map((a) => `<option value="${a.id}" ${a.id === t?.accountId ? "selected" : ""}>${esc(a.label)}</option>`).join("")}</select></label>
    <div class="field"><span>Nhóm cần theo dõi <b id="mt-n"></b> <span class="muted">— để trống = tìm trên toàn Facebook</span></span>
      <input id="mt-gq" type="search" placeholder="Lọc nhóm…">
      <div class="mk-glist" id="mt-groups"><div class="muted">Đang tải nhóm bạn đã tham gia…</div></div></div>
    <label class="cv-chk"><input type="checkbox" id="mt-auto" ${t?.auto ? "checked" : ""}> Tự quét mỗi <select id="mt-every" style="width:auto">${[2, 4, 6, 12, 24].map((h) => `<option value="${h}" ${h === (t?.everyHours || 6) ? "selected" : ""}>${h} giờ</option>`).join("")}</select> và tự viết báo cáo khi có bài mới</label>
    <div class="row mt">${t ? `<button type="button" class="ghost" id="mt-del" style="color:#B52A2A">Xoá chủ đề</button>` : ""}<span class="spacer"></span><button type="button" class="ghost" id="mt-cancel">Huỷ</button><button type="button" class="primary" id="mt-save">${t ? "Lưu" : "Thêm & quét ngay"}</button></div>`);
  let groups = [];
  const paintGroups = () => {
    const q = $("#mt-gq", m).value.trim().toLowerCase();
    const list = groups.filter((g) => !q || g.name.toLowerCase().includes(q));
    $("#mt-groups", m).innerHTML = list.map((g) => `<label class="mk-g"><input type="checkbox" value="${esc(g.id)}" ${picked.has(g.id) ? "checked" : ""}><span>${esc(g.name)}</span></label>`).join("") || `<div class="muted">${groups.length ? "Không có nhóm khớp." : "Chưa thấy nhóm nào — mở mục Tài khoản để quét danh sách nhóm."}</div>`;
    $("#mt-n", m).textContent = picked.size ? `(${picked.size} đã chọn)` : "";
  };
  const loadGroups = async () => {
    try { groups = (await api("GET", `/api/accounts/${$("#mt-acc", m).value}/groups?cached=1`)).groups || []; } catch { groups = []; }
    for (const g of picked.values()) if (!groups.some((x) => x.id === g.id)) groups.unshift(g);
    paintGroups();
  };
  $("#mt-acc", m).onchange = loadGroups;
  $("#mt-gq", m).oninput = paintGroups;
  $("#mt-groups", m).onchange = (e) => { const g = groups.find((x) => x.id === e.target.value); if (!g) return; e.target.checked ? picked.set(g.id, { id: g.id, name: g.name }) : picked.delete(g.id); $("#mt-n", m).textContent = picked.size ? `(${picked.size} đã chọn)` : ""; };
  $("#mt-cancel", m).onclick = closeModal;
  if (t) $("#mt-del", m).onclick = async () => {
    if (!confirm(`Xoá chủ đề "${t.name}"? Bài đã lưu trong MongoDB vẫn giữ lại.`)) return;
    await api("DELETE", `/api/market/topics/${t.id}`); closeModal(); S.sel = ""; paint();
  };
  $("#mt-save", m).onclick = async () => {
    const body = { name: $("#mt-name", m).value, keywords: $("#mt-kw", m).value, accountId: $("#mt-acc", m).value, groups: [...picked.values()], auto: $("#mt-auto", m).checked, everyHours: Number($("#mt-every", m).value) };
    try {
      const r = t ? await api("PATCH", `/api/market/topics/${t.id}`, body) : await api("POST", "/api/market/topics", body);
      closeModal();
      S.sel = r.id;
      if (!t) await scan(r.id); else paint();
    } catch (err) { toast(err.message, "bad"); }
  };
  loadGroups();
}

async function scan(tid, year = null) {
  try {
    const r = await api("POST", `/api/market/topics/${tid}/scan`, year ? { year } : undefined);
    toast(year ? `Bắt đầu quét cả năm ${year} (${r.steps} lượt, chạy nền — xem tiến độ ở đây)` : `Bắt đầu quét (${r.steps} lượt đọc, mỗi lượt ~30 giây)`, "info");
  } catch (err) { toast(err.message, "bad"); }
  paint();
}

/* ---------------------------------- sự kiện ---------------------------------- */
async function onClick(e) {
  const tp = e.target.closest("[data-tid]");
  if (tp) { S.sel = tp.dataset.tid; return paint(); }
  const v = e.target.closest("[data-view]");
  if (v) { S.view = v.dataset.view; $$(".mk-tabs button").forEach((b) => b.classList.toggle("on", b === v)); return loadView(sel()); }
  const b = e.target.closest("[data-act]");
  if (!b) return;
  const t = sel();
  if (b.dataset.act === "new") return editTopic(null);
  if (b.dataset.act === "edit" && t) return editTopic(t);
  if (b.dataset.act === "scan" && t) { b.disabled = true; return scan(t.id); }
  if (b.dataset.act === "scan-year" && t) {
    const n = (t.groups.length || 1) * t.keywords.length;
    if (!confirm(`Quét cả năm ${YEAR} cho "${t.name}": tìm lại mọi bài đăng trong năm theo ${t.keywords.length} từ khoá${t.groups.length ? ` ở ${t.groups.length} nhóm` : " trên toàn Facebook"} (${n} lượt, mỗi lượt khoảng 2–5 phút, tổng có thể ${Math.max(1, Math.round((n * 3.5) / 60))} giờ).\n\nTool chỉ đọc, chạy nền; bạn vẫn dùng dashboard bình thường. Bắt đầu?`)) return;
    b.disabled = true;
    return scan(t.id, YEAR);
  }
  if (b.dataset.act === "report" && t) {
    b.disabled = true;
    const label = b.innerHTML;
    b.textContent = "AI đang đọc và tổng hợp…";
    try { await api("POST", `/api/market/topics/${t.id}/report`, { days: S.repDays === "year" ? "year" : Number(S.repDays), kind: S.repKind }); toast("Đã có báo cáo", "ok"); await loadView(t); }
    catch (err) { toast(err.message, "bad"); b.disabled = false; b.innerHTML = label; }
  }
}
function onChange(e) {
  if (e.target.id === "mk-rep-days") S.repDays = e.target.value;
  if (e.target.id === "mk-rep-kind") { S.repKind = e.target.value; loadView(sel()); }
  if (e.target.id === "mk-days") { S.days = e.target.value; loadView(sel()); }
  if (e.target.id === "mk-stat-range") { S.statRange = e.target.value; loadView(sel()); }
}
let qt;
function onInput(e) {
  if (e.target.id === "mk-q") { clearTimeout(qt); qt = setTimeout(() => { S.q = e.target.value.trim(); loadView(sel()).then(() => { const q = $("#mk-q"); q?.focus(); q?.setSelectionRange(q.value.length, q.value.length); }); }, 350); }
}

window.__market = {
  onTab(tab) {
    clearInterval(timer);
    if (tab !== "market") return;
    const root = $("#market-root");
    root.onclick = onClick; root.onchange = onChange; root.oninput = onInput;
    paint();
    // Đang quét thì cập nhật tiến độ.
    timer = setInterval(() => { if (S.data.topics.some((t) => t.progress) && !document.activeElement?.closest?.("#market-root input")) paint(); }, 6000);
  },
};
