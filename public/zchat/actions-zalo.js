/* Lệnh tác động thẳng lên Zalo cho cuộc trò chuyện đang mở: ghim, tắt thông báo, chặn,
   lời mời kết bạn, gửi mã QR. Mỗi lệnh nhận cur = { key, accountId, threadId, group, name }. */
const { api, toast } = window.__app;
import { S, pinned, muted } from "./state.js";
import { keepDraft } from "./render.js";


const setFriend = (cur, patch) => { S.friend[cur.key] = { ...S.friend[cur.key], ...patch, at: Date.now() }; keepDraft(() => {}); };

export const ZALO_COMMANDS = {
  async pin(cur) {
    const on = !pinned(cur.key);
    await api("POST", "/api/zcrm/pin", { key: cur.key, group: cur.group, on });
    if (on) S.crm.pins[cur.key] = new Date().toISOString(); else delete S.crm.pins[cur.key];
    toast(on ? "Đã ghim hội thoại (cả trên Zalo)" : "Đã bỏ ghim", "ok");
    keepDraft(() => {});
  },
  async mute(cur) {
    const on = !muted(cur.key);
    await api("POST", "/api/zcrm/mute", { key: cur.key, group: cur.group, on, duration: -1 });
    if (on) S.crm.mutes[cur.key] = { at: new Date().toISOString() }; else delete S.crm.mutes[cur.key];
    toast(on ? "Đã tắt thông báo hội thoại này trên Zalo" : "Đã bật lại thông báo", "ok");
    keepDraft(() => {});
  },
  async block(cur) {
    if (!confirm(`Chặn tin nhắn từ "${cur.name}" trên Zalo? Người này sẽ không nhắn được cho tài khoản này.`)) return;
    await api("POST", "/api/zcrm/block", { accountId: cur.accountId, uid: cur.threadId, name: cur.name, on: true });
    toast(`Đã chặn ${cur.name}`, "ok");
  },
  async "fr-send"(cur) {
    const msg = prompt("Lời chào kèm lời mời kết bạn:", "Xin chào, mình kết bạn để tiện trao đổi nhé!");
    if (msg === null) return;
    await api("POST", "/api/zcrm/friend-request", { accountId: cur.accountId, uid: cur.threadId, msg, name: cur.name });
    toast("Đã gửi lời mời kết bạn", "ok");
    setFriend(cur, { sent: true });
  },
  async "fr-undo"(cur) {
    if (!confirm("Thu hồi lời mời kết bạn đã gửi?")) return;
    await api("POST", "/api/zcrm/friend-undo", { accountId: cur.accountId, uid: cur.threadId, name: cur.name });
    toast("Đã thu hồi lời mời", "ok");
    setFriend(cur, { sent: false });
  },
  async "fr-accept"(cur) {
    await api("POST", "/api/zcrm/friend-accept", { accountId: cur.accountId, uid: cur.threadId, name: cur.name });
    toast("Đã đồng ý kết bạn", "ok");
    setFriend(cur, { isFriend: true, received: false });
  },
};
