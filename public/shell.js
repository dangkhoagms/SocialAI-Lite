/**
 * Vỏ sidebar: ẩn badge bằng 0 và ngăn kéo menu trên mobile.
 * Mọi nút vẫn là button[data-tab] trong #nav nên app.js (goto, active, badge) chạy như cũ.
 */
const { $, $$, goto } = window.__app;
const nav = $("#nav");

// Badge cảnh báo bằng 0 thì ẩn; badge đếm (.count) vẫn hiện.
function markZeros() {
  for (const b of $$(".nav .badge:not(.count)", nav)) {
    const z = String(parseInt(b.textContent, 10) || 0) === "0";
    if ((b.dataset.zero === "1") !== z) b.dataset.zero = z ? "1" : "0";
  }
}

/* -------------------------- ngăn kéo trên mobile ------------------------- */
const menuBtn = $("#btn-menu");
const scrim = $("#scrim");
function openDrawer(open) {
  if (!matchMedia("(max-width: 980px)").matches) open = false;
  document.body.classList.toggle("nav-open", open);
  menuBtn.setAttribute("aria-expanded", open);
  scrim.hidden = !open;
}
menuBtn.onclick = () => openDrawer(!document.body.classList.contains("nav-open"));
scrim.onclick = () => openDrawer(false);
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && document.body.classList.contains("nav-open")) openDrawer(false); });
nav.addEventListener("click", (e) => { if (e.target.closest("button[data-tab]")) openDrawer(false); });

// Lối tắt trong trang (vd Cài đặt → Nhật ký kỹ thuật).
document.addEventListener("click", (e) => { const g = e.target.closest("[data-goto]"); if (g) goto(g.dataset.goto); });

new MutationObserver(() => requestAnimationFrame(markZeros)).observe(nav, { subtree: true, characterData: true, childList: true });
markZeros();

window.__shell = { goto, openDrawer };
