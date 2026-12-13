/* Chế độ toàn màn hình cho khung chat (Zalo, Facebook Messenger) — mẫu Factory:
   mỗi khung chat tạo một bộ điều khiển riêng với lớp CSS, khoá lưu, nút và trang của nó.
   Bật: khung chat phủ kín cửa sổ (CSS theo lớp trên <body>) và xin trình duyệt vào toàn màn hình thật.
   Thoát: bấm lại nút, phím Esc, trình duyệt thoát toàn màn hình, hoặc rời trang chat. */

const TITLE_ON = "Thoát toàn màn hình (Esc)";
const TITLE_OFF = "Toàn màn hình";

/**
 * @param {object} o
 * @param {string} o.bodyClass  lớp đặt lên <body> khi bật (CSS phủ kín theo lớp này)
 * @param {string} o.storageKey khoá localStorage để nhớ giữa các lần mở
 * @param {string} o.attr       thuộc tính nhận diện nút, vd. 'data-zc="full"'
 * @param {string} o.cls        lớp CSS của nút
 * @param {(on:boolean)=>string} o.icon  HTML biểu tượng theo trạng thái
 * @param {RegExp} o.route      địa chỉ (#/...) của trang chat; rời trang thì tự thoát
 */
export function createChatFullscreen({ bodyClass, storageKey, attr, cls, icon, route }) {
  const isFull = () => document.body.classList.contains(bodyClass);

  const button = () => {
    const on = isFull();
    const t = on ? TITLE_ON : TITLE_OFF;
    return `<button type="button" class="${cls} ${on ? "on" : ""}" ${attr} title="${t}" aria-label="${t}">${icon(on)}</button>`;
  };

  function set(on) {
    document.body.classList.toggle(bodyClass, on);
    localStorage.setItem(storageKey, on ? "1" : "0");
    const old = document.querySelector(`[${attr}]`);
    if (old) old.outerHTML = button();
  }
  function enter() {
    set(true);
    // Toàn màn hình thật (ẩn cả thanh địa chỉ). Bị từ chối thì vẫn phủ kín cửa sổ.
    if (!document.fullscreenElement) document.documentElement.requestFullscreen?.().catch(() => {});
  }
  function exit() {
    set(false);
    if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
  }
  const toggle = () => (isFull() ? exit() : enter());

  let installed = false;
  /** Gắn một lần, khi khung chat vẽ lần đầu. */
  function install() {
    if (installed) return;
    installed = true;
    // Chỉ chế độ phủ cửa sổ được nhớ; toàn màn hình thật cần một lần bấm nên không tự bật.
    if (localStorage.getItem(storageKey) === "1" && route.test(location.hash)) set(true);
    document.addEventListener("fullscreenchange", () => { if (!document.fullscreenElement && isFull()) set(false); });
    // Esc mà khung chat đã dùng (đóng popup, bỏ chọn cuộc trò chuyện) thì khung chat chặn lại trước.
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && isFull() && !document.querySelector("#modal-host.open")) exit();
    });
    window.addEventListener("hashchange", () => { if (isFull() && !route.test(location.hash)) exit(); });
  }

  return { isFull, button, toggle, enter, exit, install };
}
