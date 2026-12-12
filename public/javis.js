/* Trợ lý AI đăng bài: viết content bằng AI và tạo ảnh/video, rồi đưa sang Lịch đăng. */
const { $, api, esc, toast } = window.__app;
const time = (t) => (t ? new Date(t).toLocaleString("vi-VN") : "—");
let B = null;

async function loadBrain() { B = await api("GET", "/api/brain"); return B; }
const skillOpts = (sel) => B.skills.map((s) => `<option value="${s.id}" ${s.id === sel ? "selected" : ""}>${esc(s.name)}</option>`).join("");

/* ----------------------------- Viết content ---------------------------- */
async function renderWrite() {
  await loadBrain();
  $("#jv-write").innerHTML = `
    <div class="card"><h3>Viết content</h3>
      <div class="jv-row"><select id="jv-w-skill">${skillOpts()}</select></div>
      <textarea id="jv-w-topic" rows="3" placeholder="Chủ đề, ví dụ: Ra mắt khoá học dựng video AI cho người mới"></textarea>
      <input id="jv-w-extra" placeholder="Yêu cầu thêm (không bắt buộc)">
      <button class="primary sm" data-act="write"><svg class="ico" aria-hidden="true"><use href="/icons.svg#i-spark"/></svg> Viết bằng AI</button></div>
    <div id="jv-studio"></div>
    <div id="jv-w-list">${B.writes.map(writeCard).join("") || `<div class="empty">Chưa viết bài nào.</div>`}</div>`;
  await renderStudio();
}
const writeCard = (w) => `<div class="card"><div class="muted">${esc(w.skill)} · ${time(w.at)} · ${w.credits} credit</div><strong>${esc(w.topic)}</strong>
  <div class="jv-pre">${esc(w.text)}</div><button class="sm" data-act="copy" data-text="${esc(w.text)}">Chép</button> <button class="sm" data-act="to-post" data-text="${esc(w.text)}">Đăng bài${PICK.size ? ` kèm ${PICK.size} ảnh` : ""}</button></div>`;

/* -------------------------------- Sự kiện ------------------------------ */
const busy = async (b, fn) => { b.disabled = true; try { await fn(); } catch (e) { toast(e.message, "bad"); } finally { b.disabled = false; } };


/* -------------------------------- Studio ------------------------------- */
let CAT = null, stTimer = null, REF = "";
const PICK = new Set();
async function renderStudio() {
  CAT ||= await api("GET", "/api/studio/catalog").catch(() => ({ image: [], video: [] }));
  const jobs = await api("GET", "/api/studio");
  const kind = $("#jv-st-kind")?.value || "image";
  const keep = { p: $("#jv-st-prompt")?.value || "", m: $("#jv-st-model")?.value, ar: $("#jv-st-ar")?.value || (kind === "video" ? "9:16" : "1:1") };
  const models = kind === "video"
    ? CAT.video.flatMap((v) => v.options.map((o) => ({ v: `${v.id}|${o.duration}`, t: `${v.id} · ${o.duration}s · ${o.credits} credit`, c: o.credits }))).sort((a, b) => a.c - b.c)
    : CAT.image.map((m) => ({ v: m.id, t: `${m.id}${m.credits != null ? " · " + m.credits + " credit" : ""}`, c: m.credits ?? 999 })).sort((a, b) => a.c - b.c);
  $("#jv-studio").innerHTML = `
    <div class="card"><h3>Tạo ảnh / video AI</h3>
      <div class="jv-row"><select id="jv-st-kind"><option value="image" ${kind === "image" ? "selected" : ""}>Ảnh</option><option value="video" ${kind === "video" ? "selected" : ""}>Video</option></select>
        <select id="jv-st-model">${models.map((m) => `<option value="${esc(m.v)}" ${m.v === keep.m ? "selected" : ""}>${esc(m.t)}</option>`).join("")}</select>
        <select id="jv-st-ar">${["1:1", "9:16", "16:9", "4:5"].map((r) => `<option ${r === keep.ar ? "selected" : ""}>${r}</option>`).join("")}</select></div>
      <textarea id="jv-st-prompt" rows="3" placeholder="Mô tả, ví dụ: cốc cà phê sữa đá trên bàn gỗ, ánh nắng sáng, ảnh sản phẩm">${esc(keep.p)}</textarea>
      <div class="jv-row"><label class="sm jv-file"><svg class="ico" aria-hidden="true"><use href="/icons.svg#i-upload"/></svg> Tải ảnh mẫu lên<input type="file" id="jv-st-file" accept="image/*" hidden></label>
        <input id="jv-st-img" placeholder="hoặc dán link ảnh mẫu (không bắt buộc)" value="${esc(REF)}">
        ${REF ? `<img src="${esc(REF)}" class="jv-ref"><button class="sm ghost" data-act="st-unref">Bỏ ảnh mẫu</button>` : ""}</div>
      <div class="muted">${kind === "video" ? "Có ảnh mẫu = video chuyển động từ ảnh đó." : "Có ảnh mẫu = AI sửa/biến tấu từ ảnh đó."}</div>
      <div class="jv-row"><button class="primary sm" data-act="st-go"><svg class="ico" aria-hidden="true"><use href="/icons.svg#i-spark"/></svg> Tạo</button></div> <span class="muted">Trừ credit RevidAPI theo giá ghi cạnh model.</span></div>
    <div class="jv-grid">${jobs.map((j) => `<div class="card"><div class="muted">${j.kind === "video" ? "Video" : "Ảnh"} · ${esc(j.model || "")} · ${time(j.createdAt)}</div>
      ${j.status === "done" ? (j.kind === "video" ? `<video src="${esc(j.url)}" controls style="width:100%"></video>` : `<img src="${esc(j.url)}" style="width:100%;border-radius:8px">`) : j.status === "error" ? `<div class="pill bad">lỗi</div><div class="muted">${esc(j.error)}</div>` : `<div class="pill">đang tạo…</div>`}
      <div class="jv-pre">${esc(j.prompt)}</div>
      ${j.status === "done" ? `<a class="sm" href="${esc(j.url)}" download>Tải về</a> ${j.kind !== "video" ? `<button class="sm" data-act="st-ref" data-id="${esc(j.mediaId)}">Dùng làm ảnh mẫu</button> <button class="sm primary" data-act="st-post" data-url="${esc(j.url)}">Đăng bài với ảnh này</button> <label class="jv-check"><input type="checkbox" data-pick="${esc(j.url)}" ${PICK.has(j.url) ? "checked" : ""}> chọn</label> ` : ""}` : ""}${j.status !== "running" ? `<button class="sm ghost" data-act="st-del" data-id="${j.id}">Xoá</button>` : ""}</div>`).join("") || `<div class="empty">Chưa tạo gì.</div>`}</div>`;
  clearInterval(stTimer);
  if (jobs.some((j) => j.status === "running")) stTimer = setInterval(() => { if (document.activeElement?.closest("#jv-studio textarea, #jv-studio input")) return; renderStudio().catch(() => {}); }, 8000);
}

async function toMedia(urls) {
  return Promise.all(urls.map(async (u) => { const bl = await (await fetch(u)).blob(); const dataUrl = await new Promise((ok) => { const r = new FileReader(); r.onload = () => ok(r.result); r.readAsDataURL(bl); }); return { name: u.split("/").pop(), type: bl.type, dataUrl }; }));
}
async function onClick(e) {
  const pk = e.target.closest("[data-pick]");
  if (pk) { pk.checked ? PICK.add(pk.dataset.pick) : PICK.delete(pk.dataset.pick); document.querySelectorAll('#jv-w-list [data-act="to-post"]').forEach((x) => x.textContent = PICK.size ? `Đăng bài kèm ${PICK.size} ảnh` : "Đăng bài"); return; }
  const b = e.target.closest("[data-act]");
  if (!b) return;
  const a = b.dataset.act, x = b.dataset.id;
  await busy(b, async () => {
    if (a === "write") { toast("Đang viết…", "info"); await api("POST", "/api/write", { skillId: $("#jv-w-skill").value, topic: $("#jv-w-topic").value, extra: $("#jv-w-extra").value }); await renderWrite(); toast("Đã viết xong", "ok"); }
    else if (a === "copy") { await navigator.clipboard.writeText(b.dataset.text); toast("Đã chép", "ok"); }
    else if (a === "to-post") { const media = await toMedia([...PICK]); window.__app.goto?.("calendar"); window.__planner?.openComposer({ content: b.dataset.text, media }); }
    else if (a === "st-post") { const media = await toMedia([b.dataset.url]); window.__app.goto?.("calendar"); window.__planner?.openComposer({ content: "", media }); }
    else if (a === "st-go") {
      const kind = $("#jv-st-kind").value, [model, dur] = $("#jv-st-model").value.split("|");
      await api("POST", "/api/studio", { kind, model, duration: dur ? Number(dur) : undefined, aspect_ratio: $("#jv-st-ar").value, prompt: $("#jv-st-prompt").value, img_url: $("#jv-st-img").value.trim() || undefined });
      $("#jv-st-prompt").value = ""; REF = ""; toast("Đang tạo — kết quả hiện bên dưới", "ok"); await renderStudio();
    }
    else if (a === "st-ref") { toast("Đang chuẩn bị ảnh mẫu…", "info"); REF = (await api("POST", "/api/studio/upload", { mediaId: x })).url; await renderStudio(); window.scrollTo({ top: 0, behavior: "smooth" }); toast("Đã đặt ảnh mẫu — chọn Ảnh hoặc Video rồi bấm Tạo", "ok"); }
    else if (a === "st-unref") { REF = ""; await renderStudio(); }
    else if (a === "st-del") { await api("DELETE", `/api/studio/${x}`); await renderStudio(); }
  });
}

const VIEWS = { "jv-write": renderWrite };
window.__javis = {
  onTab(t) {
    clearInterval(stTimer);
    const fn = VIEWS[t]; if (!fn) return;
    const root = $("#" + t); root.onclick = onClick;
    root.onchange = async (e) => {
      if (e.target.id === "jv-st-file" && e.target.files[0]) {
        const f = e.target.files[0]; if (f.size > 20e6) return toast("Ảnh quá 20MB", "bad");
        toast("Đang tải ảnh lên…", "info");
        const dataUrl = await new Promise((ok) => { const r = new FileReader(); r.onload = () => ok(r.result); r.readAsDataURL(f); });
        try { REF = (await api("POST", "/api/studio/upload", { dataUrl })).url; toast("Đã tải ảnh mẫu", "ok"); await renderStudio(); } catch (err) { toast(err.message, "bad"); }
        return;
      }
      if (e.target.id === "jv-st-img") REF = e.target.value.trim();
      if (e.target.id === "jv-st-kind") { $("#jv-st-ar").value = e.target.value === "video" ? "9:16" : "1:1"; $("#jv-st-model").value = ""; renderStudio(); } };
    fn().catch((e) => toast(e.message, "bad"));
  },
};
