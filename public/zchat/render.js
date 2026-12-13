/* Vẽ lại cả khung (paint) và nạp dữ liệu phụ cho cuộc đang mở (tên, quan hệ bạn bè, ghi chú/đơn, tin hẹn giờ). */
const { $, api, esc } = window.__app;
import { ico, grow } from "./util.js";
import { S, visibleTags, threads, contactAccs, current, autoSyncText } from "./state.js";
import { listHtml, contactsHtml, staffPick } from "./views-list.js";
import { newChatHtml, chatHtml } from "./views-chat.js";
import { panelHtml } from "./views-panel.js";
import { zaloFullscreen } from "./fullscreen.js";

export function paint(root, { keepScroll = false } = {}) {
  const list = threads();
  const t = list.find((x) => x.key === S.sel);
  const nc = !t && S.newChat;
  const oldMsgs = $("#zc-msgs");
  const nearBottom = !oldMsgs || oldMsgs.scrollHeight - oldMsgs.scrollTop - oldMsgs.clientHeight < 80;
  const prevTop = oldMsgs?.scrollTop || 0;
  const focused = document.activeElement?.id;
  const selStart = document.activeElement?.selectionStart, selEnd = document.activeElement?.selectionEnd;
  const panelTop = $(".zp-body")?.scrollTop || 0;
  const accs = S.data.accounts;
  const online = accs.filter((a) => a.live === "trực tuyến").length;
  const cur = current();
  const vt = visibleTags();
  root.innerHTML = `<div class="zc ${t || nc ? "has-sel" : ""} ${S.panel && cur ? "has-panel" : ""}">
    <aside class="zc-side">
      <div class="zc-side-head">
        <div class="zc-search">${ico("search")}<input id="zc-q" type="search" placeholder="Tìm kiếm" value="${esc(S.q)}"></div>
        <button type="button" class="sm ghost zc-sq" data-zc="addfriend" title="Thêm bạn bằng số điện thoại" aria-label="Thêm bạn">${ico("user-plus")}</button>
        <button type="button" class="sm ghost zc-sq" data-zc="mkgroup-new" title="Tạo nhóm mới" aria-label="Tạo nhóm">${ico("users")}</button>
        <button type="button" class="sm ghost zc-sq" data-zc="refresh" title="Kết nối lại / quét tin" aria-label="Làm mới">${ico("refresh")}</button>
        ${zaloFullscreen.button()}
      </div>
      <div class="zc-tabs">
        <button type="button" class="${S.view === "chats" && !S.unreadOnly ? "on" : ""}" data-zc="all">Tất cả</button>
        <button type="button" class="${S.view === "chats" && S.unreadOnly ? "on" : ""}" data-zc="unread">Chưa đọc</button>
        <button type="button" class="${S.view === "contacts" ? "on" : ""}" data-zc="contacts">Danh bạ</button>
        <select id="zc-tagf" aria-label="Lọc theo thẻ"><option value="">Tất cả thẻ</option><option value="__none" ${S.tagFilter === "__none" ? "selected" : ""}>Chưa gắn thẻ</option>${vt.map((x) => `<option value="${esc(x.id)}" ${x.id === S.tagFilter ? "selected" : ""}>${esc(x.name)}</option>`).join("")}</select>
      </div>
      ${staffPick()}
      <div class="zc-list">${S.view === "contacts" ? contactsHtml() : listHtml(list)}</div>
      <div class="zc-status muted">${online ? `<span class="dot ok"></span> ${online}/${accs.length} tài khoản đang nhận tin` : `<span class="dot bad"></span> Zalo chưa kết nối — bấm nút làm mới`}${online ? `<div class="zc-sync"><button type="button" class="linkish" data-zc="psync" title="Zalo trên điện thoại sẽ hỏi, bạn bấm đồng ý">Lấy lại tin chat riêng 7 ngày</button><span id="zc-sync-st">${esc(S.syncText || autoSyncText(accs))}</span></div>` : ""}${accs.find((a) => a.error) ? `<div class="zc-err">${esc(accs.find((a) => a.error).error)}</div>` : ""}</div>
    </aside>
    <section class="zc-chat">${nc ? newChatHtml(nc) : chatHtml(t)}</section>
    ${panelHtml(cur)}
  </div>`;
  const msgs = $("#zc-msgs");
  if (msgs) msgs.scrollTop = keepScroll && !nearBottom ? prevTop : msgs.scrollHeight;
  const pb = $(".zp-body"); if (pb && keepScroll) pb.scrollTop = panelTop;
  const ta = $("#zc-input");
  if (ta) { grow(ta); if (focused === "zc-input") { ta.focus(); ta.setSelectionRange(selStart ?? ta.value.length, selEnd ?? ta.value.length); } }
  for (const id of ["zc-q", "zc-find"]) if (focused === id) { const q = $(`#${id}`); if (q) { q.focus(); q.setSelectionRange(q.value.length, q.value.length); } }
  askNames(list);
}

export function keepDraft(fn) {
  const v = $("#zc-input")?.value;
  fn();
  paint(S.root, { keepScroll: true });
  const nt = $("#zc-input"); if (nt && v != null) { nt.value = v; grow(nt); nt.focus(); }
}

/* Lấy tên nhóm / tên khách + ảnh đại diện từ Zalo (một lần cho mỗi cuộc trò chuyện). */
export async function askNames(list) {
  const byAcc = {};
  for (const t of list) {
    if (S.info[t.threadId] || Date.now() - (S.asked.get(t.threadId) || 0) < 60_000) continue;
    S.asked.set(t.threadId, Date.now()); // Zalo chưa kết nối → thử lại sau 1 phút
    (byAcc[t.accountId] ||= []).push({ id: t.threadId, group: t.group });
  }
  let got = false;
  for (const [accountId, ids] of Object.entries(byAcc)) {
    try { Object.assign(S.info, await api("POST", "/api/inbox/thread-info", { accountId, ids })); got = true; } catch { /* giữ tên tạm */ }
  }
  if (got && S.root?.isConnected) paint(S.root, { keepScroll: true });
}

export async function loadContacts() {
  await Promise.all(contactAccs().map(async (a) => { try { S.contacts[a.id] = await api("GET", `/api/inbox/zalo-contacts/${a.id}`); } catch { /* bỏ qua */ } }));
}

export async function loadFriend(key, accountId, uid) {
  if (S.friend[key] && Date.now() - S.friend[key].at < 120_000) return;
  S.friend[key] = { at: Date.now(), loading: true };
  try { S.friend[key] = { ...(await api("POST", "/api/zcrm/friend-status", { accountId, uid })), at: Date.now() }; }
  catch (e) { S.friend[key] = { at: Date.now(), error: e.message }; }
  if (S.sel === key && S.root?.isConnected) paint(S.root, { keepScroll: true });
}

export async function loadExtra(key) {
  try { S.extra[key] = await api("GET", `/api/zcrm/thread?key=${encodeURIComponent(key)}`); } catch { /* bỏ qua */ }
  try { S.sched[key] = await api("GET", `/api/zcrm/scheduled?key=${encodeURIComponent(key)}`); } catch { /* bỏ qua */ }
  if (S.sel === key && S.root?.isConnected) paint(S.root, { keepScroll: true });
}
