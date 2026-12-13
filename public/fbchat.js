/* Hộp thư Facebook kiểu Messenger: danh sách đoạn chat bên trái, khung chat bong bóng xanh/xám bên phải.
   Công cụ quản lý chat dùng chung với Zalo (thẻ, tin mẫu, ảnh thư viện, hẹn giờ, ghi chú, đơn hàng)
   nằm trong public/fbchat/: crm.js (trạng thái), views.js (HTML), actions.js (nút bấm, gửi ảnh). */
const { $, api, esc, toast } = window.__app;
import { createChatFullscreen } from "./chat-fullscreen.js";
import { C, ctx, canCrm, loadCrm, loadExtra } from "./fbchat/crm.js";
import { listTags, listFilters, tagMatch, headButtons, findBar, highlight, schedBar, tagBar, tools, popHtml, filesHtml, panelHtml } from "./fbchat/views.js";
import { onCrmClick, onCrmChange, onCrmSubmit, onCrmInput, onCrmKey, sendWithCrm, clearFiles } from "./fbchat/actions.js";

const S = { filter: "all", sel: "", q: "", drafts: {}, data: null, accId: "", root: null };
const COLORS = ["#F35369", "#FF7E29", "#FFBA00", "#36C565", "#0BC2C2", "#1877F2", "#8B5CF6", "#E040A0"];
const hash = (s) => { let h = 0; for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) | 0; return Math.abs(h); };
const initials = (n) => String(n || "?").replace(/[^\p{L}\p{N}\s]/gu, " ").trim().split(/\s+/).slice(-2).map((w) => w[0]).join("").toUpperCase() || "?";

const I = {
  search: `<svg viewBox="0 0 24 24"><circle cx="10.5" cy="10.5" r="6.5" stroke="currentColor" stroke-width="2" fill="none"/><path d="M15.5 15.5 20 20" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>`,
  back: `<svg viewBox="0 0 24 24"><path d="M15 5 8 12l7 7" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" fill="none"/></svg>`,
  send: `<svg viewBox="0 0 24 24"><path d="M3.4 20.4 21 12 3.4 3.6 3.4 10l12.6 2-12.6 2z" fill="currentColor"/></svg>`,
  like: `<svg viewBox="0 0 24 24"><path d="M7 10v10H4a1 1 0 0 1-1-1v-8a1 1 0 0 1 1-1zm2 10V9.5l3.6-6.3a1.6 1.6 0 0 1 3 .9L15 9h4.6a2 2 0 0 1 2 2.4l-1.4 7A2 2 0 0 1 18.2 20z" fill="currentColor"/></svg>`,
  spark: `<svg viewBox="0 0 24 24"><path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9zM18.5 15l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8z" fill="currentColor"/></svg>`,
  info: `<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" fill="currentColor"/><path d="M12 11v6M12 7.2v.1" stroke="#fff" stroke-width="2.2" stroke-linecap="round"/></svg>`,
  refresh: `<svg viewBox="0 0 24 24"><path d="M20 12a8 8 0 1 1-2.4-5.7M20 4v4h-4" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" fill="none"/></svg>`,
  ext: `<svg viewBox="0 0 24 24"><path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" fill="none"/></svg>`,
  expand: `<svg viewBox="0 0 24 24"><path d="M4.5 9V4.5H9M15 4.5h4.5V9M19.5 15v4.5H15M9 19.5H4.5V15" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" fill="none"/></svg>`,
  shrink: `<svg viewBox="0 0 24 24"><path d="M9 4.5V9H4.5M19.5 9H15V4.5M15 19.5V15h4.5M4.5 15H9v4.5" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" fill="none"/></svg>`,
  check: `<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="7" stroke="currentColor" stroke-width="1.4" fill="none"/><path d="m5 8.2 2 2 4-4.4" stroke="currentColor" stroke-width="1.5" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
};

/** Toàn màn hình: khung chat phủ kín cửa sổ (public/chat-fullscreen.js). */
const full = createChatFullscreen({
  bodyClass: "fbc-full",
  storageKey: "fbc.full",
  attr: 'data-fb="full"',
  cls: "fbc-ib",
  icon: (on) => (on ? I.shrink : I.expand),
  route: /^#\/facebook\/inbox\b/,
});

function avatar(name, size = 56, pic = "") {
  if (pic) return `<img class="fbc-av" src="${esc(pic)}" alt="" referrerpolicy="no-referrer" style="width:${size}px;height:${size}px">`;
  return `<span class="fbc-av" style="width:${size}px;height:${size}px;font-size:${Math.round(size * 0.38)}px;background:${COLORS[hash(name) % COLORS.length]}">${esc(initials(name))}</span>`;
}

const sameDay = (a, b) => a.toDateString() === b.toDateString();
const hm = (iso) => new Date(iso).toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" });
function ago(iso) {
  const m = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60000));
  if (m < 1) return "Vừa xong";
  if (m < 60) return `${m} phút`;
  if (m < 1440) return `${Math.round(m / 60)} giờ`;
  if (m < 7 * 1440) return `${Math.round(m / 1440)} ngày`;
  return `${Math.round(m / 10080)} tuần`;
}
function stamp(d) {
  const now = new Date();
  if (sameDay(d, now)) return hm(d.toISOString());
  if (now - d < 6 * 864e5) return `${["CN", "T2", "T3", "T4", "T5", "T6", "T7"][d.getDay()]} ${hm(d.toISOString())}`;
  return `${hm(d.toISOString())} ${d.getDate()} Tháng ${d.getMonth() + 1}${d.getFullYear() !== now.getFullYear() ? `, ${d.getFullYear()}` : ""}`;
}
/** Nick cá nhân: app đọc dòng xem trước của Messenger ("Tin nhắn chưa đọc:\nPhụng: …") → tách người gửi + nội dung, nhận ra tin ảnh/video. */
const MEDIA_RE = /^(.+?) đã gửi (một |1 )?(video|ảnh|hình ảnh|\d+ ảnh|nhãn dán|sticker|tệp đính kèm|file|tin nhắn thoại|GIF)\.?$/i;
function clean(it) {
  if (it.via === "graph") return it;
  let text = String(it.text || "").replace(/^Tin nhắn chưa đọc:\s*/i, "").trim();
  let sender = "";
  const mm = text.match(MEDIA_RE);
  if (mm) {
    const k = mm[3].toLowerCase();
    return { ...it, sender: mm[1], text: "", media: it.media || { type: /video/.test(k) ? "video" : /ảnh|gif/.test(k) ? "photo" : /thoại/.test(k) ? "audio" : /dán|sticker/.test(k) ? "sticker" : "file", preview: true } };
  }
  const m2 = text.match(/^([^:\n]{1,40}):\s+([\s\S]+)$/);
  if (m2) { sender = m2[1].trim(); text = m2[2]; }
  return { ...it, sender, text };
}
const MEDIA_TXT = { photo: "ảnh", video: "video", audio: "tin nhắn thoại", sticker: "nhãn dán", file: "tệp" };
function mediaHtml(md, url) {
  const open = url ? `<a href="${esc(url)}" target="_blank" rel="noopener">Xem trên Facebook</a>` : "";
  if (md.url && md.type === "photo") return `<a class="fbc-media" href="${esc(md.url)}" target="_blank" rel="noopener"><img src="${esc(md.url)}" alt="Ảnh" loading="lazy" referrerpolicy="no-referrer" onerror="this.closest('.fbc-media').outerHTML='<span class=&quot;fbc-file&quot;>Ảnh đã hết hạn xem trong app. Bấm Quét tin mới để tải lại.</span>'"></a>`;
  if (md.url && md.type === "video") return `<video class="fbc-media" controls preload="metadata" referrerpolicy="no-referrer" ${md.preview && md.preview !== true ? `poster="${esc(md.preview)}"` : ""} src="${esc(md.url)}"></video>`;
  if (md.url) return `<a class="fbc-file" href="${esc(md.url)}" target="_blank" rel="noopener">📎 ${esc(md.name || "Tệp đính kèm")}</a>`;
  return `<span class="fbc-file">${md.type === "video" ? "🎬" : md.type === "photo" ? "🖼️" : "📎"} Đã gửi ${MEDIA_TXT[md.type] || "tệp"}<small>App chỉ đọc được dòng xem trước của nick cá nhân, chưa tải được nội dung. ${open}</small></span>`;
}
const linkify = (s) => esc(s).replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" target="_blank" rel="noopener">$1</a>');

/** Gom tin theo cuộc trò chuyện (tài khoản + threadId). */
function threads() {
  const map = new Map();
  const seen = new Set();
  for (const raw of [...S.data.items].sort((a, b) => (a.at < b.at ? -1 : 1))) {
    const it = clean(raw);
    if (it.kind === "comment") continue;
    if (S.accId && it.accountId !== S.accId) continue;
    const k = `${it.accountId}|${it.threadId || it.author}`;
    if (seen.has(it.key || it.id)) continue; // nick cá nhân: quét lại có thể ghi trùng cùng một tin
    seen.add(it.key || it.id);
    let t = map.get(k);
    if (!t) map.set(k, (t = { key: k, accountId: it.accountId, threadId: String(it.threadId || ""), items: [] }));
    t.items.push(it);
  }
  const list = [...map.values()];
  for (const t of list) {
    t.items.sort((a, b) => (a.at < b.at ? -1 : 1));
    const last = t.items[t.items.length - 1];
    const lastReply = t.items.filter((x) => x.reply).map((x) => x.reply).sort((a, b) => (a.at < b.at ? -1 : 1)).pop();
    if (lastReply && lastReply.at > last.at) { t.lastAt = lastReply.at; t.lastOut = true; t.preview = lastReply.text; }
    else { t.lastAt = last.at; t.lastOut = !!last.fromMe; t.preview = `${last.sender ? `${last.sender}: ` : ""}${last.text && !/^\[(ảnh|video|tệp)\]$/.test(last.text) ? last.text : last.media ? `đã gửi ${MEDIA_TXT[last.media.type] || "tệp"}` : last.text}`; }
    t.unread = t.items.filter((x) => x.status === "new" && !x.fromMe).length;
    const titled = [...t.items].reverse().find((x) => x.chatTitle);
    t.name = titled?.chatTitle || t.items.find((x) => x.author && !x.fromMe)?.author || "Người dùng Facebook";
    t.url = last.url || "";
    t.ai = (S.data.threadAi || {})[t.key] || "";
  }
  list.sort((a, b) => (a.lastAt < b.lastAt ? 1 : -1));
  return list;
}

const accOf = (id) => S.data.accounts.find((a) => a.id === id);
const accName = (id) => String(accOf(id)?.label || "").replace(/\s*\(Page\)$/, "");

function listHtml(list) {
  const f = S.q.toLowerCase();
  const shown = list.filter((t) => (S.filter !== "unread" || t.unread) && tagMatch(t.key) && (!f || `${t.name} ${t.preview}`.toLowerCase().includes(f)));
  if (!shown.length) return `<div class="fbc-empty-list">${list.length ? (f ? "Không tìm thấy kết quả" : "Không có đoạn chat chưa đọc") : "Chưa có tin nhắn nào."}</div>`;
  const many = new Set(list.map((t) => t.accountId)).size > 1;
  return shown.map((t) => `<button type="button" class="fbc-th ${t.key === S.sel ? "on" : ""} ${t.unread ? "unread" : ""}" data-th="${esc(t.key)}">
      ${avatar(t.name, 56)}
      <span class="fbc-th-main">
        <b>${esc(t.name)}</b>
        <span class="fbc-th-sub"><span class="fbc-prev">${t.lastOut ? "Bạn: " : ""}${esc(String(t.preview || "").replace(/\s+/g, " "))}</span><span class="fbc-dot-sep">·</span><time>${ago(t.lastAt)}</time></span>
        ${many ? `<span class="fbc-th-acc">${esc(accName(t.accountId))}</span>` : ""}
        ${listTags(t.key)}
      </span>
      ${t.unread ? `<span class="fbc-unread" aria-label="${t.unread} tin chưa đọc"></span>` : ""}
    </button>`).join("");
}

function chatHtml(t) {
  if (!t) return `<div class="fbc-blank"><div>${I.send}</div><b>Chọn một đoạn chat</b><span>Tin nhắn của khách trên Messenger sẽ hiện ở đây.</span></div>`;
  const acc = accOf(t.accountId);
  let msgs = [];
  const mine = t.items.filter((x) => x.fromMe);
  for (const it of t.items) {
    if (it.fromMe) { msgs.push({ out: true, at: it.at, text: it.text, media: it.media }); continue; }
    msgs.push({ out: false, at: it.at, text: it.text, media: it.media, sender: it.sender || "", it });
    if (it.reply && !mine.some((x) => x.text === it.reply.text && Math.abs(Date.parse(x.at) - Date.parse(it.reply.at)) < 5 * 60_000)) msgs.push({ out: true, at: it.reply.at, text: it.reply.text, sent: true });
  }
  msgs.sort((a, b) => (a.at < b.at ? -1 : 1));
  const total = msgs.length;
  if (C.find) msgs = msgs.filter((m) => String(m.text || "").toLowerCase().includes(C.find.toLowerCase()));
  let html = "";
  const near = (a, b) => a && b && (a.sender || "") === (b.sender || "") && Math.abs(Date.parse(a.at) - Date.parse(b.at)) < 10 * 60_000;
  for (let i = 0; i < msgs.length; i++) {
    const m = msgs[i], prev = msgs[i - 1], next = msgs[i + 1];
    if (!prev || Date.parse(m.at) - Date.parse(prev.at) > 30 * 60_000) html += `<div class="fbc-time">${stamp(new Date(m.at))}</div>`;
    const first = !(prev && prev.out === m.out && near(prev, m) && !(Date.parse(m.at) - Date.parse(prev.at) > 30 * 60_000));
    const last = !(next && next.out === m.out && near(m, next) && !(Date.parse(next.at) - Date.parse(m.at) > 30 * 60_000));
    const pos = first && last ? "solo" : first ? "first" : last ? "last" : "mid";
    const tip = `${hm(m.at)}${m.it?.status === "ignored" ? " · đã bỏ qua" : ""}`;
    const txt = m.text && !(m.media && /^\[(ảnh|video|tệp)\]$/.test(m.text)) ? m.text : "";
    const showSender = m.sender && (first || m.sender !== prev?.sender);
    const body = `${m.media ? mediaHtml(m.media, t.url) : ""}${txt ? `<div class="fbc-bub" title="${tip}">${highlight(linkify(txt))}</div>` : ""}`;
    if (m.out) html += `<div class="fbc-row out ${pos}"><div class="fbc-stack">${body}</div></div>`;
    else html += `${showSender ? `<div class="fbc-sender">${esc(m.sender)}</div>` : ""}<div class="fbc-row in ${pos}"><span class="fbc-row-av">${last ? avatar(m.sender || t.name, 28) : ""}</span><div class="fbc-stack">${body}</div></div>`;
  }
  const lastMsg = msgs[msgs.length - 1];
  if (C.find && !msgs.length) html = `<div class="fbc-time">Không có tin nào chứa "${esc(C.find)}".</div>`;
  if (lastMsg?.out && !C.find) html += `<div class="fbc-seen">${lastMsg.sent ? `${I.check} Đã gửi từ app` : "Đã gửi"}</div>`;
  const theirs = t.items.filter((x) => !x.fromMe);
  const target = [...theirs].reverse().find((x) => !x.reply && x.status !== "ignored") || theirs[theirs.length - 1];
  const sug = target && !target.reply && target.suggestion ? target.suggestion : "";
  const draft = S.drafts[t.key] ?? "";
  return `<header class="fbc-head">
      <button type="button" class="fbc-ib fbc-back" data-fb="back" aria-label="Quay lại">${I.back}</button>
      ${avatar(t.name, 40)}
      <div class="fbc-head-txt"><b>${esc(t.name)}</b><span>${acc?.via === "graph" ? `Nhắn với Page ${esc(accName(t.accountId))}` : `Messenger · ${esc(accName(t.accountId))}`}</span></div>
      <span class="spacer"></span>
      ${t.unread ? `<button type="button" class="fbc-ib" data-fb="read" title="Đánh dấu đã đọc" aria-label="Đánh dấu đã đọc">${I.check}</button>` : ""}
      ${target && !target.reply && target.status !== "ignored" ? `<button type="button" class="fbc-ib txt" data-fb="ignore" title="Không cần trả lời">Bỏ qua</button>` : ""}
      ${t.url ? `<a class="fbc-ib" href="${esc(t.url)}" target="_blank" rel="noopener" title="Mở trên Facebook" aria-label="Mở trên Facebook">${I.ext}</a>` : ""}
      <button type="button" class="fbc-ib" data-fb="refresh" title="Quét tin mới" aria-label="Quét tin mới">${I.refresh}</button>
      ${headButtons(t)}
    </header>
    ${findBar(total, msgs.length)}
    <div class="fbc-msgs" id="fbc-msgs">
      <div class="fbc-intro">${avatar(t.name, 60)}<b>${esc(t.name)}</b><span>${acc?.via === "graph" ? "Khách nhắn tới Page qua Messenger" : "Messenger"}</span></div>
      ${html}
    </div>
    ${schedBar(t.key)}
    <footer class="fbc-foot">
      ${popHtml(t.name)}
      ${tagBar(t.key)}
      ${sug ? `<div class="fbc-sug"><span class="fbc-sug-ic">${I.spark}</span><span class="fbc-sug-txt">${esc(sug)}</span><button type="button" data-fb="use">Dùng</button></div>` : ""}
      ${filesHtml()}
      ${tools(t)}
      <div class="fbc-comp">
        <button type="button" class="fbc-ib blue" data-fb="suggest" title="AI gợi ý câu trả lời" aria-label="AI gợi ý">${I.spark}</button>
        <div class="fbc-input"><textarea id="fbc-input" rows="1" placeholder="Aa" data-target="${esc(target?.id || "")}" ${target ? "" : "disabled"}>${esc(draft)}</textarea></div>
        <button type="button" class="fbc-ib blue fbc-send" data-fb="send" aria-label="${draft.trim() || C.files.length ? "Gửi" : "Gửi 👍"}">${draft.trim() || C.files.length ? I.send : I.like}</button>
      </div>
    </footer>`;
}

function grow(ta) { ta.style.height = "auto"; ta.style.height = Math.min(140, ta.scrollHeight) + "px"; }

function paint(root, { keepScroll = false } = {}) {
  const list = threads();
  const t = list.find((x) => x.key === S.sel);
  const old = $("#fbc-msgs");
  const nearBottom = !old || old.scrollHeight - old.scrollTop - old.clientHeight < 80;
  const prevTop = old?.scrollTop || 0;
  const listTop = $(".fbc-list")?.scrollTop || 0;
  const focused = document.activeElement?.id;
  const unread = list.filter((x) => x.unread).length;
  const accs = S.data.accounts;
  root.innerHTML = `<div class="fbc ${t ? "has-sel" : ""} ${C.panel && t && canCrm(t.key) ? "has-panel" : ""}">
    <aside class="fbc-side">
      <div class="fbc-side-head"><h2>Đoạn chat</h2>
        <button type="button" class="fbc-ib" data-fb="refresh" title="Quét tin mới" aria-label="Quét tin mới">${I.refresh}</button>${full.button()}</div>
      <label class="fbc-search">${I.search}<input id="fbc-q" type="search" placeholder="Tìm kiếm trên Messenger" value="${esc(S.q)}" autocomplete="off"></label>
      <nav class="fbc-chips">${[["all", "Tất cả"], ["unread", `Chưa đọc${unread ? ` (${unread})` : ""}`]].map(([k, n]) => `<button type="button" class="${S.filter === k ? "on" : ""}" data-filter="${k}">${n}</button>`).join("")}</nav>
      ${listFilters()}
      ${accs.some((a) => a.error) ? `<div class="fbc-warn">${accs.filter((a) => a.error).map((a) => `${esc(a.label)}: ${esc(a.error)}`).join("<br>")}</div>` : ""}
      <div class="fbc-list">${listHtml(list)}</div>
      <div class="fbc-side-foot muted">${accs.length ? `Quét tối đa 10 phút/lần${accs[0]?.lastPollAt ? ` · lần cuối ${hm(accs[0].lastPollAt)}` : ""}. Trả lời chỉ gửi khi bạn bấm.` : "Chưa có tài khoản Facebook / Page nào."}</div>
    </aside>
    <section class="fbc-chat">${chatHtml(t)}</section>
    ${panelHtml(t, t ? avatar(t.name, 72) : "")}
  </div>`;
  const msgs = $("#fbc-msgs");
  if (msgs) msgs.scrollTop = keepScroll && !nearBottom ? prevTop : msgs.scrollHeight;
  const nl = $(".fbc-list"); if (nl) nl.scrollTop = listTop;
  const ta = $("#fbc-input");
  if (ta) { grow(ta); if (focused === "fbc-input") { ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); } }
  for (const id of ["fbc-q", "fbx-find"]) if (focused === id) { const q = $(`#${id}`); q?.focus(); q?.setSelectionRange(q.value.length, q.value.length); }
}

async function send() {
  const ta = $("#fbc-input");
  const raw = ta?.value.trim() || "";
  const text = raw || (C.files.length ? "" : "👍");
  const iid = ta?.dataset.target;
  if (!iid) return toast("Không có tin của khách để trả lời", "bad");
  const btn = $(".fbc-send", S.root);
  btn.disabled = true; ta.disabled = true;
  try {
    if (!(await sendWithCrm(text))) await api("POST", `/api/inbox/${iid}/reply`, { text });
    const t = threads().find((x) => x.key === S.sel);
    if (t?.threadId) await api("POST", "/api/inbox/thread-read", { accountId: t.accountId, threadId: t.threadId }).catch(() => {});
    delete S.drafts[S.sel];
    toast("Đã gửi", "ok");
    await window.__fbchat.reload();
  } catch (err) { if (err.message !== "banned") toast(err.message, "bad"); btn.disabled = false; ta.disabled = false; ta.focus(); }
}

function setSendIcon() {
  const ta = $("#fbc-input"), b = $(".fbc-send", S.root);
  if (ta && b) b.innerHTML = ta.value.trim() || C.files.length ? I.send : I.like;
}

/** Đổi cuộc trò chuyện: bỏ ảnh chờ gửi, tìm kiếm, danh sách mẫu của cuộc cũ. */
function select(key) {
  if (key !== S.sel) { clearFiles(); C.pop = null; C.find = ""; C.findOn = false; }
  S.sel = key;
  if (key) loadExtra(key);
}

async function onClick(e) {
  const root = S.root;
  if (await onCrmClick(e)) return;
  const fl = e.target.closest("[data-filter]");
  if (fl) { S.filter = fl.dataset.filter; return paint(root); }
  const th = e.target.closest("[data-th]");
  if (th) {
    select(th.dataset.th);
    paint(root);
    $("#fbc-input")?.focus();
    const t = threads().find((x) => x.key === S.sel);
    if (t?.unread && t.threadId) api("POST", "/api/inbox/thread-read", { accountId: t.accountId, threadId: t.threadId }).then(() => window.__fbchat.reload()).catch(() => {});
    return;
  }
  const b = e.target.closest("[data-fb]");
  if (!b) return;
  const act = b.dataset.fb;
  const t = threads().find((x) => x.key === S.sel);
  if (act === "back") { select(""); return paint(root); }
  if (act === "full") return full.toggle();
  if (act === "send") {
    const ta = $("#fbc-input");
    if (!ta?.value.trim() && !C.files.length && !confirm("Gửi biểu tượng 👍 cho khách?")) return;
    return send();
  }
  if (act === "use") { const ta = $("#fbc-input"); ta.value = $(".fbc-sug-txt", root).textContent; S.drafts[S.sel] = ta.value; grow(ta); setSendIcon(); ta.focus(); return; }
  b.disabled = true;
  try {
    if (act === "read" && t) {
      await api("POST", "/api/inbox/thread-read", { accountId: t.accountId, threadId: t.threadId });
      await window.__fbchat.reload();
    } else if (act === "ignore") {
      const iid = $("#fbc-input")?.dataset.target;
      if (iid) { await api("PATCH", `/api/inbox/${iid}`, { status: "ignored" }); await window.__fbchat.reload(); }
    } else if (act === "suggest") {
      const iid = $("#fbc-input")?.dataset.target;
      if (!iid) return;
      toast("AI đang soạn…", "info");
      const it = await api("POST", `/api/inbox/${iid}/suggest`);
      const ta = $("#fbc-input");
      ta.value = it.suggestion || ""; S.drafts[S.sel] = ta.value; grow(ta); setSendIcon(); ta.focus();
    } else if (act === "refresh") {
      toast("Đang quét tin mới… có thể mất 1–2 phút", "info");
      const accs = t ? [accOf(t.accountId)].filter(Boolean) : S.data.accounts;
      let added = 0, note = "";
      for (const a of accs) { try { const r = await api("POST", `/api/inbox/refresh/${a.id}`); added += r.added || 0; note = r.note || note; } catch (err) { note = err.message; } }
      toast(note || `Xong: ${added} tin mới`, note ? "info" : "ok");
      await window.__fbchat.reload();
    }
  } catch (err) { toast(err.message, "bad"); } finally { if (b.isConnected) b.disabled = false; }
}

function onInput(e) {
  if (e.target.id === "fbc-input") { S.drafts[S.sel] = e.target.value; grow(e.target); setSendIcon(); }
  if (e.target.id === "fbc-q") { S.q = e.target.value; $(".fbc-list", S.root).innerHTML = listHtml(threads()); }
  onCrmInput(e);
}
function onKey(e) {
  if (onCrmKey(e)) return;
  if (e.target.id === "fbc-input" && e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); if (e.target.value.trim()) send(); }
  if (e.key === "Escape" && S.sel) { e.stopPropagation(); select(""); paint(S.root); }
}

window.__fbchat = {
  async render(root) {
    S.root = root;
    full.install();
    if (S.accId !== (window.__acc || "")) { S.accId = window.__acc || ""; S.sel = ""; }
    root.onclick = onClick; root.oninput = onInput; root.onkeydown = onKey; root.onchange = onCrmChange; root.onsubmit = onCrmSubmit;
    Object.assign(ctx, { S, threads, repaint: () => paint(root, { keepScroll: true }), reload: () => window.__fbchat.reload() });
    const q = new URLSearchParams({ platform: "facebook", limit: "2000", ...(S.accId ? { accountId: S.accId } : {}) });
    [S.data] = await Promise.all([api("GET", `/api/inbox?${q}`), loadCrm()]);
    S.data.items = S.data.items.filter((it) => it.platform === "facebook");
    S.data.accounts = S.data.accounts.filter((a) => a.platform === "facebook" && (!S.accId || a.id === S.accId));
    paint(root, { keepScroll: true });
    if (S.sel && !C.extra[S.sel]) loadExtra(S.sel);
    return S.data;
  },
  async reload() { if (S.root?.isConnected) return this.render(S.root); },
  busy() { return document.activeElement?.id === "fbc-input" && document.activeElement.value.trim(); },
};
