/* Thu gọn / mở thanh bên: thu gọn chỉ còn biểu tượng để khung chính (khung chat) rộng ra. Nhớ lựa chọn. */
const KEY = "dkg.navMini";
const sidebar = document.getElementById("sidebar");
const brand = sidebar?.querySelector(".brand");
if (sidebar && brand) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "nav-mini-btn";
  btn.innerHTML = `<svg class="ico" aria-hidden="true"><use href="/icons.svg#i-chevron"/></svg>`;
  brand.prepend(btn);

  // Thu gọn thì chữ bị ẩn: đưa tên mục vào tooltip để rê chuột vẫn biết là mục gì.
  const tips = () => {
    for (const b of sidebar.querySelectorAll(".nav button, .pf-switch button")) {
      const t = b.querySelector(".lbl, span")?.textContent?.trim();
      if (t && !b.title) b.title = t;
    }
  };
  const apply = (mini) => {
    document.body.classList.toggle("nav-mini", mini);
    btn.title = mini ? "Mở thanh bên" : "Thu gọn thanh bên";
    btn.setAttribute("aria-label", btn.title);
    btn.setAttribute("aria-expanded", String(!mini));
    if (mini) tips();
  };
  let mini = false;
  try { mini = localStorage.getItem(KEY) === "1"; } catch {}
  apply(mini);
  btn.addEventListener("click", () => {
    mini = !document.body.classList.contains("nav-mini");
    try { localStorage.setItem(KEY, mini ? "1" : "0"); } catch {}
    apply(mini);
  });
  // Menu được dựng thêm sau (nhóm, ghim): gắn tooltip lại khi mở chế độ thu gọn.
  window.addEventListener("pfchange", () => { if (document.body.classList.contains("nav-mini")) tips(); });
}
