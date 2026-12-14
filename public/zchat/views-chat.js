/* Vẽ khung chat giữa: tin nhắn, thanh lời mời kết bạn, thanh thẻ, thanh công cụ, ô soạn. */
const { esc } = window.__app;
import { COLORS, hash, ico, avatar, dayLabel, hm, mediaOf, linkify, fmtSize } from "./util.js";
import { S, visibleTags } from "./state.js";
import { stickerHtml, quoteHtml, reactsHtml, msgToolsHtml, replyBarHtml } from "./msg-parts.js";

export function bodyOf(m) {
  const md = m.media;
  if (!md) return { cls: "", html: S.find ? linkify(m.text).replace(new RegExp(`(${S.find.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})`, "gi"), "<mark>$1</mark>") : linkify(m.text) };
  if (md.type === "photo") return { cls: "photo", html: `<a href="${esc(md.url)}" target="_blank" rel="noopener" data-zimg title="Bấm để phóng to"><img class="zc-photo" src="${esc(md.thumb || md.url)}" alt="Hình ảnh" referrerpolicy="no-referrer" loading="lazy"></a>` };
  if (md.type === "call") return { cls: "call", html: `${md.missed && !m.out ? `<b class="zc-missed">Bạn bị nhỡ</b>` : ""}<span class="zc-call">${ico("phone")} Cuộc gọi thoại${m.out ? " đi" : ""}</span>` };
  if (md.type === "file" || (md.type === "video" && !md.thumb)) return { cls: "", html: `<a href="${esc(md.url)}" target="_blank" rel="noopener">${ico("download")} ${esc(md.name || (md.type === "video" ? "Video" : "Tệp"))}</a>` };
  if (md.type === "sticker") return { cls: "sticker", html: stickerHtml(m.it, md) };
  if (md.type === "video" && md.thumb) return { cls: "photo", html: `<a class="zc-vthumb" href="${esc(md.url)}" target="_blank" rel="noopener"><img class="zc-photo" src="${esc(md.thumb)}" alt="Video" referrerpolicy="no-referrer" loading="lazy">${ico("play")}</a>` };
  return { cls: "", html: `<span class="muted">[Tệp đính kèm]</span>` };
}

/* --------------------------- Khung soạn tin --------------------------- */
export function tagBarHtml(key) {
  const tags = visibleTags();
  const on = new Set(S.crm?.threadTags?.[key] || []);
  return `<div class="zc-tagbar ${S.tagBarHidden ? "min" : ""}">
    <button type="button" class="zc-tb-btn" data-zc="tagbar" title="${S.tagBarHidden ? "Hiện thanh thẻ" : "Thu gọn thanh thẻ"}" aria-label="Thu gọn / hiện thanh thẻ">${ico("chevron")}</button>
    <button type="button" class="zc-tb-btn" data-zc="newtag" title="Tạo thẻ mới" aria-label="Tạo thẻ mới">${ico("plus")}</button>
    <div class="zc-tb-list">${tags.length ? tags.map((t) => `<button type="button" data-no-i18n class="zc-tbt ${on.has(t.id) ? "on" : ""}" style="--tg:${esc(t.color)}" data-tag="${esc(t.id)}" title="${on.has(t.id) ? "Bấm để gỡ thẻ" : "Bấm để gắn thẻ"}">${t.kind === "chi-dinh" ? "* " : ""}${esc(t.name)}</button>`).join("") : `<span class="muted zc-hint">Chưa có thẻ — bấm + để tạo (ví dụ: Chờ báo giá, Đang sản xuất, Đã chốt).</span>`}</div>
  </div>`;
}

export function toolsHtml(withAi) {
  const b = (act, icon, title) => `<button type="button" class="zc-tool" data-zc="${act}" title="${title}" aria-label="${title}">${ico(icon)}</button>`;
  return `<div class="zc-tools">
    ${b("tpl", "book", "Tin nhắn mẫu (hoặc gõ / trong ô soạn)")}
    ${b("lib", "image", "Ảnh từ thư viện")}
    ${b("attach", "clip", "Gửi ảnh hoặc tệp từ máy (tối đa 10, mỗi tệp ≤ 50MB)")}
    ${b("sticker", "smile", "Sticker")}
    ${b("card", "card", "Gửi danh thiếp")}
    ${b("sched", "clock", "Hẹn giờ gửi")}
    ${b("qr", "qr", "Gửi mã QR kết bạn của tài khoản")}
    ${b("fmt", "text", "Định dạng chữ: **đậm**, __nghiêng__, ~~gạch~~, ++gạch chân++")}
    ${withAi ? `<button type="button" class="sm ghost" data-zc="suggest">${ico("spark")} AI gợi ý</button>` : ""}
    <span class="muted zc-hint">Enter gửi · Shift+Enter xuống dòng · / chèn mẫu</span>
  </div>`;
}

export function popHtml() {
  if (!S.pop) return "";
  if (S.pop.type === "tpl") {
    const q = S.pop.q.toLowerCase();
    const list = (S.crm?.templates || []).filter((t) => !q || `${t.key} ${t.title} ${t.text}`.toLowerCase().includes(q)).slice(0, 8);
    return `<div class="zc-pop" role="listbox" aria-label="Tin nhắn mẫu">${list.length ? list.map((t, i) => `<button type="button" data-no-i18n class="zc-pop-it ${i === 0 ? "on" : ""}" data-tpl="${esc(t.id)}"><b>${t.key ? `/${esc(t.key)} · ` : ""}${esc(t.title)}</b><span class="muted">${esc(t.text.slice(0, 90))}${t.imageIds?.length ? ` · ${t.imageIds.length} ảnh` : ""}</span></button>`).join("") : `<div class="zc-pop-empty muted">Chưa có mẫu khớp. <a href="#" data-zc="tpl-manage">Tạo tin nhắn mẫu</a></div>`}</div>`;
  }
  if (S.pop.type === "fmt") return `<div class="zc-pop zc-pop-fmt"><button type="button" data-fmt="**"><b>B</b> Đậm</button><button type="button" data-fmt="__"><i>I</i> Nghiêng</button><button type="button" data-fmt="~~"><s>S</s> Gạch ngang</button><button type="button" data-fmt="++"><u>U</u> Gạch chân</button><span class="muted">Bôi đen chữ rồi bấm</span></div>`;
  return "";
}

export function filesHtml() {
  if (!S.files.length) return "";
  return `<div class="zc-files">${S.files.map((f, i) => `<span class="zc-file">${f.type.startsWith("image/") ? `<img src="${esc(f.url)}" alt="">` : ico("book")}<span class="zc-file-n">${esc(f.name)}<small class="muted"> ${fmtSize(f.size)}</small></span><button type="button" class="ghost sm" data-zc="unfile" data-i="${i}" aria-label="Bỏ ${esc(f.name)}">×</button></span>`).join("")}</div>`;
}

export function composerHtml(key, name, target = "", withAi = true) {
  return `<footer class="zc-comp">
      ${tagBarHtml(key)}
      ${toolsHtml(withAi)}
      ${popHtml()}
      ${replyBarHtml()}
      ${filesHtml()}
      <div class="zc-comp-row">
        <textarea id="zc-input" rows="1" placeholder="Nhập tin nhắn tới ${esc(name || "")}" data-target="${esc(target)}">${esc(S.drafts[key] ?? "")}</textarea>
        <button type="button" class="sm primary zc-send" data-zc="send" aria-label="Gửi">${ico("send")} Gửi</button>
      </div>
    </footer>`;
}

/* ---------------------- Lời mời kết bạn (đầu khung chat) ---------------------- */
export function friendBar(key, accountId, uid, name) {
  const f = S.friend[key];
  if (!f || f.isFriend || f.error) return "";
  if (f.sent) return `<div class="zc-fr">${ico("send")}<span>Yêu cầu kết bạn đã được gửi và đang chờ đồng ý</span><button type="button" class="sm" data-zc="fr-undo">Thu hồi yêu cầu</button></div>`;
  if (f.received) return `<div class="zc-fr">${ico("user-plus")}<span>${esc(name)} đã gửi lời mời kết bạn</span><button type="button" class="sm primary" data-zc="fr-accept">Đồng ý</button></div>`;
  return `<div class="zc-fr">${ico("user")}<span>Chưa là bạn bè trên Zalo</span><button type="button" class="sm" data-zc="fr-send">Kết bạn</button></div>`;
}

export function newChatHtml(c) {
  const acc = S.data.accounts.find((a) => a.id === c.accountId);
  return `<header class="zc-head">
      <button type="button" class="zc-back ghost sm" data-zc="back" aria-label="Quay lại danh sách">‹</button>
      ${avatar(c.name, c.avatar, 44)}
      <div class="zc-head-txt"><b>${esc(c.name || c.id)}</b><span class="muted">${c.group ? `Nhóm${c.members ? ` · ${c.members} thành viên` : ""}` : c.phone ? esc(c.phone) : c.stranger ? "Người lạ" : "Bạn bè"} · ${esc(acc?.label || "")}</span></div>
    </header>
    ${!c.group ? friendBar(c.key, c.accountId, c.id, c.name) : ""}
    <div class="zc-msgs" id="zc-msgs"><div class="zc-blank"><p class="muted">Chưa có tin nào với ${esc(c.name || "người này")} trong app. Tin bạn gửi sẽ hiện ở đây.</p></div></div>
    ${composerHtml(c.key, c.name, "", false)}`;
}

export function chatHtml(t) {
  if (!t) return `<div class="zc-blank">${avatar("Zalo", "", 72)}<h3>Chọn một cuộc trò chuyện</h3><p class="muted">Tin của khách hiện bên trái. Bấm vào để xem và trả lời.</p></div>`;
  const acc = S.data.accounts.find((a) => a.id === t.accountId);
  let msgs = [];
  const mine = t.items.filter((x) => x.fromMe);
  for (const it of t.items) {
    if (it.fromMe) { msgs.push({ out: true, at: it.at, text: it.text, media: mediaOf(it), it }); continue; }
    msgs.push({ out: false, at: it.at, text: it.text, media: mediaOf(it), author: it.author, authorId: it.authorId || it.author, it });
    // Câu trả lời gửi từ tool: Zalo cũng báo lại như tin của bạn → chỉ hiện một lần.
    if (it.reply && !mine.some((x) => x.text === it.reply.text && Math.abs(Date.parse(x.at) - Date.parse(it.reply.at)) < 5 * 60_000)) msgs.push({ out: true, at: it.reply.at, text: it.reply.text });
  }
  msgs.sort((a, b) => (a.at < b.at ? -1 : 1));
  const total = msgs.length;
  if (S.find) msgs = msgs.filter((m) => !m.media && String(m.text || "").toLowerCase().includes(S.find.toLowerCase()));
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
      const mid = m.it ? ` data-mid="${esc(m.it.id)}"` : "";
      html += `<div class="zc-row out ${first ? "first" : ""}">${msgToolsHtml(m.it)}<div class="zc-bub out ${b.cls}"${mid}>${quoteHtml(m.it?.quote)}${b.html}<time>${hm(m.at)}</time>${reactsHtml(m.it)}</div></div>`;
      if (m === lastOut && !S.find) html += `<div class="zc-row out"><span class="zc-recv">${ico("check")} Đã nhận</span></div>`;
    } else {
      const who = first ? (t.group ? avatar(m.author, "", 36) : avatar(t.name, t.avatar, 36)) : `<span class="zc-av-gap"></span>`;
      const nm = t.group && first ? `<span class="zc-who" style="color:${COLORS[hash(m.author) % COLORS.length]}">${esc(m.author || "")}</span>` : "";
      const st = m.it.status === "ignored" ? ` <em>· đã bỏ qua</em>` : "";
      const b = bodyOf(m);
      html += `<div class="zc-row in ${first ? "first" : ""}">${who}<div class="zc-bub ${b.cls}" data-mid="${esc(m.it.id)}">${nm}${quoteHtml(m.it.quote)}${b.html}<time>${hm(m.at)}${st}</time>${reactsHtml(m.it)}</div>${msgToolsHtml(m.it)}</div>`;
    }
  }
  if (S.find && !msgs.length) html = `<div class="zc-blank"><p class="muted">Không có tin nào chứa "${esc(S.find)}".</p></div>`;
  const theirs = t.items.filter((x) => !x.fromMe);
  const target = [...theirs].reverse().find((x) => !x.reply && x.status !== "ignored") || theirs[theirs.length - 1] || t.items[t.items.length - 1];
  const sug = target && !target.reply && target.suggestion ? target.suggestion : "";
  const sub = t.group ? `Nhóm${t.members ? ` · ${t.members} thành viên` : ""} · ${esc(acc?.label || "")}` : `Nhắn với ${esc(acc?.label || "")}`;
  const sched = (S.sched[t.key] || []).filter((x) => x.status === "cho");
  return `<header class="zc-head">
      <button type="button" class="zc-back ghost sm" data-zc="back" aria-label="Quay lại danh sách">‹</button>
      ${avatar(t.name, t.avatar, 44)}
      <div class="zc-head-txt"><b>${esc(t.name)}${!t.group ? ` <button type="button" class="zc-ibtn" data-zc="alias" title="Đổi tên gợi nhớ (biệt danh)" aria-label="Đổi biệt danh">${ico("pen")}</button>` : ""}</b><span class="muted">${sub}</span></div>
      <span class="spacer"></span>
      ${t.unread ? `<button type="button" class="sm ghost" data-zc="read" title="Đánh dấu đã xem">${ico("tick")} Đã xem</button>` : ""}
      ${document.body.dataset.edition === "sale" ? "" : `<label class="zc-ai-sw ${t.ai === "auto" ? "on" : ""}" title="AI tự đọc và trả lời tin mới trong cuộc trò chuyện này">
        <input type="checkbox" data-zc-ai ${t.ai === "auto" ? "checked" : ""}><span class="zc-sw"></span><span>AI tự trả lời</span>
      </label>`}
      <button type="button" class="zc-hbtn ${S.findOn ? "on" : ""}" data-zc="find" title="Tìm tin nhắn trong cuộc trò chuyện" aria-label="Tìm tin nhắn">${ico("search")}</button>
      <button type="button" class="zc-hbtn ${S.panel ? "on" : ""}" data-zc="panel" title="Thông tin hội thoại" aria-label="Thông tin hội thoại">${ico("panel")}</button>
    </header>
    ${S.findOn ? `<div class="zc-find"><input id="zc-find" type="search" placeholder="Tìm trong ${total} tin…" value="${esc(S.find)}"><span class="muted">${S.find ? `${msgs.length} kết quả` : ""}</span><button type="button" class="sm ghost" data-zc="find-x">Đóng</button></div>` : ""}
    ${!t.group ? friendBar(t.key, t.accountId, t.threadId, t.name) : ""}
    <div class="zc-msgs" id="zc-msgs">${html}</div>
    ${sched.length ? `<div class="zc-schedbar">${ico("clock")}<span>${sched.length} tin hẹn giờ: ${sched.map((x) => `${new Date(x.at).toLocaleString("vi-VN", { hour: "2-digit", minute: "2-digit", day: "2-digit", month: "2-digit" })}`).join(", ")}</span><button type="button" class="sm ghost" data-zc="panel-sched">Xem</button></div>` : ""}
    ${t.ai === "auto" ? `<div class="zc-auto">${ico("bot")}<span><b>AI đang tự trả lời</b> cuộc trò chuyện này: chờ khách nhắn xong khoảng 20 giây rồi trả lời một lần. Bạn tự nhắn thì AI nhường. Mọi tin AI gửi đều ghi ở Lịch sử hoạt động.</span></div>` : ""}
    ${sug && t.ai !== "auto" ? `<div class="zc-sug">${ico("spark")}<span><b>AI gợi ý:</b> ${esc(sug)}</span><button type="button" class="sm" data-zc="use">Dùng câu này</button></div>` : ""}
    ${t.group && t.ai !== "auto" && document.body.dataset.edition !== "sale" ? `<div class="zc-note muted">AI trong nhóm theo cài đặt ở mục <a href="#" data-zc="zalo-ai">AI cho Zalo</a>. Bật "AI tự trả lời" ở trên để AI lo riêng nhóm này.</div>` : ""}
    ${composerHtml(t.key, t.name, target?.id || "", true)}`;
}
