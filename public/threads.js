/* Radar Threads: đọc bài Threads (hashtag / từ khoá / @trang) → AI viết lại thành bài của bạn → đăng / hẹn giờ lên Threads. */
const { state, $, api, esc, toast, loadAll } = window.__app;

const ST = { new: ["Mới", "info"], covered: ["Đã viết lại", "warn"], posted: ["Đã đưa lên lịch", "ok"], skipped: ["Bỏ qua", ""] };
const PST = { scheduled: "Chờ đăng", publishing: "Đang đăng", published: "Đã đăng", partial: "Đăng một phần", failed: "Lỗi", draft: "Nháp", review: "Chờ duyệt" };
const f = { sourceId: "", status: "", view: "cover", days: "7", repDays: "1", q: "" };
const extra = {}; // yêu cầu thêm theo từng bài
const withImg = {}; // có kèm ảnh gốc không
const when = {}; // giờ hẹn theo từng bài
let data = { sources: [], items: [], posts: [], max: 500 };
let shot = null; // kết quả lần "Thử đăng" gần nhất

const thAccs = () => (state.accounts || []).filter((a) => a.platform === "threads");
const len = (t) => [...String(t || "")].length;
const ago = (iso) => {
  if (!iso) return "chưa quét";
  const m = Math.round((Date.now() - Date.parse(iso)) / 60000);
  return m < 1 ? "vừa xong" : m < 60 ? `${m} phút trước` : m < 1440 ? `${Math.round(m / 60)} giờ trước` : new Date(iso).toLocaleDateString("vi-VN");
};
const fmtTime = (iso) => (iso ? new Date(iso).toLocaleString("vi-VN", { hour: "2-digit", minute: "2-digit", day: "2-digit", month: "2-digit" }) : "");
const KIND = { tag: "Hashtag", search: "Từ khoá", user: "Trang cá nhân" };

function sourceRow(s) {
  const acc = thAccs().find((a) => a.id === s.accountId);
  const n = data.items.filter((x) => x.sourceId === s.id && x.status === "new").length;
  return `<div class="cv-src ${s.id === f.sourceId ? "on" : ""}" data-sid="${s.id}">
    <button type="button" class="cv-src-main" data-act="pick" title="Chỉ xem bài của nguồn này">
      <b>${esc(s.name)}</b><span class="pill">${KIND[s.kind] || ""}</span>${n ? `<span class="pill info">${n} mới</span>` : ""}
      <span class="muted">${s.scanning ? "đang quét…" : `quét ${ago(s.lastScanAt)}`} · ${acc ? `đọc bằng ${esc(acc.label)}` : thAccs().length ? "tự xoay vòng tài khoản" : "xem không đăng nhập"}</span>
      ${s.error ? `<span class="cv-err">${esc(s.error)}</span>` : ""}${s.mongoError ? `<span class="cv-err">Chưa lưu được vào MongoDB: ${esc(s.mongoError)}</span>` : ""}
    </button>
    <div class="cv-src-act">
      <a class="btn sm ghost" href="${esc(s.url)}" target="_blank" rel="noopener" title="Mở trên Threads"><svg class="ico" aria-hidden="true"><use href="/icons.svg#i-external"/></svg></a>
      <label class="cv-auto" title="Tự quét bài mới 6 giờ/lần"><input type="checkbox" data-act="auto" ${s.auto ? "checked" : ""}> Tự quét</label>
      <label class="cv-auto" title="Dùng bài của nguồn này để AI gợi ý ý tưởng YouTube Shorts"><input type="checkbox" data-act="shorts" ${s.shorts ? "checked" : ""}> Ý tưởng Shorts</label>
      <button type="button" class="sm" data-act="scan" ${s.scanning ? "disabled" : ""}><svg class="ico" aria-hidden="true"><use href="/icons.svg#i-refresh"/></svg> Quét</button>
      <button type="button" class="sm ghost" data-act="del" aria-label="Xoá nguồn">✕</button>
    </div>
  </div>`;
}

function postBox(it) {
  const accs = thAccs().filter((a) => a.pool?.role !== "read"); // tài khoản "Chỉ đọc" không đăng
  if (it.status === "posted") return `<p class="muted">Đã đưa lên Lịch đăng. Xem trạng thái ở danh sách “Bài Threads của bạn” phía trên.</p>`;
  if (!accs.length) return `<p class="cv-err">Cần đăng nhập một tài khoản Threads để đăng (nút “Đăng nhập Threads” ở trên).</p>`;
  return `<div class="th-post">
    ${accs.length > 1 ? `<select data-act="acc" aria-label="Đăng lên tài khoản">${accs.map((a) => `<option value="${a.id}">${esc(a.profileName || a.label)}</option>`).join("")}</select>` : `<span class="muted">Đăng lên <b>${esc(accs[0].profileName || accs[0].label)}</b></span>`}
    <button type="button" class="sm primary" data-act="now" ${it.cover ? "" : "disabled"}><svg class="ico" aria-hidden="true"><use href="/icons.svg#i-send"/></svg> Đăng ngay</button>
    <span class="muted">hoặc</span>
    <input type="datetime-local" data-act="when" aria-label="Giờ hẹn" value="${esc(when[it.id] || "")}">
    <button type="button" class="sm" data-act="later" ${it.cover ? "" : "disabled"}><svg class="ico" aria-hidden="true"><use href="/icons.svg#i-calendar"/></svg> Hẹn giờ</button>
  </div>`;
}

function itemCard(it) {
  const s = data.sources.find((x) => x.id === it.sourceId);
  const [stl, stc] = ST[it.status] || [it.status, ""];
  const long = it.text.length > 420;
  const n = len(it.cover);
  return `<article class="card cv-item s-${it.status}" data-iid="${it.id}">
    <div class="cv-orig">
      <div class="cv-meta"><b>@${esc(it.author || "")}</b><span class="muted">${it.postedAt ? `đăng ${ago(it.postedAt)}` : `tìm thấy ${ago(it.foundAt)}`}${s ? ` · ${esc(s.name)}` : ""}</span><span class="pill ${stc}">${stl}</span>
        <a href="${esc(it.url)}" target="_blank" rel="noopener">Bài gốc <svg class="ico" aria-hidden="true"><use href="/icons.svg#i-external"/></svg></a></div>
      ${it.image ? `<img class="cv-img" src="${esc(it.image)}" alt="" referrerpolicy="no-referrer" loading="lazy">` : ""}
      <div class="cv-text ${long ? "clip" : ""}">${esc(it.text)}</div>
      ${long ? `<button type="button" class="link sm" data-act="more">Xem hết</button>` : ""}
    </div>
    <div class="cv-new">
      <div class="cv-label" style="display:flex">Bài của bạn <span class="th-count ${n > data.max ? "over" : ""}" data-count>${n}/${data.max} ký tự</span></div>
      <textarea rows="7" data-act="edit" placeholder="Bấm “AI viết lại” để AI viết bài Threads mới theo giọng của bạn (tối đa ${data.max} ký tự), hoặc tự viết vào đây.">${esc(it.cover || "")}</textarea>
      <input type="text" data-act="extra" placeholder="Yêu cầu thêm (không bắt buộc), vd: ngắn hơn, hỏi ý kiến mọi người, giọng vui" value="${esc(extra[it.id] || "")}">
      ${it.image ? `<label class="cv-chk"><input type="checkbox" data-act="img" ${withImg[it.id] ? "checked" : ""}> Đăng kèm ảnh của bài gốc <span class="muted">(chỉ khi bạn được phép dùng ảnh)</span></label>` : ""}
      <div class="cv-actions">
        <button type="button" class="sm" data-act="rewrite"><svg class="ico" aria-hidden="true"><use href="/icons.svg#i-spark"/></svg> ${it.cover ? "AI viết lại lần nữa" : "AI viết lại"}</button>
        <span class="spacer"></span>
        ${it.status !== "skipped" ? `<button type="button" class="sm ghost" data-act="skip">Bỏ qua</button>` : `<button type="button" class="sm ghost" data-act="unskip">Khôi phục</button>`}
      </div>
      ${postBox(it)}
    </div>
  </article>`;
}

function accountCard() {
  const accs = thAccs();
  const posts = data.posts || [];
  return `<section class="card cv-add">
    <div class="card-head"><h3>Tài khoản Threads của bạn</h3></div>
    ${accs.length
      ? `<div class="th-acc">${accs.map((a) => `<span class="pill ${a.status === "bad" ? "" : "ok"}">${esc(a.profileName || a.label)}</span>`).join("")}
          <span class="spacer"></span>
          <button type="button" class="sm" data-act="dry" title="Mở hộp soạn trên Threads, gõ thử một câu, chụp màn hình rồi đóng — không đăng gì"><svg class="ico" aria-hidden="true"><use href="/icons.svg#i-run"/></svg> Thử đăng (không đăng thật)</button>
          <button type="button" class="sm ghost" data-act="login">Thêm tài khoản</button></div>`
      : `<p class="muted">Chưa có tài khoản Threads. Tool vẫn đọc được bài công khai khi chưa đăng nhập (trang cá nhân chỉ thấy vài bài), nhưng để <b>đăng bài</b> bạn cần đăng nhập Threads (bằng tài khoản Instagram) — tool không lưu mật khẩu. Hai cách:</p>
         <ol class="muted" style="margin:0 0 10px;padding-left:20px;line-height:1.7"><li><b>Bằng extension</b> (Chrome đang dùng): mở <a href="https://www.threads.com/login" target="_blank" rel="noopener">threads.com</a>, đăng nhập, rồi bấm biểu tượng extension DANGKHOAGMS → <b>Đồng bộ tài khoản này</b>. Lần đầu cần vào <code>chrome://extensions</code> bấm nút tải lại (↻) của extension để nó nhận Threads.</li><li><b>Cửa sổ riêng</b>: bấm nút dưới → “Mở cửa sổ đăng nhập”.</li></ol>
         <button type="button" class="primary sm" data-act="login"><svg class="ico" aria-hidden="true"><use href="/icons.svg#i-user"/></svg> Đăng nhập Threads</button>`}
    ${shot ? `<div class="${shot.ok ? "alert info" : "alert err"}" style="margin-top:10px">${shot.ok ? "Thử đăng xong: đã mở hộp soạn và gõ chữ, KHÔNG bấm Đăng. Ảnh chụp:" : `Thử đăng lỗi: ${esc(shot.error)}`}</div>${shot.shot ? `<img class="th-shot" src="${esc(shot.shot)}" alt="Ảnh chụp hộp soạn Threads">` : ""}` : ""}
    ${posts.length ? `<div class="th-posts"><b>Bài Threads của bạn trong Lịch đăng</b><ul>${posts.slice(0, 8).map((p) => `<li><span class="pill ${p.status === "published" ? "ok" : p.status === "failed" ? "" : "info"}">${PST[p.status] || p.status}</span><span class="muted">${fmtTime(p.scheduledAt)}</span><span class="txt" title="${esc(p.error || p.content)}">${esc(p.error ? `Lỗi: ${p.error}` : p.content)}</span></li>`).join("")}</ul></div>` : ""}
  </section>`;
}

async function render() {
  const root = $("#threads-root");
  if (!root) return;
  try { data = await api("GET", "/api/threads"); } catch (e) { root.innerHTML = `<div class="alert err">${esc(e.message)}</div>`; return; }
  const items = data.items.filter((x) => (!f.sourceId || x.sourceId === f.sourceId) && (f.status ? x.status === f.status : x.status !== "skipped"));
  root.innerHTML = `
    <div class="mk-head">
      <p class="muted">Theo dõi hashtag, từ khoá hoặc trang cá nhân trên Threads. Tool đọc bài mới (như người xem bình thường, không bấm gì trên bài của họ), lưu từng bài vào MongoDB trên máy, AI tổng hợp xu hướng và viết lại thành bài Threads của bạn — ngắn, giọng nói chuyện, tối đa ${data.max} ký tự — rồi bạn chọn đăng ngay hoặc hẹn giờ.</p>
      ${mongoPill()}
    </div>
    ${accountCard()}
    <section class="card cv-add">
      <div class="card-head"><h3>Thêm nguồn</h3></div>
      <form id="th-form" class="cv-form">
        <input id="th-url" type="text" placeholder="Dán link Threads, vd threads.com/search?q=Affiliate&serp_type=tags · threads.com/@tentaikhoan · hoặc gõ #Affiliate" required>
        <button class="primary" type="submit"><svg class="ico" aria-hidden="true"><use href="/icons.svg#i-radar"/></svg> Thêm &amp; quét</button>
      </form>
      ${data.sources.length ? `<div class="cv-srcs">${data.sources.map(sourceRow).join("")}</div>` : ""}
    </section>
    <div class="cv-filters">
      <button class="chip ${!f.sourceId ? "on" : ""}" data-fs="">Mọi nguồn</button>
      ${data.sources.map((s) => `<button class="chip ${f.sourceId === s.id ? "on" : ""}" data-fs="${s.id}">${esc(s.name)}</button>`).join("")}
    </div>
    <div class="seg mk-tabs" role="tablist">
      ${[["cover", "Viết lại & đăng"], ["shorts", "Ý tưởng Shorts"], ["report", "Báo cáo"], ["posts", "Bài đã lưu"], ["stats", "Thống kê 7 ngày"]].map(([k, l]) => `<button type="button" class="${f.view === k ? "on" : ""}" data-view="${k}">${l}</button>`).join("")}
    </div>
    ${f.view !== "cover" ? `<section class="card"><div id="th-view"><div class="muted">Đang tải…</div></div></section>` : `<div class="cv-filters">
      <span class="spacer"></span>
      <select id="th-st" aria-label="Lọc theo trạng thái">${[["", "Đang làm"], ["new", "Mới"], ["covered", "Đã viết lại"], ["posted", "Đã đưa lên lịch"], ["skipped", "Đã bỏ qua"]].map(([k, l]) => `<option value="${k}" ${k === f.status ? "selected" : ""}>${l}</option>`).join("")}</select>
    </div>
    <div class="cv-list">${items.map(itemCard).join("") || `<div class="empty big">${data.sources.length ? "Chưa có bài nào. Bấm Quét ở nguồn để đọc bài mới." : "Thêm một nguồn ở trên để bắt đầu."}</div>`}</div>`}`;
  if (f.view !== "cover") loadView();
}

/* ------------------------- MongoDB: báo cáo / bài đã lưu / thống kê ------------------------- */
function mongoPill() {
  const m = data.mongo || {};
  return `<span class="pill ${m.ok ? "ok" : "bad"}" title="${esc(m.url || "")}">${m.ok ? `MongoDB · ${esc(m.db)} · ${m.posts} bài Threads` : `MongoDB lỗi: ${esc(m.error || "chưa kết nối")}`}</span>`;
}
const dmy = (day) => (day ? day.split("-").reverse().slice(0, 2).join("/") : "");
function reportHtml(rep) {
  const ref = (n) => rep.refs?.find((r) => r.n === Number(n));
  const inline = (x) => esc(x)
    .replace(/\*\*(.+?)\*\*/g, "<b>$1</b>")
    .replace(/\[(\d+)\]/g, (m, n) => { const r = ref(n); return r ? `<a class="mk-ref" href="${esc(r.url)}" target="_blank" rel="noopener" title="${esc(r.author || "")}">${n}</a>` : m; });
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
const repBlock = (rep) => `<div class="mk-rep-meta muted">${esc(rep.sourceName || "")} · ${esc(rep.range || rep.day)} · ${rep.postCount} bài · viết lúc ${new Date(rep.at).toLocaleString("vi-VN")}</div><div class="mk-rep">${reportHtml(rep)}</div>`;

async function loadView() {
  const box = $("#th-view");
  if (!box) return;
  const sid = encodeURIComponent(f.sourceId);
  const scope = f.sourceId ? esc(data.sources.find((x) => x.id === f.sourceId)?.name || "") : "mọi nguồn";
  try {
    if (f.view === "shorts") {
      const shortsSrc = data.sources.filter((x) => x.shorts);
      const [{ items }, { shortsBrief }] = await Promise.all([api("GET", `/api/threads/reports?kind=shorts&sourceId=${sid}`), api("GET", "/api/threads/shorts-brief")]);
      box.innerHTML = `<p class="muted" style="margin-top:0">AI đọc bài mới từ các nguồn bật <b>Ý tưởng Shorts</b> (${shortsSrc.length ? shortsSrc.map((x) => esc(x.name)).join(", ") : "chưa có — bật ở danh sách nguồn phía trên"}), tìm điều người xem đang tò mò rồi đề xuất 10 ý tưởng Shorts hợp kênh của bạn: tiêu đề, câu mở 3 giây, chữ trên ảnh bìa.${f.sourceId ? ` Đang lọc theo nguồn <b>${scope}</b>.` : ""}</p>
        <details class="th-brief"><summary>Về kênh YouTube của bạn <span class="muted">(AI dựa vào đây — sửa khi có video mới thắng / thua)</span></summary>
          <textarea id="th-brief" rows="7">${esc(shortsBrief)}</textarea>
          <button type="button" class="sm" data-act="save-brief">Lưu mô tả kênh</button></details>
        <div class="mk-rep-bar">
          <select id="th-rep-days" aria-label="Khoảng thời gian">${[["1", "Hôm nay"], ["3", "3 ngày"], ["7", "7 ngày"], ["30", "30 ngày"]].map(([k, l]) => `<option value="${k}" ${k === f.repDays ? "selected" : ""}>${l}</option>`).join("")}</select>
          <button type="button" class="sm primary" data-act="shorts-report"><svg class="ico" aria-hidden="true"><use href="/icons.svg#i-spark"/></svg> AI gợi ý ý tưởng Shorts</button>
          ${items.length > 1 ? `<select id="th-rep-old" aria-label="Lần gợi ý cũ">${items.map((r, i) => `<option value="${i}">${esc(r.range || r.day)} · ${r.postCount} bài</option>`).join("")}</select>` : ""}
        </div>
        <div id="th-rep">${items[0] ? repBlock(items[0]) : `<div class="empty">Chưa có gợi ý. Chọn khoảng thời gian rồi bấm “AI gợi ý ý tưởng Shorts”.</div>`}</div>`;
      const old = $("#th-rep-old");
      if (old) old.onchange = () => { $("#th-rep").innerHTML = repBlock(items[Number(old.value)]); };
    } else if (f.view === "report") {
      const { items } = await api("GET", `/api/threads/reports?sourceId=${sid}`);
      box.innerHTML = `<div class="mk-rep-bar">
          <span class="muted">Báo cáo cho <b>${scope}</b></span>
          <select id="th-rep-days" aria-label="Khoảng thời gian">${[["1", "Hôm nay"], ["3", "3 ngày"], ["7", "7 ngày"], ["30", "30 ngày"]].map(([k, l]) => `<option value="${k}" ${k === f.repDays ? "selected" : ""}>${l}</option>`).join("")}</select>
          <button type="button" class="sm primary" data-act="report"><svg class="ico" aria-hidden="true"><use href="/icons.svg#i-spark"/></svg> AI tổng hợp</button>
          ${items.length > 1 ? `<select id="th-rep-old" aria-label="Báo cáo cũ">${items.map((r, i) => `<option value="${i}">${esc(r.range || r.day)} · ${r.postCount} bài</option>`).join("")}</select>` : ""}
        </div>
        <div id="th-rep">${items[0] ? repBlock(items[0]) : `<div class="empty">Chưa có báo cáo. Chọn khoảng thời gian rồi bấm AI tổng hợp — AI đọc các bài đã lưu trong MongoDB và tóm tắt xu hướng.</div>`}</div>`;
      const old = $("#th-rep-old");
      if (old) old.onchange = () => { $("#th-rep").innerHTML = repBlock(items[Number(old.value)]); };
    } else if (f.view === "posts") {
      const r = await api("GET", `/api/threads/saved?sourceId=${sid}&days=${f.days}&q=${encodeURIComponent(f.q)}&limit=200`);
      box.innerHTML = `<div class="mk-rep-bar">
          <select id="th-days" aria-label="Đăng trong">${[["1", "Đăng hôm nay"], ["3", "3 ngày"], ["7", "7 ngày"], ["30", "30 ngày"], ["0", "Tất cả"]].map(([k, l]) => `<option value="${k}" ${k === f.days ? "selected" : ""}>${l}</option>`).join("")}</select>
          <input id="th-q" type="search" placeholder="Tìm trong bài đã lưu…" value="${esc(f.q)}">
          <span class="muted">${r.total} bài · ${scope}</span>
        </div>
        <ol class="mk-posts">${r.items.map((p) => `<li>
          <div class="mk-post-meta"><b>@${esc(p.author || "")}</b><span class="muted">${p.postedAt ? new Date(p.postedAt).toLocaleString("vi-VN", { hour: "2-digit", minute: "2-digit", day: "2-digit", month: "2-digit" }) : dmy(p.day)}</span>
            ${(p.sourceNames || []).map((k) => `<span class="chip">${esc(k)}</span>`).join("")}<a href="${esc(p.url)}" target="_blank" rel="noopener">Mở bài <svg class="ico" aria-hidden="true"><use href="/icons.svg#i-external"/></svg></a></div>
          <div class="mk-post-text">${esc(p.text)}</div></li>`).join("") || `<div class="empty">Không có bài nào trong khoảng này.</div>`}</ol>`;
    } else {
      const st = await api("GET", `/api/threads/stats?sourceId=${sid}`);
      const days = []; for (let i = 6; i >= 0; i--) { const d = new Date(); d.setDate(d.getDate() - i); days.push(d.toLocaleDateString("sv-SE")); }
      const max = Math.max(1, ...st.byDay.map((x) => x.n));
      const bar = (rows, key) => { const mx = Math.max(1, ...rows.map((x) => x.n)); return rows.map((x) => `<div class="mk-hrow"><span>${esc(x[key])}</span><i style="width:${Math.round((x.n / mx) * 100)}%"></i><b>${x.n}</b></div>`).join("") || `<div class="muted">Chưa có dữ liệu</div>`; };
      box.innerHTML = `<div class="mk-stats">
        <div><h4>Bài theo ngày đăng</h4><div class="mk-cols">${days.map((d) => { const n = st.byDay.find((x) => x.day === d)?.n || 0; return `<div class="mk-col" title="${n} bài"><b>${n || ""}</b><i style="height:${Math.round((n / max) * 100)}%"></i><span>${dmy(d)}</span></div>`; }).join("")}</div></div>
        <div><h4>Tài khoản đăng nhiều</h4>${bar(st.byAuthor, "author")}</div>
        <div><h4>Theo nguồn</h4>${bar(st.bySource, "source")}</div>
      </div>`;
    }
  } catch (e) { box.innerHTML = `<div class="alert err">${esc(e.message)}</div>`; }
}

async function onSubmit(e) {
  if (e.target.id !== "th-form") return;
  e.preventDefault();
  const btn = e.target.querySelector("button[type=submit]");
  btn.disabled = true;
  try {
    const s = await api("POST", "/api/threads/sources", { url: $("#th-url").value });
    toast(`Đã thêm ${s.name}. Đang đọc bài… (khoảng nửa phút)`, "info");
    await render();
    scan(s.id);
  } catch (err) { toast(err.message, "bad"); btn.disabled = false; }
}

async function scan(sid) {
  const p = api("POST", `/api/threads/sources/${sid}/scan`);
  setTimeout(render, 300);
  try { const r = await p; toast(`${r.added ? `Có ${r.added} bài mới` : `Không có bài mới (đọc được ${r.found} bài)`}${r.saved != null ? ` · lưu MongoDB ${r.saved} bài mới` : r.mongoError ? ` · chưa lưu được MongoDB: ${r.mongoError}` : ""}`, r.added ? "ok" : "info"); }
  catch (err) { toast(err.message, "bad"); }
  render();
}

async function saveEdit(card) {
  const ta = card?.querySelector("textarea");
  if (!ta) return;
  const it = data.items.find((x) => x.id === card.dataset.iid);
  if (it && ta.value !== (it.cover || "")) { await api("PATCH", `/api/threads/items/${it.id}`, { cover: ta.value }); it.cover = ta.value; }
}

async function schedule(card, iid, now) {
  await saveEdit(card);
  const text = card.querySelector("textarea").value.trim();
  if (!text) return toast("Bài đang trống", "bad");
  if (len(text) > data.max) return toast(`Bài dài ${len(text)} ký tự — Threads chỉ nhận tối đa ${data.max}. Rút gọn bớt hoặc bấm AI viết lại với yêu cầu "ngắn hơn".`, "bad");
  let scheduledAt = null;
  if (!now) {
    const v = card.querySelector('[data-act="when"]').value;
    if (!v) return toast("Chọn giờ hẹn trước đã", "bad");
    scheduledAt = new Date(v).toISOString();
    if (Date.parse(scheduledAt) < Date.now() - 60000) return toast("Giờ hẹn đã qua", "bad");
  } else if (!confirm("Đăng bài này lên Threads của bạn ngay bây giờ?")) return;
  const accountId = card.querySelector('[data-act="acc"]')?.value || thAccs().find((a) => a.pool?.role !== "read")?.id || "";
  if (withImg[iid]) toast("Đang tải ảnh gốc…", "info");
  const r = await api("POST", `/api/threads/items/${iid}/schedule`, { accountId, scheduledAt, withImage: !!withImg[iid], text });
  toast(now ? "Đã đưa vào hàng đăng — bài sẽ lên Threads trong khoảng 1 phút" : `Đã hẹn đăng lúc ${fmtTime(r.post.scheduledAt)}`, "ok");
  await render();
}

async function dry(b) {
  const text = prompt("Câu sẽ gõ thử vào hộp soạn Threads (tool KHÔNG bấm Đăng):", "Thử soạn bài từ SocialAI");
  if (text === null) return;
  toast("Đang mở Threads để thử… (khoảng 30 giây)", "info");
  b.disabled = true;
  try { shot = await api("POST", "/api/threads/dry-run", { accountId: thAccs()[0]?.id, text }); }
  catch (err) { shot = { ok: false, error: err.message }; }
  toast(shot.ok ? "Thử đăng xong — không có gì được đăng" : `Thử đăng lỗi: ${shot.error}`, shot.ok ? "ok" : "bad");
  render();
}

async function onClick(e) {
  const fs = e.target.closest("[data-fs]");
  if (fs) { f.sourceId = fs.dataset.fs; return render(); }
  const vw = e.target.closest("[data-view]");
  if (vw) { f.view = vw.dataset.view; return render(); }
  const b = e.target.closest("[data-act]");
  if (!b || b.tagName === "TEXTAREA" || b.tagName === "INPUT" || b.tagName === "SELECT") return;
  const act = b.dataset.act;
  const srcEl = b.closest("[data-sid]"), card = b.closest("[data-iid]");
  const sid = srcEl?.dataset.sid, iid = card?.dataset.iid;
  if (act === "login") {
    if (!window.__planner?.openAddChannel) return toast("Chưa mở được hộp đăng nhập", "bad");
    window.__planner.openAddChannel(); // đã chọn sẵn Threads vì đang ở công tắc Threads
    return;
  }
  if (act === "save-brief") {
    try { await api("PUT", "/api/threads/shorts-brief", { shortsBrief: $("#th-brief").value }); toast("Đã lưu mô tả kênh", "ok"); } catch (err) { toast(err.message, "bad"); }
    return;
  }
  if (act === "shorts-report") {
    b.disabled = true;
    toast("AI đang đọc bài và nghĩ ý tưởng Shorts… (khoảng 30 giây)", "info");
    try { await api("POST", "/api/threads/reports", { sourceId: f.sourceId, days: f.repDays, kind: "shorts" }); toast("Đã có ý tưởng Shorts", "ok"); }
    catch (err) { toast(err.message, "bad"); }
    return loadView();
  }
  if (act === "report") {
    b.disabled = true;
    toast("AI đang đọc các bài đã lưu và viết báo cáo… (khoảng 30 giây)", "info");
    try { await api("POST", "/api/threads/reports", { sourceId: f.sourceId, days: f.repDays }); toast("Đã có báo cáo", "ok"); }
    catch (err) { toast(err.message, "bad"); }
    return loadView();
  }
  if (act === "dry") return dry(b).finally(() => { if (b.isConnected) b.disabled = false; });
  if (act === "pick") { f.sourceId = f.sourceId === sid ? "" : sid; return render(); }
  if (act === "more") { card.querySelector(".cv-text").classList.remove("clip"); b.remove(); return; }
  if (act === "scan") { b.disabled = true; return scan(sid); }
  if (act === "del") {
    if (!confirm("Xoá nguồn này? Các bài chưa đăng của nguồn cũng bị xoá khỏi Radar Threads.")) return;
    try { await api("DELETE", `/api/threads/sources/${sid}`); if (f.sourceId === sid) f.sourceId = ""; } catch (err) { toast(err.message, "bad"); }
    return render();
  }
  b.disabled = true;
  try {
    if (act === "rewrite") {
      toast("AI đang viết lại…", "info");
      await saveEdit(card);
      await api("POST", `/api/threads/items/${iid}/rewrite`, { extra: extra[iid] || "" });
      await render();
      return;
    }
    if (act === "skip" || act === "unskip") { await api("PATCH", `/api/threads/items/${iid}`, { status: act === "skip" ? "skipped" : "new" }); return render(); }
    if (act === "now" || act === "later") return await schedule(card, iid, act === "now");
  } catch (err) { toast(err.message, "bad"); } finally { if (b.isConnected) b.disabled = false; }
}

function onInput(e) {
  const card = e.target.closest("[data-iid]");
  if (!card) return;
  if (e.target.dataset.act === "extra") extra[card.dataset.iid] = e.target.value;
  if (e.target.dataset.act === "when") when[card.dataset.iid] = e.target.value;
  if (e.target.dataset.act === "edit") {
    const n = len(e.target.value);
    const c = card.querySelector("[data-count]");
    if (c) { c.textContent = `${n}/${data.max} ký tự`; c.classList.toggle("over", n > data.max); }
    for (const k of ["now", "later"]) { const x = card.querySelector(`[data-act="${k}"]`); if (x) x.disabled = !e.target.value.trim(); }
  }
}
function onChange(e) {
  if (e.target.id === "th-st") { f.status = e.target.value; return render(); }
  if (e.target.id === "th-rep-days") { f.repDays = e.target.value; return; }
  if (e.target.id === "th-days") { f.days = e.target.value; return loadView(); }
  if (e.target.id === "th-q") { f.q = e.target.value; return loadView(); }
  const card = e.target.closest("[data-iid]");
  if (e.target.dataset.act === "img" && card) withImg[card.dataset.iid] = e.target.checked;
  if (e.target.dataset.act === "when" && card) when[card.dataset.iid] = e.target.value;
  if (e.target.dataset.act === "edit" && card) saveEdit(card).catch(() => {});
  if (e.target.dataset.act === "shorts") {
    const sid = e.target.closest("[data-sid]").dataset.sid;
    api("PATCH", `/api/threads/sources/${sid}`, { shorts: e.target.checked })
      .then(() => { toast(e.target.checked ? "Nguồn này dùng cho ý tưởng Shorts" : "Đã bỏ khỏi ý tưởng Shorts", "ok"); render(); })
      .catch((err) => toast(err.message, "bad"));
    return;
  }
  if (e.target.dataset.act === "auto") {
    const sid = e.target.closest("[data-sid]").dataset.sid;
    api("PATCH", `/api/threads/sources/${sid}`, { auto: e.target.checked })
      .then(() => toast(e.target.checked ? "Tự quét bài mới 6 giờ/lần" : "Đã tắt tự quét", "ok"))
      .catch((err) => toast(err.message, "bad"));
  }
}

let timer = null;
window.__threads = {
  onTab(tab) {
    clearInterval(timer);
    if (tab !== "threads-radar") return;
    const root = $("#threads-root");
    root.onclick = onClick; root.oninput = onInput; root.onchange = onChange; root.onsubmit = onSubmit;
    render();
    // Tài khoản vừa đăng nhập ở cửa sổ khác → tải lại danh sách rồi vẽ lại.
    Promise.resolve(loadAll?.()).catch(() => {}).finally(() => { if ($(".tab.active[data-tab='threads-radar']")) render(); });
    // Đang quét / đang đăng thì làm mới để thấy kết quả; không làm mới khi đang gõ.
    timer = setInterval(() => {
      const busy = data.sources.some((s) => s.scanning) || (data.posts || []).some((p) => p.status === "publishing" || (p.status === "scheduled" && Date.parse(p.scheduledAt) < Date.now() + 60000));
      if (busy && !document.activeElement?.closest?.("#threads-root textarea, #threads-root input, #threads-root select")) render();
    }, 8000);
  },
};
