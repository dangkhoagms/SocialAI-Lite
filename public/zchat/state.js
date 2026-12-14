/* Trạng thái khung chat (một nguồn duy nhất S) + truy vấn dẫn xuất: danh sách cuộc trò chuyện, thẻ hiển thị, cuộc đang mở. */
const { esc } = window.__app;
import { isGroup, previewOf } from "./util.js";

export const S = {
  kind: "message", sel: "", q: "", unreadOnly: false, view: "chats", contacts: {}, newChat: null, drafts: {}, info: {}, asked: new Map(), data: null, accId: "", files: [],
  crm: null, tagFilter: "", staff: localStorage.getItem("zc.staff") || "", panel: localStorage.getItem("zc.panel") === "1", panelTab: "info",
  extra: {}, friend: {}, find: "", findOn: false, quote: null, tagBarHidden: localStorage.getItem("zc.tagbar") === "0", pop: null, sched: {},
};

/* ------------------------------ Thẻ ------------------------------ */
// Thẻ "Chỉ định" chỉ hiện với nhân viên được giao (chọn "Bạn là" ở đầu danh sách); "Tất cả" = quản lý, thấy hết.
export function visibleTags() {
  const tags = S.crm?.tags || [];
  return tags.filter((t) => t.kind !== "chi-dinh" || !S.staff || (t.staffIds || []).includes(S.staff));
}

export function tagsOf(key) {
  const ids = S.crm?.threadTags?.[key] || [];
  return visibleTags().filter((t) => ids.includes(t.id));
}

export const chip = (t, cls = "") => `<span data-no-i18n class="zc-tag ${cls}" style="--tg:${esc(t.color)}">${t.kind === "chi-dinh" ? "* " : ""}${esc(t.name)}</span>`;

export const pinned = (key) => !!S.crm?.pins?.[key];

export const muted = (key) => !!S.crm?.mutes?.[key];

export function threads() {
  const map = new Map();
  for (const it of S.data.items) {
    if (S.accId && it.accountId !== S.accId) continue;
    const k = `${it.accountId}|${it.threadId}`;
    let t = map.get(k);
    if (!t) map.set(k, (t = { key: k, accountId: it.accountId, threadId: String(it.threadId), group: isGroup(it), items: [] }));
    t.items.push(it);
  }
  const list = [...map.values()];
  for (const t of list) {
    t.items.sort((a, b) => (a.at < b.at ? -1 : 1));
    const last = t.items[t.items.length - 1];
    const lastReply = t.items.filter((x) => x.reply).map((x) => x.reply).sort((a, b) => (a.at < b.at ? -1 : 1)).pop();
    if (lastReply && lastReply.at > last.at) { t.lastAt = lastReply.at; t.preview = `Bạn: ${lastReply.text}`; }
    else { t.lastAt = last.at; t.preview = last.fromMe ? `Bạn: ${previewOf(last)}` : t.group ? `${last.author || "Ai đó"}: ${previewOf(last)}` : previewOf(last); }
    t.ai = (S.data.threadAi || {})[t.key] || "";
    t.unread = t.items.filter((x) => x.status === "new" && !x.fromMe).length;
    t.onlyMine = t.items.every((x) => x.fromMe);
    const inf = S.info[t.threadId];
    const customer = t.items.find((x) => x.author && !x.fromMe)?.author;
    t.name = inf?.name || (t.group ? `Nhóm ${t.threadId.slice(-4)}` : customer || "Khách");
    t.avatar = inf?.avatar || "";
    t.members = inf?.members || 0;
    t.pinned = pinned(t.key);
  }
  list.sort((a, b) => (a.pinned !== b.pinned ? (a.pinned ? -1 : 1) : a.lastAt < b.lastAt ? 1 : -1));
  return list;
}

/* ------------------------------ Danh bạ ------------------------------ */
export const contactAccs = () => S.data.accounts.filter((a) => !S.accId || a.id === S.accId);

export function contactList() {
  const out = [];
  for (const a of contactAccs()) {
    const c = S.contacts[a.id];
    for (const x of c?.friends || []) out.push({ ...x, accountId: a.id, group: false, key: `${a.id}|${x.id}` });
    for (const x of c?.groups || []) out.push({ ...x, accountId: a.id, group: true, key: `${a.id}|${x.id}` });
  }
  return out;
}

/** Cuộc trò chuyện đang mở (có tin hoặc khung nhắn mới). */
export function current() {
  const t = threads().find((x) => x.key === S.sel);
  if (t) return { key: t.key, accountId: t.accountId, threadId: t.threadId, group: t.group, name: t.name, avatar: t.avatar, thread: t };
  const c = S.newChat && S.newChat.key === S.sel ? S.newChat : null;
  if (c) return { key: c.key, accountId: c.accountId, threadId: c.id, group: !!c.group, name: c.name, avatar: c.avatar, thread: null, newChat: true };
  return null;
}

/** Từ khoá cấm: báo ngay trên máy (máy chủ cũng chặn lại). */
export function bannedHit(text) {
  const low = String(text || "").toLowerCase();
  return (S.crm?.banned || []).find((w) => w && low.includes(w.toLowerCase()));
}

/** Đồng bộ chat riêng app tự xin khi vừa mở lại (chưa bấm nút): hiện tiến độ, xong thì thôi sau 10 phút. */
export function autoSyncText(accs) {
  const x = accs.map((a) => a.sync).find((y) => y && (["waiting", "running"].includes(y.status) || Date.now() - Date.parse(y.doneAt || 0) < 10 * 60_000));
  return x ? x.text || "" : "";
}
