/* Menu nổi của khung chat Zalo: chuột phải vào cuộc trò chuyện, chuột phải / nút "…" trên tin,
   bảng thả cảm xúc. Menu gắn vào <body> nên không mất khi khung chat vẽ lại.
   Mỗi mục menu = { label, icon?, danger?, sub?: [...], run?: () => … } (mẫu Command). */
const { api, toast, esc } = window.__app;
import { ico, mediaOf } from "./util.js";
import { S, threads, pinned, muted, visibleTags } from "./state.js";
import { keepDraft } from "./render.js";
import { ZALO_COMMANDS } from "./actions-zalo.js";
import { reactPickHtml, canAct } from "./msg-parts.js";

let menu = null;

export function closeMenu() { menu?.remove(); menu = null; document.removeEventListener("mousedown", outside, true); document.removeEventListener("keydown", onEsc, true); window.removeEventListener("blur", closeMenu); }
function outside(e) { if (menu && !menu.contains(e.target)) closeMenu(); }
function onEsc(e) { if (e.key === "Escape") { e.stopPropagation(); closeMenu(); } }

function place(el, x, y) {
  document.body.append(el);
  const r = el.getBoundingClientRect();
  el.style.left = `${Math.max(8, Math.min(x, innerWidth - r.width - 8))}px`;
  el.style.top = `${Math.max(8, Math.min(y, innerHeight - r.height - 8))}px`;
}

/** Vẽ menu tại (x, y). head = HTML phụ ở đầu menu (vd. bảng cảm xúc). */
function openMenu(x, y, items, { head = "", onHead } = {}) {
  closeMenu();
  menu = document.createElement("div");
  menu.className = "zc-menu";
  menu.setAttribute("role", "menu");
  const row = (it, i, path) => it === "-" ? `<hr>` : `<button type="button" role="menuitem" class="${it.danger ? "danger" : ""} ${it.on ? "on" : ""}" data-mi="${path}${i}">${it.icon ? ico(it.icon) : `<span class="zc-mi-gap"></span>`}<span>${esc(it.label)}</span>${it.sub ? `<span class="zc-mi-more">${ico("chevron")}</span>` : ""}</button>`;
  menu.innerHTML = head + items.map((it, i) => row(it, i, "")).join("");
  menu.onclick = async (e) => {
    if (onHead && e.target.closest("[data-react]")) { const icon = e.target.closest("[data-react]").dataset.react; closeMenu(); return onHead(icon); }
    const b = e.target.closest("[data-mi]");
    if (!b) return;
    const it = b.dataset.mi.split(".").reduce((list, k, n, all) => (n === all.length - 1 ? list[Number(k)] : list[Number(k)].sub), items);
    if (it.sub) { // menu con (vd. Phân loại): vẽ ngay bên cạnh
      const sub = document.createElement("div");
      sub.className = "zc-menu zc-submenu";
      sub.innerHTML = it.sub.map((s, i) => row(s, i, `${b.dataset.mi}.`)).join("") || `<p class="muted">Chưa có thẻ</p>`;
      menu.querySelector(".zc-submenu")?.remove();
      menu.append(sub);
      const r = b.getBoundingClientRect(), mr = menu.getBoundingClientRect();
      sub.style.top = `${r.top - mr.top}px`;
      sub.style[r.right + 200 > innerWidth ? "right" : "left"] = "100%";
      return;
    }
    if (!it.keep) closeMenu();
    try { await it.run?.(b); } catch (err) { toast(err.message, "bad"); }
  };
  place(menu, x, y);
  setTimeout(() => { document.addEventListener("mousedown", outside, true); document.addEventListener("keydown", onEsc, true); window.addEventListener("blur", closeMenu); });
}

/* ------------------------- Chuột phải vào cuộc trò chuyện ------------------------- */
const curOf = (t) => ({ key: t.key, accountId: t.accountId, threadId: t.threadId, group: t.group, name: t.name, avatar: t.avatar, thread: t });

async function toggleTag(t, tagId, btn) {
  const r = await api("POST", "/api/zcrm/thread-tag", { key: t.key, tagId });
  if (r.tags.length) S.crm.threadTags[t.key] = r.tags; else delete S.crm.threadTags[t.key];
  btn?.classList.toggle("on", r.tags.includes(tagId));
  keepDraft(() => {});
}

export function threadMenu(e, key) {
  const t = threads().find((x) => x.key === key);
  if (!t) return;
  e.preventDefault();
  const cur = curOf(t);
  const on = new Set(S.crm?.threadTags?.[t.key] || []);
  openMenu(e.clientX, e.clientY, [
    { label: pinned(t.key) ? "Bỏ ghim hội thoại" : "Ghim hội thoại", icon: "pin", run: () => ZALO_COMMANDS.pin(cur) },
    "-",
    { label: "Phân loại", icon: "tag", sub: visibleTags().map((tg) => ({ label: tg.name, on: on.has(tg.id), keep: true, run: (b) => toggleTag(t, tg.id, b) })) },
    t.unread
      ? { label: "Đánh dấu đã đọc", icon: "tick", run: async () => { await api("POST", "/api/inbox/thread-read", { accountId: t.accountId, threadId: t.threadId }); await window.__zchat.reload(); } }
      : null,
    "-",
    t.group ? null : { label: "Tạo nhóm với người này", icon: "users", run: () => window.__zcrm.createGroup({ accountId: t.accountId, preset: [{ id: t.threadId, name: t.name }] }) },
    { label: muted(t.key) ? "Bật thông báo" : "Tắt thông báo", icon: muted(t.key) ? "bell" : "bell-off", run: () => ZALO_COMMANDS.mute(cur) },
    { label: "Thông tin hội thoại", icon: "panel", run: () => { S.panel = true; localStorage.setItem("zc.panel", "1"); document.querySelector(`[data-th="${CSS.escape(t.key)}"]`)?.click(); } },
    t.group ? null : "-",
    t.group ? null : { label: "Chặn tin nhắn", icon: "ban", danger: true, run: () => ZALO_COMMANDS.block(cur) },
  ].filter(Boolean).filter((x, i, a) => !(x === "-" && (i === 0 || a[i - 1] === "-" || i === a.length - 1))));
}

/* ------------------------------ Tin nhắn ------------------------------ */
export const itemById = (id) => S.data?.items.find((x) => x.id === id);

export function startReply(it) {
  const m = mediaOf(it);
  const text = m ? { photo: "[Hình ảnh]", video: "[Video]", file: `[Tệp] ${m.name || ""}`, sticker: "[Sticker]" }[m.type] || "[Tệp đính kèm]" : String(it.text || "");
  S.quote = { key: S.sel, id: it.id, author: it.fromMe ? "Bạn" : it.author || "", text: text.slice(0, 160) };
  keepDraft(() => {});
}

export async function sendReact(it, icon) {
  const next = it.reacts?.me === icon ? "" : icon; // bấm lại cảm xúc đang chọn = gỡ
  const r = await api("POST", "/api/zcrm/react", { itemId: it.id, icon: next });
  it.reacts = r.reacts;
  keepDraft(() => {});
}

export function reactMenu(x, y, it) {
  openMenu(x, y, [], { head: reactPickHtml(it), onHead: (icon) => sendReact(it, icon).catch((err) => toast(err.message, "bad")) });
}

/** Ảnh Zalo → bộ nhớ tạm (qua app vì trình duyệt chặn ảnh khác nguồn). Trình duyệt chỉ nhận PNG. */
export async function copyImage(url) {
  if (!navigator.clipboard?.write || !window.ClipboardItem) throw new Error("trình duyệt này chưa cho copy ảnh");
  const png = (async () => {
    const r = await fetch(`/api/zcrm/img?url=${encodeURIComponent(url)}`);
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || "không tải được ảnh");
    const bmp = await createImageBitmap(await r.blob());
    const c = Object.assign(document.createElement("canvas"), { width: bmp.width, height: bmp.height });
    c.getContext("2d").drawImage(bmp, 0, 0);
    return new Promise((ok, bad) => c.toBlob((b) => (b ? ok(b) : bad(new Error("không chuyển được ảnh"))), "image/png"));
  })();
  await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
  toast("Đã copy ảnh — dán (Ctrl/Cmd+V) vào ô soạn hoặc nơi khác", "ok");
}

export function msgMenu(x, y, it) {
  const m = mediaOf(it);
  const items = [
    canAct(it) ? { label: "Trả lời", icon: "swap", run: () => startReply(it) } : null,
    !m && it.text ? { label: "Sao chép tin nhắn", icon: "book", run: async () => { await navigator.clipboard.writeText(it.text); toast("Đã sao chép", "ok"); } } : null,
    m?.type === "photo" ? { label: "Sao chép ảnh", icon: "image", run: () => copyImage(m.url) } : null,
    m?.url ? { label: m.type === "photo" ? "Mở ảnh gốc" : "Mở tệp", icon: "external", run: () => window.open(m.url, "_blank", "noopener") } : null,
  ].filter(Boolean);
  if (!items.length && !canAct(it)) return;
  openMenu(x, y, items, canAct(it) ? { head: reactPickHtml(it), onHead: (icon) => sendReact(it, icon).catch((err) => toast(err.message, "bad")) } : {});
}
