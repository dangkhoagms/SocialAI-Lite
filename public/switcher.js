/* "Tài khoản đang xem": chọn một tài khoản của nền tảng đang mở, như chọn chi nhánh ở phần mềm bán hàng.
   Chọn xong thì mọi trang có dữ liệu theo tài khoản chỉ hiện phần của tài khoản đó.
   - Lưu riêng từng nền tảng: localStorage "dkg.acc.<nền tảng>" ("" = tất cả).
   - window.__acc = id đang chọn của nền tảng hiện tại, window.__accList = danh sách đang hiện.
   - Đổi chọn (hoặc đổi nền tảng) → phát sự kiện "accchange" { pf, id, via }.
     via = "pick" (người dùng chọn) | "pf" (đổi nền tảng) | "list" (tài khoản đã chọn không còn nữa).
   - YouTube không có "Tất cả": luôn là kênh đang dùng ở server (POST /api/youtube/active). */
const { state, $, $$, api, esc, toast } = window.__app;

const KEY = (pf) => `dkg.acc.${pf}`;
const PF_LABEL = { facebook: "Facebook", zalo: "Zalo", threads: "Threads", instagram: "Instagram", telegram: "Telegram", youtube: "YouTube" };
const STATUS = { ok: "Đang hoạt động", bad: "Hết phiên", blocked: "Bị chặn", unknown: "Chưa kiểm tra" };

const sel = {}; // nền tảng → id đã chọn
const read = (pf) => { if (!(pf in sel)) { try { sel[pf] = localStorage.getItem(KEY(pf)) || ""; } catch { sel[pf] = ""; } } return sel[pf]; };
const write = (pf, id) => { sel[pf] = id; try { localStorage.setItem(KEY(pf), id); } catch {} };

let fbPages = null; // null = chưa tải được (không xoá lựa chọn Fanpage khi API lỗi)
let fbPagesAt = 0;
let yt = null; // { active, channels } — null = chưa tải
let stateReady = (state.platforms || []).length > 0;

const curPf = () => window.__pf || "facebook";

function current() {
  const pf = curPf();
  if (pf === "youtube") return yt ? yt.active : read(pf);
  return read(pf);
}

// Ảnh kênh YouTube: chỉ nhận ảnh từ máy chủ ảnh của YouTube (CSP cho *.ytimg.com và *.ggpht.com).
const ytPic = (u) => (/^https:\/\/[^/]+\.(ytimg|ggpht)\.com\//.test(String(u || "")) ? u : "");

/** Danh sách tài khoản cho một nền tảng: { id, name, sub, picture, status, kind }. */
function listFor(pf) {
  if (pf === "youtube") {
    return (yt?.channels || []).map((c) => ({ id: c.id, name: c.title || c.id, sub: c.connected === false ? "Cần đăng nhập lại" : c.subs != null ? `${Number(c.subs).toLocaleString("vi-VN")} người đăng ký` : "Kênh YouTube", picture: ytPic(c.picture || c.thumbnail), status: c.connected === false ? "bad" : "ok", kind: "yt" }));
  }
  const accs = (state.accounts || []).filter((a) => a.platform === pf).map((a) => ({ id: a.id, name: a.profileName || a.label || a.id, sub: `${a.profileName && a.label && a.label !== a.profileName ? `${a.label} · ` : ""}${STATUS[a.status] || STATUS.unknown}`, picture: a.picture || "", status: a.status || "unknown", kind: "acc" }));
  if (pf === "facebook") {
    for (const p of fbPages || []) accs.push({ id: `fbp_${p.id}`, name: `${p.name} (Page)`, sub: p.enabled === false ? "Fanpage · đang tắt" : "Fanpage (API)", picture: typeof p.picture === "string" ? p.picture : p.picture?.url || "", status: p.error ? "bad" : "ok", kind: "page" });
  }
  return accs;
}

Object.defineProperty(window, "__acc", { configurable: true, get: current, set: (v) => { pick(String(v || "")); } });
Object.defineProperty(window, "__accList", { configurable: true, get: () => listFor(curPf()) });

const fire = (via) => window.dispatchEvent(new CustomEvent("accchange", { detail: { pf: curPf(), id: current(), via } }));

/* ---------------------------------- giao diện ---------------------------------- */
const box = document.createElement("div");
box.className = "acc-switch";
box.innerHTML = `<span class="acc-cap" id="acc-cap">Tài khoản đang xem</span>
  <button type="button" class="acc-btn" id="acc-btn" aria-haspopup="listbox" aria-expanded="false" aria-labelledby="acc-cap acc-btn-nm"></button>
  <div class="acc-menu" id="acc-menu" role="listbox" aria-labelledby="acc-cap" hidden></div>`;
($(".pf-switch") || $(".brand")).after(box);
const btn = $("#acc-btn", box), menu = $("#acc-menu", box);

const initial = (s) => esc(String(s || "?").replace(/\(Page\)$/, "").trim().charAt(0).toUpperCase() || "?");
function av(x, all) {
  if (all) return `<span class="acc-av all" aria-hidden="true"><svg class="ico"><use href="/icons.svg#i-user"/></svg></span>`;
  const img = x.picture ? `<img src="${esc(x.picture)}" alt="" referrerpolicy="no-referrer" loading="lazy" data-fallback="" />` : "";
  return `<span class="acc-av" data-kind="${x.kind}" aria-hidden="true">${initial(x.name)}${img}<i class="st st-${esc(x.status)}"></i></span>`;
}
const allRow = (n) => ({ id: "", name: "Tất cả tài khoản", sub: n ? `${n} tài khoản` : "Chưa có tài khoản" });

function paint() {
  const pf = curPf();
  const list = listFor(pf);
  const id = current();
  const isYt = pf === "youtube";
  const chosen = list.find((x) => x.id === id);
  const head = chosen || (isYt ? { name: list.length ? "Chọn kênh" : "Chưa có kênh", sub: "YouTube" } : allRow(list.length));
  box.dataset.pf = pf;
  box.classList.toggle("is-one", !!chosen);
  btn.innerHTML = `${av(chosen || {}, !chosen)}<span class="acc-txt"><b id="acc-btn-nm">${esc(head.name)}</b><small>${esc(chosen ? `${PF_LABEL[pf] || pf} · ${head.sub}` : head.sub)}</small></span><svg class="ico acc-caret" aria-hidden="true"><use href="/icons.svg#i-chevron"/></svg>`;
  btn.title = chosen ? `Đang xem riêng: ${chosen.name}` : isYt ? "Chọn kênh YouTube" : `Đang xem tất cả tài khoản ${PF_LABEL[pf] || ""}`;
  btn.disabled = isYt && !list.length;
  const rows = isYt ? list : [allRow(list.length), ...list];
  // Nhiều tài khoản (vd 2 nick + 17 Page) → ô tìm nhanh ở đầu danh sách.
  const find = rows.length > 8 ? `<input type="search" class="acc-find" placeholder="Tìm tài khoản…" aria-label="Tìm tài khoản" autocomplete="off">` : "";
  menu.innerHTML = find + rows.map((x) => {
    const on = x.id === id || (!x.id && !chosen && !isYt);
    return `<button type="button" role="option" class="acc-opt ${on ? "on" : ""}" data-acc="${esc(x.id)}" aria-selected="${on}" tabindex="-1">
      ${av(x, !x.id)}<span class="acc-txt"><b>${esc(x.name)}</b><small>${esc(x.sub)}</small></span>${on ? `<svg class="ico acc-tick" aria-hidden="true"><use href="/icons.svg#i-tick"/></svg>` : ""}</button>`;
  }).join("") || `<div class="acc-empty">Chưa có tài khoản ${esc(PF_LABEL[pf] || "")}.</div>`;
}

function open(on) {
  menu.hidden = !on;
  btn.setAttribute("aria-expanded", String(on));
  box.classList.toggle("open", on);
  // Mở lại thì xoá chữ tìm lần trước, hiện đủ danh sách.
  if (on && $(".acc-find", menu)) { $(".acc-find", menu).value = ""; for (const o of $$(".acc-opt", menu)) o.hidden = false; }
  if (on) ($(".acc-find", menu) || $(".acc-opt.on", menu) || $(".acc-opt", menu))?.focus();
}
menu.oninput = (e) => {
  if (!e.target.matches(".acc-find")) return;
  const q = e.target.value.trim().toLowerCase();
  for (const o of $$(".acc-opt", menu)) o.hidden = !!q && !o.textContent.toLowerCase().includes(q);
};
btn.onclick = () => open(menu.hidden);
menu.onclick = (e) => { const o = e.target.closest("[data-acc]"); if (!o) return; open(false); btn.focus(); pick(o.dataset.acc); };
menu.onkeydown = (e) => {
  const opts = $$(".acc-opt", menu).filter((o) => !o.hidden);
  const i = opts.indexOf(document.activeElement);
  const go = (k) => { e.preventDefault(); opts[(k + opts.length) % opts.length]?.focus(); };
  // Trong ô tìm: chỉ ↓ (xuống danh sách), Enter (chọn kết quả đầu), Esc; phím khác để gõ bình thường.
  if (e.target.matches(".acc-find")) {
    if (e.key === "ArrowDown") go(0);
    else if (e.key === "Enter") { e.preventDefault(); opts[0]?.click(); }
    else if (e.key === "Escape") { e.preventDefault(); open(false); btn.focus(); }
    return;
  }
  if (e.key === "ArrowDown") go(i + 1);
  else if (e.key === "ArrowUp") go(i - 1);
  else if (e.key === "Home") go(0);
  else if (e.key === "End") go(opts.length - 1);
  else if (e.key === "Escape" || e.key === "Tab") { if (e.key === "Escape") e.preventDefault(); open(false); btn.focus(); }
};
btn.onkeydown = (e) => { if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); open(true); } };
document.addEventListener("click", (e) => { if (!menu.hidden && !box.contains(e.target)) open(false); });

/* ---------------------------------- đổi chọn ---------------------------------- */
let busy = false;
async function pick(id) {
  const pf = curPf();
  if (id === current()) return;
  if (pf === "youtube") {
    // Kênh YouTube đang dùng nằm ở server: đổi ở server trước, rồi mới báo các trang.
    if (!id || busy) return;
    busy = true;
    try {
      await api("POST", "/api/youtube/active", { id });
      yt = { ...(yt || { channels: [] }), active: id };
      write(pf, id);
    } catch (err) { toast(`Không đổi được kênh: ${err.message}`, "bad"); return; } finally { busy = false; }
  } else write(pf, id);
  paint();
  paintNote();
  fire("pick");
}

/** Tài khoản đã chọn không còn trong danh sách (bị xoá / Page bị gỡ) → về "Tất cả". */
function validate() {
  const pf = curPf();
  if (pf === "youtube") return;
  const id = read(pf);
  if (!id) return;
  const ready = id.startsWith("fbp_") ? fbPages !== null : stateReady;
  if (!ready || listFor(pf).some((x) => x.id === id)) return;
  write(pf, "");
  paintNote();
  fire("list");
}

let sig = "";
function refresh() {
  const s = JSON.stringify([curPf(), current(), listFor(curPf())]);
  if (s === sig) return; // không đổi gì → không vẽ lại (state làm mới mỗi 4 giây)
  sig = s;
  paint();
  validate();
}

async function loadFbPages(force) {
  if (!force && Date.now() - fbPagesAt < 60_000) return;
  fbPagesAt = Date.now();
  try { fbPages = (await api("GET", "/api/fbgraph")).pages || []; } catch { /* chưa cấu hình / lỗi mạng: giữ nguyên */ }
  refresh();
}
async function loadYt() {
  try {
    const r = await api("GET", "/api/youtube");
    const before = curPf() === "youtube" ? current() : null;
    yt = { active: r.active || "", channels: r.channels || [] };
    if (yt.active) write("youtube", yt.active);
    refresh();
    // Kênh đang dùng ở server khác với kênh đã báo cho các trang → báo lại.
    if (before !== null && curPf() === "youtube" && before !== current()) fire("list");
  } catch { /* YouTube chưa cấu hình */ }
}

window.addEventListener("stateload", () => { stateReady = true; if (curPf() === "facebook") loadFbPages(); refresh(); });
window.addEventListener("pfchange", () => {
  open(false);
  sig = "";
  refresh();
  paintNote();
  fire("pf");
  if (curPf() === "facebook") loadFbPages(true);
  if (curPf() === "youtube") loadYt();
});
// Trang YouTube báo đã thêm / gỡ / đổi kênh.
window.addEventListener("ytchannels", () => loadYt());

/* ------------- trang không có dữ liệu theo tài khoản: một dòng nhắc nhỏ ------------- */
const NO_FILTER = new Set(["stats", "rivals", "market", "cover", "ig-radar", "threads-radar", "jv-write", "settings", "telegram", "zalo-ai", "logs"]);
const note = Object.assign(document.createElement("p"), { className: "acc-note muted", textContent: "Trang này không lọc theo tài khoản." });
function paintNote() {
  const tab = $(".tab.active");
  const want = tab && NO_FILTER.has(tab.dataset.tab) && curPf() !== "youtube" && current();
  if (!want) return note.remove();
  if (note.parentElement !== tab) tab.prepend(note);
}
new MutationObserver(paintNote).observe($(".main"), { subtree: true, attributes: true, attributeFilter: ["class"] });

paint();
paintNote();
if (stateReady) refresh();
if (curPf() === "facebook") loadFbPages(true);
loadYt();
