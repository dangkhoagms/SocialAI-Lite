/* Hộp thư Zalo kiểu Zalo — điểm vào. Danh sách cuộc trò chuyện bên trái, khung chat ở giữa,
   khung "Thông tin hội thoại" bên phải. Mã chia theo trách nhiệm trong public/zchat/:
     state.js        trạng thái S + truy vấn dẫn xuất (threads, thẻ hiển thị, cuộc đang mở)
     views-*.js      chỉ dựng HTML từ trạng thái (không gọi API)
     render.js       paint() + nạp dữ liệu phụ cho cuộc đang mở
     compose.js      ô soạn: tệp, thư viện, gửi, tin nhắn mẫu, định dạng
     actions*.js     nút bấm (mẫu Command: data-zc="<lệnh>" → một hàm)
     events.js       gõ phím, đổi lựa chọn, gửi form
   Hộp thoại dùng chung (thêm bạn, tạo nhóm, thẻ, sticker…) ở public/zcrm.js (window.__zcrm). */
const { $, api } = window.__app;
import { S, threads, contactAccs } from "./zchat/state.js";
import { paint, loadContacts, loadFriend, loadExtra } from "./zchat/render.js";
import { clearFiles, addFiles } from "./zchat/compose.js";
import { onClick } from "./zchat/actions.js";
import { onInput, onKey, onChange, onSubmit } from "./zchat/events.js";
import { zaloFullscreen } from "./zchat/fullscreen.js";

const EMPTY_CRM = { tags: [], threadTags: {}, pins: {}, mutes: {}, staff: [], templates: [], banned: [] };

function bindRoot(root) {
  zaloFullscreen.install();
  root.onclick = onClick; root.oninput = onInput; root.onkeydown = onKey; root.onchange = onChange; root.onsubmit = onSubmit;
  root.onpaste = (e) => { if (e.target.id !== "zc-input") return; const fs = [...(e.clipboardData?.files || [])]; if (fs.length) { e.preventDefault(); addFiles(fs); } };
  root.ondragover = (e) => { if (e.target.closest(".zc-comp") && e.dataTransfer?.types?.includes("Files")) e.preventDefault(); };
  root.ondrop = (e) => { if (!e.target.closest(".zc-comp") || !e.dataTransfer?.files?.length) return; e.preventDefault(); addFiles([...e.dataTransfer.files]); };
  if (!root.dataset.zcImg) { root.dataset.zcImg = "1"; root.addEventListener("error", (e) => { if (e.target.tagName === "IMG" && e.target.closest(".zc-av")) e.target.remove(); }, true); }
}

window.__zchat = {
  /** Vẽ hộp thư Zalo vào root. kind = "message" (1-1) | "group". */
  async render(root, kind) {
    if (S.kind !== kind) { S.kind = kind; S.sel = ""; S.newChat = null; }
    S.root = root;
    // Một nguồn duy nhất: "Tài khoản đang xem" ở thanh bên.
    if (S.accId !== (window.__acc || "")) { S.accId = window.__acc || ""; S.sel = ""; S.newChat = null; }
    bindRoot(root);
    const [data, crm] = await Promise.all([api("GET", "/api/inbox?platform=zalo&limit=2000"), api("GET", "/api/zcrm/state").catch(() => S.crm)]);
    S.data = data;
    S.data.accounts = S.data.accounts.filter((a) => a.platform === "zalo");
    S.crm = crm || EMPTY_CRM;
    if (S.staff && !S.crm.staff.some((s) => s.id === S.staff)) S.staff = "";
    if (S.view === "contacts" && !contactAccs().every((a) => S.contacts[a.id])) await loadContacts();
    // Khung nhắn mới: khi tin đầu tiên đã về hộp thư thì chuyển sang cuộc trò chuyện thật.
    if (S.newChat && threads().some((x) => x.key === S.newChat.key)) S.newChat = null;
    paint(root, { keepScroll: true });
    return S.data;
  },
  async reload() { if (S.root?.isConnected) return this.render(S.root, S.kind); },
  async reloadCrm() { try { S.crm = await api("GET", "/api/zcrm/state"); } catch { /* giữ cũ */ } },
  /** Đang gõ dở / đang mở danh sách mẫu / đang điền form → vòng làm mới tự động không vẽ lại. */
  busy() { return (document.activeElement?.id === "zc-input" && document.activeElement.value.trim()) || !!S.pop || !!document.activeElement?.closest?.(".zc-panel form"); },
  /** Sau khi mở một cuộc trò chuyện: nạp quan hệ bạn bè (1-1), ghi chú, đơn, tin hẹn giờ. */
  afterOpen(key, accountId, threadId, group) {
    if (!group) loadFriend(key, accountId, threadId);
    loadExtra(key);
  },
  /** Mở cuộc trò chuyện với một liên hệ { accountId, id, name, avatar, group, phone?, stranger? } (từ danh bạ, tìm theo SĐT…). */
  open(c) {
    const key = `${c.accountId}|${c.id}`;
    clearFiles(); S.find = ""; S.findOn = false; S.pop = null;
    if (c.group !== undefined) S.kind = c.group ? "group" : "message";
    S.sel = key;
    const exists = S.data && threads().some((x) => x.key === key);
    S.newChat = exists ? null : { ...c, key };
    if (exists) { S.view = "chats"; S.unreadOnly = false; }
    if (!S.root?.isConnected) return;
    paint(S.root);
    $("#zc-input")?.focus();
    this.afterOpen(key, c.accountId, c.id, !!c.group);
  },
  kind() { return S.kind; },
};
