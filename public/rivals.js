/* Đối thủ & KOL: theo dõi trang CÔNG KHAI của đối thủ / KOL — họ đăng gì, lúc nào, bài nào ăn khách. */
const { $, api, esc, toast } = window.__app;

const S = { sel: "", view: "report", days: "60", data: { rivals: [], mongo: {} } };
const PF = { facebook: "Facebook", threads: "Threads", instagram: "Instagram" };
const DOW = ["CN", "T2", "T3", "T4", "T5", "T6", "T7"];
let timer = null;

const ago = (iso) => {
  if (!iso) return "chưa quét";
  const m = Math.round((Date.now() - Date.parse(iso)) / 60000);
  return m < 1 ? "vừa xong" : m < 60 ? `${m} phút trước` : m < 1440 ? `${Math.round(m / 60)} giờ trước` : new Date(iso).toLocaleDateString("vi-VN");
};
const num = (n) => (n == null ? "?" : n >= 1e6 ? `${(n / 1e6).toFixed(1).replace(".0", "")}Tr` : n >= 1e3 ? `${(n / 1e3).toFixed(1).replace(".0", "")}N` : String(n));
const sel = () => S.data.rivals.find((r) => r.id === S.sel);

function reportHtml(rep) {
  const ref = (n) => rep.refs?.find((r) => r.n === Number(n));
  const inline = (x) => esc(x)
    .replace(/\*\*(.+?)\*\*/g, "<b>$1</b>")
    .replace(/\[(\d+)\]/g, (m0, n) => { const r = ref(n); return r ? `<a class="mk-ref" href="${esc(r.url)}" target="_blank" rel="noopener" title="${esc(r.author || "")}">${n}</a>` : m0; });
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

function card(r) {
  const p = r.progress;
  return `<button type="button" class="mk-topic ${r.id === S.sel ? "on" : ""}" data-rid="${r.id}">
    <span class="mk-topic-top"><b>${esc(r.name)}</b>${r.auto ? `<span class="pill ok">Tự quét 24h</span>` : ""}</span>
    <span class="mk-kws">${Object.keys(r.channels).map((k) => `<span class="chip">${PF[k]}</span>`).join("")}</span>
    <span class="muted">${p ? `đang quét ${p.step}/${p.total}` : `quét ${ago(r.lastScanAt)}`}</span>
    ${Object.entries(r.errors || {}).map(([k, e]) => `<span class="mk-err">${PF[k]}: ${esc(e)}</span>`).join("")}
  </button>`;
}

async function paint() {
  const root = $("#rv-root");
  if (!root) return;
  try { S.data = await api("GET", "/api/rivals"); } catch (e) { root.innerHTML = `<div class="alert err">${esc(e.message)}</div>`; return; }
  if (!sel()) S.sel = S.data.rivals[0]?.id || "";
  const m = S.data.mongo || {};
  const r = sel();
  root.innerHTML = `
    <div class="mk-head">
      <p class="muted">Theo dõi <b>trang công khai</b> của đối thủ hoặc KOL cùng ngành (fanpage, @Threads, @Instagram): họ đăng gì, bao nhiêu bài mỗi tuần, đăng giờ nào, bài nào nhiều tương tác, đang bán gì. Tool chỉ đọc bài họ tự đăng công khai, lưu vào MongoDB, AI phân tích và gợi ý việc bạn nên làm. Không dùng để theo dõi cá nhân.</p>
      <span class="pill ${m.ok ? "ok" : "bad"}" title="${esc(m.url || "")}">${m.ok ? `MongoDB · ${esc(m.db)} · ${m.posts} bài đối thủ` : `MongoDB lỗi: ${esc(m.error || "")}`}</span>
    </div>
    <div class="mk-layout">
      <aside class="mk-side">
        ${S.data.rivals.map(card).join("")}
        <button type="button" class="mk-add" data-act="new"><svg class="ico" aria-hidden="true"><use href="/icons.svg#i-plus"/></svg> Thêm đối thủ / KOL</button>
      </aside>
      <section class="mk-main">${S.adding || !r ? addForm() : main(r)}</section>
    </div>`;
  if (!S.adding && r) loadView(r);
}

function addForm() {
  return `<div class="card">
    <h3 style="margin-top:0">Thêm đối thủ / KOL</h3>
    <form id="rv-form">
      <div class="rv-form">
        <label class="field"><span>Tên gợi nhớ</span><input id="rv-name" placeholder="vd: Kênh động vật X"></label>
        <label class="field"><span>Ghi chú (không bắt buộc)</span><input id="rv-note" placeholder="vd: đối thủ mảng Shorts động vật"></label>
      </div>
      <div class="rv-form">
        <label class="field"><span>Fanpage Facebook</span><input id="rv-fb" placeholder="facebook.com/tentrang"></label>
        <label class="field"><span>Threads</span><input id="rv-th" placeholder="@tentaikhoan"></label>
        <label class="field"><span>Instagram</span><input id="rv-ig" placeholder="@tentaikhoan"></label>
      </div>
      <label class="rv-confirm"><input type="checkbox" id="rv-ok"> <span>Tôi xác nhận đây là trang <b>công khai</b> của doanh nghiệp, thương hiệu hoặc người của công chúng (KOL) — không phải tài khoản cá nhân của một người bình thường.</span></label>
      <div class="row">${S.data.rivals.length ? `<button type="button" class="ghost" data-act="cancel">Huỷ</button>` : ""}<span class="spacer"></span><button class="primary" type="submit">Thêm &amp; quét</button></div>
    </form>
    <p class="muted" style="font-size:12.5px">Đọc fanpage cần một tài khoản Facebook đã đăng nhập. Threads / Instagram đọc được khi chưa đăng nhập nhưng ít bài hơn (Instagram: cần đăng nhập để xem trang cá nhân).</p>
  </div>`;
}

function main(r) {
  const p = r.progress;
  return `<div class="card">
    <div class="mk-bar-top">
      <h3>${esc(r.name)}</h3>${r.note ? `<span class="muted">${esc(r.note)}</span>` : ""}<span class="spacer"></span>
      ${Object.entries(r.channels).map(([k, u]) => `<a class="btn sm ghost" href="${esc(u)}" target="_blank" rel="noopener" title="Mở ${PF[k]}">${PF[k]} <svg class="ico" aria-hidden="true"><use href="/icons.svg#i-external"/></svg></a>`).join("")}
      <button type="button" class="sm" data-act="scan" ${p ? "disabled" : ""}><svg class="ico" aria-hidden="true"><use href="/icons.svg#i-refresh"/></svg> ${p ? `Đang quét${p.full ? " cả năm" : ""} ${p.step}/${p.total}…` : "Quét ngay"}</button>
      ${p ? "" : `<button type="button" class="sm ghost" data-act="scan-year" title="Cuộn lùi đọc toàn bộ bài 365 ngày qua (5–15 phút mỗi kênh). Thường chỉ cần 1 lần.">Quét cả năm</button>`}
      <label class="cv-auto"><input type="checkbox" data-act="auto" ${r.auto ? "checked" : ""}> Tự quét mỗi ngày</label>
      <button type="button" class="sm ghost" data-act="del" aria-label="Xoá đối thủ">✕</button>
    </div>
    ${p ? `<div class="mk-prog muted">${esc(p.label)} · đọc ${p.found} bài, ${p.added} bài mới</div>` : r.lastScanAt ? `<div class="mk-prog muted">Lần quét cuối ${ago(r.lastScanAt)}: đọc ${r.lastFound ?? 0} bài, ${r.lastAdded ?? 0} bài mới</div>` : ""}
    <div class="seg mk-tabs" role="tablist">
      ${[["report", "AI phân tích"], ["stats", "Nhịp đăng & giờ đăng"], ["top", "Bài nổi bật"]].map(([k, l]) => `<button type="button" class="${S.view === k ? "on" : ""}" data-view="${k}">${l}</button>`).join("")}
    </div>
    <div id="rv-view"><div class="muted">Đang tải…</div></div>
  </div>`;
}

const daysSel = () => `<select id="rv-days" aria-label="Khoảng thời gian">${[["30", "30 ngày"], ["60", "60 ngày"], ["90", "90 ngày"], ["365", "1 năm"]].map(([k, l]) => `<option value="${k}" ${k === S.days ? "selected" : ""}>${l}</option>`).join("")}</select>`;

async function loadView(r) {
  const box = $("#rv-view");
  if (!box) return;
  try {
    if (S.view === "report") {
      const { items } = await api("GET", `/api/rivals/${r.id}/reports`);
      box.innerHTML = `<div class="mk-rep-bar">${daysSel()}
          <button type="button" class="sm primary" data-act="report"><svg class="ico" aria-hidden="true"><use href="/icons.svg#i-spark"/></svg> AI phân tích đối thủ</button>
          ${items.length > 1 ? `<select id="rv-old" aria-label="Phân tích cũ">${items.map((x, i) => `<option value="${i}">${new Date(x.at).toLocaleDateString("vi-VN")} · ${x.postCount} bài</option>`).join("")}</select>` : ""}
        </div>
        <div id="rv-rep">${items[0] ? `<div class="mk-rep-meta muted">${esc(items[0].range)} · ${items[0].postCount} bài · viết lúc ${new Date(items[0].at).toLocaleString("vi-VN")}</div><div class="mk-rep">${reportHtml(items[0])}</div>` : `<div class="empty">Chưa có phân tích. Quét xong thì bấm “AI phân tích đối thủ”: chủ đề ăn khách, giờ đăng, họ đang bán gì, khoảng trống bạn chiếm được, việc nên làm tuần này.</div>`}</div>`;
      const old = $("#rv-old");
      if (old) old.onchange = () => { const x = items[Number(old.value)]; $("#rv-rep").innerHTML = `<div class="mk-rep-meta muted">${esc(x.range)} · ${x.postCount} bài</div><div class="mk-rep">${reportHtml(x)}</div>`; };
      return;
    }
    const st = await api("GET", `/api/rivals/${r.id}/stats?days=${S.days}`);
    if (S.view === "stats") {
      const maxW = Math.max(1, ...st.perWeek.map((x) => x.n));
      const maxH = Math.max(1, ...st.heat.flat());
      box.innerHTML = `<div class="mk-rep-bar">${daysSel()}<span class="muted">${st.total} bài có ngày đăng, trải trong ${st.spanDays} ngày · ≈ ${st.perWeekAvg} bài/tuần${st.undated ? ` · ${st.undated} bài chưa rõ ngày` : ""} · tự quét mỗi ngày sẽ đầy dần dữ liệu</span></div>
        <div class="mk-stats">
          <div><h4>Số bài mỗi tuần</h4><div class="mk-cols">${st.perWeek.map((x) => `<div class="mk-col" title="Tuần từ ${x.week}: ${x.n} bài"><b>${x.n}</b><i style="height:${Math.round((x.n / maxW) * 100)}%"></i><span>${x.week.slice(8, 10)}/${x.week.slice(5, 7)}</span></div>`).join("") || `<div class="muted">Chưa có dữ liệu</div>`}</div></div>
          <div><h4>Theo kênh (tương tác TB/bài)</h4>${st.byPlatform.map((x) => `<div class="mk-hrow"><span>${x.label} · ${x.posts} bài</span><i style="width:${Math.round((x.avgScore / Math.max(1, ...st.byPlatform.map((y) => y.avgScore))) * 100)}%"></i><b>${num(x.avgScore)}</b></div>`).join("") || `<div class="muted">Chưa có dữ liệu</div>`}</div>
        </div>
        <h4>Giờ đăng (càng đậm càng nhiều bài)</h4>
        <div class="rv-heat"><span></span>${Array.from({ length: 24 }, (_, h) => `<span class="h">${h % 3 === 0 ? h : ""}</span>`).join("")}
          ${[1, 2, 3, 4, 5, 6, 0].map((d) => `<span>${DOW[d]}</span>${st.heat[d].map((n, h) => `<i title="${DOW[d]} ${h}h: ${n} bài" style="opacity:${n ? 0.2 + 0.8 * (n / maxH) : 0.06}"></i>`).join("")}`).join("")}</div>`;
    } else {
      box.innerHTML = `<div class="mk-rep-bar">${daysSel()}<span class="muted">Xếp theo điểm tương tác = cảm xúc + 2×bình luận + 3×chia sẻ</span></div>
        <ol class="mk-posts rv-top">${st.top.map((p) => `<li>
          <div class="mk-post-meta"><span class="chip">${PF[p.platform]}</span><b class="sc">${num(p.score)} điểm</b><span class="muted">❤ ${num(p.likes)} · 💬 ${num(p.comments)} · ↗ ${num(p.shares)}</span><span class="muted">${p.postedAt ? new Date(p.postedAt).toLocaleString("vi-VN", { hour: "2-digit", minute: "2-digit", day: "2-digit", month: "2-digit" }) : ""}</span>
            <a href="${esc(p.url)}" target="_blank" rel="noopener">Mở bài <svg class="ico" aria-hidden="true"><use href="/icons.svg#i-external"/></svg></a></div>
          <div class="mk-post-text">${esc(p.text)}</div></li>`).join("") || `<div class="empty">Chưa có bài trong khoảng này.</div>`}</ol>`;
    }
  } catch (e) { box.innerHTML = `<div class="alert err">${esc(e.message)}</div>`; }
}

async function scan(rid, full = false) {
  try { const r = await api("POST", `/api/rivals/${rid}/scan`, { full }); toast(full ? `Bắt đầu quét cả năm (${r.steps} kênh, mỗi kênh khoảng 5–15 phút)` : `Bắt đầu quét (${r.steps} kênh, mỗi kênh khoảng 1–2 phút)`, "info"); }
  catch (err) { toast(err.message, "bad"); }
  paint();
}

async function onClick(e) {
  const c = e.target.closest("[data-rid]");
  if (c) { S.sel = c.dataset.rid; S.adding = false; return paint(); }
  const v = e.target.closest("[data-view]");
  if (v) { S.view = v.dataset.view; return paint(); }
  const b = e.target.closest("[data-act]");
  if (!b || b.tagName === "INPUT") return;
  const r = sel();
  const act = b.dataset.act;
  if (act === "new") { S.adding = true; return paint(); }
  if (act === "cancel") { S.adding = false; return paint(); }
  if (act === "scan" && r) { b.disabled = true; return scan(r.id); }
  if (act === "scan-year" && r) {
    if (!confirm(`Quét lùi toàn bộ bài 365 ngày qua của ${r.name}? Mất khoảng 5–15 phút mỗi kênh, chạy nền.`)) return;
    b.disabled = true; return scan(r.id, true);
  }
  if (act === "del" && r) {
    if (!confirm(`Xoá ${r.name} khỏi danh sách? Bài đã lưu trong MongoDB vẫn giữ.`)) return;
    try { await api("DELETE", `/api/rivals/${r.id}`); S.sel = ""; } catch (err) { toast(err.message, "bad"); }
    return paint();
  }
  if (act === "report" && r) {
    b.disabled = true;
    toast("AI đang phân tích đối thủ… (khoảng 30 giây)", "info");
    try { await api("POST", `/api/rivals/${r.id}/reports`, { days: Number(S.days) }); toast("Đã có phân tích", "ok"); }
    catch (err) { toast(err.message, "bad"); }
    return loadView(r);
  }
}

async function onSubmit(e) {
  if (e.target.id !== "rv-form") return;
  e.preventDefault();
  const btn = e.target.querySelector("button[type=submit]");
  btn.disabled = true;
  try {
    const r = await api("POST", "/api/rivals", { name: $("#rv-name").value, note: $("#rv-note").value, facebook: $("#rv-fb").value, threads: $("#rv-th").value, instagram: $("#rv-ig").value, confirmPublic: $("#rv-ok").checked });
    S.sel = r.id; S.adding = false;
    toast(`Đã thêm ${r.name}`, "ok");
    await scan(r.id);
  } catch (err) { toast(err.message, "bad"); btn.disabled = false; }
}

function onChange(e) {
  const r = sel();
  if (e.target.id === "rv-days") { S.days = e.target.value; if (r) loadView(r); return; }
  if (e.target.dataset.act === "auto" && r) {
    api("PATCH", `/api/rivals/${r.id}`, { auto: e.target.checked })
      .then(() => toast(e.target.checked ? "Tự quét mỗi ngày" : "Đã tắt tự quét", "ok"))
      .catch((err) => toast(err.message, "bad"));
  }
}

window.__rivals = {
  onTab(tab) {
    clearInterval(timer);
    if (tab !== "rivals") return;
    const root = $("#rv-root");
    root.onclick = onClick; root.onchange = onChange; root.onsubmit = onSubmit;
    paint();
    timer = setInterval(() => { if (S.data.rivals.some((r) => r.progress) && !document.activeElement?.closest?.("#rv-root input")) paint(); }, 6000);
  },
};
