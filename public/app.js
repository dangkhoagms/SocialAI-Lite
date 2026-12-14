const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

/* URL riêng cho từng mục: #/<nền tảng>/<mục>[/<loại tin | mục con Fanpage>]
   vd. #/zalo/inbox/message, #/facebook/fbgraph/schedule. F5 hay dán link là mở lại đúng màn hình. */
const PFS = ["facebook", "zalo"];
function parseRoute(h = location.hash) {
  const parts = decodeURIComponent(String(h).replace(/^#\/?/, "")).split("/").filter(Boolean);
  const pf = PFS.includes(parts[0]) ? parts.shift() : "";
  const [tab, extra] = parts;
  return tab ? { pf, tab, extra } : null;
}
// Đặt nền tảng trước khi platform.js (nạp sau) đọc lựa chọn đã nhớ.
{ const r = parseRoute(); if (r?.pf) try { localStorage.setItem("dkg.pf", r.pf); } catch {} }
let routing = false;
function routeOf(tab, extra) {
  return `#/${[window.__pf || "", tab, extra || ""].filter(Boolean).map(encodeURIComponent).join("/")}`;
}
/** Phần thứ ba của URL: loại tin (Hộp thư), mục con Fanpage hoặc mục con Quản lý Zalo. */
function routeExtra(tab) {
  if (tab === "inbox") return window.__inboxKind;
  if (tab === "fbgraph") return window.__fbgraph?.sub?.();
  return window.__zcrm?.sub?.(tab) || "";
}
function writeRoute(tab) {
  if (routing) return;
  const extra = routeExtra(tab);
  const h = routeOf(tab, extra);
  if (location.hash === h) return;
  // Lần đầu (chưa có mục trong URL) thì thay, sau đó mỗi lần đổi mục là một bước để nút Back dùng được.
  if (parseRoute()) history.pushState(null, "", h); else history.replaceState(null, "", h);
}
function openRoute() {
  const r = parseRoute();
  if (!r || !document.querySelector(`.tab[data-tab="${CSS.escape(r.tab)}"]`)) return false;
  routing = true;
  try {
    if (r.pf && window.__pf !== r.pf) document.querySelector(`[data-pf-pick="${r.pf}"]`)?.click();
    goto(r.tab, r.tab === "inbox" ? r.extra : undefined, r.tab === "fbgraph" || r.tab.startsWith("zl-") ? r.extra : undefined); } finally { routing = false; }
  // Mục trong link không còn (vd. mục đã bỏ): sửa URL về đúng màn hình đang mở.
  const t = document.querySelector(".tab.active")?.dataset.tab || r.tab;
  const fixed = routeOf(t, routeExtra(t));
  if (location.hash !== fixed) history.replaceState(null, "", fixed);
  return true;
}
window.addEventListener("popstate", openRoute);
// Mở trang: chờ các module khác nạp xong (inbox, fbgraph… đăng ký sau app.js) rồi mới mở mục trong URL.
document.addEventListener("DOMContentLoaded", () => { if (!openRoute()) writeRoute(document.querySelector(".tab.active")?.dataset.tab || "overview"); });
// Đổi nền tảng mà vẫn ở mục cũ: cập nhật phần nền tảng trong URL.
window.addEventListener("pfchange", () => { if (routing) return; const t = document.querySelector(".tab.active")?.dataset.tab; if (t) history.replaceState(null, "", routeOf(t, routeExtra(t))); });

const state = {
  platforms: [],
  accounts: [],
  packs: {},
  logs: [],
  settings: {},
  filterPlatform: "",
};

const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

async function api(method, path, body) {
  const res = await fetch(path, {
    method,
    headers: body ? { "content-type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data;
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { raw: text };
  }
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

function toast(message, kind = "") {
  const el = document.createElement("div");
  el.className = `toast ${kind}`;
  el.textContent = message;
  $("#toasts").append(el);
  setTimeout(() => el.remove(), 4200);
}

function modal(html) {
  const host = $("#modal-host");
  $("#modal").className = "modal wide";
  $("#modal").innerHTML = html;
  host.classList.add("open");
  host.onclick = (e) => {
    if (e.target === host) closeModal();
  };
  return $("#modal");
}
function closeModal() {
  $("#modal-host").classList.remove("open");
  $("#modal").innerHTML = "";
}

/* ------------------------------- navigation ------------------------------ */

const TITLES = {
  overview: "Tổng quan",
  duyet: "Chờ duyệt",
  logs: "Nhật ký",
  activity: "Lịch sử hoạt động",
  workflows: "Workflow tự động",
  calendar: "Lịch đăng",
  "jv-write": "AI viết bài",
  campaigns: "Tự bình luận group",
  "mk-groups": "Săn khách trong nhóm",
  lead: "Khách hàng (Lead)",
  inbox: "Hộp thư",
  accounts: "Tài khoản",
  settings: "Cài đặt",
  "zalo-ai": "AI cho Zalo",
  "zl-contacts": "Danh bạ Zalo",
  "zl-campaigns": "Chiến dịch Remarketing",
  "zl-settings": "Quản lý Zalo",
  fbgraph: "Fanpage",
  cover: "Radar bài viết",
  rivals: "Đối thủ & KOL",
  stats: "Thống kê radar",
  market: "Radar nhóm",
};

// Bản sale: chỉ mở được mục chat với khách và tìm khách; mục khác (link cũ, thẻ ở Tổng quan) về Tổng quan.
const SALE = document.body.dataset.edition === "sale";
const SALE_TABS = new Set(["duyet", "overview", "inbox", "fbgraph", "mk-groups", "lead", "workflows", "activity", "accounts", "settings", "logs", "zl-contacts", "zl-campaigns", "zl-settings"]);
function goto(tab, kind, sub) {
  if (SALE && (!SALE_TABS.has(tab) || (tab === "fbgraph" && sub && !["connect", "inbox"].includes(sub)))) { tab = "overview"; kind = sub = undefined; }
  if (tab === "inbox") window.__inboxKind = kind || window.__inboxKind || "message";
  // Zalo: nhóm đã gộp chung vào Tin nhắn (link cũ #/zalo/inbox/group vẫn mở được).
  if (tab === "inbox" && window.__pf === "zalo" && window.__inboxKind === "group") window.__inboxKind = "message";
  if (tab === "fbgraph" && sub) window.__fbgraph?.openSub(sub);
  const fgSub = window.__fbgraph?.sub?.();
  $$("#nav button").forEach((b) => b.classList.toggle("active", b.dataset.tab === tab && (!b.dataset.kind || b.dataset.kind === window.__inboxKind) && (!b.dataset.sub || b.dataset.sub === fgSub)));
  // Mục nằm trong nhóm gập "Công cụ khác": mở nhóm ra để thấy mục đang xem.
  const more = $("#nav details button.active")?.closest("details");
  if (more) more.open = true;
  if (tab === "settings") window.__keyStatus?.();
  $$(".tab").forEach((s) => s.classList.toggle("active", s.dataset.tab === tab));
  const IB_TITLE = { comment: "Bình luận của khách", group: "Tin trong nhóm Zalo", message: window.__pf === "zalo" ? "Tin nhắn Zalo" : "Tin nhắn Messenger" };
  $("#page-title").textContent = tab === "inbox" ? IB_TITLE[window.__inboxKind] || IB_TITLE.message : tab === "fbgraph" ? window.__fbgraph?.title?.() || TITLES.fbgraph : TITLES[tab] || tab;
  window.__planner?.onTab(tab);
  window.__marketing?.onTab(tab);
  window.__leadcrm?.onTab(tab);
  window.__campaigns?.onTab(tab);
  window.__inbox?.onTab(tab);
  window.__javis?.onTab(tab);
  window.__activity?.onTab(tab);
  window.__workflows?.onTab(tab);
  window.__cover?.onTab(tab);
  window.__rivals?.onTab(tab);
  window.__stats?.onTab(tab);
  window.__market?.onTab(tab);
  window.__zaloAi?.onTab(tab);
  window.__zcrm?.onTab(tab, sub);
  window.__fbgraph?.onTab?.(tab);
  writeRoute(tab);
}

$("#nav").onclick = (e) => {
  const btn = e.target.closest("button[data-tab]");
  if (btn) goto(btn.dataset.tab, btn.dataset.kind, btn.dataset.sub);
};
document.addEventListener("click", (e) => {
  const link = e.target.closest("[data-goto]");
  if (link) {
    e.preventDefault();
    goto(link.dataset.goto, link.dataset.kind, link.dataset.sub);
  }
});

/* -------------------------------- loading -------------------------------- */

async function loadAll() {
  try {
    const st = await api("GET", "/api/state");
    state.platforms = st.platforms;
    state.accounts = st.accounts;
    state.logs = st.logs;
    state.settings = st.settings;
    state.stats = st.stats;
    state.bridge = st.bridge;
    state.posts = st.posts || [];
    $("#dot-server").className = "dot ok";
    $("#server-status").textContent = "Đã kết nối";
    renderAll();
    window.dispatchEvent(new Event("stateload")); // thanh "Tài khoản đang xem" cập nhật danh sách
  } catch (err) {
    $("#dot-server").className = "dot bad";
    $("#server-status").textContent = `Lỗi: ${err.message}`;
  }
}

function renderAll() {
  renderBadges();
  renderOverview();
  renderAccounts();
  renderPlatformSelectors();
  renderLogs();
  renderSettings();
  window.__planner?.render();
}

function renderBadges() {
  $("#badge-accounts").textContent = state.accounts.length;
  const b = state.bridge || {};
  const pill = $("#mode-pill");
  if (b.queued) {
    pill.className = "pill warn";
    pill.textContent = `bridge: ${b.queued} chờ extension`;
  } else {
    pill.className = "pill info";
    pill.textContent = "local";
  }
}

function platformLabel(p) {
  return state.platforms.find((x) => x.platform === p)?.label || p;
}

function statusPill(acc) {
  const map = { ok: ["ok", "OK"], bad: ["bad", "Lỗi"], unknown: ["unknown", "Chưa check"], blocked: ["warn", "Bị chặn"] };
  const [cls, text] = map[acc.status] || map.unknown;
  return `<span class="pill ${cls}">${text}</span>`;
}

/* ------------------------------- channels -------------------------------- */

const STATUS_DOT = { ok: "ok", bad: "bad", blocked: "warn" };
const STATUS_TEXT = { ok: "Đang hoạt động", bad: "Hết phiên, đăng nhập lại", blocked: "Bị chặn, thử lại sau", unknown: "Chưa kiểm tra" };

function avatar(a, size = "") {
  const initial = esc((a.label || "?").trim().charAt(0).toUpperCase());
  const img = a.picture ? `<img src="${esc(a.picture)}" alt="" referrerpolicy="no-referrer" data-fallback="" />` : "";
  return `<span class="ch-av ${size}" data-pf="${esc(a.platform)}">${initial}${img}<span class="st ${STATUS_DOT[a.status] || ""}"></span></span>`;
}

function shortPlatform(p) {
  return { facebook: "Facebook", zalo: "Zalo" }[p] || platformLabel(p);
}

function channelSub(a) {
  const bits = [shortPlatform(a.platform)];
  if (a.pageCount) bits.push(`${a.pageCount} trang`);
  if (a.groupCount) bits.push(`${a.groupCount} nhóm`);
  return bits.join(", ");
}

function renderChannels() {
  // "Tài khoản đang xem" ở thanh bên: chỉ hiện kênh đó, như chọn một chi nhánh.
  const acc = window.__acc || "";
  const items = state.accounts
    .filter((a) => (!window.__pf || a.platform === window.__pf) && (!acc || a.id === acc))
    .map(
      (a) => `<button class="channel" data-channel="${a.id}" title="${esc(STATUS_TEXT[a.status] || STATUS_TEXT.unknown)}">
        ${avatar(a)}
        <div><div class="nm">${esc(a.profileName || a.label)}</div><div class="pfn">${esc(channelSub(a))}</div>${a.status && a.status !== "ok" ? `<div class="why st-${esc(a.status)}">${esc(STATUS_TEXT[a.status] || STATUS_TEXT.unknown)}</div>` : ""}</div>
      </button>`,
    )
    .join("");
  const none = acc.startsWith("fbp_") ? `<p class="empty">Fanpage này quản lý ở mục <a href="#" data-goto="fbgraph">Fanpage</a>.</p>` : `<p class="empty">Chưa có kênh nào.</p>`;
  $("#channels").innerHTML = `${items || none}<button class="channel add" id="btn-add-channel"><span class="plus" aria-hidden="true">+</span> Thêm kênh</button>`;

  {
    const root = $("#channels");
    root.onclick = (e) => {
      const ch = e.target.closest("[data-channel]");
      if (ch) return openChannel(ch.dataset.channel);
      if (e.target.closest("#btn-add-channel")) (window.__planner ? window.__planner.openAddChannel() : openAddAccount());
    };
  }
}

function openChannel(id, tab = "info") {
  const a = state.accounts.find((x) => x.id === id);
  if (!a) return;
  const isFb = a.platform === "facebook";
  const m = modal(`
    <div class="drawer-head">
      ${avatar(a, "lg")}
      <div><h2>${esc(a.label)}</h2><div class="muted">${esc(shortPlatform(a.platform))} · ${esc(STATUS_TEXT[a.status] || STATUS_TEXT.unknown)}</div></div>
      <div style="flex:1"></div>
      <button class="sm ${a.status === "bad" ? "primary" : ""}" id="ch-session">Cập nhật phiên</button>
      <button class="sm" id="ch-check">Kiểm tra đăng nhập</button>
    </div>
    <div class="tabs" role="tablist">
      <button data-t="info" class="${tab === "info" ? "on" : ""}">Thông tin</button>
      ${isFb ? `<button data-t="groups" class="${tab === "groups" ? "on" : ""}">Group đã tham gia</button>` : ""}
    </div>
    <div id="ch-body"></div>
    <div class="modal-actions"><button class="sm" id="ch-edit">Sửa</button><button class="sm" id="ch-close">Đóng</button></div>`);

  const body = $("#ch-body", m);
  const showInfo = () => {
    body.innerHTML = `<dl class="kv">
      <dt>Trạng thái</dt><dd>${esc(a.statusText || STATUS_TEXT[a.status] || "—")}</dd>
      <dt>Cookie</dt><dd>${(a.cookieNames || []).length} khoá</dd>
      <dt>Phiên cập nhật</dt><dd>${a.sessionUpdatedAt ? `${esc(a.sessionUpdatedAt.slice(0, 19).replace("T", " "))} · ${esc(SESSION_SOURCE[a.sessionSource] || a.sessionSource || "")}` : "Chưa cập nhật lại"}</dd>
      <dt>Proxy</dt><dd>${a.proxy ? esc(a.proxy.replace(/\/\/.*@/, "//***@")) : "Không dùng"}</dd>
      <dt>Lần chạy cuối</dt><dd>${a.lastUsedAt ? esc(a.lastUsedAt.slice(0, 19).replace("T", " ")) : "Chưa chạy"}</dd>
    </dl>`;
  };
  const showGroups = async () => {
    body.innerHTML = `<div class="empty"><span class="spin"></span> Đang tải danh sách group…</div>`;
    try {
      const r = await api("GET", `/api/accounts/${a.id}/groups`);
      if (!r.groups.length) {
        body.innerHTML = `<div class="empty">Không thấy group nào. Kiểm tra đăng nhập rồi thử lại.</div>`;
        return;
      }
      body.innerHTML = `<p>${r.groups.length} group${r.hasMore ? " đầu tiên (khi tải bằng cookie, Facebook chỉ trả trang đầu)" : ""}.</p>
        <div class="groups">${r.groups
          .map(
            (g) => `<a class="group" href="${esc(g.url)}" target="_blank" rel="noopener">
            ${g.picture ? `<img src="${esc(g.picture)}" alt="" loading="lazy" referrerpolicy="no-referrer" />` : `<span class="ph"></span>`}
            <div><div class="nm">${esc(g.name)}</div><div class="sub">ID ${esc(g.id)}</div></div>
          </a>`,
          )
          .join("")}</div>`;
    } catch (err) {
      body.innerHTML = `<div class="alert err">Không tải được group: ${esc(err.message)}</div>`;
    }
  };
  (tab === "groups" ? showGroups : showInfo)();

  $(".tabs", m).onclick = (e) => {
    const b = e.target.closest("[data-t]");
    if (!b) return;
    $$(".tabs button", m).forEach((x) => x.classList.toggle("on", x === b));
    (b.dataset.t === "groups" ? showGroups : showInfo)();
  };
  $("#ch-close", m).onclick = closeModal;
  $("#ch-edit", m).onclick = () => openEditAccount(a.id);
  $("#ch-session", m).onclick = () => openSessionRefresh(a.id);
  $("#ch-check", m).onclick = async (e) => {
    const btn = e.currentTarget;
    const current = $(".tabs .on", m)?.dataset.t || "info";
    btn.disabled = true;
    btn.textContent = "Đang kiểm tra…";
    try {
      const r = await api("POST", `/api/accounts/${a.id}/check`);
      toast(r.ok ? "Đăng nhập còn hiệu lực" : `Kiểm tra thất bại: ${r.error || r.statusText}`, r.ok ? "ok" : r.verdict === "blocked" ? "warn" : "bad");
      await loadAll();
      openChannel(a.id, current);
    } catch (err) {
      toast(err.message, "bad");
      btn.disabled = false;
      btn.textContent = "Kiểm tra đăng nhập";
    }
  };
}

/* ---------------------------- cập nhật phiên ----------------------------- */

const SESSION_SOURCE = { extension: "từ Chrome (extension)", relogin: "đăng nhập lại", paste: "dán cookie" };
const LOGIN_URLS = { facebook: "https://www.facebook.com/", zalo: "https://chat.zalo.me/" };

/**
 * Lấy phiên mới cho một kênh đã có, theo 3 cách. Server luôn thay hẳn bộ
 * cookie, từ chối phiên của tài khoản khác và kiểm tra lại ngay.
 */
function openSessionRefresh(id) {
  const a = state.accounts.find((x) => x.id === id);
  if (!a) return;
  const name = shortPlatform(a.platform);
  const m = modal(`
    <div class="card-head"><h2>Cập nhật phiên · ${esc(a.label)}</h2><div class="spacer"></div><button class="ghost sm" id="sr-x" aria-label="Đóng" title="Đóng"><svg class="ico" aria-hidden="true"><use href="/icons.svg#i-x"/></svg></button></div>
    <p class="muted">Kênh giữ nguyên tên, proxy, lịch đăng và nhóm — chỉ thay phiên đăng nhập. Phải đăng nhập <b>đúng tài khoản cũ</b>${a.platform === "facebook" ? " (cùng c_user)" : ""}; phiên của người khác sẽ bị từ chối.</p>
    <div id="sr-msg"></div>
    <div class="methods">
      <section class="method">
        <h3>Lấy từ Chrome của bạn</h3>
        <p>Dùng phiên ${esc(name)} đang đăng nhập trong Chrome có cài extension SocialAI (bản 1.2.0 trở lên).</p>
        <ol><li>Đăng nhập ${esc(name)} trong Chrome đó</li><li>Bấm nút dưới — extension gửi phiên về trong vài giây</li></ol>
        <div class="row" style="gap:10px; margin-top:auto"><button class="primary sm" id="sr-ext">Lấy phiên từ Chrome</button><a href="${LOGIN_URLS[a.platform] || "#"}" target="_blank" rel="noopener" class="muted">Mở trang đăng nhập</a></div>
      </section>
      <section class="method">
        <h3>Đăng nhập lại trong cửa sổ riêng</h3>
        <p>${a.hasProfile ? "Mở lại hồ sơ trình duyệt riêng của kênh này" : "Mở một hồ sơ trình duyệt riêng cho kênh này"}${a.proxy ? " (qua proxy của kênh)" : ""}. Bạn tự đăng nhập; mật khẩu không được lưu.</p>
        <button class="sm" id="sr-browser">Mở cửa sổ đăng nhập</button>
      </section>
    </div>
    <details style="margin-top:14px"><summary>Dán cookie thủ công</summary>
      <label class="field" style="margin-top:8px"><textarea id="sr-cookies" placeholder="${a.platform === "facebook" ? "c_user=...; xs=...; datr=..." : "sessionid=..."}"></textarea>
      <div class="hint">Thay hẳn bộ cookie cũ (không trộn). Dạng “a=1; b=2” hoặc JSON.</div></label>
      <button class="sm" id="sr-paste">Lưu và kiểm tra</button>
    </details>`);
  const msg = $("#sr-msg", m);
  let timer = null;
  const stop = () => { if (timer) clearInterval(timer); timer = null; };
  const alive = () => document.body.contains(msg);
  const show = (cls, html) => { msg.innerHTML = `<div class="alert ${cls}">${html}</div>`; };
  const busy = (on) => $$("#sr-ext, #sr-browser, #sr-paste", m).forEach((b) => (b.disabled = on));
  const finish = async (r) => {
    stop();
    if (!alive()) return;
    busy(false);
    if (r?.ok) {
      toast(`Đã cập nhật phiên cho ${a.label}`, "ok");
      await loadAll();
      openChannel(id);
      return;
    }
    show(r?.verdict === "blocked" ? "warn" : "err", esc(r?.error || "Không cập nhật được phiên"));
    loadAll().catch(() => {});
  };
  $("#sr-x", m).onclick = () => { stop(); closeModal(); };

  $("#sr-ext", m).onclick = async () => {
    busy(true);
    show("info", `<span class="spin"></span> Đang chờ extension gửi phiên ${esc(name)}…`);
    try {
      const r = await api("POST", `/api/accounts/${id}/session`, { method: "extension" });
      const started = Date.now();
      timer = setInterval(async () => {
        if (!alive()) return stop();
        let t;
        try { t = await api("GET", `/api/accounts/${id}/session/${r.taskId}`); } catch { return; }
        if (t.status === "done" || t.status === "expired") return finish(t.result);
        if (Date.now() - started > 190000) finish({ ok: false, error: "Extension không phản hồi. Kiểm tra Chrome đang mở và extension SocialAI đang bật." });
      }, 1500);
    } catch (err) {
      finish({ ok: false, error: err.message });
    }
  };

  $("#sr-browser", m).onclick = async () => {
    busy(true);
    show("info", `<span class="spin"></span> Đang mở cửa sổ Chrome…`);
    try {
      const r = await api("POST", `/api/accounts/${id}/session`, { method: "browser" });
      show("info", `<span class="spin"></span> ${esc(r.message || "Hãy đăng nhập trong cửa sổ vừa mở.")}`);
      const started = Date.now();
      timer = setInterval(async () => {
        if (!alive()) return stop();
        let s;
        try { s = await api("GET", `/api/login-sessions/${r.loginSessionId}`); } catch { return; }
        if (s.status === "done") return finish(s.result || { ok: false, error: s.message });
        if (["error", "timeout", "cancelled", "closed"].includes(s.status)) return finish({ ok: false, error: s.message });
        show("info", `<span class="spin"></span> ${esc(s.message || "Đang chờ đăng nhập…")}`);
        if (Date.now() - started > 11 * 60000) finish({ ok: false, error: "Hết thời gian chờ đăng nhập." });
      }, 2000);
    } catch (err) {
      finish({ ok: false, error: err.message });
    }
  };

  $("#sr-paste", m).onclick = async () => {
    const cookies = $("#sr-cookies", m).value.trim();
    if (!cookies) return show("warn", "Dán cookie trước đã.");
    busy(true);
    show("info", `<span class="spin"></span> Đang lưu và kiểm tra…`);
    try {
      await finish(await api("POST", `/api/accounts/${id}/session`, { method: "paste", cookies }));
    } catch (err) {
      finish({ ok: false, error: err.message });
    }
  };
}

/* ------------------------------- overview -------------------------------- */

function renderOverview() {
  renderChannels();
  const logs = state.logs
    .slice(0, 8)
    .map(
      (l) => `<div class="run lv-${esc(l.level)}">
        <span class="dot ${l.level === "error" ? "bad" : l.level === "warn" ? "warn" : "ok"}" title="${esc(l.level)}"></span>
        <span class="msg">${esc(l.message)}</span>
        <time>${esc((l.at || "").slice(11, 16))}</time>
      </div>`,
    )
    .join("");
  $("#overview-logs").innerHTML = logs || `<div class="empty">Chưa có hoạt động</div>`;
}

/* ------------------------------- accounts -------------------------------- */

const POOL_ROLES = { both: "Đọc + làm", read: "Chỉ đọc (radar)", act: "Chỉ làm (đăng, trả lời)" };

function renderAccounts() {
  const pf = state.filterPlatform || window.__pf || "";
  const acc = window.__acc || "";
  const list = state.accounts.filter((a) => (!pf || a.platform === pf) && (!acc || a.id === acc));
  if (!list.length && acc) {
    $("#accounts-table").innerHTML = `<div class="empty">${acc.startsWith("fbp_") ? `Fanpage này quản lý ở mục <a href="#" data-goto="fbgraph">Fanpage</a>.` : "Không thấy tài khoản đang chọn."} Chọn “Tất cả tài khoản” ở thanh bên để xem đủ.</div>`;
    return;
  }
  if (!list.length) {
    $("#accounts-table").innerHTML = `<div class="empty">Chưa có tài khoản nào. Bấm “Thêm tài khoản” hoặc đồng bộ từ extension.</div>`;
    return;
  }
  api("GET", "/api/accounts/risk").then(({ warnings }) => {
    const el = $("#accounts-risk") || $("#accounts-table").insertAdjacentElement("beforebegin", Object.assign(document.createElement("div"), { id: "accounts-risk" }));
    el.innerHTML = warnings.length ? `<div class="risk-banner"><b>Các tài khoản này đang dùng chung một IP, dễ bị nền tảng khoá cùng lúc.</b> Hãy gán mỗi tài khoản một proxy riêng.<ul>${warnings.map((w) => `<li>${esc(shortPlatform ? shortPlatform(w.platform) : w.platform)} · ${w.noProxy ? "không có proxy" : `cùng proxy ${esc(w.proxy)}`}: ${w.accounts.map((a) => esc(a.label)).join(", ")}</li>`).join("")}</ul></div>` : "";
  }).catch(() => {});
  $("#accounts-table").innerHTML = `<table>
    <thead><tr><th>Nền tảng</th><th>Tên</th><th>Trạng thái</th><th>Vai trò</th><th>Hôm nay</th><th>Proxy</th><th>Lần chạy cuối</th><th></th></tr></thead>
    <tbody>${list
      .map(
        (a) => `<tr>
        <td><span class="pill info pf">${esc(platformLabel(a.platform))}</span></td>
        <td>${esc(a.label)}${a.note ? `<div class="muted mono">${esc(a.note)}</div>` : ""}</td>
        <td>${statusPill(a)} ${a.statusText ? `<span class="muted mono">${esc(a.statusText)}</span>` : ""}${a.pool?.resting ? `<div class="pool-rest">Đang nghỉ: ${esc(a.pool.rest)} <button class="sm" data-wake="${a.id}">Cho chạy lại</button></div>` : ""}</td>
        <td>${a.pool ? `<select class="pool-role" data-role="${a.id}" aria-label="Vai trò của ${esc(a.label)}">${Object.entries(POOL_ROLES).map(([v, l]) => `<option value="${v}" ${a.pool.role === v ? "selected" : ""}>${l}</option>`).join("")}</select>${a.pool.lastReadAt ? `<div class="muted">đọc radar ${esc(new Date(a.pool.lastReadAt).toLocaleString("vi-VN", { hour: "2-digit", minute: "2-digit", day: "2-digit", month: "2-digit" }))}</div>` : ""}` : `<span class="muted">—</span>`}</td>
        <td class="nowrap">${a.pool ? `<span class="pool-use ${a.pool.usedDay >= a.pool.daily ? "full" : ""}">${a.pool.usedDay}/${a.pool.daily}</span> <button class="sm ghost" data-cap="${a.id}" title="Đổi số lượt làm tối đa mỗi ngày của tài khoản này">Đổi</button>` : `<span class="muted">—</span>`}</td>
        <td class="mono muted">${a.proxy ? esc(a.proxy.replace(/\/\/.*@/, "//***@")) : "—"}</td>
        <td class="mono muted">${a.lastUsedAt ? esc(a.lastUsedAt.slice(0, 19).replace("T", " ")) : "—"}</td>
        <td class="nowrap">
          ${a.status === "bad" ? `<button class="sm primary" data-session="${a.id}">Cập nhật phiên</button>` : ""}
          <button class="sm" data-check="${a.id}">Check</button>
          <button class="sm" data-edit="${a.id}">Sửa</button>
          <button class="sm danger" data-del="${a.id}">Xoá</button>
        </td>
      </tr>`,
      )
      .join("")}</tbody></table>`;

  $("#accounts-table").onchange = async (e) => {
    const sel = e.target.closest("[data-role]");
    if (!sel) return;
    try {
      await api("PATCH", `/api/accounts/${sel.dataset.role}/pool`, { role: sel.value });
      toast(sel.value === "read" ? "Tài khoản này giờ chỉ dùng để radar đọc bài" : sel.value === "act" ? "Tài khoản này giờ chỉ đăng bài và trả lời" : "Tài khoản này vừa đọc vừa làm", "ok");
      await loadAll();
    } catch (err) { toast(err.message, "bad"); }
  };
  $("#accounts-table").onclick = async (e) => {
    const check = e.target.closest("[data-check]");
    const del = e.target.closest("[data-del]");
    const edit = e.target.closest("[data-edit]");
    const sess = e.target.closest("[data-session]");
    if (sess) return openSessionRefresh(sess.dataset.session);
    const wake = e.target.closest("[data-wake]");
    const cap = e.target.closest("[data-cap]");
    if (wake || cap) {
      try {
        if (wake) { await api("POST", `/api/accounts/${wake.dataset.wake}/wake`); toast("Tài khoản đã chạy lại", "ok"); }
        if (cap) {
          const a = state.accounts.find((x) => x.id === cap.dataset.cap);
          const v = prompt(`Số lượt tối đa mỗi ngày cho "${a?.label}" (đăng, bình luận, nhắn tin). Để trống = dùng mặc định ${a?.pool?.dailyCap ? "" : a?.pool?.daily}.`, a?.pool?.dailyCap || "");
          if (v === null) return;
          await api("PATCH", `/api/accounts/${cap.dataset.cap}/pool`, { dailyCap: v.trim() });
          toast("Đã đổi hạn mức", "ok");
        }
        await loadAll();
      } catch (err) { toast(err.message, "bad"); }
      return;
    }
    try {
      if (check) {
        check.disabled = true;
        check.textContent = "…";
        const r = await api("POST", `/api/accounts/${check.dataset.check}/check`);
        toast(r.ok ? `Check OK: ${r.statusText}` : `Check thất bại: ${r.error || r.statusText}`, r.ok ? "ok" : "bad");
      }
      if (del) {
        if (!confirm("Xoá tài khoản này?")) return;
        await api("DELETE", `/api/accounts/${del.dataset.del}`);
        toast("Đã xoá tài khoản");
      }
      if (edit) openEditAccount(edit.dataset.edit);
      await loadAll();
    } catch (err) {
      toast(err.message, "bad");
    }
  };
}

function renderPlatformSelectors() {
  const opts = state.platforms.map((p) => `<option value="${p.platform}">${esc(p.label)}</option>`).join("");
  const filter = $("#filter-platform");
  filter.innerHTML = `<option value="">Tất cả nền tảng</option>${opts}`;
  filter.value = state.filterPlatform;
  filter.onchange = () => {
    state.filterPlatform = filter.value;
    renderAccounts();
  };
}

function openAddAccount() {
  const m = modal(`
    <div class="card-head"><h2>Thêm tài khoản</h2><div class="spacer"></div><button class="ghost sm" data-close aria-label="Đóng" title="Đóng"><svg class="ico" aria-hidden="true"><use href="/icons.svg#i-x"/></svg></button></div>
    <label class="field"><span>Nền tảng</span><select id="f-platform">${state.platforms
      .map((p) => `<option value="${p.platform}">${esc(p.label)} (${esc((p.requiredCookies || []).join(", "))})</option>`)
      .join("")}</select></label>
    <label class="field"><span>Tên gợi nhớ</span><input id="f-label" placeholder="vd: Acc bán hàng 1" /></label>
    <section class="qr-login" id="f-qr" hidden>
      <b>Đăng nhập Zalo bằng mã QR</b>
      <div class="qr-box">
        <div class="qr-img" id="f-qr-img"><button type="button" class="primary sm" id="f-qr-go">Lấy mã QR</button></div>
        <ol>
          <li>Mở app Zalo trên điện thoại</li>
          <li>Bấm biểu tượng quét mã (góc trên bên phải)</li>
          <li>Quét mã bên cạnh rồi bấm Đăng nhập</li>
        </ol>
      </div>
      <div class="hint" id="f-qr-st" hidden></div>
      <ul class="qr-added" id="f-qr-added" hidden></ul>
      <a href="#" class="hint" id="f-qr-paste">Hoặc dán cookie thủ công</a>
    </section>
    <div id="f-manual">
    <label class="field"><span>Cookie</span>
      <textarea id="f-cookies" placeholder="c_user=1000...; xs=...; datr=..."></textarea>
      <div class="hint">Dán cookie dạng “a=1; b=2” hoặc JSON {a:1}. Với Facebook cần c_user + xs; Zalo cần zpsid.</div>
    </label>
    </div>
    <label class="field"><span>Proxy (tuỳ chọn)</span><input id="f-proxy" placeholder="http://user:pass@host:port" /></label>
    <div class="modal-actions"><button class="ghost" data-close>Huỷ</button><button class="primary" id="f-save">Thêm</button></div>
  `);
  // Zalo: mặc định đăng nhập bằng quét mã QR (cửa sổ Zalo Web riêng), dán cookie là cách phụ.
  const sel = m.querySelector("#f-platform");
  if (window.__pf && [...sel.options].some((o) => o.value === window.__pf)) sel.value = window.__pf;
  let manual = false;
  const sync = () => {
    const qr = sel.value === "zalo" && !manual;
    m.querySelector("#f-qr").hidden = !qr;
    m.querySelector("#f-manual").hidden = qr;
    m.querySelector("#f-save").hidden = qr;
  };
  sel.onchange = sync;
  m.querySelector("#f-qr-paste").onclick = (e) => { e.preventDefault(); manual = true; sync(); };
  sync();
  // Mã QR hiện ngay trong hộp; quét xong một nick có thể quét tiếp nick khác.
  let qrSid = "", qrTimer = 0;
  const qrImg = m.querySelector("#f-qr-img");
  const qrSt = m.querySelector("#f-qr-st");
  const added = m.querySelector("#f-qr-added");
  const stopQr = () => { clearInterval(qrTimer); qrTimer = 0; };
  const qrButton = (text) => { qrImg.innerHTML = `<button type="button" class="primary sm" data-qr-go>${esc(text)}</button>`; };
  const say = (text, kind = "") => { qrSt.hidden = !text; qrSt.className = `hint ${kind}`; qrSt.textContent = text; };
  async function startQr() {
    stopQr();
    if (qrSid) api("POST", `/api/zalo/qr/${qrSid}/cancel`).catch(() => {});
    qrImg.innerHTML = `<span class="spin"></span>`;
    say("Đang tạo mã QR…");
    try {
      const r = await api("POST", "/api/zalo/qr", {
        label: m.querySelector("#f-label").value.trim() || undefined,
        proxy: m.querySelector("#f-proxy").value.trim() || undefined,
      });
      qrSid = r.id;
      qrTimer = setInterval(pollQr, 1500);
    } catch (err) { say(err.message, "warn"); qrButton("Thử lại"); }
  }
  async function pollQr() {
    if (!document.body.contains(m)) { stopQr(); api("POST", `/api/zalo/qr/${qrSid}/cancel`).catch(() => {}); return; }
    let x;
    try { x = await api("GET", `/api/zalo/qr/${qrSid}`); } catch (err) { stopQr(); say(err.message, "warn"); qrButton("Lấy mã mới"); return; }
    if (x.status === "qr") {
      if (qrImg.dataset.src !== x.qr) { qrImg.dataset.src = x.qr; qrImg.innerHTML = `<img src="${esc(x.qr)}" alt="Mã QR Zalo" width="180" height="180">`; }
      say("Quét mã bằng app Zalo trên điện thoại. Mã hết hạn sau khoảng 1–2 phút.");
    } else if (x.status === "scanned" || x.status === "saving") {
      qrImg.dataset.src = "";
      qrImg.innerHTML = x.avatar ? `<img class="qr-ava" src="${esc(x.avatar)}" alt="">` : `<span class="spin"></span>`;
      say(x.status === "saving" ? "Đang lưu tài khoản…" : `Đã quét: ${x.name || "Zalo"} — bấm Đăng nhập trên điện thoại`);
    } else if (x.status === "done") {
      stopQr(); qrSid = ""; qrImg.dataset.src = "";
      added.hidden = false;
      added.insertAdjacentHTML("beforeend", `<li>✓ ${esc(x.name || "Zalo")}${x.updated ? " (đã cập nhật phiên)" : ""}</li>`);
      say(x.updated ? `Đã cập nhật phiên cho ${x.name || "tài khoản có sẵn"}` : `Đã thêm ${x.name || "tài khoản Zalo"}`, "ok");
      m.querySelector("#f-label").value = "";
      qrButton("Quét thêm tài khoản khác");
      loadAll();
    } else if (["expired", "declined", "error", "cancelled"].includes(x.status)) {
      stopQr(); qrImg.dataset.src = "";
      say(x.status === "expired" ? "Mã QR đã hết hạn." : x.status === "declined" ? "Bạn đã từ chối đăng nhập trên điện thoại." : `Chưa đăng nhập được: ${x.message || x.status}`, "warn");
      qrButton("Lấy mã mới");
    }
  }
  m.addEventListener("click", (e) => { if (e.target.closest("#f-qr-go, [data-qr-go]")) startQr(); });
  m.querySelector("#f-save").onclick = async () => {
    try {
      const body = {
        platform: m.querySelector("#f-platform").value,
        label: m.querySelector("#f-label").value.trim() || undefined,
        cookies: m.querySelector("#f-cookies").value.trim(),
        proxy: m.querySelector("#f-proxy").value.trim() || undefined,
      };
      await api("POST", "/api/accounts", body);
      closeModal();
      toast("Đã thêm tài khoản", "ok");
      await loadAll();
    } catch (err) {
      toast(err.message, "bad");
    }
  };
}

function openBulkImport() {
  const m = modal(`
    <div class="card-head"><h2>Import hàng loạt</h2><div class="spacer"></div><button class="ghost sm" data-close aria-label="Đóng" title="Đóng"><svg class="ico" aria-hidden="true"><use href="/icons.svg#i-x"/></svg></button></div>
    <label class="field"><span>Nền tảng</span><select id="b-platform">${state.platforms
      .map((p) => `<option value="${p.platform}">${esc(p.label)}</option>`)
      .join("")}</select></label>
    <label class="field"><span>Danh sách cookie (mỗi dòng 1 account)</span>
      <textarea id="b-cookies" style="min-height:160px" placeholder="c_user=1; xs=abc&#10;c_user=2; xs=def"></textarea></label>
    <label class="field"><span>Tiền tố tên</span><input id="b-prefix" placeholder="Acc" /></label>
    <div class="modal-actions"><button class="ghost" data-close>Huỷ</button><button class="primary" id="b-save">Import</button></div>
  `);
  m.querySelector("#b-save").onclick = async () => {
    try {
      const r = await api("POST", "/api/accounts/bulk", {
        platform: m.querySelector("#b-platform").value,
        cookiesText: m.querySelector("#b-cookies").value,
        labelPrefix: m.querySelector("#b-prefix").value.trim() || "Acc",
      });
      closeModal();
      toast(`Đã import ${r.created} tài khoản${r.skipped ? `, bỏ qua ${r.skipped}` : ""}`, "ok");
      await loadAll();
    } catch (err) {
      toast(err.message, "bad");
    }
  };
}

async function openEditAccount(id) {
  const a = state.accounts.find((x) => x.id === id);
  if (!a) return;
  const secrets = await api("GET", `/api/accounts/${id}/secrets`).catch(() => ({ cookiePreview: [], extra: {} }));
  const extraRows = Object.entries(secrets.extra || {});
  const extraHint = extraRows.length
    ? `Đang có: ${extraRows.map(([k, v]) => `${k}=${v}`).join(", ")}. Nhập JSON mới để ghi đè (bỏ trống = giữ nguyên).`
    : "Chưa có extra. Zalo cần zaloSecretKey (32 ký tự) để mã hoá params ở chế độ server.";
  const m = modal(`
    <div class="card-head"><h2>Sửa tài khoản</h2><div class="spacer"></div><button class="ghost sm" data-close aria-label="Đóng" title="Đóng"><svg class="ico" aria-hidden="true"><use href="/icons.svg#i-x"/></svg></button></div>
    <label class="field"><span>Tên</span><input id="e-label" value="${esc(a.label)}" /></label>
    <label class="field"><span>Ghi chú</span><input id="e-note" value="${esc(a.note || "")}" /></label>
    <label class="field"><span>Cookie mới (để trống nếu không đổi)</span>
      <textarea id="e-cookies" placeholder="dán cookie mới để thay thế"></textarea></label>
    <label class="field"><span>Proxy</span><input id="e-proxy" value="${esc(a.proxy || "")}" /></label>
    <label class="field"><span>Extra (JSON) — vd Zalo secretKey, service map</span>
      <textarea id="e-extra" placeholder='{"zaloSecretKey":"...","serviceMap":{"friend":"https://friend.chat.zalo.me"}}'></textarea>
      <div class="hint">${esc(extraHint)}</div>
    </label>
    <p class="mono muted">Cookie hiện có: ${esc((secrets.cookiePreview || []).join("; ")) || "—"}</p>
    <div class="modal-actions"><button class="ghost" data-close>Huỷ</button><button class="primary" id="e-save">Lưu</button></div>
  `);
  m.querySelector("#e-save").onclick = async () => {
    try {
      const body = {};
      const label = m.querySelector("#e-label").value.trim();
      const note = m.querySelector("#e-note").value.trim();
      const cookies = m.querySelector("#e-cookies").value.trim();
      const proxy = m.querySelector("#e-proxy").value.trim();
      if (label) body.label = label;
      if (note !== a.note) body.note = note;
      if (cookies) body.cookies = cookies;
      if (proxy !== a.proxy) body.proxy = proxy;
      const extraText = m.querySelector("#e-extra").value.trim();
      if (extraText) {
        let parsed;
        try {
          parsed = JSON.parse(extraText);
        } catch {
          return toast("Extra không phải JSON hợp lệ", "bad");
        }
        body.extra = parsed;
      }
      await api("PATCH", `/api/accounts/${id}`, body);
      closeModal();
      toast("Đã cập nhật", "ok");
      await loadAll();
    } catch (err) {
      toast(err.message, "bad");
    }
  };
}

/* --------------------------------- logs ---------------------------------- */

function renderLogs() {
  const level = $("#logs-level").value;
  const filter = ($("#logs-filter").value || "").toLowerCase();
  const list = state.logs.filter((l) => (!level || l.level === level) && (!filter || l.message.toLowerCase().includes(filter)));
  $("#logs-count").textContent = String(list.length);
  $("#logs-table").innerHTML = list.length
    ? `<table><thead><tr><th>Thời gian</th><th>Mức</th><th>Nội dung</th></tr></thead><tbody>${list
        .map(
          (l) => `<tr>
            <td class="mono muted nowrap">${esc((l.at || "").slice(0, 19).replace("T", " "))}</td>
            <td><span class="pill ${l.level === "error" ? "bad" : l.level === "warn" ? "warn" : "info"}">${l.level}</span></td>
            <td>${esc(l.message)}</td>
          </tr>`,
        )
        .join("")}</tbody></table>`
    : `<div class="empty">Không có log</div>`;
}

$("#logs-level").onchange = renderLogs;
$("#logs-filter").oninput = renderLogs;

/* ------------------------------- settings -------------------------------- */

function renderSettings() {
  $("#set-delay").value = state.settings.runDelayMs ?? 1500;
  $("#set-timeout").value = state.settings.requestTimeoutMs ?? 30000;
  $("#set-maxlogs").value = state.settings.maxLogs ?? 500;
  $("#set-hcap").value = state.settings.accountHourlyCap ?? 6;
  $("#set-dcap").value = state.settings.accountDailyCap ?? 25;
  $("#server-url").textContent = location.origin;
}

async function keyStatus() {
  const el = $("#key-status"); if (!el) return;
  try {
    const r = await api("GET", "/api/revidapi");
    const useCodex = r.provider === "codex", useClaude = r.provider === "claude";
    $("#set-ai-provider").value = r.provider || "openai";
    showProvider();
    if (useClaude && document.activeElement !== $("#set-claude-model")) $("#set-claude-model").value = r.defaults.chat || "claude-opus-5-5";
    el.textContent = useClaude ? `Đang dùng Claude đăng nhập trên máy. Model: ${r.defaults.chat}.` : useCodex ? `Đang dùng Codex đăng nhập ChatGPT. Model: ${r.defaults.chat === "codex-default" ? "mặc định Codex" : r.defaults.chat}.` : r.hasKey ? `Đã cấu hình key OpenAI (${r.keySource}). Model: ${r.defaults.chat || "chưa chọn"}. Chưa xác thực key bằng yêu cầu AI.` : "Chưa có OpenAI key — AI chưa chạy.";
    if (!useCodex && !useClaude && document.activeElement !== $("#set-model")) $("#set-model").value = r.defaults.chat || "";
    if (useCodex && document.activeElement !== $("#set-codex-model")) $("#set-codex-model").value = r.defaults.chat === "codex-default" ? "" : r.defaults.chat || "";
  } catch (e) { el.textContent = e.message; }
}
$("#btn-save-key").onclick = async () => {
  const v = $("#set-key").value.trim(); if (!v) return toast("Dán key vào ô trước", "bad");
  await api("PATCH", "/api/settings", { openaiApiKey: v }); $("#set-key").value = ""; toast("Đã lưu key", "ok"); keyStatus();
};
$("#btn-clear-key").onclick = async () => { await api("PATCH", "/api/settings", { openaiApiKey: "" }); toast("Đã xoá key nhập tay", "ok"); keyStatus(); };
$("#btn-save-model").onclick = async () => { await api("PATCH", "/api/settings", { openaiModel: $("#set-model").value.trim() }); toast("Đã lưu model", "ok"); keyStatus(); };
function showProvider(){const v=$("#set-ai-provider").value;$("#openai-settings").hidden=v!=="openai";$("#codex-settings").hidden=v!=="codex";$("#claude-settings").hidden=v!=="claude";}
$("#btn-save-claude-model").onclick=async()=>{try{await api("PATCH","/api/settings",{claudeModel:$("#set-claude-model").value});toast("Đã lưu Claude model","ok");await keyStatus();}catch(e){toast(e.message,"bad");}};
$("#btn-claude-status").onclick=async()=>{const b=$("#btn-claude-status");b.disabled=true;try{const r=await api("GET","/api/ai/claude-status");$("#claude-status").textContent=r.message;}catch(e){$("#claude-status").textContent=e.message;}finally{b.disabled=false;}};
$("#set-ai-provider").onchange=showProvider;
$("#btn-save-provider").onclick=async()=>{try{await api("PATCH","/api/settings",{aiProvider:$("#set-ai-provider").value});toast("Đã lưu cách kết nối AI","ok");await keyStatus();}catch(e){toast(e.message,"bad");}};
$("#btn-save-codex-model").onclick=async()=>{try{await api("PATCH","/api/settings",{codexModel:$("#set-codex-model").value.trim()});toast("Đã lưu Codex model","ok");await keyStatus();}catch(e){toast(e.message,"bad");}};
$("#btn-codex-status").onclick=async()=>{const b=$("#btn-codex-status");b.disabled=true;try{const r=await api("GET","/api/ai/codex-status");$("#codex-status").textContent=r.message;}catch(e){$("#codex-status").textContent=e.message;}finally{b.disabled=false;}};
$("#btn-test-ai").onclick=async()=>{const b=$("#btn-test-ai");b.disabled=true;$("#key-status").textContent="Đang thử cách kết nối đã lưu bằng câu mẫu…";try{const r=await api("POST","/api/ai/test");$("#key-status").textContent=`${{codex:"Codex",claude:"Claude"}[r.provider] || "OpenAI API"}: ${r.text}`;}catch(e){$("#key-status").textContent=e.message;}finally{b.disabled=false;}};
window.__keyStatus = keyStatus;
$("#btn-save-settings").onclick = async () => {
  try {
    await api("PATCH", "/api/settings", {
      runDelayMs: Number($("#set-delay").value),
      requestTimeoutMs: Number($("#set-timeout").value),
      maxLogs: Number($("#set-maxlogs").value),
      accountHourlyCap: Number($("#set-hcap").value),
      accountDailyCap: Number($("#set-dcap").value),
    });
    toast("Đã lưu cài đặt", "ok");
    await loadAll();
  } catch (err) {
    toast(err.message, "bad");
  }
};

/* -------------------------------- wiring --------------------------------- */

$("#btn-refresh").onclick = () => loadAll();
// "Bạn muốn làm gì?" ở Tổng quan: ẩn/hiện, nhớ lựa chọn trên máy này.
const goalsOff = (off) => { document.body.classList.toggle("goals-off", off); try { localStorage.setItem("dkg.goalsOff", off ? "1" : ""); } catch {} };
try { goalsOff(localStorage.getItem("dkg.goalsOff") === "1"); } catch {}
$("#goals-hide").onclick = () => goalsOff(true);
$("#goals-show").onclick = (e) => { e.preventDefault(); goalsOff(false); };
$("#btn-add-account").onclick = openAddAccount;
$("#btn-bulk-import").onclick = openBulkImport;
window.__close = closeModal;
// Trang chặn onclick/onerror viết trong HTML (CSP) → bắt chung ở đây.
document.addEventListener("click", (e) => { if (e.target.closest?.("[data-close]")) closeModal(); });
document.addEventListener("error", (e) => {
  const img = e.target;
  if (img.tagName !== "IMG" || img.dataset.fallback === undefined) return;
  if (!img.dataset.fallback) return img.remove();
  img.replaceWith(Object.assign(document.createElement("span"), { className: img.className, textContent: img.dataset.fallback }));
}, true);

loadAll();
setInterval(async () => {
  try {
    const st = await api("GET", "/api/state");
    state.accounts = st.accounts;
    state.logs = st.logs;
    state.stats = st.stats;
    state.bridge = st.bridge;
    renderBadges();
    renderOverview();
    renderAccounts();
    if ($(".tab[data-tab='logs']").classList.contains("active")) renderLogs();
    window.dispatchEvent(new Event("stateload"));
    $("#dot-server").className = "dot ok";
  } catch {
    $("#dot-server").className = "dot bad";
    $("#server-status").textContent = "Mất kết nối";
  }
}, 4000);

window.addEventListener("pfchange", () => { renderChannels(); renderAccounts(); });
window.addEventListener("accchange", (e) => { if (e.detail?.via !== "pf") { renderChannels(); renderAccounts(); } });

/** Ghi lại URL theo mục đang mở (khi mục con đổi mà không qua goto). */
function syncRoute() { const t = document.querySelector(".tab.active")?.dataset.tab; if (t) history.replaceState(null, "", routeOf(t, routeExtra(t))); }
window.__app = { syncRoute, state, $, $$, api, esc, toast, modal, closeModal, loadAll, avatar, shortPlatform, openAddAccount, goto, STATUS_TEXT };
