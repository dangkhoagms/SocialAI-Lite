/* Hộp thư: tin nhắn Zalo + bình luận Facebook trên bài app đã đăng. */
const { $, api, esc, toast } = window.__app;

const PLAT = { facebook: "Facebook", zalo: "Zalo", telegram: "Telegram" };
const isGroup = (it) => (it.platform === "zalo" || it.platform === "telegram") && Number(it.threadType) === 1;
const ST = { new: "Mới", read: "Đã xem", replied: "Đã trả lời", ignored: "Bỏ qua" };
let filter = "";
let timer = null;
const time = (t) => (t ? new Date(t).toLocaleString("vi-VN") : "—");

function accCard(a) {
  return `<div class="card ib-acc">
    <div><strong>${esc(a.label)}</strong> <span class="pill">${a.via === "graph" ? "Fanpage API" : PLAT[a.platform]}</span>${a.live ? ` <span class="pill info">${esc(a.live)}</span>` : ""}
      <div class="muted">Quét lần cuối: ${time(a.lastPollAt)} · lần tới: ${time(a.nextAt)}</div>
      ${a.error ? `<div class="err">${esc(a.error)}</div>` : ""}</div>
    <button class="sm" data-act="refresh" data-id="${a.id}">Làm mới</button>
  </div>`;
}

function itemCard(it, accs) {
  const a = accs.find((x) => x.id === it.accountId);
  return `<article class="card ib-item s-${it.status}" data-id="${it.id}">
    <div class="ib-meta"><span class="pill">${it.via === "graph" ? "Fanpage" : PLAT[it.platform]} · ${it.kind === "comment" ? "Bình luận" : "Tin nhắn"}</span>
      <strong>${esc(it.author || "Ẩn danh")}</strong>${it.platform === "telegram" && isGroup(it) && it.chatTitle ? ` <span class="ib-chat">trong ${esc(it.chatTitle)}</span>` : ""}<span class="muted">tới ${esc(a?.label || it.accountId)} · ${time(it.at)}</span>
      <span class="pill ${it.status === "replied" ? "ok" : it.status === "new" ? "info" : ""}">${ST[it.status] || it.status}</span>
      ${it.url ? `<a href="${esc(it.url)}" target="_blank" rel="noopener">Mở</a>` : ""}</div>
    <div class="ib-text">${esc(it.text)}</div>
    ${it.reply ? `<div class="ib-sent"><svg class="ico" aria-hidden="true"><use href="/icons.svg#i-tick"/></svg> Đã gửi lúc ${time(it.reply.at)}: “${esc(it.reply.text)}”</div>` : `
    <div class="ib-reply"><textarea rows="2" placeholder="Viết câu trả lời…">${esc(it.suggestion || "")}</textarea>
      <div class="ib-actions">
        <button class="sm" data-act="suggest"><svg class="ico" aria-hidden="true"><use href="/icons.svg#i-spark"/></svg> AI gợi ý</button>
        <button class="sm primary" data-act="send">Gửi trả lời</button>
        ${it.status === "new" ? `<button class="sm ghost" data-act="read">Đánh dấu đã xem</button>` : ""}
        <button class="sm ghost" data-act="ignore">Bỏ qua</button>
      </div></div>`}
  </article>`;
}

async function load() {
  const root = $("#ib-root");
  if (!root) return;
  const kind = window.__inboxKind || "message";
  const pf = window.__pf || "";
  // Zalo: giao diện chat giống Zalo (danh sách cuộc trò chuyện + khung chat).
  if (pf === "zalo" && kind !== "comment" && window.__zchat) {
    const d = await window.__zchat.render(root, kind);
    return badges(d);
  }
  // Telegram: giao diện giống Telegram Web.
  if (pf === "telegram" && kind !== "comment" && window.__tgchat) {
    const d = await window.__tgchat.render(root, kind);
    return badges(d);
  }
  // Facebook: giao diện giống Messenger.
  if (pf === "facebook" && kind === "message" && window.__fbchat) {
    const d = await window.__fbchat.render(root);
    return badges(d);
  }
  root.onclick = onClick; root.oninput = null; root.onkeydown = null; root.onchange = null;
  // Tài khoản đang xem (thanh bên) → server chỉ trả tin của tài khoản đó.
  const acc = window.__acc || "";
  const q = new URLSearchParams({ ...(filter ? { status: filter } : {}), ...(acc ? { accountId: acc } : {}) }).toString();
  const data = await api("GET", "/api/inbox" + (q ? `?${q}` : ""));
  badges(data);
  const want = (it) => kind === "comment" ? it.kind === "comment" : kind === "group" ? isGroup(it) : it.kind !== "comment" && !isGroup(it);
  data.items = data.items.filter((it) => want(it) && (!pf || it.platform === pf));
  data.accounts = data.accounts.filter((a) => (!pf || a.platform === pf) && (!acc || a.id === acc));
  root.innerHTML = `<p class="muted">${kind === "comment" ? "Bình luận mới trên các bài app đã đăng." : kind === "group" ? (pf === "telegram" ? "Tin trong các nhóm Telegram. AI trong nhóm theo cài đặt ở mục Kết nối Telegram (mặc định chỉ đọc)." : "Tin trong các nhóm Zalo. AI trong nhóm đang theo cài đặt ở mục AI cho Zalo (mặc định chỉ đọc).") : pf === "zalo" ? "Tin nhắn riêng (1-1) của khách trên Zalo." : pf === "telegram" ? "Tin nhắn riêng trên Telegram (tài khoản cá nhân hoặc bot)." : "Tin nhắn Messenger của khách."} ${pf === "telegram" ? "Telegram nhận tin trực tiếp, không cần quét." : "Mỗi tài khoản được quét tối đa 10 phút/lần."} Trả lời chỉ gửi khi bạn bấm.</p>
    <div class="ib-accs">${data.accounts.map(accCard).join("") || (pf === "telegram" ? `<div class="muted">Chưa kết nối Telegram. <a href="#" data-goto="telegram">Kết nối Telegram</a></div>` : `<div class="muted">Chưa có tài khoản Facebook/Zalo.</div>`)}</div>
    <div class="ib-filters">${[["", "Tất cả"], ["new", "Mới"], ["replied", "Đã trả lời"], ["read", "Đã xem"]].map(([k, t]) => `<button class="chip ${k === filter ? "on" : ""}" data-f="${k}">${t}</button>`).join("")}</div>
    <div id="ib-list">${data.items.map((it) => itemCard(it, data.accounts)).join("") || `<div class="empty">Chưa có tin nào.</div>`}</div>`;
}

async function onClick(e) {
  const f = e.target.closest("[data-f]");
  if (f) { filter = f.dataset.f; return load(); }
  const b = e.target.closest("[data-act]");
  if (!b) return;
  const card = b.closest(".ib-item");
  const iid = card?.dataset.id;
  b.disabled = true;
  try {
    if (b.dataset.act === "refresh") {
      toast("Đang quét… có thể mất 1–2 phút", "info");
      const r = await api("POST", `/api/inbox/refresh/${b.dataset.id}`);
      r.note ? toast(r.note, "info") : toast(`Xong: ${r.added} tin mới`, "ok");
    } else if (b.dataset.act === "suggest") {
      const it = await api("POST", `/api/inbox/${iid}/suggest`);
      card.querySelector("textarea").value = it.suggestion || "";
      return;
    } else if (b.dataset.act === "send") {
      const text = card.querySelector("textarea").value.trim();
      if (!text) return toast("Nội dung trả lời đang trống", "bad");
      if (b.dataset.armed !== "1") { b.dataset.armed = "1"; b.textContent = "Bấm lần nữa để gửi"; return; }
      await api("POST", `/api/inbox/${iid}/reply`, { text });
      toast("Đã gửi trả lời", "ok");
    } else if (b.dataset.act === "read") await api("PATCH", `/api/inbox/${iid}`, { status: "read" });
    else if (b.dataset.act === "ignore") await api("PATCH", `/api/inbox/${iid}`, { status: "ignored" });
    await load();
  } catch (err) { toast(err.message, "bad"); } finally { b.disabled = false; }
}

// Đổi tài khoản đang xem (đổi nền tảng đã có pfchange lo) → đếm lại badge, vẽ lại nếu đang mở.
window.addEventListener("accchange", (e) => { if (e.detail?.via === "pf") return; api("GET", "/api/inbox").then(badges).catch(() => {}); if ($(".tab.active[data-tab='inbox']")) load().catch(() => {}); });
window.addEventListener("pfchange", () => { api("GET", "/api/inbox").then(badges).catch(() => {}); if ($(".tab.active[data-tab='inbox']")) load().catch(() => {}); });

window.__inbox = {
  onTab(t) {
    clearInterval(timer);
    if (t !== "inbox") return;
    load().catch((err) => toast(err.message, "bad"));
    // Zalo nhận tin trực tiếp → làm mới nhanh hơn; không làm mới khi bạn đang gõ.
    timer = setInterval(() => {
      if (document.querySelector(".ib-reply textarea:focus") || window.__zchat?.busy() || window.__tgchat?.busy() || window.__fbchat?.busy()) return;
      load().catch(() => {});
    }, window.__pf === "zalo" || window.__pf === "telegram" ? 15_000 : 60_000);
  },
};
function badges(d) {
  const pf = window.__pf || "", acc = window.__acc || "";
  const n = (k) => d.items.filter((it) => it.status === "new" && (it.kind === "comment") === k && !isGroup(it) && (!pf || it.platform === pf) && (!acc || it.accountId === acc)).length;
  const c = $("#badge-inbox"), m = $("#badge-msg");
  if (c) c.textContent = n(true); if (m) m.textContent = n(false);
}
api("GET", "/api/inbox").then(badges).catch(() => {});
