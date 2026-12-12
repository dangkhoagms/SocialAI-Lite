/* Công tắc Tất cả · Facebook · Zalo: cả dashboard chỉ hiện phần của nền tảng đang chọn.
   Kèm trang "AI cho Zalo" (nhóm Zalo: chỉ đọc / AI soạn, tôi duyệt / AI tự trả lời). */
const { $, $$, api, esc, toast, goto } = window.__app;

const SALE = document.body.dataset.edition === "sale";
const PF = [["facebook", "Facebook"], ["zalo", "Zalo"], ["threads", "Threads"], ["instagram", "Instagram"], ["telegram", "Telegram"], ["youtube", "YouTube"]]
  .filter(([k]) => !SALE || k === "facebook" || k === "zalo");
let pf = "facebook";
try { pf = localStorage.getItem("dkg.pf") || ""; } catch {}
if (!PF.some(([k]) => k === pf)) pf = "facebook";

const sw = document.createElement("div");
sw.className = "pf-switch";
sw.setAttribute("role", "radiogroup");
sw.setAttribute("aria-label", "Nền tảng đang xem");
// Biểu tượng đơn giản theo màu từng nền tảng (không dùng logo thương hiệu).
const PF_IC = {
  facebook: `<path d="M13.5 21v-7.5h2.6l.4-3h-3V8.6c0-.9.3-1.5 1.5-1.5h1.6V4.4c-.3 0-1.2-.1-2.3-.1-2.3 0-3.8 1.4-3.8 3.9v2.3H8v3h2.5V21z"/>`,
  zalo: `<path d="M12 4c-4.7 0-8.5 3.2-8.5 7.2 0 2.2 1.2 4.2 3 5.5L6 20l3.6-1.8c.8.2 1.6.3 2.4.3 4.7 0 8.5-3.2 8.5-7.3S16.7 4 12 4z"/>`,
  threads: `<path d="M12 3.5a8.5 8.5 0 1 0 4.6 15.6l-1-1.6A6.6 6.6 0 1 1 18.6 12c0 1.6-.7 2.6-1.7 2.6s-1.5-.7-1.5-1.8V8.5h-1.8v.8a3.9 3.9 0 1 0 .3 5.6c.6 1 1.6 1.6 3 1.6 2.1 0 3.6-1.8 3.6-4.5A8.5 8.5 0 0 0 12 3.5zm0 10.7a2.2 2.2 0 1 1 0-4.4 2.2 2.2 0 0 1 0 4.4z"/>`,
  instagram: `<path d="M8 3.5h8A4.5 4.5 0 0 1 20.5 8v8a4.5 4.5 0 0 1-4.5 4.5H8A4.5 4.5 0 0 1 3.5 16V8A4.5 4.5 0 0 1 8 3.5zm0 1.8A2.7 2.7 0 0 0 5.3 8v8A2.7 2.7 0 0 0 8 18.7h8a2.7 2.7 0 0 0 2.7-2.7V8A2.7 2.7 0 0 0 16 5.3zm4 3a3.7 3.7 0 1 1 0 7.4 3.7 3.7 0 0 1 0-7.4zm0 1.8a1.9 1.9 0 1 0 0 3.8 1.9 1.9 0 0 0 0-3.8zm4.3-2.9a.9.9 0 1 1 0 1.8.9.9 0 0 1 0-1.8z"/>`,
  telegram: `<path d="M20.6 4.4 3.4 11c-1.1.4-1.1 1.1-.2 1.4l4.4 1.4 1.7 5.2c.2.6.4.8.8.8.4 0 .6-.2.9-.5l2.1-2 4.4 3.2c.8.4 1.4.2 1.6-.8l2.9-13.6c.3-1.2-.4-1.7-1.4-1.3zM9.3 13.6l8.3-5.2c.4-.2.7-.1.4.2l-7 6.3-.3 3z"/>`,
  youtube: `<path d="M21 8.2c-.2-1.4-.9-2.4-2.4-2.6C16.3 5.3 12 5.3 12 5.3s-4.3 0-6.6.3C3.9 5.8 3.2 6.8 3 8.2 2.8 9.5 2.8 12 2.8 12s0 2.5.2 3.8c.2 1.4.9 2.4 2.4 2.6 2.3.3 6.6.3 6.6.3s4.3 0 6.6-.3c1.5-.2 2.2-1.2 2.4-2.6.2-1.3.2-3.8.2-3.8s0-2.5-.2-3.8zM10.2 15V9l5.2 3z"/>`,
};
sw.innerHTML = PF.map(([k, l]) => `<button type="button" role="radio" data-pf-pick="${k}"><svg class="pf-ic" viewBox="0 0 24 24" aria-hidden="true" fill="currentColor">${PF_IC[k] || ""}</svg><span>${l}</span></button>`).join("");
document.querySelector(".brand").after(sw);

function apply(next, { notify = true } = {}) {
  pf = next;
  window.__pf = pf;
  document.body.dataset.pf = pf;
  const nm = $("#pf-name"); if (nm) nm.textContent = (PF.find(([k]) => k === pf) || PF[0])[1];
  try { localStorage.setItem("dkg.pf", pf); } catch {}
  for (const b of $$("[data-pf-pick]", sw)) { const on = b.dataset.pfPick === pf; b.classList.toggle("on", on); b.setAttribute("aria-checked", String(on)); }
  // Đang mở một mục không thuộc nền tảng này → về Tổng quan.
  const active = $("#nav .nav-items button.active");
  if (active && active.dataset.pf && pf && active.dataset.pf !== pf) goto("overview");
  if (notify) window.dispatchEvent(new CustomEvent("pfchange", { detail: pf }));
}
/* Đối thủ & KOL chỉ dành cho nick Facebook cá nhân, Threads và Instagram (không cho Fanpage API, Zalo, Telegram, YouTube). */
function rivalsGate() {
  const acc = String(window.__acc || "");
  const on = pf === "threads" || pf === "instagram" || (pf === "facebook" && !acc.startsWith("fbp_"));
  document.body.dataset.rivalsOff = on ? "" : "1";
  if (!on && $("#nav .nav-items button.active")?.dataset.tab === "rivals") goto("overview");
}
window.addEventListener("pfchange", rivalsGate);
window.addEventListener("accchange", rivalsGate);
window.addEventListener("load", rivalsGate); // switcher.js nạp sau và mới biết tài khoản đã chọn
sw.onclick = (e) => { const b = e.target.closest("[data-pf-pick]"); if (b && b.dataset.pfPick !== pf) apply(b.dataset.pfPick); };
apply(pf, { notify: false });
rivalsGate();

/* ------------------------------ AI cho Zalo ------------------------------ */
const DESC = {
  doc: "AI không soạn, không gửi gì trong nhóm. Tin nhóm vẫn hiện ở Tin nhắn để bạn đọc.",
  duyet: "AI soạn sẵn câu trả lời cho tin nhóm. Bạn xem ở Chờ duyệt, bấm duyệt mới gửi.",
  "tu-dong": "AI tự trả lời tin nhóm, không chờ bạn. Chỉ chạy khi chế độ chung (thanh trên) là \"AI tự làm\". Mọi tin gửi đi đều ghi ở Lịch sử hoạt động.",
};
async function renderZaloAi() {
  const root = $("#zalo-ai-root");
  if (!root) return;
  let s;
  try { s = await api("GET", "/api/zalo-ai"); } catch (e) { root.innerHTML = `<div class="alert err">${esc(e.message)}</div>`; return; }
  root.innerHTML = `
    <p class="muted">Chỉnh AI được làm gì trên Zalo. Thay đổi có hiệu lực ngay.</p>
    <section class="card za-card">
      <h3>Tin nhắn riêng (chat 1-1) <span class="muted">· ${s.counts.private} tin</span></h3>
      <p class="muted">Theo <b>chế độ chung</b> ở thanh trên cùng: Tự tay / AI soạn, tôi duyệt / AI tự làm.</p>
    </section>
    <section class="card za-card">
      <h3>Nhóm Zalo <span class="muted">· ${s.counts.group} tin</span></h3>
      <div class="sw-opts" role="radiogroup" aria-label="AI trong nhóm Zalo">
        ${s.modes.map((m) => `<label class="sw-opt ${m.id === s.groupMode ? "on" : ""}"><input type="radio" name="za-group" value="${m.id}" ${m.id === s.groupMode ? "checked" : ""}><b>${esc(m.label)}${m.id === "doc" ? ` <em class="sw-rec">Mặc định</em>` : ""}</b><span class="muted">${DESC[m.id]}</span></label>`).join("")}
      </div>
      ${s.counts.groupDrafts ? `<p class="muted">Đang có ${s.counts.groupDrafts} nháp AI cho tin nhóm chờ duyệt.</p>` : ""}
    </section>`;
  root.onchange = async (e) => {
    if (e.target.name !== "za-group") return;
    const mode = e.target.value;
    if (mode === "tu-dong" && !confirm("AI sẽ tự trả lời tin trong các nhóm Zalo mà không chờ bạn duyệt (khi chế độ chung là \"AI tự làm\"). Bật?")) { renderZaloAi(); return; }
    try {
      const r = await api("PATCH", "/api/zalo-ai", { groupMode: mode });
      toast(`Nhóm Zalo: ${r.modes.find((m) => m.id === r.groupMode)?.label}${r.cleared ? ` · đã dọn ${r.cleared} nháp tin nhóm` : ""}`, "ok");
      window.__queue?.load?.();
    } catch (err) { toast(err.message, "bad"); }
    renderZaloAi();
  };
}
window.__zaloAi = { onTab(t) { if (t === "zalo-ai") renderZaloAi(); } };
