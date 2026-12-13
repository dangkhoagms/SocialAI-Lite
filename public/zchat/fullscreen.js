/* Chế độ toàn màn hình cho khung chat Zalo: khung chat phủ kín cửa sổ (ẩn thanh bên, tiêu đề trang)
   và xin trình duyệt vào toàn màn hình thật nếu được. Thoát bằng nút thu nhỏ hoặc phím Esc. */
const KEY = "zc.full";
const body = () => document.body;

export const isFull = () => body().classList.contains("zc-full");

function setFull(on) {
  body().classList.toggle("zc-full", on);
  localStorage.setItem(KEY, on ? "1" : "0");
  const btn = document.querySelector('[data-zc="full"]');
  if (btn) {
    btn.classList.toggle("on", on);
    btn.title = on ? "Thoát toàn màn hình (Esc)" : "Toàn màn hình";
    btn.setAttribute("aria-label", btn.title);
    btn.querySelector("use")?.setAttribute("href", `/icons.svg#i-${on ? "shrink" : "expand"}`);
  }
}

export function enterFull() {
  setFull(true);
  // Toàn màn hình thật của trình duyệt (ẩn cả thanh địa chỉ). Bị từ chối thì vẫn phủ kín cửa sổ.
  if (!document.fullscreenElement) document.documentElement.requestFullscreen?.().catch(() => {});
}
export function exitFull() {
  setFull(false);
  if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
}
export const toggleFull = () => (isFull() ? exitFull() : enterFull());

/** Nút đặt ở đầu danh sách hội thoại. */
export const fullButton = (ico) => {
  const on = isFull();
  return `<button type="button" class="sm ghost zc-sq ${on ? "on" : ""}" data-zc="full" title="${on ? "Thoát toàn màn hình (Esc)" : "Toàn màn hình"}" aria-label="${on ? "Thoát toàn màn hình (Esc)" : "Toàn màn hình"}">${ico(on ? "shrink" : "expand")}</button>`;
};

let installed = false;
/** Gắn một lần: thoát khi rời mục Tin nhắn, khi trình duyệt thoát toàn màn hình, hoặc bấm Esc. */
export function installFullscreen() {
  if (installed) return;
  installed = true;
  // Chế độ chỉ phủ cửa sổ được nhớ giữa các lần mở; toàn màn hình thật cần một lần bấm nên không tự bật.
  if (localStorage.getItem(KEY) === "1") setFull(true);
  document.addEventListener("fullscreenchange", () => { if (!document.fullscreenElement && isFull()) setFull(false); });
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || !isFull() || document.querySelector("#modal-host.open")) return;
    exitFull();
  });
  window.addEventListener("hashchange", () => { if (isFull() && !/\/inbox\b/.test(location.hash)) exitFull(); });
}
