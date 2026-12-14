/* Nút bấm trong khung chat Zalo — mẫu Command: mỗi data-zc="<lệnh>" là một hàm trong COMMANDS.
   Thêm nút mới = thêm một mục, không sửa bộ điều phối. Lệnh gọi Zalo nằm ở actions-zalo.js. */
const { $, api, toast } = window.__app;
import { grow } from "./util.js";
import { S, threads, contactAccs, contactList, current } from "./state.js";
import { paint, keepDraft, loadContacts, loadExtra } from "./render.js";
import { clearFiles, addFiles, addLibraryImages, send, applyTemplate, wrapSelection } from "./compose.js";
import { watchSync } from "./events.js";
import { ZALO_COMMANDS } from "./actions-zalo.js";
import { zaloFullscreen } from "./fullscreen.js";
import { itemById, startReply, reactMenu, msgMenu } from "./ctx-menu.js";
import { mediaMore } from "./media-more.js";
import { openLightbox } from "./lightbox.js";


const Z = () => window.__zcrm;
const firstLive = () => S.accId || S.data.accounts.find((a) => a.live === "trực tuyến")?.id || S.data.accounts[0]?.id;
const reload = () => window.__zchat.reload();
const reloadSoon = () => setTimeout(reload, 1500);

/** Lệnh không cần cuộc trò chuyện đang mở. */
const GLOBAL = {
  all: () => { S.view = "chats"; S.unreadOnly = false; paint(S.root); },
  unread: () => { S.view = "chats"; S.unreadOnly = true; paint(S.root); },
  contacts: async () => { S.view = "contacts"; paint(S.root); await loadContacts(); paint(S.root, { keepScroll: true }); },
  back: () => { clearFiles(); S.sel = ""; S.newChat = null; paint(S.root); },
  "zalo-ai": (_b, e) => { e.preventDefault(); window.__app.goto("zalo-ai"); },
  "tpl-manage": (_b, e) => { e.preventDefault(); S.pop = null; window.__app.goto("zl-settings", undefined, "templates"); },
  send: () => send(S.root),
  unquote: () => { S.quote = null; keepDraft(() => {}); },
  attach: () => { const inp = Object.assign(document.createElement("input"), { type: "file", multiple: true }); inp.onchange = () => addFiles([...inp.files]); inp.click(); },
  unfile: (b) => { const f = S.files.splice(Number(b.dataset.i), 1)[0]; if (f?.url) URL.revokeObjectURL(f.url); keepDraft(() => {}); },
  use: (b) => { const ta = $("#zc-input"); ta.value = b.closest(".zc-sug").querySelector("span").textContent.replace(/^AI gợi ý:\s*/, ""); S.drafts[S.sel] = ta.value; grow(ta); ta.focus(); },
  tagbar: () => { S.tagBarHidden = !S.tagBarHidden; localStorage.setItem("zc.tagbar", S.tagBarHidden ? "0" : "1"); keepDraft(() => {}); },
  panel: () => { S.panel = !S.panel; localStorage.setItem("zc.panel", S.panel ? "1" : "0"); const c = current(); if (S.panel && c) loadExtra(c.key); keepDraft(() => {}); },
  "panel-sched": () => { S.panel = true; S.panelTab = "info"; localStorage.setItem("zc.panel", "1"); keepDraft(() => {}); $("#zp-sched")?.scrollIntoView({ block: "start" }); },
  full: () => zaloFullscreen.toggle(),
  find: () => { S.findOn = !S.findOn; if (!S.findOn) S.find = ""; keepDraft(() => {}); $("#zc-find")?.focus(); },
  "find-x": () => { S.findOn = false; S.find = ""; keepDraft(() => {}); },
  tpl: () => { S.pop = S.pop?.type === "tpl" ? null : { type: "tpl", q: "" }; keepDraft(() => {}); },
  fmt: () => { S.pop = S.pop?.type === "fmt" ? null : { type: "fmt" }; keepDraft(() => {}); },
  addfriend: () => Z().addFriend({ accountId: firstLive(), onOpen: (c) => window.__zchat.open(c) }),
  "mkgroup-new": () => Z().createGroup({ accountId: firstLive() }),
  newtag: () => Z().tagForm({
    onSaved: async (tags) => {
      await window.__zchat.reloadCrm();
      const c = current();
      if (c && tags[0]) { const r = await api("POST", "/api/zcrm/thread-tag", { key: c.key, tagId: tags[0].id, on: true }); S.crm.threadTags[c.key] = r.tags; }
      keepDraft(() => {});
    },
  }),
  read: async () => { const t = threads().find((x) => x.key === S.sel); if (!t) return; await api("POST", "/api/inbox/thread-read", { accountId: t.accountId, threadId: t.threadId }); await reload(); },
  suggest: async () => {
    const iid = $("#zc-input")?.dataset.target;
    if (!iid) return;
    toast("AI đang soạn…", "info");
    const it = await api("POST", `/api/inbox/${iid}/suggest`);
    const ta = $("#zc-input");
    ta.value = it.suggestion || ""; S.drafts[S.sel] = ta.value; grow(ta); ta.focus();
  },
  psync: async () => {
    const ids = S.data.accounts.filter((a) => a.live === "trực tuyến" && (!S.accId || a.id === S.accId)).map((a) => a.id);
    if (!ids.length) return toast("Zalo chưa trực tuyến", "bad");
    if (!confirm("Zalo trên điện thoại sẽ hiện hộp hỏi đồng bộ tin nhắn. Mở điện thoại và bấm đồng ý trong 2 phút. Tiếp tục?")) return;
    for (const id of ids) await api("POST", `/api/inbox/zalo-sync/${id}`, { days: 7 });
    watchSync(ids);
  },
  csync: async () => {
    const ids = contactAccs().filter((a) => a.live === "trực tuyến").map((a) => a.id);
    if (!ids.length) return toast("Zalo chưa trực tuyến — bấm nút làm mới trước", "bad");
    toast("Đang lấy danh bạ từ Zalo…", "info");
    let f = 0, g = 0;
    for (const id of ids) { const r = await api("POST", `/api/inbox/zalo-contacts/${id}`); f += r.friends; g += r.groups; }
    await loadContacts();
    S.info = {};
    toast(`Đã đồng bộ ${f} bạn bè, ${g} nhóm`, "ok");
    paint(S.root, { keepScroll: true });
  },
  refresh: async () => {
    let note = "";
    for (const a of S.data.accounts) { try { const r = await api("POST", `/api/inbox/refresh/${a.id}`); note = r.note || note; } catch (err) { note = err.message; } }
    toast(note || "Đã kết nối lại Zalo", note ? "info" : "ok");
    await reload();
  },
};

/** Lệnh mở hộp thoại cho cuộc trò chuyện đang mở (cur). Hộp thoại dùng chung ở public/zcrm.js. */
const DIALOGS = {
  lib: () => Z().pickLibrary({ onPick: (items) => addLibraryImages(items) }),
  sticker: (cur) => Z().pickSticker({ accountId: cur.accountId, onPick: async (s) => { try { await api("POST", "/api/zcrm/sticker", { key: cur.key, group: cur.group, sticker: s }); toast("Đã gửi sticker", "ok"); reloadSoon(); } catch (err) { toast(err.message, "bad"); } } }),
  card: (cur) => Z().pickCard({ accountId: cur.accountId, onPick: async (c) => { try { await api("POST", "/api/zcrm/card", { key: cur.key, group: cur.group, userId: c.id, phone: c.phone || "" }); toast("Đã gửi danh thiếp", "ok"); reloadSoon(); } catch (err) { toast(err.message, "bad"); } } }),
  sched: (cur) => Z().schedule({ key: cur.key, group: cur.group, name: cur.name, text: $("#zc-input")?.value || "", onDone: () => { const ta = $("#zc-input"); if (ta) ta.value = ""; delete S.drafts[cur.key]; loadExtra(cur.key); } }),
  qr: (cur) => Z().qr({ accountId: cur.accountId, key: cur.key, group: cur.group, onSent: reloadSoon }),
  alias: (cur) => Z().alias({ accountId: cur.accountId, uid: cur.threadId, name: cur.name, onDone: (r) => { S.info[cur.threadId] = { ...(S.info[cur.threadId] || {}), name: r.name || cur.name }; if (S.newChat?.key === cur.key) S.newChat.name = r.name || S.newChat.name; keepDraft(() => {}); } }),
  mkgroup: (cur) => Z().createGroup({ accountId: cur.accountId, preset: cur.group ? [] : [{ id: cur.threadId, name: cur.name }] }),
  "media-all": (cur) => mediaMore(cur),
};

/* ---------------- Bộ điều phối: chỉ tìm lệnh rồi chạy, không chứa nghiệp vụ ---------------- */

async function openThread(key) {
  if (key !== S.sel) { clearFiles(); S.find = ""; S.findOn = false; S.pop = null; }
  S.sel = key;
  paint(S.root);
  $("#zc-input")?.focus();
  const t = threads().find((x) => x.key === S.sel);
  if (!t) return;
  // Mở cuộc trò chuyện = đã xem (giống Fanpage).
  if (t.unread) api("POST", "/api/inbox/thread-read", { accountId: t.accountId, threadId: t.threadId }).then(reload).catch(() => {});
  // Nhóm: tải thêm lịch sử gần nhất (cả tin của bạn) từ Zalo.
  if (t.group) api("POST", "/api/inbox/history", { accountId: t.accountId, threadId: t.threadId }).then((r) => { if (r.added) reload(); }).catch(() => {});
  window.__zchat.afterOpen(t.key, t.accountId, t.threadId, t.group);
}

async function toggleTag(el) {
  const cur = current();
  if (!cur) return;
  el.disabled = true;
  try {
    const r = await api("POST", "/api/zcrm/thread-tag", { key: cur.key, tagId: el.dataset.tag });
    if (r.tags.length) S.crm.threadTags[cur.key] = r.tags; else delete S.crm.threadTags[cur.key];
    keepDraft(() => {});
  } catch (err) { toast(err.message, "bad"); el.disabled = false; }
}

async function removeExtra(cur, kind, itemId) {
  if (!confirm("Xoá mục này?")) return;
  const list = await api("POST", `/api/zcrm/${kind}/delete`, { key: cur.key, id: itemId });
  S.extra[cur.key] = { ...(S.extra[cur.key] || {}), [kind]: list };
  paint(S.root, { keepScroll: true });
}

/** Các phần tử có data-* riêng (không phải data-zc): [selector, hàm]. */
/** Nút trên một tin (rê chuột): trả lời, thả cảm xúc, menu thêm. */
function msgAction(el) {
  const it = itemById(el.dataset.mid);
  if (!it) return;
  const r = el.getBoundingClientRect();
  if (el.dataset.mact === "reply") return startReply(it);
  if (el.dataset.mact === "react") return reactMenu(r.left, r.bottom + 4, it);
  return msgMenu(r.left, r.bottom + 4, it);
}

const DELEGATES = [
  ["[data-mact]", msgAction],
  ["[data-th]", (el) => openThread(el.dataset.th)],
  ["[data-ct]", (el) => { const c = contactList().find((x) => x.key === el.dataset.ct); if (c) window.__zchat.open(c); }],
  ["[data-tag]", toggleTag],
  ["[data-tpl]", (el) => applyTemplate(el.dataset.tpl)],
  ["[data-fmt]", (el) => wrapSelection(el.dataset.fmt)],
  ["[data-ptab]", (el) => { S.panelTab = el.dataset.ptab; paint(S.root, { keepScroll: true }); }],
  ["[data-note-x]", (el) => current() && removeExtra(current(), "notes", el.dataset.noteX)],
  ["[data-order-x]", (el) => current() && removeExtra(current(), "orders", el.dataset.orderX)],
  ["[data-sched-x]", async (el) => { const c = current(); if (!c) return; await api("DELETE", `/api/zcrm/scheduled/${el.dataset.schedX}`); toast("Đã huỷ tin hẹn giờ", "ok"); await loadExtra(c.key); }],
];

export async function onClick(e) {
  // Bấm ảnh → xem phóng to ngay trong app (Cmd/Ctrl+bấm vẫn mở tab mới).
  const zi = e.target.closest("[data-zimg]");
  if (zi && !e.metaKey && !e.ctrlKey && !e.shiftKey) { e.preventDefault(); return openLightbox(zi, S.root); }
  for (const [sel, fn] of DELEGATES) {
    const el = e.target.closest(sel);
    if (el) { try { await fn(el); } catch (err) { toast(err.message, "bad"); } return; }
  }
  const b = e.target.closest("[data-zc]");
  if (!b) { if (S.pop && !e.target.closest(".zc-pop")) { S.pop = null; keepDraft(() => {}); } return; }
  const act = b.dataset.zc;
  const cur = current();
  const run = GLOBAL[act] ? () => GLOBAL[act](b, e) : cur && DIALOGS[act] ? () => DIALOGS[act](cur) : cur && ZALO_COMMANDS[act] ? () => ZALO_COMMANDS[act](cur) : null;
  if (!run) return;
  b.disabled = true;
  try { await run(); } catch (err) { toast(err.message, "bad"); } finally { if (b.isConnected) b.disabled = false; }
}
