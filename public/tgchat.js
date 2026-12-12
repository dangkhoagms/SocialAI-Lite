/* Hộp thư Telegram kiểu Telegram Web: danh sách chat + thư mục bên trái, khung chat nền hoạ tiết bên phải. */
const { $, api, esc, toast } = window.__app;

const S = { folder: "all", sel: "", q: "", drafts: {}, data: null, accId: "", menu: false };
// Bảng màu ảnh đại diện giống Telegram (gradient).
const GRAD = [["#FF885E", "#FF516A"], ["#FFCD6A", "#FFA85C"], ["#82B1FF", "#665FFF"], ["#A0DE7E", "#54CB68"], ["#53EDD6", "#28C9B7"], ["#72D5FD", "#2A9EF1"], ["#E0A2F3", "#D669ED"]];
const NAME_COL = ["#DD4A48", "#E08A1E", "#8E55E9", "#3BA748", "#1EA7B5", "#2A8BD8", "#C13FA5"];
const hash = (s) => { let h = 0; for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) | 0; return Math.abs(h); };
const initials = (n) => String(n || "?").replace(/[^\p{L}\p{N}\s]/gu, " ").trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join("").toUpperCase() || "?";
const isGroup = (it) => Number(it.threadType) === 1;

const I = {
  menu: `<svg viewBox="0 0 24 24"><path d="M4 6h16M4 12h16M4 18h16" stroke="currentColor" stroke-width="2" stroke-linecap="round" fill="none"/></svg>`,
  search: `<svg viewBox="0 0 24 24"><circle cx="10.5" cy="10.5" r="6.5" stroke="currentColor" stroke-width="2" fill="none"/><path d="M15.5 15.5 20 20" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>`,
  back: `<svg viewBox="0 0 24 24"><path d="M15 5 8 12l7 7" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" fill="none"/></svg>`,
  more: `<svg viewBox="0 0 24 24"><circle cx="12" cy="5.5" r="1.8" fill="currentColor"/><circle cx="12" cy="12" r="1.8" fill="currentColor"/><circle cx="12" cy="18.5" r="1.8" fill="currentColor"/></svg>`,
  smile: `<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" stroke="currentColor" stroke-width="1.8" fill="none"/><circle cx="9" cy="10" r="1.2" fill="currentColor"/><circle cx="15" cy="10" r="1.2" fill="currentColor"/><path d="M8.2 14.2c.9 1.4 2.2 2.1 3.8 2.1s2.9-.7 3.8-2.1" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" fill="none"/></svg>`,
  clip: `<svg viewBox="0 0 24 24"><path d="M20 11.5 12.4 19a5 5 0 0 1-7.1-7.1l7.8-7.7a3.3 3.3 0 0 1 4.7 4.7l-7.7 7.7a1.7 1.7 0 0 1-2.4-2.4l7-7" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" fill="none"/></svg>`,
  send: `<svg viewBox="0 0 24 24"><path d="M3.4 20.4 21 12 3.4 3.6 3.4 10l12.6 2-12.6 2z" fill="currentColor"/></svg>`,
  spark: `<svg viewBox="0 0 24 24"><path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9zM18.5 15l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8z" fill="currentColor"/></svg>`,
  tick2: `<svg class="tgc-tick" viewBox="0 0 19 12"><path d="M1 6.5 4.5 10 12 2.2M7.5 9.4 8.2 10 15.6 2.2" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" fill="none"/></svg>`,
  tick1: `<svg class="tgc-tick" viewBox="0 0 19 12"><path d="M4 6.5 7.5 10 15 2.2" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" fill="none"/></svg>`,
  tail: `<svg class="tgc-tail" viewBox="0 0 11 20" width="11" height="20"><path d="M6 17H0V0c.193 2.84.876 5.767 2.05 8.782.904 2.325 2.446 4.485 4.625 6.48A1 1 0 0 1 6 17z"/></svg>`,
  photo: `<svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="14" rx="2.5" stroke="currentColor" stroke-width="1.8" fill="none"/><circle cx="9" cy="10" r="1.6" fill="currentColor"/><path d="m4 17 5-4.5 4 3.5 3-2.5 4 3.5" stroke="currentColor" stroke-width="1.8" fill="none" stroke-linejoin="round"/></svg>`,
  file: `<svg viewBox="0 0 24 24"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" fill="currentColor" opacity=".9"/><path d="M14 3v5h5" fill="#fff" opacity=".6"/></svg>`,
  group: `<svg viewBox="0 0 24 24"><circle cx="9" cy="9" r="3.2" fill="currentColor"/><circle cx="16.5" cy="10" r="2.5" fill="currentColor"/><path d="M3 19c.4-3.3 2.7-5.2 6-5.2s5.6 1.9 6 5.2zM15.2 14.3c2.8-.4 5.2 1 5.8 4.7h-4.4c-.2-1.8-.6-3.4-1.4-4.7z" fill="currentColor"/></svg>`,
};

function avatar(name, size = 54, group = false) {
  const [a, b] = GRAD[hash(name) % GRAD.length];
  return `<span class="tgc-av" style="width:${size}px;height:${size}px;font-size:${Math.round(size * 0.38)}px;background:linear-gradient(${a},${b})">${esc(initials(name))}</span>`;
}

const sameDay = (a, b) => a.toDateString() === b.toDateString();
const hm = (iso) => new Date(iso).toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" });
function listTime(iso) {
  const d = new Date(iso), now = new Date();
  if (sameDay(d, now)) return hm(iso);
  if (now - d < 6 * 864e5) return ["CN", "T2", "T3", "T4", "T5", "T6", "T7"][d.getDay()];
  return d.toLocaleDateString("vi-VN", { day: "2-digit", month: "2-digit", year: "2-digit" });
}
function dayLabel(d) {
  const now = new Date(), y = new Date(now); y.setDate(now.getDate() - 1);
  if (sameDay(d, now)) return "Hôm nay";
  if (sameDay(d, y)) return "Hôm qua";
  return d.toLocaleDateString("vi-VN", { day: "numeric", month: "long", ...(d.getFullYear() !== now.getFullYear() ? { year: "numeric" } : {}) });
}

const MEDIA_TXT = { photo: "Ảnh", video: "Video", sticker: "Sticker", file: "Tệp" };
const previewOf = (it) => (it.media ? (it.media.name && it.media.type === "file" ? it.media.name : MEDIA_TXT[it.media.type] || "Tệp đính kèm") : it.text);
const linkify = (s) => esc(s).replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" target="_blank" rel="noopener">$1</a>');
function bodyOf(m) {
  const md = m.media;
  if (!md) return linkify(m.text);
  const ic = md.type === "photo" || md.type === "video" ? I.photo : I.file;
  return `<span class="tgc-media"><span class="tgc-media-ic">${ic}</span><span><b>${esc(md.name || MEDIA_TXT[md.type] || "Tệp")}</b><small>Mở trong Telegram để xem</small></span></span>`;
}

function threads() {
  const map = new Map();
  for (const it of S.data.items) {
    if (it.kind === "comment") continue;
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
    if (lastReply && lastReply.at > last.at) { t.lastAt = lastReply.at; t.prevWho = "Bạn"; t.preview = lastReply.text; t.lastOut = true; }
    else { t.lastAt = last.at; t.lastOut = !!last.fromMe; t.prevWho = last.fromMe ? "Bạn" : t.group ? (last.author || "").split(/\s+/)[0] : ""; t.preview = previewOf(last); t.prevMedia = !!last.media; }
    t.ai = (S.data.threadAi || {})[t.key] || "";
    t.unread = t.items.filter((x) => x.status === "new" && !x.fromMe).length;
    const titled = [...t.items].reverse().find((x) => x.chatTitle);
    const customer = t.items.find((x) => x.author && !x.fromMe)?.author;
    t.name = titled?.chatTitle || customer || (t.group ? "Nhóm" : "Người dùng") ;
    t.people = new Set(t.items.filter((x) => !x.fromMe && x.authorId).map((x) => x.authorId)).size;
  }
  list.sort((a, b) => (a.lastAt < b.lastAt ? 1 : -1));
  return list;
}

const FOLDERS = [["all", "Tất cả"], ["private", "Riêng tư"], ["group", "Nhóm"], ["unread", "Chưa đọc"]];
const inFolder = (t, f) => f === "all" || (f === "private" && !t.group) || (f === "group" && t.group) || (f === "unread" && t.unread);

function listHtml(list) {
  const f = S.q.toLowerCase();
  const shown = list.filter((t) => inFolder(t, S.folder) && (!f || `${t.name} ${t.preview}`.toLowerCase().includes(f)));
  if (!shown.length) return `<div class="tgc-empty-list">${list.length ? (f ? "Không tìm thấy kết quả" : "Không có cuộc trò chuyện nào trong thư mục này") : "Chưa có tin nhắn Telegram nào."}</div>`;
  return shown.map((t) => `<button type="button" class="tgc-th ${t.key === S.sel ? "on" : ""}" data-th="${esc(t.key)}">
      <span class="tgc-av-wrap">${avatar(t.name, 54)}${t.ai === "auto" ? `<span class="tgc-ai-dot" title="AI tự trả lời">AI</span>` : ""}</span>
      <span class="tgc-th-main">
        <span class="tgc-th-top">${t.group ? `<span class="tgc-gi">${I.group}</span>` : ""}<b>${esc(t.name)}</b>${t.lastOut ? `<span class="tgc-th-tick">${I.tick2}</span>` : ""}<time>${listTime(t.lastAt)}</time></span>
        <span class="tgc-th-bot"><span class="tgc-prev">${t.prevWho ? `<span class="tgc-prev-who">${esc(t.prevWho)}: </span>` : ""}${t.prevMedia ? `<span class="tgc-prev-media">${esc(t.preview)}</span>` : esc(t.preview)}</span>${t.unread ? `<span class="tgc-unread">${t.unread > 999 ? "999+" : t.unread}</span>` : ""}</span>
      </span>
    </button>`).join("");
}

function chatHtml(t) {
  if (!t) return `<div class="tgc-blank"><span>Chọn một cuộc trò chuyện để bắt đầu nhắn tin</span></div>`;
  const acc = S.data.accounts.find((a) => a.id === t.accountId);
  const msgs = [];
  const mine = t.items.filter((x) => x.fromMe);
  for (const it of t.items) {
    if (it.fromMe) { msgs.push({ out: true, at: it.at, text: it.text, media: it.media, read: true }); continue; }
    msgs.push({ out: false, at: it.at, text: it.text, media: it.media, author: it.author, authorId: it.authorId || it.author, it });
    // Câu trả lời gửi từ tool có thể về lại như tin của bạn → chỉ hiện một lần.
    if (it.reply && !mine.some((x) => x.text === it.reply.text && Math.abs(Date.parse(x.at) - Date.parse(it.reply.at)) < 5 * 60_000)) msgs.push({ out: true, at: it.reply.at, text: it.reply.text, read: false });
  }
  msgs.sort((a, b) => (a.at < b.at ? -1 : 1));
  let html = "", prevDay = "";
  for (let i = 0; i < msgs.length; i++) {
    const m = msgs[i], next = msgs[i + 1], prev = msgs[i - 1];
    const d = new Date(m.at);
    if (d.toDateString() !== prevDay) { html += `<div class="tgc-day"><span>${dayLabel(d)}</span></div>`; prevDay = d.toDateString(); }
    const from = (x) => (x ? (x.out ? "__me" : x.authorId) : null);
    const near = (a, b) => a && b && sameDay(new Date(a.at), new Date(b.at)) && Math.abs(Date.parse(a.at) - Date.parse(b.at)) < 10 * 60_000;
    const first = !(from(prev) === from(m) && near(prev, m));
    const last = !(from(next) === from(m) && near(next, m));
    const cls = `${first ? "first" : ""} ${last ? "last" : ""}`;
    const meta = `<span class="tgc-meta">${m.it?.status === "ignored" ? "đã bỏ qua · " : ""}${hm(m.at)}${m.out ? (m.read ? I.tick2 : I.tick1) : ""}</span>`;
    if (m.out) {
      html += `<div class="tgc-row out ${cls}"><div class="tgc-bub out ${m.media ? "media" : ""}">${bodyOf(m)}${meta}${last ? I.tail : ""}</div></div>`;
    } else {
      const who = t.group ? (last ? `<span class="tgc-row-av">${avatar(m.author, 34)}</span>` : `<span class="tgc-row-av"></span>`) : "";
      const nm = t.group && first ? `<span class="tgc-who" style="color:${NAME_COL[hash(m.author) % NAME_COL.length]}">${esc(m.author || "")}</span>` : "";
      html += `<div class="tgc-row in ${cls} ${t.group ? "g" : ""}">${who}<div class="tgc-bub ${m.media ? "media" : ""}">${nm}${bodyOf(m)}${meta}${last ? I.tail : ""}</div></div>`;
    }
  }
  const theirs = t.items.filter((x) => !x.fromMe);
  const target = [...theirs].reverse().find((x) => !x.reply && x.status !== "ignored") || theirs[theirs.length - 1] || t.items[t.items.length - 1];
  const sug = target && !target.reply && target.suggestion ? target.suggestion : "";
  const draft = S.drafts[t.key] ?? "";
  const online = acc?.live === "trực tuyến";
  const sub = t.group ? `${t.people ? `${t.people} người đã nhắn` : "nhóm"} · ${esc(acc?.label || "")}` : online ? `qua ${esc(acc?.label || "")}` : `${esc(acc?.label || "")} · chưa kết nối`;
  return `<header class="tgc-head">
      <button type="button" class="tgc-ib tgc-back" data-tg="back" aria-label="Quay lại">${I.back}</button>
      ${avatar(t.name, 42)}
      <div class="tgc-head-txt"><b>${esc(t.name)}</b><span>${sub}</span></div>
      <span class="spacer"></span>
      <button type="button" class="tgc-ib" data-tg="hsearch" title="Tìm kiếm" aria-label="Tìm kiếm">${I.search}</button>
      <div class="tgc-more">
        <button type="button" class="tgc-ib" data-tg="menu" aria-label="Thêm" aria-expanded="${S.menu}">${I.more}</button>
        ${S.menu ? `<div class="tgc-menu" role="menu">
          <label class="tgc-mi"><input type="checkbox" data-tg-ai ${t.ai === "auto" ? "checked" : ""}><span class="tgc-sw"></span>AI tự trả lời</label>
          ${t.unread ? `<button type="button" class="tgc-mi" data-tg="read">${I.tick2} Đánh dấu đã đọc</button>` : ""}
          <button type="button" class="tgc-mi" data-tg="refresh">${I.back.replace("M15 5 8 12l7 7", "M4 12a8 8 0 1 0 2.4-5.7M4 4v4h4")} Kết nối lại</button>
          <button type="button" class="tgc-mi" data-tg="settings">${I.menu} Cài đặt Telegram</button>
        </div>` : ""}
      </div>
    </header>
    <div class="tgc-msgs" id="tgc-msgs"><div class="tgc-col">${html}</div></div>
    <footer class="tgc-foot"><div class="tgc-col">
      ${t.ai === "auto" ? `<div class="tgc-bar auto"><span class="tgc-bar-ic">${I.spark}</span><span><b>AI đang tự trả lời</b><small>Chờ khách nhắn xong ~20 giây rồi trả lời. Bạn tự nhắn thì AI nhường.</small></span></div>` : ""}
      ${sug && t.ai !== "auto" ? `<div class="tgc-bar"><span class="tgc-bar-ic">${I.spark}</span><span><b>AI gợi ý</b><small class="tgc-sug-txt">${esc(sug)}</small></span><button type="button" class="tgc-bar-btn" data-tg="use">Dùng</button></div>` : ""}
      <div class="tgc-comp">
        <div class="tgc-input">
          <button type="button" class="tgc-ib sm" data-tg="suggest" title="AI gợi ý câu trả lời" aria-label="AI gợi ý">${I.spark}</button>
          <textarea id="tgc-input" rows="1" placeholder="Tin nhắn" data-target="${esc(target?.id || "")}">${esc(draft)}</textarea>
          <span class="tgc-ib sm dim" title="Gửi tệp chưa hỗ trợ" aria-hidden="true">${I.clip}</span>
        </div>
        <button type="button" class="tgc-send" data-tg="send" aria-label="Gửi">${I.send}</button>
      </div>
    </div></footer>`;
}

function grow(ta) { ta.style.height = "auto"; ta.style.height = Math.min(200, ta.scrollHeight) + "px"; }

function paint(root, { keepScroll = false } = {}) {
  const list = threads();
  const t = list.find((x) => x.key === S.sel);
  const oldMsgs = $("#tgc-msgs");
  const nearBottom = !oldMsgs || oldMsgs.scrollHeight - oldMsgs.scrollTop - oldMsgs.clientHeight < 80;
  const prevTop = oldMsgs?.scrollTop || 0;
  const oldList = $(".tgc-list");
  const listTop = oldList?.scrollTop || 0;
  const focused = document.activeElement?.id;
  const accs = S.data.accounts;
  const online = accs.filter((a) => a.live === "trực tuyến").length;
  const counts = Object.fromEntries(FOLDERS.map(([k]) => [k, list.filter((x) => inFolder(x, k) && x.unread).length]));
  root.innerHTML = `<div class="tgc ${t ? "has-sel" : ""}">
    <aside class="tgc-side">
      <div class="tgc-side-head">
        <button type="button" class="tgc-ib" data-tg="settings" title="Cài đặt Telegram" aria-label="Cài đặt">${I.menu}</button>
        <label class="tgc-search">${I.search}<input id="tgc-q" type="search" placeholder="Tìm kiếm" value="${esc(S.q)}" autocomplete="off"></label>
      </div>
      <nav class="tgc-folders">${FOLDERS.map(([k, n]) => `<button type="button" class="${S.folder === k ? "on" : ""}" data-folder="${k}"><span>${n}${counts[k] && k !== "unread" ? `<i>${counts[k]}</i>` : ""}</span></button>`).join("")}</nav>
      ${!accs.length ? `<div class="tgc-conn">Chưa kết nối Telegram. <a href="#" data-tg="settings">Kết nối ngay</a></div>` : !online ? `<div class="tgc-conn">Đang chờ kết nối… <a href="#" data-tg="refresh">Thử lại</a></div>` : ""}
      <div class="tgc-list">${listHtml(list)}</div>
    </aside>
    <section class="tgc-chat">${chatHtml(t)}</section>
  </div>`;
  const msgs = $("#tgc-msgs");
  if (msgs) msgs.scrollTop = keepScroll && !nearBottom ? prevTop : msgs.scrollHeight;
  const nl = $(".tgc-list"); if (nl) nl.scrollTop = listTop;
  const ta = $("#tgc-input");
  if (ta) { grow(ta); if (focused === "tgc-input") { ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); } }
  if (focused === "tgc-q") { const q = $("#tgc-q"); q.focus(); q.setSelectionRange(q.value.length, q.value.length); }
}

async function send(root) {
  const ta = $("#tgc-input");
  const text = ta?.value.trim();
  if (!text) return;
  const iid = ta.dataset.target;
  if (!iid) return toast("Không tìm thấy tin để trả lời", "bad");
  const btn = $(".tgc-send", root);
  btn.disabled = true; ta.disabled = true;
  try {
    await api("POST", `/api/inbox/${iid}/reply`, { text });
    const t = threads().find((x) => x.key === S.sel);
    if (t) await api("POST", "/api/inbox/thread-read", { accountId: t.accountId, threadId: t.threadId }).catch(() => {});
    delete S.drafts[S.sel];
    await window.__tgchat.reload();
  } catch (err) { toast(err.message, "bad"); btn.disabled = false; ta.disabled = false; ta.focus(); }
}

async function onClick(e) {
  const root = S.root;
  if (S.menu && !e.target.closest(".tgc-menu") && !e.target.closest("[data-tg='menu']")) { S.menu = false; paint(root, { keepScroll: true }); }
  const fo = e.target.closest("[data-folder]");
  if (fo) { S.folder = fo.dataset.folder; return paint(root); }
  const th = e.target.closest("[data-th]");
  if (th) {
    S.sel = th.dataset.th; S.menu = false;
    paint(root);
    $("#tgc-input")?.focus();
    const t = threads().find((x) => x.key === S.sel);
    if (t?.unread) api("POST", "/api/inbox/thread-read", { accountId: t.accountId, threadId: t.threadId }).then(() => window.__tgchat.reload()).catch(() => {});
    return;
  }
  const b = e.target.closest("[data-tg]");
  if (!b) return;
  const act = b.dataset.tg;
  const t = threads().find((x) => x.key === S.sel);
  if (act === "menu") { S.menu = !S.menu; return paint(root, { keepScroll: true }); }
  if (act === "back") { S.sel = ""; return paint(root); }
  if (act === "settings") { e.preventDefault(); return window.__app.goto("telegram"); }
  if (act === "hsearch") { const q = $("#tgc-q"); q.focus(); return; }
  if (act === "send") return send(root);
  if (act === "use") { const ta = $("#tgc-input"); ta.value = $(".tgc-sug-txt", root).textContent; S.drafts[S.sel] = ta.value; grow(ta); ta.focus(); return; }
  b.disabled = true;
  try {
    if (act === "read" && t) {
      S.menu = false;
      await api("POST", "/api/inbox/thread-read", { accountId: t.accountId, threadId: t.threadId });
      await window.__tgchat.reload();
    } else if (act === "suggest") {
      const iid = $("#tgc-input")?.dataset.target;
      if (!iid) return;
      toast("AI đang soạn…", "info");
      const it = await api("POST", `/api/inbox/${iid}/suggest`);
      const ta = $("#tgc-input");
      ta.value = it.suggestion || ""; S.drafts[S.sel] = ta.value; grow(ta); ta.focus();
    } else if (act === "refresh") {
      e.preventDefault(); S.menu = false;
      let note = "";
      for (const a of S.data.accounts) { try { const r = await api("POST", `/api/inbox/refresh/${a.id}`); note = r.note || note; } catch (err) { note = err.message; } }
      toast(note || "Đã kết nối lại Telegram", "info");
      await window.__tgchat.reload();
    }
  } catch (err) { toast(err.message, "bad"); } finally { if (b.isConnected) b.disabled = false; }
}

function onInput(e) {
  if (e.target.id === "tgc-input") { S.drafts[S.sel] = e.target.value; grow(e.target); }
  if (e.target.id === "tgc-q") { S.q = e.target.value; $(".tgc-list", S.root).innerHTML = listHtml(threads()); }
}
function onKey(e) {
  if (e.target.id === "tgc-input" && e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(S.root); }
  if (e.key === "Escape") { if (S.menu) { S.menu = false; paint(S.root, { keepScroll: true }); } else if (S.sel) { S.sel = ""; paint(S.root); } }
}
async function setAi(t, on) {
  if (on && !confirm(`AI sẽ tự trả lời tin mới của "${t.name}" mà không chờ bạn duyệt. Bật?`)) return paint(S.root, { keepScroll: true });
  try {
    await api("PATCH", "/api/inbox/thread-ai", { accountId: t.accountId, threadId: t.threadId, mode: on ? "auto" : "" });
    toast(on ? `AI tự trả lời: ${t.name}` : `Đã tắt AI tự trả lời: ${t.name}`, "ok");
  } catch (err) { toast(err.message, "bad"); }
  S.menu = false;
  await window.__tgchat.reload();
}
function onChange(e) {
  if (e.target.matches("[data-tg-ai]")) { const t = threads().find((x) => x.key === S.sel); if (t) setAi(t, e.target.checked); return; }
}

window.__tgchat = {
  /** Vẽ hộp thư Telegram vào root. kind = "message" (mở thư mục Riêng tư) | "group" (mở thư mục Nhóm). */
  async render(root, kind) {
    if (S.kind !== kind) { S.kind = kind; S.folder = kind === "group" ? "group" : "all"; S.sel = ""; }
    S.root = root;
    // Một nguồn duy nhất: "Tài khoản đang xem" ở thanh bên (thay ô "Mọi tài khoản" cũ trong khung chat).
    if (S.accId !== (window.__acc || "")) { S.accId = window.__acc || ""; S.sel = ""; }
    root.onclick = onClick; root.oninput = onInput; root.onkeydown = onKey; root.onchange = onChange;
    S.data = await api("GET", "/api/inbox?platform=telegram&limit=2000");
    S.data.accounts = S.data.accounts.filter((a) => a.platform === "telegram");
    paint(root, { keepScroll: true });
    return S.data;
  },
  async reload() { if (S.root?.isConnected) return this.render(S.root, S.kind); },
  busy() { return S.menu || (document.activeElement?.id === "tgc-input" && document.activeElement.value.trim()); },
};
