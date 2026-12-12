/* Radar bài viết: đọc bài từ trang cá nhân / fanpage khác → AI viết lại thành bài của bạn → Lịch đăng. */
const { state, $, api, esc, toast } = window.__app;

const ST = { new: ["Mới", "info"], covered: ["Đã viết lại", "warn"], posted: ["Đã đưa lên lịch", "ok"], skipped: ["Bỏ qua", ""] };
const f = { sourceId: "", status: "" };
const extra = {}; // yêu cầu thêm theo từng bài
const imgMode = {}; // none | original | card — ảnh kèm bài
const when = {}; // giờ hẹn theo bài (datetime-local)
let data = { sources: [], items: [], pages: [] };
const lastPage = () => localStorage.getItem("cv-page") || "";
const pageOf = (it) => { const pid = it.pageId ?? lastPage(); return (data.pages || []).find((p) => p.id === pid) || null; };
const FIT = { hop: ["Hợp mục đích Page", "ok"], vua: ["Hợp một phần", "warn"], khong: ["Không hợp Page", "bad"] };

const fbAccs = () => (state.accounts || []).filter((a) => a.platform === "facebook");
const ago = (iso) => {
  if (!iso) return "chưa quét";
  const m = Math.round((Date.now() - Date.parse(iso)) / 60000);
  return m < 1 ? "vừa xong" : m < 60 ? `${m} phút trước` : m < 1440 ? `${Math.round(m / 60)} giờ trước` : new Date(iso).toLocaleDateString("vi-VN");
};

function sourceRow(s) {
  const acc = fbAccs().find((a) => a.id === s.accountId);
  const n = data.items.filter((x) => x.sourceId === s.id && x.status === "new").length;
  return `<div class="cv-src ${s.id === f.sourceId ? "on" : ""}" data-sid="${s.id}">
    <button type="button" class="cv-src-main" data-act="pick" title="Chỉ xem bài của nguồn này">
      <b>${esc(s.name)}</b>${n ? `<span class="pill info">${n} mới</span>` : ""}
      <span class="muted">${s.scanning ? "đang quét…" : `quét ${ago(s.lastScanAt)}`} · ${acc ? `đọc bằng ${esc(acc.label)}` : "tự xoay vòng tài khoản"}</span>
      ${s.error ? `<span class="cv-err">${esc(s.error)}</span>` : ""}
    </button>
    <div class="cv-src-act">
      <a class="btn sm ghost" href="${esc(s.url)}" target="_blank" rel="noopener" title="Mở trang nguồn"><svg class="ico" aria-hidden="true"><use href="/icons.svg#i-external"/></svg></a>
      <label class="cv-auto" title="Tự quét bài mới 6 giờ/lần"><input type="checkbox" data-act="auto" ${s.auto ? "checked" : ""}> Tự quét</label>
      <button type="button" class="sm" data-act="scan" ${s.scanning ? "disabled" : ""}><svg class="ico" aria-hidden="true"><use href="/icons.svg#i-refresh"/></svg> Quét</button>
      <button type="button" class="sm ghost" data-act="del" aria-label="Xoá nguồn">✕</button>
    </div>
  </div>`;
}

function itemCard(it) {
  const s = data.sources.find((x) => x.id === it.sourceId);
  const [stl, stc] = ST[it.status] || [it.status, ""];
  const long = it.text.length > 420;
  const pg = pageOf(it);
  const mode = imgMode[it.id] || (it.card ? "card" : "none");
  return `<article class="card cv-item s-${it.status}" data-iid="${it.id}">
    <div class="cv-orig">
      <div class="cv-meta"><b>${esc(it.author || s?.name || "")}</b><span class="muted">tìm thấy ${ago(it.foundAt)}</span><span class="pill ${stc}">${stl}</span>
        <a href="${esc(it.url)}" target="_blank" rel="noopener">Bài gốc <svg class="ico" aria-hidden="true"><use href="/icons.svg#i-external"/></svg></a></div>
      ${it.image ? `<img class="cv-img" src="${esc(it.image)}" alt="" referrerpolicy="no-referrer" loading="lazy">` : ""}
      <div class="cv-text ${long ? "clip" : ""}">${esc(it.text)}</div>
      ${long ? `<button type="button" class="link sm" data-act="more">Xem hết</button>` : ""}
    </div>
    <div class="cv-new">
      <div class="cv-label">Bài của bạn</div>
      <div class="cv-target">
        <label>Đăng lên <select data-act="page" aria-label="Đăng lên">
          <option value="">Trang cá nhân / chọn trong Lịch đăng</option>
          ${(data.pages || []).map((p) => `<option value="${p.id}" ${pg?.id === p.id ? "selected" : ""}>Fanpage: ${esc(p.name)}</option>`).join("")}
        </select></label>
        ${pg ? `<div class="cv-purpose"><span class="muted">Mục đích Page${pg.purposeAuto ? " (AI đoán)" : ""}:</span> ${pg.purpose ? esc(pg.purpose) : `<i class="muted">chưa ghi, AI sẽ tự đoán khi viết</i>`} <button type="button" class="link sm" data-act="purpose">Sửa</button></div>` : ""}
      </div>
      ${it.fit && FIT[it.fit] ? `<div class="cv-fit"><span class="pill ${FIT[it.fit][1]}">${FIT[it.fit][0]}</span> <span class="muted">${esc(it.fitNote || "")}</span></div>` : ""}
      <textarea rows="8" data-act="edit" placeholder="${pg ? `Bấm “AI viết lại” để AI viết bài mới hợp mục đích Page ${esc(pg.name)}, hoặc tự viết vào đây.` : "Bấm “AI viết lại” để AI cover bài gốc theo giọng của bạn, hoặc tự viết vào đây."}">${esc(it.cover || "")}</textarea>
      <input type="text" data-act="extra" placeholder="Yêu cầu thêm (không bắt buộc), vd: ngắn hơn, thêm lời kêu gọi inbox, giọng vui" value="${esc(extra[it.id] || "")}">
      <div class="cv-imgopt" role="radiogroup" aria-label="Ảnh kèm bài">
        <span class="muted">Ảnh:</span>
        ${[["none", "Không ảnh"], ...(it.image ? [["original", "Ảnh bài gốc"]] : []), ["card", "Tạo ảnh thiết kế"]].map(([k, l]) => `<label><input type="radio" name="img-${it.id}" data-act="imgmode" value="${k}" ${mode === k ? "checked" : ""}> ${l}</label>`).join("")}
      </div>
      ${mode === "original" ? `<p class="muted sm">Chỉ dùng ảnh gốc khi bạn được phép dùng ảnh đó.</p>` : ""}
      ${mode === "card" ? `<div class="cv-card">
        ${it.card ? `<img src="${esc(it.card)}" alt="Ảnh thiết kế">` : `<div class="cv-card-empty muted">Chưa có ảnh. Bấm “Vẽ ảnh”.</div>`}
        <div class="cv-card-form">
          <input type="text" data-act="headline" placeholder="Tiêu đề trên ảnh (để trống: lấy câu đầu bài)" value="${esc(it.headline || "")}">
          <input type="text" data-act="sub" placeholder="Câu phụ (không bắt buộc)" value="${esc(it.sub || "")}">
          <button type="button" class="sm" data-act="card">${it.card ? "Vẽ lại ảnh" : "Vẽ ảnh"}</button>
          <span class="muted sm">Ảnh vẽ ngay trên máy (1080×1350), không dùng dịch vụ ngoài.</span>
        </div>
      </div>` : ""}
      <div class="cv-actions">
        <button type="button" class="sm" data-act="rewrite"><svg class="ico" aria-hidden="true"><use href="/icons.svg#i-spark"/></svg> ${it.cover ? "AI viết lại lần nữa" : "AI viết lại"}</button>
        ${pg ? `<input type="datetime-local" data-act="when" aria-label="Giờ đăng" value="${esc(when[it.id] || "")}" title="Để trống = đăng ngay">
        <button type="button" class="sm primary" data-act="schedule" ${it.cover ? "" : "disabled"}><svg class="ico" aria-hidden="true"><use href="/icons.svg#i-calendar"/></svg> ${when[it.id] ? "Hẹn giờ lên Page" : "Đăng lên Page"}</button>`
        : `<button type="button" class="sm primary" data-act="post" ${it.cover ? "" : "disabled"}><svg class="ico" aria-hidden="true"><use href="/icons.svg#i-calendar"/></svg> Đăng / hẹn giờ</button>`}
        <span class="spacer"></span>
        ${it.status !== "skipped" ? `<button type="button" class="sm ghost" data-act="skip">Bỏ qua</button>` : `<button type="button" class="sm ghost" data-act="unskip">Khôi phục</button>`}
      </div>
    </div>
  </article>`;
}

async function render() {
  const root = $("#cover-root");
  if (!root) return;
  try { data = await api("GET", "/api/cover"); } catch (e) { root.innerHTML = `<div class="alert err">${esc(e.message)}</div>`; return; }
  const accs = fbAccs();
  const items = data.items.filter((x) => (!f.sourceId || x.sourceId === f.sourceId) && (f.status ? x.status === f.status : x.status !== "skipped"));
  root.innerHTML = `
    <p class="muted">Theo dõi trang cá nhân hoặc fanpage bạn thích. Tool đọc bài mới (như người xem bình thường, không bấm gì trên trang đó), AI viết lại thành bài của bạn theo giọng các bài bạn từng đăng, rồi bạn chọn đăng ngay hoặc hẹn giờ lên trang cá nhân / fanpage của mình.</p>
    <section class="card cv-add">
      <div class="card-head"><h3>Thêm trang nguồn</h3></div>
      <form id="cv-form" class="cv-form">
        <input id="cv-url" type="text" placeholder="Link trang cá nhân hoặc fanpage, vd facebook.com/tentrang" required>
        ${accs.length > 1 ? `<select id="cv-acc" aria-label="Đọc bằng tài khoản"><option value="">Đọc bằng: tự xoay vòng</option>${accs.map((a) => `<option value="${a.id}">Đọc bằng: ${esc(a.label)}</option>`).join("")}</select>` : ""}
        <button class="primary" type="submit"><svg class="ico" aria-hidden="true"><use href="/icons.svg#i-radar"/></svg> Thêm &amp; quét</button>
      </form>
      ${accs.length ? "" : `<p class="cv-err">Cần đăng nhập ít nhất một tài khoản Facebook (mục Tài khoản) để đọc bài.</p>`}
      ${data.sources.length ? `<div class="cv-srcs">${data.sources.map(sourceRow).join("")}</div>` : ""}
    </section>
    <div class="cv-filters">
      <button class="chip ${!f.sourceId ? "on" : ""}" data-fs="">Mọi nguồn</button>
      ${data.sources.map((s) => `<button class="chip ${f.sourceId === s.id ? "on" : ""}" data-fs="${s.id}">${esc(s.name)}</button>`).join("")}
      <span class="spacer"></span>
      <select id="cv-st" aria-label="Lọc theo trạng thái">${[["", "Đang làm"], ["new", "Mới"], ["covered", "Đã viết lại"], ["posted", "Đã đưa lên lịch"], ["skipped", "Đã bỏ qua"]].map(([k, l]) => `<option value="${k}" ${k === f.status ? "selected" : ""}>${l}</option>`).join("")}</select>
    </div>
    <div class="cv-list">${items.map(itemCard).join("") || `<div class="empty big">${data.sources.length ? "Chưa có bài nào. Bấm Quét ở nguồn để đọc bài mới." : "Thêm một trang nguồn ở trên để bắt đầu."}</div>`}</div>`;
}

async function onSubmit(e) {
  if (e.target.id !== "cv-form") return;
  e.preventDefault();
  const btn = e.target.querySelector("button[type=submit]");
  btn.disabled = true;
  try {
    const s = await api("POST", "/api/cover/sources", { url: $("#cv-url").value, accountId: $("#cv-acc")?.value || "" });
    toast(`Đã thêm ${s.name}. Đang đọc bài… (khoảng 1 phút)`, "info");
    await render();
    scan(s.id);
  } catch (err) { toast(err.message, "bad"); btn.disabled = false; }
}

async function scan(sid) {
  const p = api("POST", `/api/cover/sources/${sid}/scan`);
  setTimeout(render, 300);
  try { const r = await p; toast(r.added ? `Có ${r.added} bài mới` : `Không có bài mới (đọc được ${r.found} bài)`, r.added ? "ok" : "info"); }
  catch (err) { toast(err.message, "bad"); }
  render();
}

async function onClick(e) {
  const fs = e.target.closest("[data-fs]");
  if (fs) { f.sourceId = fs.dataset.fs; return render(); }
  const b = e.target.closest("[data-act]");
  if (!b || b.tagName === "TEXTAREA" || b.tagName === "INPUT") return;
  const act = b.dataset.act;
  const srcEl = b.closest("[data-sid]"), card = b.closest("[data-iid]");
  const sid = srcEl?.dataset.sid, iid = card?.dataset.iid;
  if (act === "pick") { f.sourceId = f.sourceId === sid ? "" : sid; return render(); }
  if (act === "more") { card.querySelector(".cv-text").classList.remove("clip"); b.remove(); return; }
  if (act === "scan") { b.disabled = true; return scan(sid); }
  if (act === "del") {
    if (!confirm("Xoá nguồn này? Các bài chưa đăng của nguồn cũng bị xoá khỏi Radar.")) return;
    try { await api("DELETE", `/api/cover/sources/${sid}`); if (f.sourceId === sid) f.sourceId = ""; } catch (err) { toast(err.message, "bad"); }
    return render();
  }
  b.disabled = true;
  try {
    if (act === "rewrite") {
      toast("AI đang viết lại…", "info");
      await saveEdit(card);
      const it = data.items.find((x) => x.id === iid);
      await api("POST", `/api/cover/items/${iid}/rewrite`, { extra: extra[iid] || "", pageId: pageOf(it)?.id || "" });
      await render();
      return;
    }
    if (act === "purpose") {
      const pg = pageOf(data.items.find((x) => x.id === iid));
      const v = prompt(`Mục đích của Page "${pg.name}" (AI dựa vào đây để viết lại bài cho hợp):`, pg.purpose || "");
      if (v === null) return;
      await api("PATCH", `/api/cover/pages/${pg.id}`, { purpose: v });
      toast("Đã lưu mục đích Page", "ok");
      return render();
    }
    if (act === "card") {
      toast("Đang vẽ ảnh…", "info");
      await saveEdit(card);
      await api("POST", `/api/cover/items/${iid}/card`, { headline: card.querySelector('[data-act="headline"]')?.value ?? undefined, sub: card.querySelector('[data-act="sub"]')?.value ?? undefined });
      imgMode[iid] = "card";
      return render();
    }
    if (act === "schedule") {
      const it = data.items.find((x) => x.id === iid);
      const pg = pageOf(it);
      const text = card.querySelector("textarea").value.trim();
      if (!text) return toast("Bài đang trống", "bad");
      const at = when[iid] ? new Date(when[iid]).toISOString() : null;
      if (at && Date.parse(at) < Date.now() + 10 * 60_000) return toast("Giờ hẹn phải sau ít nhất 10 phút (hoặc để trống để đăng ngay)", "bad");
      const mode = imgMode[iid] || (it.card ? "card" : "none");
      if (!confirm(`${at ? `Hẹn đăng lúc ${new Date(at).toLocaleString("vi-VN")}` : "Đăng ngay"} lên Page "${pg.name}"${mode === "card" ? " kèm ảnh thiết kế" : mode === "original" ? " kèm ảnh bài gốc" : ""}?`)) return;
      await api("POST", `/api/cover/items/${iid}/schedule`, { pageId: pg.id, scheduledAt: at, image: mode, text });
      toast(at ? `Đã hẹn giờ trên ${pg.name}. Xem ở Fanpage (API) → Bài đăng.` : `Đã đưa lên ${pg.name}, app sẽ đăng trong ít phút.`, "ok");
      return render();
    }
    if (act === "skip" || act === "unskip") { await api("PATCH", `/api/cover/items/${iid}`, { status: act === "skip" ? "skipped" : "new" }); return render(); }
    if (act === "post") return await openPost(card, iid);
  } catch (err) { toast(err.message, "bad"); } finally { if (b.isConnected) b.disabled = false; }
}

async function saveEdit(card) {
  const ta = card?.querySelector("textarea");
  if (!ta) return;
  const it = data.items.find((x) => x.id === card.dataset.iid);
  if (it && ta.value !== (it.cover || "")) { await api("PATCH", `/api/cover/items/${it.id}`, { cover: ta.value }); it.cover = ta.value; }
}

/** Mở hộp soạn bài của Lịch đăng với nội dung đã viết lại — chọn trang cá nhân / fanpage và giờ đăng ở đó. */
async function openPost(card, iid) {
  await saveEdit(card);
  const it = data.items.find((x) => x.id === iid);
  const text = card.querySelector("textarea").value.trim();
  if (!text) return toast("Bài đang trống", "bad");
  let media = [];
  if (imgMode[iid] === "original") {
    toast("Đang tải ảnh gốc…", "info");
    try { media = [await api("GET", `/api/cover/items/${iid}/image`)]; } catch (err) { toast(err.message, "bad"); return; }
  }
  const s = data.sources.find((x) => x.id === it.sourceId);
  // Đăng bằng tài khoản được phép đăng (bỏ tài khoản "Chỉ đọc").
  const doers = fbAccs().filter((a) => a.pool?.role !== "read");
  const accountId = (doers.find((a) => a.id === s?.accountId) || doers[0])?.id;
  if (!window.__planner?.openComposer) return toast("Chưa mở được hộp soạn bài", "bad");
  // Chọn sẵn trang cá nhân của tài khoản đọc bài; đổi sang fanpage ngay trong hộp soạn bài.
  if (imgMode[iid] === "card" && it.card) media = [await (await fetch(it.card)).blob().then((b) => new Promise((r) => { const fr = new FileReader(); fr.onload = () => r({ name: "anh-thiet-ke.png", type: "image/png", dataUrl: fr.result }); fr.readAsDataURL(b); }))];
  window.__planner.openComposer({ content: text, media, targets: accountId ? [{ accountId, type: "profile", targetId: "" }] : [] });
  pendingIid = iid; // chỉ đánh dấu "đã đưa lên lịch" khi bạn thật sự lưu bài trong hộp soạn
}
let pendingIid = "";
window.addEventListener("post:created", async () => {
  if (!pendingIid) return;
  const iid = pendingIid;
  pendingIid = "";
  try { await api("PATCH", `/api/cover/items/${iid}`, { status: "posted" }); } catch { /* bỏ qua */ }
  if ($(".tab.active[data-tab='cover']")) render();
});

function onInput(e) {
  const card = e.target.closest("[data-iid]");
  if (!card) return;
  if (e.target.dataset.act === "extra") extra[card.dataset.iid] = e.target.value;
  if (e.target.dataset.act === "edit") { const btn = card.querySelector('[data-act="post"],[data-act="schedule"]'); if (btn) btn.disabled = !e.target.value.trim(); }
}
function onChange(e) {
  if (e.target.id === "cv-st") { f.status = e.target.value; return render(); }
  const card = e.target.closest("[data-iid]");
  const a = e.target.dataset.act;
  if (a === "imgmode" && card) { imgMode[card.dataset.iid] = e.target.value; return render(); }
  if (a === "page" && card) {
    const iid = card.dataset.iid, v = e.target.value;
    localStorage.setItem("cv-page", v);
    const it = data.items.find((x) => x.id === iid); if (it) it.pageId = v;
    api("PATCH", `/api/cover/items/${iid}`, { pageId: v }).then(render).catch((err) => toast(err.message, "bad"));
    return;
  }
  if (a === "when" && card) { when[card.dataset.iid] = e.target.value; return render(); }
  if (e.target.dataset.act === "edit" && card) saveEdit(card).catch(() => {});
  if (e.target.dataset.act === "auto") {
    const sid = e.target.closest("[data-sid]").dataset.sid;
    api("PATCH", `/api/cover/sources/${sid}`, { auto: e.target.checked })
      .then(() => toast(e.target.checked ? "Tự quét bài mới 6 giờ/lần" : "Đã tắt tự quét", "ok"))
      .catch((err) => toast(err.message, "bad"));
  }
}

let timer = null;
window.__cover = {
  onTab(tab) {
    clearInterval(timer);
    if (tab !== "cover") return;
    const root = $("#cover-root");
    root.onclick = onClick; root.oninput = onInput; root.onchange = onChange; root.onsubmit = onSubmit;
    render();
    // Đang quét thì làm mới để thấy kết quả; không làm mới khi đang gõ.
    timer = setInterval(() => {
      if (data.sources.some((s) => s.scanning) && !document.activeElement?.closest?.("#cover-root textarea, #cover-root input")) render();
    }, 8000);
  },
};
