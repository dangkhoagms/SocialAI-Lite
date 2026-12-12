/* Hộp thư Zalo kiểu Zalo: danh sách cuộc trò chuyện bên trái, khung chat bên phải. */
const { $, api, esc, toast } = window.__app;

const S = { kind: "message", sel: "", q: "", unreadOnly: false, view: "chats", contacts: {}, newChat: null, drafts: {}, info: {}, asked: new Map(), data: null, accId: "", files: [] };
const COLORS = ["#2D7FF9", "#E8663D", "#16A37F", "#9B5DE5", "#E0417A", "#D99A00", "#0F9BB5", "#5C6BC0"];
const hash = (s) => { let h = 0; for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) | 0; return Math.abs(h); };
const initials = (n) => String(n || "?").trim().split(/\s+/).slice(-2).map((w) => w[0]).join("").toUpperCase() || "?";

function avatar(name, url, size = 48) {
  const st = `width:${size}px;height:${size}px;font-size:${Math.round(size * 0.36)}px;background:${COLORS[hash(name) % COLORS.length]}`;
  return url
    ? `<span class="zc-av" style="${st}"><img src="${esc(url)}" alt="" referrerpolicy="no-referrer" loading="lazy">${esc(initials(name))}</span>`
    : `<span class="zc-av" style="${st}">${esc(initials(name))}</span>`;
}

const sameDay = (a, b) => a.toDateString() === b.toDateString();
function shortTime(iso) {
  const d = new Date(iso), now = new Date();
  if (sameDay(d, now)) return d.toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" });
  const y = new Date(now); y.setDate(now.getDate() - 1);
  if (sameDay(d, y)) return "Hôm qua";
  return d.toLocaleDateString("vi-VN", { day: "2-digit", month: "2-digit" });
}
function dayLabel(d) {
  const now = new Date(), y = new Date(now); y.setDate(now.getDate() - 1);
  if (sameDay(d, now)) return "Hôm nay";
  if (sameDay(d, y)) return "Hôm qua";
  return d.toLocaleDateString("vi-VN", { weekday: "long", day: "2-digit", month: "2-digit", year: "numeric" });
}
const hm = (iso) => new Date(iso).toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" });

const isGroup = (it) => Number(it.threadType) === 1;

/* Loại tin: ảnh / cuộc gọi / tệp… (tin cũ chỉ lưu đường link nên đoán theo nội dung). */
const IMG_URL = /^https?:\/\/\S+\.(zdn|zadn)\.vn\/\S+$/;
function mediaOf(it) {
  if (it.media) return it.media;
  const t = String(it.text || "").trim();
  if (t === "sendBubbleMessage") return { type: "call", missed: !it.fromMe };
  if (IMG_URL.test(t) && /jpg|jpeg|png|webp|photo/.test(t)) return { type: "photo", url: t, thumb: t };
  return null;
}
function previewOf(it) {
  const m = mediaOf(it);
  if (!m) return it.text;
  return { photo: "[Hình ảnh]", call: m.missed ? "[Cuộc gọi nhỡ]" : "[Cuộc gọi thoại]", video: "[Video]", file: "[Tệp]", sticker: "[Sticker]" }[m.type] || "[Tệp đính kèm]";
}
const linkify = (s) => esc(s).replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" target="_blank" rel="noopener">$1</a>');
function bodyOf(m) {
  const md = m.media;
  if (!md) return { cls: "", html: linkify(m.text) };
  if (md.type === "photo") return { cls: "photo", html: `<a href="${esc(md.url)}" target="_blank" rel="noopener"><img class="zc-photo" src="${esc(md.thumb || md.url)}" alt="Hình ảnh" referrerpolicy="no-referrer" loading="lazy"></a>` };
  if (md.type === "call") return { cls: "call", html: `${md.missed && !m.out ? `<b class="zc-missed">Bạn bị nhỡ</b>` : ""}<span class="zc-call"><svg class="ico" aria-hidden="true"><use href="/icons.svg#i-phone"/></svg> Cuộc gọi thoại${m.out ? " đi" : ""}</span>` };
  if (md.type === "file" || md.type === "video") return { cls: "", html: `<a href="${esc(md.url)}" target="_blank" rel="noopener"><svg class="ico" aria-hidden="true"><use href="/icons.svg#i-download"/></svg> ${esc(md.name || (md.type === "video" ? "Video" : "Tệp"))}</a>` };
  return { cls: "", html: `<span class="muted">[${md.type === "sticker" ? "Sticker" : "Tệp đính kèm"}]</span>` };
}

function threads() {
  const map = new Map();
  for (const it of S.data.items) {
    if (S.kind === "group" ? !isGroup(it) : isGroup(it)) continue;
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
  }
  list.sort((a, b) => (a.lastAt < b.lastAt ? 1 : -1));
  return list;
}

function listHtml(list) {
  const f = S.q.toLowerCase();
  const shown = list.filter((t) => (!S.unreadOnly || t.unread) && (!f || `${t.name} ${t.preview}`.toLowerCase().includes(f)));
  if (!shown.length) return `<div class="zc-empty-list">${list.length ? "Không có cuộc trò chuyện khớp." : "Chưa có tin nào."}</div>`;
  return shown.map((t) => `<button type="button" class="zc-th ${t.key === S.sel ? "on" : ""} ${t.unread ? "unread" : ""}" data-th="${esc(t.key)}">
      <span class="zc-av-wrap">${avatar(t.name, t.avatar)}${t.ai === "auto" ? `<span class="zc-ai-dot" title="AI tự trả lời">AI</span>` : ""}</span>
      <span class="zc-th-main"><span class="zc-th-top"><b>${esc(t.name)}</b><time>${shortTime(t.lastAt)}</time></span>
        <span class="zc-th-bot"><span class="zc-prev">${esc(t.preview)}</span>${t.unread ? `<span class="zc-unread">${t.unread > 99 ? "99+" : t.unread}</span>` : ""}</span></span>
    </button>`).join("");
}

/* ------------------------------ Danh bạ ------------------------------ */
const contactAccs = () => S.data.accounts.filter((a) => !S.accId || a.id === S.accId);
async function loadContacts() {
  await Promise.all(contactAccs().map(async (a) => { try { S.contacts[a.id] = await api("GET", `/api/inbox/zalo-contacts/${a.id}`); } catch { /* bỏ qua */ } }));
}
function contactList() {
  const out = [];
  for (const a of contactAccs()) {
    const c = S.contacts[a.id];
    for (const x of (S.kind === "group" ? c?.groups : c?.friends) || []) out.push({ ...x, accountId: a.id, group: S.kind === "group", key: `${a.id}|${x.id}` });
  }
  return out;
}
function contactsHtml() {
  const all = contactList();
  const f = S.q.toLowerCase().trim();
  const shown = all.filter((x) => !f || `${x.name} ${x.zaloName || ""} ${x.phone || ""}`.toLowerCase().includes(f));
  const last = contactAccs().map((a) => S.contacts[a.id]?.at).filter(Boolean).sort().pop();
  const head = `<div class="zc-ct-head"><span class="muted">${all.length ? `${all.length} ${S.kind === "group" ? "nhóm" : "bạn bè"}${last ? ` · cập nhật ${shortTime(last)}` : ""}` : "Chưa có danh bạ"}</span><button type="button" class="sm ghost" data-zc="csync"><svg class="ico" aria-hidden="true"><use href="/icons.svg#i-refresh"/></svg> Đồng bộ danh bạ</button></div>`;
  if (!all.length) return `${head}<div class="zc-empty-list">Bấm "Đồng bộ danh bạ" để lấy toàn bộ bạn bè và nhóm từ Zalo.</div>`;
  if (!shown.length) return `${head}<div class="zc-empty-list">Không có ai khớp.</div>`;
  return head + shown.slice(0, 500).map((x) => `<button type="button" class="zc-th ${S.newChat?.key === x.key ? "on" : ""}" data-ct="${esc(x.key)}">
      <span class="zc-av-wrap">${avatar(x.name, x.avatar)}</span>
      <span class="zc-th-main"><span class="zc-th-top"><b>${esc(x.name || x.id)}</b></span>
        <span class="zc-th-bot"><span class="zc-prev">${esc(x.group ? `${x.members || 0} thành viên` : [x.alias && x.zaloName ? x.zaloName : "", x.phone].filter(Boolean).join(" · "))}</span></span></span>
    </button>`).join("") + (shown.length > 500 ? `<div class="zc-empty-list">Còn ${shown.length - 500} người nữa — gõ tên để tìm.</div>` : "");
}
function newChatHtml(c) {
  const acc = S.data.accounts.find((a) => a.id === c.accountId);
  return `<header class="zc-head">
      <button type="button" class="zc-back ghost sm" data-zc="back" aria-label="Quay lại danh sách">‹</button>
      ${avatar(c.name, c.avatar, 44)}
      <div class="zc-head-txt"><b>${esc(c.name || c.id)}</b><span class="muted">${c.group ? `Nhóm${c.members ? ` · ${c.members} thành viên` : ""}` : c.phone ? esc(c.phone) : "Bạn bè"} · ${esc(acc?.label || "")}</span></div>
    </header>
    <div class="zc-msgs" id="zc-msgs"><div class="zc-blank"><p class="muted">Chưa có tin nào với ${esc(c.name || "người này")} trong app. Tin bạn gửi sẽ hiện ở đây.</p></div></div>
    <footer class="zc-comp">
      ${filesHtml()}
      <textarea id="zc-input" rows="1" placeholder="Nhập tin nhắn tới ${esc(c.name || "")}">${esc(S.drafts[c.key] ?? "")}</textarea>
      <div class="zc-comp-bar"><button type="button" class="sm ghost" data-zc="attach" title="Gửi ảnh hoặc tệp (tối đa 10, mỗi tệp ≤ 50MB)"><svg class="ico" aria-hidden="true"><use href="/icons.svg#i-upload"/></svg> Ảnh/Tệp</button><span class="muted zc-hint">Enter để gửi · Shift+Enter xuống dòng</span><span class="spacer"></span>
        <button type="button" class="sm primary zc-send" data-zc="send"><svg class="ico" aria-hidden="true"><use href="/icons.svg#i-send"/></svg> Gửi</button></div>
    </footer>`;
}

function chatHtml(t) {
  if (!t) return `<div class="zc-blank">${avatar("Zalo", "", 72)}<h3>Chọn một cuộc trò chuyện</h3><p class="muted">Tin của khách hiện bên trái. Bấm vào để xem và trả lời.</p></div>`;
  const acc = S.data.accounts.find((a) => a.id === t.accountId);
  const msgs = [];
  const mine = t.items.filter((x) => x.fromMe);
  for (const it of t.items) {
    if (it.fromMe) { msgs.push({ out: true, at: it.at, text: it.text, media: mediaOf(it) }); continue; }
    msgs.push({ out: false, at: it.at, text: it.text, media: mediaOf(it), author: it.author, authorId: it.authorId || it.author, it });
    // Câu trả lời gửi từ tool: Zalo cũng báo lại như tin của bạn → chỉ hiện một lần.
    if (it.reply && !mine.some((x) => x.text === it.reply.text && Math.abs(Date.parse(x.at) - Date.parse(it.reply.at)) < 5 * 60_000)) msgs.push({ out: true, at: it.reply.at, text: it.reply.text });
  }
  msgs.sort((a, b) => (a.at < b.at ? -1 : 1));
  let html = "", prevDay = "", prevFrom = "";
  const lastOut = msgs.length && msgs[msgs.length - 1].out ? msgs[msgs.length - 1] : null;
  for (const m of msgs) {
    const d = new Date(m.at);
    if (d.toDateString() !== prevDay) { html += `<div class="zc-day"><span>${dayLabel(d)}</span></div>`; prevDay = d.toDateString(); prevFrom = ""; }
    const from = m.out ? "__me" : m.authorId;
    const first = from !== prevFrom;
    prevFrom = from;
    if (m.out) {
      const b = bodyOf(m);
      html += `<div class="zc-row out ${first ? "first" : ""}"><div class="zc-bub out ${b.cls}">${b.html}<time>${hm(m.at)}</time></div></div>`;
      if (m === lastOut) html += `<div class="zc-row out"><span class="zc-recv"><svg class="ico" aria-hidden="true"><use href="/icons.svg#i-check"/></svg> Đã nhận</span></div>`;
    } else {
      const who = first ? (t.group ? avatar(m.author, "", 36) : avatar(t.name, t.avatar, 36)) : `<span class="zc-av-gap"></span>`;
      const nm = t.group && first ? `<span class="zc-who" style="color:${COLORS[hash(m.author) % COLORS.length]}">${esc(m.author || "")}</span>` : "";
      const st = m.it.status === "ignored" ? ` <em>· đã bỏ qua</em>` : "";
      const b = bodyOf(m);
      html += `<div class="zc-row in ${first ? "first" : ""}">${who}<div class="zc-bub ${b.cls}">${nm}${b.html}<time>${hm(m.at)}${st}</time></div></div>`;
    }
  }
  const theirs = t.items.filter((x) => !x.fromMe);
  const target = [...theirs].reverse().find((x) => !x.reply && x.status !== "ignored") || theirs[theirs.length - 1] || t.items[t.items.length - 1];
  const sug = target && !target.reply && target.suggestion ? target.suggestion : "";
  const draft = S.drafts[t.key] ?? "";
  const sub = t.group ? `Nhóm${t.members ? ` · ${t.members} thành viên` : ""} · ${esc(acc?.label || "")}` : `Nhắn với ${esc(acc?.label || "")}`;
  return `<header class="zc-head">
      <button type="button" class="zc-back ghost sm" data-zc="back" aria-label="Quay lại danh sách">‹</button>
      ${avatar(t.name, t.avatar, 44)}
      <div class="zc-head-txt"><b>${esc(t.name)}</b><span class="muted">${sub}</span></div>
      <span class="spacer"></span>
      ${t.unread ? `<button type="button" class="sm ghost" data-zc="read" title="Đánh dấu đã xem"><svg class="ico" aria-hidden="true"><use href="/icons.svg#i-tick"/></svg> Đã xem</button>` : ""}
      ${document.body.dataset.edition === "sale" ? "" : `<label class="zc-ai-sw ${t.ai === "auto" ? "on" : ""}" title="AI tự đọc và trả lời tin mới trong cuộc trò chuyện này">
        <input type="checkbox" data-zc-ai ${t.ai === "auto" ? "checked" : ""}><span class="zc-sw"></span><span>AI tự trả lời</span>
      </label>`}
    </header>
    <div class="zc-msgs" id="zc-msgs">${html}</div>
    ${t.ai === "auto" ? `<div class="zc-auto"><svg class="ico" aria-hidden="true"><use href="/icons.svg#i-bot"/></svg><span><b>AI đang tự trả lời</b> cuộc trò chuyện này: chờ khách nhắn xong khoảng 20 giây rồi trả lời một lần. Bạn tự nhắn thì AI nhường. Mọi tin AI gửi đều ghi ở Lịch sử hoạt động.</span></div>` : ""}
    ${sug && t.ai !== "auto" ? `<div class="zc-sug"><svg class="ico" aria-hidden="true"><use href="/icons.svg#i-spark"/></svg><span><b>AI gợi ý:</b> ${esc(sug)}</span><button type="button" class="sm" data-zc="use">Dùng câu này</button></div>` : ""}
    ${t.group && t.ai !== "auto" && document.body.dataset.edition !== "sale" ? `<div class="zc-note muted">AI trong nhóm theo cài đặt ở mục <a href="#" data-zc="zalo-ai">AI cho Zalo</a>. Bật "AI tự trả lời" ở trên để AI lo riêng nhóm này.</div>` : ""}
    <footer class="zc-comp">
      ${filesHtml()}
      <textarea id="zc-input" rows="1" placeholder="Nhập tin nhắn tới ${esc(t.name)}" data-target="${esc(target?.id || "")}">${esc(draft)}</textarea>
      <div class="zc-comp-bar">
        <button type="button" class="sm ghost" data-zc="attach" title="Gửi ảnh hoặc tệp (tối đa 10, mỗi tệp ≤ 50MB)"><svg class="ico" aria-hidden="true"><use href="/icons.svg#i-upload"/></svg> Ảnh/Tệp</button>
        <button type="button" class="sm ghost" data-zc="suggest"><svg class="ico" aria-hidden="true"><use href="/icons.svg#i-spark"/></svg> AI gợi ý</button>
        <span class="muted zc-hint">Enter để gửi · Shift+Enter xuống dòng</span>
        <span class="spacer"></span>
        <button type="button" class="sm primary zc-send" data-zc="send"><svg class="ico" aria-hidden="true"><use href="/icons.svg#i-send"/></svg> Gửi</button>
      </div>
    </footer>`;
}

function grow(ta) { ta.style.height = "auto"; ta.style.height = Math.min(160, ta.scrollHeight) + "px"; }

function paint(root, { keepScroll = false } = {}) {
  const list = threads();
  const t = list.find((x) => x.key === S.sel);
  const nc = !t && S.newChat;
  const oldMsgs = $("#zc-msgs");
  const nearBottom = !oldMsgs || oldMsgs.scrollHeight - oldMsgs.scrollTop - oldMsgs.clientHeight < 80;
  const prevTop = oldMsgs?.scrollTop || 0;
  const focused = document.activeElement?.id;
  const accs = S.data.accounts;
  const online = accs.filter((a) => a.live === "trực tuyến").length;
  root.innerHTML = `<div class="zc ${t || nc ? "has-sel" : ""}">
    <aside class="zc-side">
      <div class="zc-side-head">
        <div class="zc-search"><svg class="ico" aria-hidden="true"><use href="/icons.svg#i-search"/></svg><input id="zc-q" type="search" placeholder="Tìm kiếm" value="${esc(S.q)}"></div>
        <button type="button" class="sm ghost" data-zc="refresh" title="Kết nối lại / quét tin" aria-label="Làm mới"><svg class="ico" aria-hidden="true"><use href="/icons.svg#i-refresh"/></svg></button>
      </div>
      <div class="zc-tabs">
        <button type="button" class="${S.view === "chats" && !S.unreadOnly ? "on" : ""}" data-zc="all">Tất cả</button>
        <button type="button" class="${S.view === "chats" && S.unreadOnly ? "on" : ""}" data-zc="unread">Chưa đọc</button>
        <button type="button" class="${S.view === "contacts" ? "on" : ""}" data-zc="contacts">Danh bạ</button>
      </div>
      <div class="zc-list">${S.view === "contacts" ? contactsHtml() : listHtml(list)}</div>
      <div class="zc-status muted">${online ? `<span class="dot ok"></span> ${online}/${accs.length} tài khoản đang nhận tin` : `<span class="dot bad"></span> Zalo chưa kết nối — bấm nút làm mới`}${online ? `<div class="zc-sync"><button type="button" class="linkish" data-zc="psync" title="Zalo trên điện thoại sẽ hỏi, bạn bấm đồng ý">Lấy lại tin chat riêng 7 ngày</button><span id="zc-sync-st">${esc(S.syncText || autoSyncText(accs))}</span></div>` : ""}${accs.find((a) => a.error) ? `<div class="zc-err">${esc(accs.find((a) => a.error).error)}</div>` : ""}</div>
    </aside>
    <section class="zc-chat">${nc ? newChatHtml(nc) : chatHtml(t)}</section>
  </div>`;
  const msgs = $("#zc-msgs");
  if (msgs) msgs.scrollTop = keepScroll && !nearBottom ? prevTop : msgs.scrollHeight;
  const ta = $("#zc-input");
  if (ta) { grow(ta); if (focused === "zc-input") { ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); } }
  if (focused === "zc-q") { const q = $("#zc-q"); q.focus(); q.setSelectionRange(q.value.length, q.value.length); }
  askNames(list);
}

/* Lấy tên nhóm / tên khách + ảnh đại diện từ Zalo (một lần cho mỗi cuộc trò chuyện). */
async function askNames(list) {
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

const fmtSize = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)}MB` : `${Math.max(1, Math.round(n / 1024))}KB`);
function filesHtml() {
  if (!S.files.length) return "";
  return `<div class="zc-files">${S.files.map((f, i) => `<span class="zc-file">${f.type.startsWith("image/") ? `<img src="${esc(f.url)}" alt="">` : `<svg class="ico" aria-hidden="true"><use href="/icons.svg#i-book"/></svg>`}<span class="zc-file-n">${esc(f.name)}<small class="muted"> ${fmtSize(f.size)}</small></span><button type="button" class="ghost sm" data-zc="unfile" data-i="${i}" aria-label="Bỏ ${esc(f.name)}">×</button></span>`).join("")}</div>`;
}
function clearFiles() { for (const f of S.files) if (f.url) URL.revokeObjectURL(f.url); S.files = []; }
function addFiles(list) {
  for (const f of list) {
    if (S.files.length >= 10) { toast("Tối đa 10 tệp mỗi lần", "bad"); break; }
    if (f.size > 50 * 1048576) { toast(`${f.name} quá 50MB`, "bad"); continue; }
    S.files.push({ file: f, name: f.name, size: f.size, type: f.type || "", url: f.type?.startsWith("image/") ? URL.createObjectURL(f) : "" });
  }
  const ta = $("#zc-input"), val = ta?.value;
  paint(S.root, { keepScroll: true });
  const nt = $("#zc-input"); if (nt && val != null) { nt.value = val; grow(nt); nt.focus(); }
}
const readB64 = (f) => new Promise((ok, bad) => { const r = new FileReader(); r.onload = () => ok(String(r.result)); r.onerror = () => bad(new Error(`không đọc được ${f.name}`)); r.readAsDataURL(f); });
async function sendFiles(root, text) {
  const ta = $("#zc-input"), btn = $(".zc-send", root);
  const nc = S.newChat && !threads().some((x) => x.key === S.sel) ? S.newChat : null;
  const iid = ta?.dataset.target;
  if (!nc && !iid) return toast("Không tìm thấy tin để trả lời", "bad");
  btn.disabled = true; ta.disabled = true;
  try {
    toast(`Đang gửi ${S.files.length} tệp…`, "info");
    const files = [];
    for (const f of S.files) files.push({ name: f.name, data: await readB64(f.file) });
    if (nc) await api("POST", "/api/inbox/zalo-send", { accountId: nc.accountId, threadId: nc.id, group: nc.group, text, files });
    else {
      await api("POST", `/api/inbox/${iid}/send-file`, { text, files });
      const t = threads().find((x) => x.key === S.sel);
      if (t) await api("POST", "/api/inbox/thread-read", { accountId: t.accountId, threadId: t.threadId }).catch(() => {});
    }
    clearFiles();
    delete S.drafts[nc ? nc.key : S.sel];
    toast("Đã gửi", "ok");
    if (nc) { S.info[nc.id] ||= { name: nc.name, avatar: nc.avatar, members: nc.members || 0 }; setTimeout(() => window.__zchat.reload(), 1500); }
    else await window.__zchat.reload();
  } catch (err) { toast(err.message, "bad"); btn.disabled = false; ta.disabled = false; ta.focus(); }
}

async function send(root) {
  const ta = $("#zc-input");
  const text = ta?.value.trim();
  if (S.files.length) return sendFiles(root, text || "");
  if (!text) return toast("Tin nhắn đang trống", "bad");
  const iid = ta.dataset.target;
  const btn = $(".zc-send", root);
  const nc = S.newChat && !threads().some((x) => x.key === S.sel) ? S.newChat : null;
  if (nc) {
    btn.disabled = true; ta.disabled = true;
    try {
      await api("POST", "/api/inbox/zalo-send", { accountId: nc.accountId, threadId: nc.id, group: nc.group, text });
      delete S.drafts[nc.key];
      S.info[nc.id] ||= { name: nc.name, avatar: nc.avatar, members: nc.members || 0 };
      toast("Đã gửi", "ok");
      // Zalo báo lại tin vừa gửi sau ít giây → cuộc trò chuyện xuất hiện trong hộp thư.
      setTimeout(() => window.__zchat.reload(), 1500);
    } catch (err) { toast(err.message, "bad"); btn.disabled = false; ta.disabled = false; ta.focus(); }
    return;
  }
  if (!iid) return toast("Không tìm thấy tin để trả lời", "bad");
  btn.disabled = true; ta.disabled = true;
  try {
    await api("POST", `/api/inbox/${iid}/reply`, { text });
    const t = threads().find((x) => x.key === S.sel);
    if (t) await api("POST", "/api/inbox/thread-read", { accountId: t.accountId, threadId: t.threadId }).catch(() => {});
    delete S.drafts[S.sel];
    toast("Đã gửi", "ok");
    await window.__zchat.reload();
  } catch (err) { toast(err.message, "bad"); btn.disabled = false; ta.disabled = false; ta.focus(); }
}

async function onClick(e) {
  const root = S.root;
  const th = e.target.closest("[data-th]");
  if (th) {
    if (th.dataset.th !== S.sel) clearFiles();
    S.sel = th.dataset.th;
    paint(root);
    $("#zc-input")?.focus();
    // Nhóm: tải thêm lịch sử gần nhất (cả tin của bạn) từ Zalo.
    const t = threads().find((x) => x.key === S.sel);
    // Mở cuộc trò chuyện = đã xem (giống Telegram / Fanpage).
    if (t?.unread) api("POST", "/api/inbox/thread-read", { accountId: t.accountId, threadId: t.threadId }).then(() => window.__zchat.reload()).catch(() => {});
    if (t?.group) api("POST", "/api/inbox/history", { accountId: t.accountId, threadId: t.threadId }).then((r) => { if (r.added) window.__zchat.reload(); }).catch(() => {});
    return;
  }
  const ct = e.target.closest("[data-ct]");
  if (ct) {
    const c = contactList().find((x) => x.key === ct.dataset.ct);
    if (!c) return;
    if (c.key !== S.sel) clearFiles();
    S.sel = c.key;
    // Đã có tin với người/nhóm này → mở luôn cuộc trò chuyện; chưa có → khung nhắn mới.
    if (threads().some((x) => x.key === c.key)) { S.newChat = null; S.view = "chats"; S.unreadOnly = false; }
    else S.newChat = c;
    paint(root);
    $("#zc-input")?.focus();
    return;
  }
  const b = e.target.closest("[data-zc]");
  if (!b) return;
  const act = b.dataset.zc;
  const t = threads().find((x) => x.key === S.sel);
  if (act === "all" || act === "unread") { S.view = "chats"; S.unreadOnly = act === "unread"; return paint(root); }
  if (act === "contacts") { S.view = "contacts"; paint(root); await loadContacts(); return paint(root, { keepScroll: true }); }
  if (act === "back") { clearFiles(); S.sel = ""; S.newChat = null; return paint(root); }
  if (act === "zalo-ai") { e.preventDefault(); return window.__app.goto("zalo-ai"); }
  if (act === "send") return send(root);
  if (act === "attach") { const inp = Object.assign(document.createElement("input"), { type: "file", multiple: true }); inp.onchange = () => addFiles([...inp.files]); inp.click(); return; }
  if (act === "unfile") { const f = S.files.splice(Number(b.dataset.i), 1)[0]; if (f?.url) URL.revokeObjectURL(f.url); const v = $("#zc-input")?.value; paint(root, { keepScroll: true }); const nt = $("#zc-input"); if (nt && v != null) { nt.value = v; grow(nt); } return; }
  if (act === "use") { const ta = $("#zc-input"); ta.value = b.closest(".zc-sug").querySelector("span").textContent.replace(/^AI gợi ý:\s*/, ""); S.drafts[S.sel] = ta.value; grow(ta); ta.focus(); return; }
  b.disabled = true;
  try {
    if (act === "read" && t) {
      await api("POST", "/api/inbox/thread-read", { accountId: t.accountId, threadId: t.threadId });
      await window.__zchat.reload();
    } else if (act === "suggest") {
      const iid = $("#zc-input")?.dataset.target;
      if (!iid) return;
      toast("AI đang soạn…", "info");
      const it = await api("POST", `/api/inbox/${iid}/suggest`);
      const ta = $("#zc-input");
      ta.value = it.suggestion || ""; S.drafts[S.sel] = ta.value; grow(ta); ta.focus();
    } else if (act === "psync") {
      const ids = S.data.accounts.filter((a) => a.live === "trực tuyến" && (!S.accId || a.id === S.accId)).map((a) => a.id);
      if (!ids.length) return toast("Zalo chưa trực tuyến", "bad");
      if (!confirm("Zalo trên điện thoại sẽ hiện hộp hỏi đồng bộ tin nhắn. Mở điện thoại và bấm đồng ý trong 2 phút. Tiếp tục?")) return;
      for (const id of ids) await api("POST", `/api/inbox/zalo-sync/${id}`, { days: 7 });
      watchSync(ids);
    } else if (act === "csync") {
      const ids = contactAccs().filter((a) => a.live === "trực tuyến").map((a) => a.id);
      if (!ids.length) return toast("Zalo chưa trực tuyến — bấm nút làm mới trước", "bad");
      toast("Đang lấy danh bạ từ Zalo…", "info");
      let f = 0, g = 0;
      for (const id of ids) { const r = await api("POST", `/api/inbox/zalo-contacts/${id}`); f += r.friends; g += r.groups; }
      await loadContacts();
      S.info = {};
      toast(`Đã đồng bộ ${f} bạn bè, ${g} nhóm`, "ok");
      paint(root, { keepScroll: true });
    } else if (act === "refresh") {
      const ids = S.data.accounts.map((a) => a.id);
      let note = "";
      for (const id of ids) { try { const r = await api("POST", `/api/inbox/refresh/${id}`); note = r.note || note; } catch (err) { note = err.message; } }
      toast(note || "Đã kết nối lại Zalo", note ? "info" : "ok");
      await window.__zchat.reload();
    }
  } catch (err) { toast(err.message, "bad"); } finally { if (b.isConnected) b.disabled = false; }
}

// Theo dõi tiến độ đồng bộ chat riêng; chỉ sửa dòng trạng thái, không vẽ lại cả khung chat.
function watchSync(ids) {
  clearInterval(S.syncTimer);
  const show = (t) => { S.syncText = t; const el = $("#zc-sync-st"); if (el) el.textContent = t; };
  S.syncTimer = setInterval(async () => {
    const all = await Promise.all(ids.map((id) => api("GET", `/api/inbox/zalo-sync/${id}`).catch(() => ({ status: "error", text: "Mất kết nối tới app" }))));
    show(all.map((x) => x.text || "").join(" · "));
    if (all.every((x) => !["waiting", "running"].includes(x.status))) {
      clearInterval(S.syncTimer);
      const n = all.reduce((t, x) => t + (x.added || 0), 0);
      toast(all.some((x) => x.status === "error") ? all.find((x) => x.status === "error").text : `Đã thêm ${n} tin chat riêng còn thiếu`, all.some((x) => x.status === "error") ? "bad" : "ok");
      await window.__zchat.reload();
    }
  }, 2000);
}

function onInput(e) {
  if (e.target.id === "zc-input") { S.drafts[S.newChat && !threads().some((x) => x.key === S.sel) ? S.newChat.key : S.sel] = e.target.value; grow(e.target); }
  if (e.target.id === "zc-q") { S.q = e.target.value; $(".zc-list", S.root).innerHTML = S.view === "contacts" ? contactsHtml() : listHtml(threads()); }
}
function onKey(e) {
  if (e.target.id === "zc-input" && e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(S.root); }
}
async function setAi(t, on) {
  if (on && !confirm(`AI sẽ tự trả lời tin mới của "${t.name}" mà không chờ bạn duyệt. Bật?`)) return paint(S.root, { keepScroll: true });
  try {
    await api("PATCH", "/api/inbox/thread-ai", { accountId: t.accountId, threadId: t.threadId, mode: on ? "auto" : "" });
    toast(on ? `AI tự trả lời: ${t.name}` : `Đã tắt AI tự trả lời: ${t.name}`, "ok");
  } catch (err) { toast(err.message, "bad"); }
  await window.__zchat.reload();
}
function onChange(e) {
  if (e.target.matches("[data-zc-ai]")) { const t = threads().find((x) => x.key === S.sel); if (t) setAi(t, e.target.checked); return; }
}

/** Đồng bộ chat riêng app tự xin khi vừa mở lại (chưa bấm nút): hiện tiến độ, xong thì thôi sau 10 phút. */
function autoSyncText(accs) {
  const x = accs.map((a) => a.sync).find((y) => y && (["waiting", "running"].includes(y.status) || Date.now() - Date.parse(y.doneAt || 0) < 10 * 60_000));
  return x ? x.text || "" : "";
}

window.__zchat = {
  /** Vẽ hộp thư Zalo vào root. kind = "message" (1-1) | "group". */
  async render(root, kind) {
    if (S.kind !== kind) { S.kind = kind; S.sel = ""; S.newChat = null; }
    S.root = root;
    // Một nguồn duy nhất: "Tài khoản đang xem" ở thanh bên (thay ô "Mọi tài khoản" cũ trong khung chat).
    if (S.accId !== (window.__acc || "")) { S.accId = window.__acc || ""; S.sel = ""; S.newChat = null; }
    root.onclick = onClick; root.oninput = onInput; root.onkeydown = onKey; root.onchange = onChange;
    root.onpaste = (e) => { if (e.target.id !== "zc-input") return; const fs = [...(e.clipboardData?.files || [])]; if (fs.length) { e.preventDefault(); addFiles(fs); } };
    root.ondragover = (e) => { if (e.target.closest(".zc-comp") && e.dataTransfer?.types?.includes("Files")) e.preventDefault(); };
    root.ondrop = (e) => { if (!e.target.closest(".zc-comp") || !e.dataTransfer?.files?.length) return; e.preventDefault(); addFiles([...e.dataTransfer.files]); };
    if (!root.dataset.zcImg) { root.dataset.zcImg = "1"; root.addEventListener("error", (e) => { if (e.target.tagName === "IMG" && e.target.closest(".zc-av")) e.target.remove(); }, true); }
    S.data = await api("GET", "/api/inbox?platform=zalo&limit=2000");
    S.data.accounts = S.data.accounts.filter((a) => a.platform === "zalo");
    if (S.view === "contacts" && !contactAccs().every((a) => S.contacts[a.id])) await loadContacts();
    // Khung nhắn mới: khi tin đầu tiên đã về hộp thư thì chuyển sang cuộc trò chuyện thật.
    if (S.newChat && threads().some((x) => x.key === S.newChat.key)) S.newChat = null;
    paint(root, { keepScroll: true });
    return S.data;
  },
  async reload() { if (S.root?.isConnected) return this.render(S.root, S.kind); },
  busy() { return document.activeElement?.id === "zc-input" && document.activeElement.value.trim(); },
};
