/* Radar Instagram: đọc bài Instagram (hashtag / @trang / từ khoá) → MongoDB → AI viết lại caption, báo cáo, ý tưởng Shorts. */
const { state, $, api, esc, toast, loadAll } = window.__app;

const ST = { new: ["Mới", "info"], covered: ["Đã viết lại", "warn"], posted: ["Đã đăng", "ok"], skipped: ["Bỏ qua", ""] };
const KIND = { tag: "Hashtag", search: "Từ khoá", user: "Trang cá nhân" };
const f = { sourceId: "", status: "", view: "cover", days: "0", repDays: "0", q: "", sort: "likes" };
const extra = {};
let data = { sources: [], items: [], max: 2200, mongo: {} };

const igAccs = () => (state.accounts || []).filter((a) => a.platform === "instagram");
const len = (t) => [...String(t || "")].length;
const num = (n) => (n == null ? "" : n >= 1e6 ? `${(n / 1e6).toFixed(1).replace(".0", "")}Tr` : n >= 1e3 ? `${(n / 1e3).toFixed(1).replace(".0", "")}N` : String(n));
const ago = (iso) => {
  if (!iso) return "chưa quét";
  const m = Math.round((Date.now() - Date.parse(iso)) / 60000);
  return m < 1 ? "vừa xong" : m < 60 ? `${m} phút trước` : m < 1440 ? `${Math.round(m / 60)} giờ trước` : new Date(iso).toLocaleDateString("vi-VN");
};
const dmy = (day) => (day ? day.split("-").reverse().slice(0, 2).join("/") : "");
const likesTxt = (p) => (p.likes != null ? `❤ ${num(p.likes)} · 💬 ${num(p.comments ?? 0)}` : "");

function sourceRow(s) {
  const acc = igAccs().find((a) => a.id === s.accountId);
  const n = data.items.filter((x) => x.sourceId === s.id && x.status === "new").length;
  return `<div class="cv-src ${s.id === f.sourceId ? "on" : ""}" data-sid="${s.id}">
    <button type="button" class="cv-src-main" data-act="pick" title="Chỉ xem bài của nguồn này">
      <b>${esc(s.name)}</b><span class="pill">${KIND[s.kind] || ""}</span>${n ? `<span class="pill info">${n} mới</span>` : ""}
      <span class="muted">${s.scanning ? "đang quét…" : `quét ${ago(s.lastScanAt)}`} · ${acc ? `đọc bằng ${esc(acc.label)}` : igAccs().length ? "tự xoay vòng tài khoản" : "xem không đăng nhập"}</span>
      ${s.error ? `<span class="cv-err">${esc(s.error)}</span>` : ""}${s.mongoError ? `<span class="cv-err">Chưa lưu được vào MongoDB: ${esc(s.mongoError)}</span>` : ""}
    </button>
    <div class="cv-src-act">
      <a class="btn sm ghost" href="${esc(s.url)}" target="_blank" rel="noopener" title="Mở trên Instagram"><svg class="ico" aria-hidden="true"><use href="/icons.svg#i-external"/></svg></a>
      <label class="cv-auto" title="Tự quét bài mới 6 giờ/lần"><input type="checkbox" data-act="auto" ${s.auto ? "checked" : ""}> Tự quét</label>
      <label class="cv-auto" title="Dùng bài của nguồn này để AI gợi ý ý tưởng YouTube Shorts"><input type="checkbox" data-act="shorts" ${s.shorts ? "checked" : ""}> Ý tưởng Shorts</label>
      <button type="button" class="sm" data-act="scan" ${s.scanning ? "disabled" : ""}><svg class="ico" aria-hidden="true"><use href="/icons.svg#i-refresh"/></svg> Quét</button>
      <button type="button" class="sm ghost" data-act="del" aria-label="Xoá nguồn">✕</button>
    </div>
  </div>`;
}

function itemCard(it) {
  const s = data.sources.find((x) => x.id === it.sourceId);
  const [stl, stc] = ST[it.status] || [it.status, ""];
  const long = it.text.length > 420;
  const n = len(it.cover);
  return `<article class="card cv-item s-${it.status}" data-iid="${it.id}">
    <div class="cv-orig">
      <div class="cv-meta"><b>@${esc(it.author || "")}</b><span class="ig-likes">${likesTxt(it)}</span><span class="muted">${it.postedAt ? `đăng ${ago(it.postedAt)}` : `tìm thấy ${ago(it.foundAt)}`}${s ? ` · ${esc(s.name)}` : ""}</span><span class="pill ${stc}">${stl}</span>
        <a href="${esc(it.url)}" target="_blank" rel="noopener">Bài gốc <svg class="ico" aria-hidden="true"><use href="/icons.svg#i-external"/></svg></a></div>
      ${it.image ? `<img class="cv-img" src="${esc(it.image)}" alt="" referrerpolicy="no-referrer" loading="lazy">` : ""}
      <div class="cv-text ${long ? "clip" : ""}">${esc(it.text)}</div>
      ${long ? `<button type="button" class="link sm" data-act="more">Xem hết</button>` : ""}
    </div>
    <div class="cv-new">
      <div class="cv-label" style="display:flex">Caption của bạn <span class="th-count ${n > data.max ? "over" : ""}" data-count>${n}/${data.max} ký tự</span></div>
      <textarea rows="8" data-act="edit" placeholder="Bấm “AI viết lại” để AI viết caption Instagram mới theo giọng của bạn (câu móc ở dòng đầu, hashtag ở cuối), hoặc tự viết vào đây.">${esc(it.cover || "")}</textarea>
      <input type="text" data-act="extra" placeholder="Yêu cầu thêm (không bắt buộc), vd: ngắn hơn, thêm lời kêu gọi lưu bài, giọng vui" value="${esc(extra[it.id] || "")}">
      <div class="cv-actions">
        <button type="button" class="sm" data-act="rewrite"><svg class="ico" aria-hidden="true"><use href="/icons.svg#i-spark"/></svg> ${it.cover ? "AI viết lại lần nữa" : "AI viết lại"}</button>
        <button type="button" class="sm primary" data-act="copy" ${it.cover ? "" : "disabled"}>Sao chép caption</button>
        ${it.status !== "posted" ? `<button type="button" class="sm ghost" data-act="done" ${it.cover ? "" : "disabled"} title="Đánh dấu bạn đã đăng bài này lên Instagram">Đã đăng</button>` : ""}
        <span class="spacer"></span>
        ${it.status !== "skipped" ? `<button type="button" class="sm ghost" data-act="skip">Bỏ qua</button>` : `<button type="button" class="sm ghost" data-act="unskip">Khôi phục</button>`}
      </div>
      <p class="muted" style="margin:0;font-size:12.5px">Instagram bắt buộc có ảnh/video nên tool chưa tự đăng: chép caption rồi đăng bằng app Instagram, kèm ảnh/video của bạn.</p>
    </div>
  </article>`;
}

function accountCard() {
  const accs = igAccs();
  return `<section class="card cv-add">
    <div class="card-head"><h3>Tài khoản Instagram của bạn</h3></div>
    ${accs.length
      ? `<div class="th-acc">${accs.map((a) => `<span class="pill ${a.status === "bad" ? "" : "ok"}">${esc(a.profileName || a.label)}</span>`).join("")}<span class="spacer"></span><button type="button" class="sm ghost" data-act="login">Thêm tài khoản</button></div>`
      : `<p class="muted">Chưa có tài khoản Instagram. Khi chưa đăng nhập, Instagram chỉ cho xem khoảng 10 bài phổ biến của mỗi hashtag, không xem được trang cá nhân hay tìm từ khoá. Đăng nhập để đọc được nhiều hơn (tool không lưu mật khẩu, chỉ đọc):</p>
         <ol class="muted" style="margin:0 0 10px;padding-left:20px;line-height:1.7"><li><b>Bằng extension</b>: mở <a href="https://www.instagram.com/accounts/login/" target="_blank" rel="noopener">instagram.com</a>, đăng nhập, bấm biểu tượng extension DANGKHOAGMS → <b>Đồng bộ tài khoản này</b>. Lần đầu cần vào <code>chrome://extensions</code> bấm tải lại (↻) extension.</li><li><b>Cửa sổ riêng</b>: bấm nút dưới → “Mở cửa sổ đăng nhập”.</li></ol>
         <button type="button" class="primary sm" data-act="login"><svg class="ico" aria-hidden="true"><use href="/icons.svg#i-user"/></svg> Đăng nhập Instagram</button>`}
  </section>`;
}

async function render() {
  const root = $("#ig-root");
  if (!root) return;
  try { data = await api("GET", "/api/ig"); } catch (e) { root.innerHTML = `<div class="alert err">${esc(e.message)}</div>`; return; }
  const m = data.mongo || {};
  const items = data.items.filter((x) => (!f.sourceId || x.sourceId === f.sourceId) && (f.status ? x.status === f.status : x.status !== "skipped"));
  root.innerHTML = `
    <div class="mk-head">
      <p class="muted">Theo dõi hashtag, trang cá nhân hoặc từ khoá trên Instagram. Tool đọc bài (chữ, số like, bình luận) như người xem bình thường, lưu vào MongoDB trên máy, AI tổng hợp đề tài đang ăn khách, gợi ý ý tưởng Shorts và viết lại caption theo giọng của bạn.</p>
      <span class="pill ${m.ok ? "ok" : "bad"}" title="${esc(m.url || "")}">${m.ok ? `MongoDB · ${esc(m.db)} · ${m.posts} bài Instagram` : `MongoDB lỗi: ${esc(m.error || "chưa kết nối")}`}</span>
    </div>
    ${accountCard()}
    <section class="card cv-add">
      <div class="card-head"><h3>Thêm nguồn</h3></div>
      <form id="ig-form" class="cv-form">
        <input id="ig-url" type="text" placeholder="Gõ #hashtag, @tentaikhoan, từ khoá (cần đăng nhập) hoặc dán link instagram.com" required>
        <button class="primary" type="submit"><svg class="ico" aria-hidden="true"><use href="/icons.svg#i-radar"/></svg> Thêm &amp; quét</button>
      </form>
      ${data.sources.length ? `<div class="cv-srcs">${data.sources.map(sourceRow).join("")}</div>` : ""}
    </section>
    <div class="cv-filters">
      <button class="chip ${!f.sourceId ? "on" : ""}" data-fs="">Mọi nguồn</button>
      ${data.sources.map((s) => `<button class="chip ${f.sourceId === s.id ? "on" : ""}" data-fs="${s.id}">${esc(s.name)}</button>`).join("")}
    </div>
    <div class="seg mk-tabs" role="tablist">
      ${[["cover", "Viết lại caption"], ["shorts", "Ý tưởng Shorts"], ["report", "Báo cáo"], ["posts", "Bài đã lưu"], ["stats", "Thống kê 7 ngày"]].map(([k, l]) => `<button type="button" class="${f.view === k ? "on" : ""}" data-view="${k}">${l}</button>`).join("")}
    </div>
    ${f.view !== "cover" ? `<section class="card"><div id="ig-view"><div class="muted">Đang tải…</div></div></section>` : `<div class="cv-filters"><span class="spacer"></span>
      <select id="ig-st" aria-label="Lọc theo trạng thái">${[["", "Đang làm"], ["new", "Mới"], ["covered", "Đã viết lại"], ["posted", "Đã đăng"], ["skipped", "Đã bỏ qua"]].map(([k, l]) => `<option value="${k}" ${k === f.status ? "selected" : ""}>${l}</option>`).join("")}</select></div>
    <div class="cv-list">${items.map(itemCard).join("") || `<div class="empty big">${data.sources.length ? "Chưa có bài nào. Bấm Quét ở nguồn để đọc bài." : "Thêm một nguồn ở trên để bắt đầu, vd #dongvat."}</div>`}</div>`}`;
  if (f.view !== "cover") loadView();
}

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
const repBlock = (rep) => `<div class="mk-rep-meta muted">${esc(rep.sourceName || "")} · ${esc(rep.range || rep.day)} · ${rep.postCount} bài · viết lúc ${new Date(rep.at).toLocaleString("vi-VN")}</div><div class="mk-rep">${reportHtml(rep)}</div>`;

async function loadView() {
  const box = $("#ig-view");
  if (!box) return;
  const sid = encodeURIComponent(f.sourceId);
  const scope = f.sourceId ? esc(data.sources.find((x) => x.id === f.sourceId)?.name || "") : "mọi nguồn";
  try {
    if (f.view === "shorts" || f.view === "report") {
      const shorts = f.view === "shorts";
      const { items } = await api("GET", `/api/ig/reports?sourceId=${sid}&kind=${shorts ? "shorts" : ""}`);
      const shortsSrc = data.sources.filter((x) => x.shorts);
      box.innerHTML = `${shorts ? `<p class="muted" style="margin-top:0">AI đọc bài từ các nguồn bật <b>Ý tưởng Shorts</b> (${shortsSrc.length ? shortsSrc.map((x) => esc(x.name)).join(", ") : "chưa có — bật ở danh sách nguồn phía trên"}), ưu tiên bài nhiều like, rồi gợi ý 10 ý tưởng Shorts hợp kênh YouTube của bạn. Mô tả kênh dùng chung với Radar Threads (sửa ở tab Ý tưởng Shorts của Radar Threads).</p>` : `<p class="muted" style="margin-top:0">Báo cáo cho <b>${scope}</b>: đề tài ăn khách (nhiều like), nhu cầu, đối thủ, cơ hội cho bạn.</p>`}
        <div class="mk-rep-bar">
          <select id="ig-rep-days" aria-label="Khoảng thời gian">${[["7", "7 ngày"], ["30", "30 ngày"], ["90", "90 ngày"], ["0", "Tất cả bài đã lưu"]].map(([k, l]) => `<option value="${k}" ${k === f.repDays ? "selected" : ""}>${l}</option>`).join("")}</select>
          <button type="button" class="sm primary" data-act="${shorts ? "shorts-report" : "report"}"><svg class="ico" aria-hidden="true"><use href="/icons.svg#i-spark"/></svg> ${shorts ? "AI gợi ý ý tưởng Shorts" : "AI tổng hợp"}</button>
          ${items.length > 1 ? `<select id="ig-rep-old" aria-label="Báo cáo cũ">${items.map((r, i) => `<option value="${i}">${esc(r.range || r.day)} · ${r.postCount} bài</option>`).join("")}</select>` : ""}
        </div>
        <div id="ig-rep">${items[0] ? repBlock(items[0]) : `<div class="empty">Chưa có. Chọn khoảng thời gian rồi bấm nút. Bài phổ biến trên Instagram thường đã đăng vài tháng, nên mặc định là “Tất cả bài đã lưu”.</div>`}</div>`;
      const old = $("#ig-rep-old");
      if (old) old.onchange = () => { $("#ig-rep").innerHTML = repBlock(items[Number(old.value)]); };
    } else if (f.view === "posts") {
      const r = await api("GET", `/api/ig/saved?sourceId=${sid}&days=${f.days}&q=${encodeURIComponent(f.q)}&sort=${f.sort}&limit=200`);
      box.innerHTML = `<div class="mk-rep-bar">
          <select id="ig-days" aria-label="Đăng trong">${[["7", "7 ngày"], ["30", "30 ngày"], ["90", "90 ngày"], ["0", "Tất cả"]].map(([k, l]) => `<option value="${k}" ${k === f.days ? "selected" : ""}>${l}</option>`).join("")}</select>
          <select id="ig-sort" aria-label="Sắp xếp">${[["likes", "Nhiều like nhất"], ["new", "Mới nhất"]].map(([k, l]) => `<option value="${k}" ${k === f.sort ? "selected" : ""}>${l}</option>`).join("")}</select>
          <input id="ig-q" type="search" placeholder="Tìm trong bài đã lưu…" value="${esc(f.q)}">
          <span class="muted">${r.total} bài · ${scope}</span>
        </div>
        <ol class="mk-posts">${r.items.map((p) => `<li>
          <div class="mk-post-meta"><b>@${esc(p.author || "")}</b><span class="ig-likes">${likesTxt(p)}</span><span class="muted">${p.postedAt ? new Date(p.postedAt).toLocaleDateString("vi-VN") : dmy(p.day)}</span>
            ${(p.sourceNames || []).map((k) => `<span class="chip">${esc(k)}</span>`).join("")}<a href="${esc(p.url)}" target="_blank" rel="noopener">Mở bài <svg class="ico" aria-hidden="true"><use href="/icons.svg#i-external"/></svg></a></div>
          <div class="mk-post-text">${esc(p.text)}</div></li>`).join("") || `<div class="empty">Không có bài nào trong khoảng này.</div>`}</ol>`;
    } else {
      const st = await api("GET", `/api/ig/stats?sourceId=${sid}`);
      const days = []; for (let i = 6; i >= 0; i--) { const d = new Date(); d.setDate(d.getDate() - i); days.push(d.toLocaleDateString("sv-SE")); }
      const max = Math.max(1, ...st.byDay.map((x) => x.n));
      const bar = (rows, key) => { const mx = Math.max(1, ...rows.map((x) => x.n)); return rows.map((x) => `<div class="mk-hrow"><span>${esc(x[key])}</span><i style="width:${Math.round((x.n / mx) * 100)}%"></i><b>${num(x.n)}</b></div>`).join("") || `<div class="muted">Chưa có dữ liệu</div>`; };
      box.innerHTML = `<div class="mk-stats">
        <div><h4>Bài theo ngày đăng</h4><div class="mk-cols">${days.map((d) => { const n = st.byDay.find((x) => x.day === d)?.n || 0; return `<div class="mk-col" title="${n} bài"><b>${n || ""}</b><i style="height:${Math.round((n / max) * 100)}%"></i><span>${dmy(d)}</span></div>`; }).join("")}</div></div>
        <div><h4>Tài khoản nhiều like nhất</h4>${bar(st.byAuthor, "author")}</div>
        <div><h4>Theo nguồn</h4>${bar(st.bySource, "source")}</div>
      </div>`;
    }
  } catch (e) { box.innerHTML = `<div class="alert err">${esc(e.message)}</div>`; }
}

async function onSubmit(e) {
  if (e.target.id !== "ig-form") return;
  e.preventDefault();
  const btn = e.target.querySelector("button[type=submit]");
  btn.disabled = true;
  try {
    const s = await api("POST", "/api/ig/sources", { url: $("#ig-url").value });
    toast(`Đã thêm ${s.name}. Đang đọc bài… (khoảng 1 phút)`, "info");
    await render();
    scan(s.id);
  } catch (err) { toast(err.message, "bad"); btn.disabled = false; }
}

async function scan(sid) {
  const p = api("POST", `/api/ig/sources/${sid}/scan`);
  setTimeout(render, 300);
  try { const r = await p; toast(`${r.added ? `Có ${r.added} bài mới` : `Không có bài mới (đọc được ${r.found} bài)`}${r.saved != null ? ` · lưu MongoDB ${r.saved} bài mới` : r.mongoError ? ` · chưa lưu được MongoDB: ${r.mongoError}` : ""}`, r.added ? "ok" : "info"); }
  catch (err) { toast(err.message, "bad"); }
  render();
}

async function saveEdit(card) {
  const ta = card?.querySelector("textarea");
  if (!ta) return;
  const it = data.items.find((x) => x.id === card.dataset.iid);
  if (it && ta.value !== (it.cover || "")) { await api("PATCH", `/api/ig/items/${it.id}`, { cover: ta.value }); it.cover = ta.value; }
}

async function onClick(e) {
  const fs = e.target.closest("[data-fs]");
  if (fs) { f.sourceId = fs.dataset.fs; return render(); }
  const vw = e.target.closest("[data-view]");
  if (vw) { f.view = vw.dataset.view; return render(); }
  const b = e.target.closest("[data-act]");
  if (!b || b.tagName === "TEXTAREA" || b.tagName === "INPUT" || b.tagName === "SELECT") return;
  const act = b.dataset.act;
  const sid = b.closest("[data-sid]")?.dataset.sid, card = b.closest("[data-iid]"), iid = card?.dataset.iid;
  if (act === "login") {
    if (!window.__planner?.openAddChannel) return toast("Chưa mở được hộp đăng nhập", "bad");
    return window.__planner.openAddChannel(); // đã chọn sẵn Instagram vì đang ở công tắc Instagram
  }
  if (act === "pick") { f.sourceId = f.sourceId === sid ? "" : sid; return render(); }
  if (act === "more") { card.querySelector(".cv-text").classList.remove("clip"); b.remove(); return; }
  if (act === "scan") { b.disabled = true; return scan(sid); }
  if (act === "del") {
    if (!confirm("Xoá nguồn này? Các bài chưa đăng của nguồn cũng bị xoá khỏi Radar Instagram (bài đã lưu trong MongoDB vẫn giữ).")) return;
    try { await api("DELETE", `/api/ig/sources/${sid}`); if (f.sourceId === sid) f.sourceId = ""; } catch (err) { toast(err.message, "bad"); }
    return render();
  }
  if (act === "copy") {
    const t = card.querySelector("textarea").value;
    try { await navigator.clipboard.writeText(t); toast("Đã chép caption — dán vào app Instagram khi đăng", "ok"); }
    catch { card.querySelector("textarea").select(); toast("Trình duyệt chặn chép tự động — caption đã được bôi đen, bấm Cmd+C", "info"); }
    return;
  }
  b.disabled = true;
  try {
    if (act === "rewrite") {
      toast("AI đang viết lại caption…", "info");
      await saveEdit(card);
      await api("POST", `/api/ig/items/${iid}/rewrite`, { extra: extra[iid] || "" });
      return await render();
    }
    if (act === "skip" || act === "unskip" || act === "done") {
      await saveEdit(card);
      await api("PATCH", `/api/ig/items/${iid}`, { status: act === "skip" ? "skipped" : act === "done" ? "posted" : "new" });
      return await render();
    }
    if (act === "report" || act === "shorts-report") {
      toast(act === "report" ? "AI đang đọc bài đã lưu và viết báo cáo… (khoảng 30 giây)" : "AI đang nghĩ ý tưởng Shorts… (khoảng 30 giây)", "info");
      await api("POST", "/api/ig/reports", { sourceId: f.sourceId, days: f.repDays, kind: act === "shorts-report" ? "shorts" : "" });
      toast("Xong", "ok");
      return await loadView();
    }
  } catch (err) { toast(err.message, "bad"); } finally { if (b.isConnected) b.disabled = false; }
}

function onInput(e) {
  const card = e.target.closest("[data-iid]");
  if (!card) return;
  if (e.target.dataset.act === "extra") extra[card.dataset.iid] = e.target.value;
  if (e.target.dataset.act === "edit") {
    const n = len(e.target.value);
    const c = card.querySelector("[data-count]");
    if (c) { c.textContent = `${n}/${data.max} ký tự`; c.classList.toggle("over", n > data.max); }
    for (const k of ["copy", "done"]) { const x = card.querySelector(`[data-act="${k}"]`); if (x) x.disabled = !e.target.value.trim(); }
  }
}
function onChange(e) {
  const id = e.target.id;
  if (id === "ig-st") { f.status = e.target.value; return render(); }
  if (id === "ig-rep-days") { f.repDays = e.target.value; return; }
  if (id === "ig-days") { f.days = e.target.value; return loadView(); }
  if (id === "ig-sort") { f.sort = e.target.value; return loadView(); }
  if (id === "ig-q") { f.q = e.target.value; return loadView(); }
  const card = e.target.closest("[data-iid]");
  if (e.target.dataset.act === "edit" && card) return saveEdit(card).catch(() => {});
  const act = e.target.dataset.act;
  if (act === "auto" || act === "shorts") {
    const sid = e.target.closest("[data-sid]").dataset.sid;
    api("PATCH", `/api/ig/sources/${sid}`, { [act]: e.target.checked })
      .then(() => { toast(act === "auto" ? (e.target.checked ? "Tự quét bài mới 6 giờ/lần" : "Đã tắt tự quét") : e.target.checked ? "Nguồn này dùng cho ý tưởng Shorts" : "Đã bỏ khỏi ý tưởng Shorts", "ok"); render(); })
      .catch((err) => toast(err.message, "bad"));
  }
}

let timer = null;
window.__ig = {
  onTab(tab) {
    clearInterval(timer);
    if (tab !== "ig-radar") return;
    const root = $("#ig-root");
    root.onclick = onClick; root.oninput = onInput; root.onchange = onChange; root.onsubmit = onSubmit;
    render();
    Promise.resolve(loadAll?.()).catch(() => {}).finally(() => { if ($(".tab.active[data-tab='ig-radar']")) render(); });
    timer = setInterval(() => {
      if (data.sources.some((s) => s.scanning) && !document.activeElement?.closest?.("#ig-root textarea, #ig-root input, #ig-root select")) render();
    }, 8000);
  },
};
