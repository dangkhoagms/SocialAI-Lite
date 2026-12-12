/* Thống kê radar: bài đã thu theo radar / chủ đề / ngày, nhóm nhiều bài nhất. Chỉ đọc. */
const { $, api, esc, toast } = window.__app;

const COLORS = { market: "#2C7BDB", threads: "#101010", cover: "#1BAF7E", ig: "#C13584", rivals: "#C27C0E" };
const fmt = (n) => Number(n || 0).toLocaleString("vi-VN");
let data = null;

function bars(rows, color) {
  const max = Math.max(1, ...rows.map((r) => r.count));
  return `<div class="st-bars">${rows.map((r) => `
    <div class="st-bar-row">
      <span class="st-bar-lbl" title="${esc(r.name)}">${esc(r.name)}</span>
      <span class="st-bar-track"><span class="st-bar" style="width:${(r.count / max) * 100}%;background:${typeof color === "function" ? color(r) : color}"></span></span>
      <span class="st-bar-val">${fmt(r.count)}</span>
    </div>`).join("")}</div>`;
}

function trend(d) {
  const totals = d.days.map((_, i) => d.radars.reduce((s, r) => s + r.trend[i], 0));
  const max = Math.max(1, ...totals);
  const cols = d.days.map((day, i) => {
    const segs = d.radars.filter((r) => r.trend[i]).map((r) =>
      `<span class="st-seg" style="height:${(r.trend[i] / max) * 100}%;background:${COLORS[r.key]}" title="${esc(r.label)}: ${fmt(r.trend[i])}"></span>`).join("");
    return `<div class="st-col" title="${day}: ${fmt(totals[i])} bài">
      <span class="st-col-val">${totals[i] ? fmt(totals[i]) : ""}</span>
      <span class="st-stack">${segs}</span>
      <span class="st-col-lbl">${day.slice(8, 10)}/${day.slice(5, 7)}</span>
    </div>`;
  }).join("");
  const legend = d.radars.map((r) => `<span><i style="background:${COLORS[r.key]}"></i>${esc(r.label)}</span>`).join("");
  return `<div class="st-legend">${legend}</div><div class="st-cols">${cols}</div>`;
}

function render() {
  const root = $("#st-root");
  if (!data) { root.innerHTML = `<div class="empty">Đang tải thống kê…</div>`; return; }
  const t = data.totals;
  const kpi = (label, v) => `<div class="st-kpi"><span class="st-kpi-lbl">${label}</span><b>${fmt(v)}</b></div>`;
  const isAnimal = (r) => /động vật/i.test(r.name) ? "#1BAF7E" : "#2C7BDB";
  root.innerHTML = `
    ${data.mongoError ? `<div class="card mb mk-err">MongoDB: ${esc(data.mongoError)}</div>` : ""}
    <div class="st-kpis">
      ${kpi("Tổng bài đã thu", t.posts)}${kpi("Nguồn đang theo dõi", t.sources)}${kpi("Báo cáo AI đã làm", t.reports)}${kpi("Bài chờ AI viết lại", t.waiting)}
    </div>
    <div class="card mb"><h3 class="st-h">Bài thu mới ${data.days.length} ngày qua</h3>${trend(data)}</div>
    <div class="st-grid">
      <div class="card"><h3 class="st-h">Số bài theo từng radar</h3>${bars(data.radars.map((r) => ({ name: r.label, count: r.count })).sort((a, b) => b.count - a.count), "#2C7BDB")}</div>
      <div class="card"><h3 class="st-h">Radar nhóm theo chủ đề</h3>${data.topics.length ? bars(data.topics, isAnimal) : `<div class="empty">Chưa có chủ đề</div>`}</div>
    </div>
    <div class="card mt"><h3 class="st-h">Nhóm Facebook nhiều bài nhất</h3>${data.topGroups.length ? bars(data.topGroups, "#2C7BDB") : `<div class="empty">Chưa có dữ liệu</div>`}</div>
    <p class="muted st-foot">Cập nhật lúc ${new Date(data.at).toLocaleTimeString("vi-VN")} · <a href="#" data-st="reload">Làm mới</a></p>`;
}

async function load() {
  try { data = await api("GET", "/api/stats"); } catch (e) { toast(e.message, "bad"); }
  if ($(".tab.active[data-tab='stats']")) render();
}

window.__stats = {
  onTab(tab) {
    if (tab !== "stats") return;
    const root = $("#st-root");
    root.onclick = (e) => { if (e.target.closest("[data-st=reload]")) { e.preventDefault(); load(); } };
    render();
    load();
  },
};
