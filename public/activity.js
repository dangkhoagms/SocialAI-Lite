/* Lịch sử hoạt động: xem lại mọi việc tool đã làm ra bên ngoài, và ai làm (AI hay bạn). */
const { $, api, esc } = window.__app;

const BY = { ai: ["AI tự làm", "ai"], duyet: ["Bạn duyệt", "duyet"], tay: ["Bạn tự làm", "tay"], lich: ["Theo lịch", "lich"], "he-thong": ["Hệ thống", "sys"], claude: ["Claude", "ai"] };
const TYPE = { comment: "Bình luận", reply: "Trả lời khách", post: "Đăng bài", join: "Xin vào nhóm", dm: "Nhắn tin", approve: "Duyệt", reject: "Bỏ qua" };
const STATUS = { ok: ["Xong", "ok"], failed: ["Lỗi", "bad"], pending: ["Chờ duyệt", "warn"] };
const f = { days: "7", by: "", type: "", status: "", accountId: "", q: "" };
const PAGE = 100;
let shown = PAGE, timer = null;

const when = (iso) => {
  const d = new Date(iso);
  const sameDay = d.toDateString() === new Date().toDateString();
  return sameDay ? d.toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" }) : d.toLocaleString("vi-VN", { hour: "2-digit", minute: "2-digit", day: "2-digit", month: "2-digit" });
};
// Tài khoản lấy từ "Tài khoản đang xem" ở thanh bên (một nguồn duy nhất cho mọi trang).
const query = () => new URLSearchParams(Object.entries({ ...f, platform: window.__pf || "" }).filter(([, v]) => v)).toString();
const opt = (val, label, cur) => `<option value="${esc(val)}" ${val === cur ? "selected" : ""}>${esc(label)}</option>`;

function row(r) {
  const [byLabel, byCls] = BY[r.by] || [r.by, "sys"];
  const [stLabel, stCls] = STATUS[r.status] || [r.status, ""];
  const where = r.url && /^https?:/.test(r.url)
    ? `<a href="${esc(r.url)}" target="_blank" rel="noopener">${esc(r.target || "mở")}<svg class="ico" aria-hidden="true"><use href="/icons.svg#i-external"/></svg></a>`
    : esc(r.target || "—");
  return `<li class="act-row ${r.status === "failed" ? "is-failed" : ""}">
    <time title="${esc(new Date(r.at).toLocaleString("vi-VN"))}">${when(r.at)}</time>
    <div class="act-main">
      <div class="act-head"><span class="act-by by-${byCls}">${byLabel}</span><b>${esc(TYPE[r.type] || r.type)}</b><span class="muted">${esc(r.account || "")}</span><span class="muted">→ ${where}</span><span class="pill ${stCls}">${stLabel}</span></div>
      ${r.text ? `<div class="act-text">${esc(r.text)}</div>` : ""}
      ${r.note ? `<div class="muted act-note">${esc(r.note)}</div>` : ""}
      ${r.error ? `<div class="act-err">${esc(r.error)}</div>` : ""}
    </div>
  </li>`;
}

async function render() {
  const root = $("#act-root");
  if (!root) return;
  f.accountId = window.__acc || "";
  let data;
  try { data = await api("GET", `/api/activity?${query()}&limit=${shown}`); } catch (e) { root.innerHTML = `<div class="alert err">${esc(e.message)}</div>`; return; }
  const s = data.summary || {};
  const keepFocus = document.activeElement?.id === "act-q";
  root.innerHTML = `
    <p class="muted">Mọi việc tool đã làm ra bên ngoài: bình luận, trả lời khách, đăng bài, xin vào nhóm, nhắn tin. Mỗi dòng ghi rõ <b>AI tự làm</b> hay <b>bạn</b> làm. Sổ này lưu lâu dài, không bị xoá bớt như Nhật ký.</p>
    <div class="act-stats">
      <div class="card"><span class="muted">Hôm nay</span><b>${s.today || 0}</b><span class="muted">việc</span></div>
      <div class="card"><span class="muted">AI tự làm hôm nay</span><b>${s.todayAi || 0}</b><span class="muted">việc</span></div>
      <div class="card ${s.todayFailed ? "warn" : ""}"><span class="muted">Lỗi hôm nay</span><b>${s.todayFailed || 0}</b><span class="muted">việc</span></div>
    </div>
    <div class="act-filters">
      <select id="act-days" aria-label="Khoảng thời gian">${opt("1", "Hôm nay", f.days)}${opt("7", "7 ngày", f.days)}${opt("30", "30 ngày", f.days)}${opt("", "Tất cả", f.days)}</select>
      <select id="act-by" aria-label="Ai làm">${opt("", "Ai làm: tất cả", f.by)}${Object.entries(BY).map(([k, [l]]) => opt(k, l, f.by)).join("")}</select>
      <select id="act-type" aria-label="Loại việc">${opt("", "Mọi loại việc", f.type)}${Object.entries(TYPE).map(([k, l]) => opt(k, l, f.type)).join("")}</select>
      <select id="act-status" aria-label="Kết quả">${opt("", "Mọi kết quả", f.status)}${Object.entries(STATUS).map(([k, [l]]) => opt(k, l, f.status)).join("")}</select>
      <input id="act-q" type="search" placeholder="Tìm nội dung, nhóm, khách…" value="${esc(f.q)}">
      <a class="btn sm ghost" href="/api/activity/export.csv?${query()}" download><svg class="ico" aria-hidden="true"><use href="/icons.svg#i-download"/></svg> Tải CSV</a>
    </div>
    <div class="muted act-count">${data.total} việc${data.total > data.items.length ? ` · đang hiện ${data.items.length} mới nhất` : ""}</div>
    ${data.items.length ? `<ol class="act-list">${data.items.map(row).join("")}</ol>` : `<div class="empty big">Chưa có việc nào khớp bộ lọc.</div>`}
    ${data.total > data.items.length ? `<button class="sm" id="act-more">Xem thêm</button>` : ""}`;
  const bind = (sel, key) => { const el = $(sel, root); el.onchange = () => { f[key] = el.value; shown = PAGE; render(); }; };
  bind("#act-days", "days"); bind("#act-by", "by"); bind("#act-type", "type"); bind("#act-status", "status");
  const q = $("#act-q", root);
  let t;
  q.oninput = () => { clearTimeout(t); t = setTimeout(() => { f.q = q.value.trim(); shown = PAGE; render(); }, 300); };
  if (keepFocus) { q.focus(); q.setSelectionRange(q.value.length, q.value.length); }
  const more = $("#act-more", root);
  if (more) more.onclick = () => { shown += PAGE; render(); };
}

window.addEventListener("accchange", (e) => { if (e.detail?.via !== "pf" && $(".tab.active[data-tab='activity']")) { shown = PAGE; render(); } });
window.addEventListener("pfchange", () => { if ($(".tab.active[data-tab='activity']")) { shown = PAGE; render(); } });

window.__activity = {
  onTab(tab) {
    clearInterval(timer);
    if (tab !== "activity") return;
    render();
    // Tool đang tự chạy → tự làm mới, trừ khi bạn đang gõ tìm kiếm.
    timer = setInterval(() => { if (document.activeElement?.id !== "act-q") render(); }, 15_000);
  },
};
