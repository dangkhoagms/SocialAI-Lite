/* Planner: calendar, composer and the add-channel flow. */
const { state, $, $$, api, esc, toast, modal, closeModal, loadAll, avatar, shortPlatform, openAddAccount, goto, STATUS_TEXT } = window.__app;

const DAYS = ["T2", "T3", "T4", "T5", "T6", "T7", "CN"];
const STATUS_LABEL = { draft: "Nháp", review: "Chờ duyệt", scheduled: "Đã hẹn", publishing: "Đang đăng", published: "Đã đăng", partial: "Đăng một phần", failed: "Lỗi" };
const RES_LABEL = { ok: "Đã đăng", pending: "Chờ duyệt", failed: "Lỗi", running: "Đang đăng", skipped: "Tạm hoãn (chạm hạn mức)" };
const cal = { view: "week", anchor: startOfDay(new Date()) };

function startOfDay(d) { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; }
function startOfWeek(d) { const x = startOfDay(d); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); return x; }
function addDays(d, n) { const x = new Date(d); x.setDate(x.getDate() + n); return x; }
function sameDay(a, b) { return a.toDateString() === b.toDateString(); }
function hhmm(d) { return d.toTimeString().slice(0, 5); }
function toLocalInput(d) { const x = new Date(d); x.setMinutes(x.getMinutes() - x.getTimezoneOffset()); return x.toISOString().slice(0, 16); }
// Chỉ hai nền tảng này đăng bài được.
function postable() { return state.accounts.filter((a) => ["facebook", "threads"].includes(a.platform)); }
function account(id) { return state.accounts.find((a) => a.id === id); }
const posts = () => state.posts || [];
// Lịch chỉ hiện bài của "Tài khoản đang xem" (thanh bên). Fanpage (fbp_<id>) = bài đăng lên Page đó.
function ofAcc(p) {
  const acc = window.__acc || "";
  if (!acc) return true;
  const pid = acc.startsWith("fbp_") ? acc.slice(4) : "";
  return (p.targets || []).map(normTarget).some((t) => (pid ? t.type === "page" && t.targetId === pid : t.accountId === acc));
}
const shownPosts = () => posts().filter(ofAcc);

/* Bài Fanpage đăng qua Graph API (mục Fanpage / Não tự động): hiện chung lịch, mỗi Page một mục. */
let fg = null, fgAt = 0, fgLoading = false;
async function loadFg() {
  if (fgLoading) return;
  fgLoading = true;
  try { fg = await api("GET", "/api/fbgraph"); fgAt = Date.now(); } catch { fg = fg || { pages: [], posts: [] }; }
  finally { fgLoading = false; }
  if (currentTab() === "calendar") renderCalendar();
}
function apiItems() {
  if (!fg) return [];
  const acc = window.__acc || "";
  const only = acc.startsWith("fbp_") ? acc.slice(4) : acc ? null : "";
  if (only === null) return []; // đang xem một tài khoản Chrome: bài API thuộc Page, không thuộc nick
  const pages = Object.fromEntries((fg.allPages || fg.pages || []).map((p) => [p.id, p]));
  const out = [];
  for (const p of fg.posts || []) {
    for (const pid of p.pageIds || []) {
      if (only && pid !== only) continue;
      const r = p.results?.[pid] || {};
      const status = r.status || p.status;
      const at = p.scheduledAt || (["published", "failed"].includes(status) ? r.at || p.approvedAt || p.createdAt : null);
      out.push({ api: true, id: p.id, pageId: pid, page: pages[pid]?.name || pid, picture: pages[pid]?.picture || "", scheduledAt: at, status, text: String(p.text || ""), reel: p.format === "reel", url: r.url || "", brain: !!p.brain });
    }
  }
  return out;
}
const API_ST = { draft: "Nháp", review: "Chờ duyệt", approved: "Đã duyệt", scheduled: "Facebook đã hẹn", publishing: "Đang đăng", published: "Đã đăng", partial: "Đăng một phần", failed: "Lỗi" };
function apiChip(x) {
  const t = x.scheduledAt ? hhmm(new Date(x.scheduledAt)) : "";
  const st = x.status === "approved" ? "scheduled" : x.status;
  return `<button class="chip api s-${st}" data-api-post="${x.id}" title="${esc(`${x.page} · ${API_ST[x.status] || x.status}${x.brain ? " · Não tự động" : ""}${x.reel ? " · Reels" : ""}\n${x.text.slice(0, 200)}`)}">
    <span class="stack">${pic(x.picture, x.page, true).replace('class="pic', 'class="pic xs')}</span><span class="t">${t}</span><span class="x">${x.reel ? "🎬 " : ""}${esc(x.text.replace(/\s+/g, " ").slice(0, 60))}</span><span class="tag">API</span>
  </button>`;
}
const chipOf = (p) => (p.api ? apiChip(p) : postChip(p));

/* -------------------------------- calendar ------------------------------- */

function postChip(p) {
  const t = p.scheduledAt ? hhmm(new Date(p.scheduledAt)) : "";
  const ts = p.targets.map(normTarget);
  const text = p.content || p.link || (p.media.length ? `${p.media.length} tệp` : "");
  const stack = ts.slice(0, 3).map((x) => pic(x.picture || account(x.accountId)?.picture, targetName(x), true).replace('class="pic', 'class="pic xs')).join("");
  return `<button class="chip k-${p.kind} s-${p.status}" data-post="${p.id}" title="${esc(ts.map(targetName).join(", ") + "\n" + text)}">
    <span class="stack">${stack}</span><span class="t">${t}</span><span class="x">${p.kind === "comment" ? `<svg class="ico" aria-hidden="true"><use href="/icons.svg#i-comment"/></svg> ` : ""}${esc(text.slice(0, 60))}</span>
    ${ts.length > 3 ? `<span class="n">+${ts.length - 3}</span>` : ""}
  </button>`;
}

function renderCalendar() {
  const root = $("#cal-root");
  if (!root) return;
  const isWeek = cal.view === "week";
  const start = isWeek ? startOfWeek(cal.anchor) : startOfWeek(new Date(cal.anchor.getFullYear(), cal.anchor.getMonth(), 1));
  const days = isWeek ? 7 : 42;
  const end = addDays(start, days);
  if (!fg || Date.now() - fgAt > 30_000) loadFg();
  const all = [...shownPosts(), ...apiItems()];
  const inRange = all.filter((p) => p.scheduledAt && new Date(p.scheduledAt) >= start && new Date(p.scheduledAt) < end);
  const drafts = all.filter((p) => !p.scheduledAt && (!p.api || ["draft", "review", "approved"].includes(p.status)));
  const today = startOfDay(new Date());
  const title = isWeek
    ? `${start.getDate()}/${start.getMonth() + 1} – ${addDays(end, -1).getDate()}/${addDays(end, -1).getMonth() + 1}/${addDays(end, -1).getFullYear()}`
    : `Tháng ${cal.anchor.getMonth() + 1}, ${cal.anchor.getFullYear()}`;

  let grid;
  if (isWeek) {
    const head = Array.from({ length: 7 }, (_, i) => {
      const d = addDays(start, i);
      return `<div class="wk-day ${sameDay(d, today) ? "today" : ""}"><span>${DAYS[i]}</span><b>${d.getDate()}</b></div>`;
    }).join("");
    const rows = Array.from({ length: 24 }, (_, h) => {
      const cells = Array.from({ length: 7 }, (_, i) => {
        const d = addDays(start, i);
        const here = inRange.filter((p) => { const t = new Date(p.scheduledAt); return sameDay(t, d) && t.getHours() === h; });
        const past = new Date(d).setHours(h + 1) < Date.now();
        return `<div class="wk-cell ${past ? "past" : ""}" data-slot="${new Date(d).setHours(h)}">${here.map(chipOf).join("")}</div>`;
      }).join("");
      return `<div class="wk-hour">${String(h).padStart(2, "0")}:00</div>${cells}`;
    }).join("");
    grid = `<div class="wk"><div class="wk-corner"></div>${head}<div class="wk-body">${rows}</div></div>`;
  } else {
    const head = DAYS.map((d) => `<div class="mo-head">${d}</div>`).join("");
    const cells = Array.from({ length: 42 }, (_, i) => {
      const d = addDays(start, i);
      const here = inRange.filter((p) => sameDay(new Date(p.scheduledAt), d));
      const other = d.getMonth() !== cal.anchor.getMonth();
      return `<div class="mo-cell ${other ? "other" : ""} ${sameDay(d, today) ? "today" : ""}" data-slot="${new Date(d).setHours(9)}">
        <div class="mo-n">${d.getDate()}</div>${here.slice(0, 3).map(chipOf).join("")}
        ${here.length > 3 ? `<button class="more" data-day="${d.getTime()}">+${here.length - 3} bài nữa</button>` : ""}
      </div>`;
    }).join("");
    grid = `<div class="mo">${head}${cells}</div>`;
  }

  root.innerHTML = `
    <div class="cal-bar">
      <div class="seg"><button data-view="week" class="${isWeek ? "on" : ""}">Tuần</button><button data-view="month" class="${!isWeek ? "on" : ""}">Tháng</button></div>
      <button class="ghost sm" data-nav="-1" aria-label="Trước">‹</button>
      <button class="ghost sm" data-nav="0">Hôm nay</button>
      <button class="ghost sm" data-nav="1" aria-label="Sau">›</button>
      <h2 class="cal-title">${title}</h2>
      <div class="spacer"></div>
      <span class="muted">${inRange.length} bài trong ${isWeek ? "tuần" : "tháng"}${inRange.some((p) => p.api) ? ` · <span class="tag">API</span> = bài Fanpage đăng qua API` : ""}</span>
    </div>
    <div class="cal-wrap">
      <div class="cal-main">${grid}</div>
      <aside class="drafts">
        <h3>Bản nháp <span class="muted">${drafts.length}</span></h3>
        ${drafts.length ? drafts.map(chipOf).join("") : `<p class="muted">Bài lưu nháp sẽ nằm ở đây cho tới khi bạn hẹn giờ.</p>`}
        <button class="sm" id="cal-new-draft"><svg class="ico" aria-hidden="true"><use href="/icons.svg#i-plus"/></svg> Viết nháp</button>
      </aside>
    </div>`;

  root.onclick = (e) => {
    const v = e.target.closest("[data-view]");
    if (v) { cal.view = v.dataset.view; return renderCalendar(); }
    const n = e.target.closest("[data-nav]");
    if (n) {
      const k = Number(n.dataset.nav);
      if (!k) cal.anchor = startOfDay(new Date());
      else if (isWeek) cal.anchor = addDays(cal.anchor, 7 * k);
      else cal.anchor = new Date(cal.anchor.getFullYear(), cal.anchor.getMonth() + k, 1);
      return renderCalendar();
    }
    const ap = e.target.closest("[data-api-post]");
    if (ap) return goto("fbgraph", undefined, "schedule");
    const chip = e.target.closest("[data-post]");
    if (chip) return openComposer({ postId: chip.dataset.post });
    const more = e.target.closest("[data-day]");
    if (more) { cal.view = "week"; cal.anchor = new Date(Number(more.dataset.day)); return renderCalendar(); }
    if (e.target.closest("#cal-new-draft")) return openComposer({});
    const slot = e.target.closest("[data-slot]");
    if (slot) {
      const at = new Date(Number(slot.dataset.slot));
      if (at < new Date()) return toast("Khung giờ này đã qua", "warn");
      openComposer({ scheduledAt: at });
    }
  };
  // Start the week view near the working day instead of midnight.
  if (isWeek) { const box = $(".cal-main", root); if (box) box.scrollTop = 7 * 48; }
}

/* -------------------------------- composer ------------------------------- */

const destCache = {}; // accountId -> destinations
async function destinationsFor(accountId, fresh = false) {
  if (!fresh && destCache[accountId]) return destCache[accountId];
  const r = await api("GET", `/api/accounts/${accountId}/destinations${fresh ? "" : "?cached=1"}`);
  destCache[accountId] = r;
  return r;
}
const TYPE_LABEL = { profile: "Trang cá nhân", page: "Trang", group: "Nhóm", instagram: "Instagram", threads: "Threads" };
const FORMAT_LIST = [
  ["status", "Chỉ chữ"], ["background", "Chữ nền màu"], ["link", "Chữ + link xem trước"], ["photo", "Chữ + ảnh"], ["video", "Chữ + video"], ["reel", "Reel"], ["story", "Story"],
];
// 8 nền màu đúng thứ tự trong hộp soạn bài Facebook ("phông nền 1" … "phông nền 8").
const BG_LIST = [
  ["Tím thẫm", "#5b2bd1"], ["Đỏ đậm", "#c4161c"], ["Đen sẫm", "#1c1e21"], ["Đỏ – xanh", "linear-gradient(135deg,#f5515f,#3b8bff)"],
  ["Tím – đỏ tươi", "linear-gradient(135deg,#8e2de2,#ff2e8a)"], ["Vàng – cam – hồng", "linear-gradient(135deg,#fbd72b,#f9484a)"],
  ["Xám đen", "linear-gradient(135deg,#434343,#000)"], ["Xanh sẫm", "linear-gradient(135deg,#0f2b5b,#1e5fa8)"],
];
const tKey = (t) => `${t.accountId}:${t.type}:${t.targetId}`;
function normTarget(t) {
  const type = t.type || (t.groupId ? "group" : "profile");
  return { accountId: t.accountId, type, targetId: String(t.targetId || t.groupId || ""), targetName: t.targetName || t.groupName || "", picture: t.picture || "" };
}
function pic(src, name, round) {
  return src
    ? `<img class="pic ${round ? "round" : ""}" src="${esc(src)}" alt="" referrerpolicy="no-referrer" data-fallback="${esc((name || "?")[0])}" />`
    : `<span class="pic ${round ? "round" : ""}">${esc((name || "?")[0] || "?")}</span>`;
}
function targetName(t) {
  if (t.targetName) return t.targetName;
  const a = account(t.accountId);
  return a ? a.profileName || a.label : "?";
}

function openComposer({ postId, scheduledAt, kind, postUrl, targets, content, media } = {}) {
  const existing = postId ? posts().find((p) => p.id === postId) : null;
  const draft = {
    kind: existing?.kind || kind || "post",
    format: existing?.format || (media?.length ? "photo" : "status"),
    link: existing?.link || "",
    background: existing?.background || 1,
    content: existing?.content || content || "",
    media: existing ? [...existing.media] : [...(media || [])],
    postUrl: existing?.postUrl || postUrl || "",
    scheduledAt: existing?.scheduledAt ? new Date(existing.scheduledAt) : scheduledAt || null,
  };
  const picked = new Map((existing ? existing.targets : targets || []).map((t) => { const n = normTarget(t); return [tKey(n), n]; }));
  const ui = { acc: [...picked.values()][0]?.accountId || postable()[0]?.id, tab: "profile", q: "", pv: 0 };
  if ([...picked.values()][0]?.type) ui.tab = [...picked.values()][0].type;

  const m = modal(`
    <div class="cmp">
      <div class="cmp-left">
        <div class="cmp-head">
          <h2>${existing ? "Sửa bài" : "Tạo bài"}</h2>
          <div class="seg"><button data-kind="post">Bài viết</button><button data-kind="comment">Bình luận</button></div>
          <div class="spacer"></div>
          <button class="ghost sm" id="cmp-x" aria-label="Đóng" title="Đóng"><svg class="ico" aria-hidden="true"><use href="/icons.svg#i-x"/></svg></button>
        </div>
        <div class="cmp-body">
          <section>
            <div class="sec-title">Đăng lên <span class="muted" id="cmp-pcount"></span></div>
            <div class="dest" id="cmp-dest"></div>
            <div class="picked mt" id="cmp-picked"></div>
          </section>
          <section id="cmp-fmt-sec">
            <div class="sec-title">Loại bài</div>
            <div class="formats" id="cmp-formats">${FORMAT_LIST.map(([v, l]) => `<button class="sm" data-fmt="${v}">${l}</button>`).join("")}</div>
            <div class="bg-pick mt" id="cmp-bg" hidden><span class="muted">Nền:</span>${BG_LIST.map(([n, c], i) => `<button type="button" class="bg-sw" data-bg="${i + 1}" title="${n}" aria-label="Nền ${n}" style="background:${c}"></button>`).join("")}<span class="muted">tối đa 130 ký tự, không kèm ảnh</span></div>
            <div class="note mt" id="cmp-fmt-note" hidden></div>
          </section>
          <section id="cmp-url-sec">
            <label class="field"><span>Link bài viết cần bình luận</span>
              <input id="cmp-url" placeholder="https://www.facebook.com/groups/…/posts/…" value="${esc(draft.postUrl)}" /></label>
          </section>
          <section>
            <div class="editor">
              <textarea id="cmp-text" placeholder="Bạn muốn chia sẻ điều gì?">${esc(draft.content)}</textarea>
              <div class="media" id="cmp-media" style="padding:0 12px 12px"></div>
              <div class="bar">
                <label class="file-btn" id="cmp-file-l"><svg class="ico" aria-hidden="true"><use href="/icons.svg#i-plus"/></svg> <span id="cmp-file-t">Ảnh</span><input type="file" id="cmp-file" multiple hidden /></label>
                <span class="count"><span id="cmp-count">0</span> ký tự</span>
              </div>
            </div>
            <label class="field mt" id="cmp-link-f"><span>Liên kết</span><input id="cmp-link" placeholder="https://…" value="${esc(draft.link)}" /></label>
          </section>
          ${existing?.results ? `<section><div class="sec-title">Kết quả đăng <span class="pill s-${existing.status}">${STATUS_LABEL[existing.status] || existing.status}</span></div>
            <div class="results">${existing.targets.map(normTarget).map((t) => { const r = existing.results[tKey(t)] || {}; return `<div class="res r-${r.status || "wait"}">
              ${pic(t.picture || account(t.accountId)?.picture, targetName(t), t.type !== "group")}
              <div class="rb"><b>${esc(targetName(t))}</b><span>${RES_LABEL[r.status] || "Chưa chạy"}${r.at ? " · " + new Date(r.at).toLocaleString("vi-VN") : ""}</span>${r.error ? `<span class="err">${esc(r.error)}</span>` : ""}</div>
              ${r.shot ? `<a class="ghost sm btnlink" href="/${esc(r.shot)}" target="_blank">Ảnh lỗi</a>` : ""}</div>`; }).join("")}</div>
            ${["failed", "partial"].includes(existing.status) ? `<button class="sm mt" id="cmp-retry">Thử lại chỗ bị lỗi</button>` : ""}</section>` : ""}
          <p class="note">Bài được đăng bằng trình duyệt thật chạy ngầm, dùng cookie của tài khoản. Mỗi nơi cách nhau 20–45 giây.</p>
        </div>
        <div class="cmp-foot">
          <input type="datetime-local" id="cmp-at" value="${draft.scheduledAt ? toLocalInput(draft.scheduledAt) : ""}" />
          <div class="quick">${[["+1 giờ", "1"], ["Tối nay 20:00", "20"], ["Sáng mai 8:00", "t8"]].map(([l, v]) => `<button class="ghost sm" data-q="${v}">${l}</button>`).join("")}</div>
          <div class="spacer"></div>
          ${existing ? `<button class="danger sm" id="cmp-del">Xoá</button>` : ""}
          ${existing?.status === "review" ? `<button class="primary sm" id="cmp-approve">Duyệt bài</button>` : ""}
          <button class="sm" id="cmp-draft">Lưu nháp</button>
          <button class="sm" id="cmp-now">Đăng ngay</button>
          <button class="primary sm" id="cmp-sched">Hẹn giờ</button>
        </div>
      </div>
      <div class="cmp-right">
        <div class="pv-top"><b style="font-size:13px">Xem trước</b><select id="cmp-pv"></select></div>
        <div class="pv-scroll" id="cmp-preview"></div>
      </div>
    </div>`);
  m.classList.add("xwide");

  /* destinations */
  const renderDest = async () => {
    const box = $("#cmp-dest", m);
    if (!postable().length) {
      box.innerHTML = `<div class="dest-empty">Chưa có kênh nào. <button class="sm" id="cmp-add-ch">Thêm kênh</button></div>`;
      $("#cmp-add-ch", m).onclick = () => openAddChannel();
      return;
    }
    const countFor = (id) => [...picked.values()].filter((t) => t.accountId === id).length;
    const accs = postable().map((a) => `<button class="dest-acc ${a.id === ui.acc ? "on" : ""}" data-dacc="${a.id}">${avatar(a)}<span>${esc(a.profileName || a.label)}</span>${countFor(a.id) ? `<span class="cnt">${countFor(a.id)}</span>` : ""}</button>`).join("");
    const acc = account(ui.acc);
    let d = destCache[ui.acc];
    const tabs = acc?.platform === "facebook"
      ? [["profile", "Cá nhân", 1], ["page", "Trang", d?.pages.length], ["group", "Nhóm", d?.groups.length]]
      : [["profile", "Tài khoản", 1]];
    if (!tabs.some(([v]) => v === ui.tab)) ui.tab = "profile";
    box.innerHTML = `<div class="dest-accs">${accs}</div>
      <div class="dest-tabs">${tabs.map(([v, l, c]) => `<button data-dtab="${v}" class="${v === ui.tab ? "on" : ""}">${l}${v !== "profile" && c != null ? `<span class="c">${c}</span>` : ""}</button>`).join("")}
        <div class="tools">${ui.tab === "page" || ui.tab === "group" ? `<input id="cmp-dq" placeholder="Tìm ${ui.tab === "page" ? "trang" : "nhóm"}…" value="${esc(ui.q)}" />` : ""}
          ${acc?.platform === "facebook" ? `<button class="ghost sm" id="cmp-dre" title="Tải lại từ Facebook" aria-label="Tải lại từ Facebook"><svg class="ico" aria-hidden="true"><use href="/icons.svg#i-refresh"/></svg></button>` : ""}</div></div>
      <div class="dest-list" id="cmp-dlist">${d ? "" : `<div class="dest-empty"><span class="spin"></span> Đang tải trang và nhóm…</div>`}</div>`;
    const qi = $("#cmp-dq", m);
    if (qi) qi.oninput = () => { ui.q = qi.value; drawList(); };
    if (!d) {
      try { d = await destinationsFor(ui.acc); } catch (err) { $("#cmp-dlist", m).innerHTML = `<div class="dest-empty">${esc(err.message)}</div>`; return; }
      if (ui.acc === acc.id) return renderDest();
    }
    drawList();
  };
  const drawList = () => {
    const d = destCache[ui.acc];
    const list = $("#cmp-dlist", m);
    if (!d || !list) return;
    const acc = account(ui.acc);
    let items;
    if (ui.tab === "profile") items = [{ id: d.profile?.id || "", name: d.profile?.name || acc.profileName || acc.label, picture: d.profile?.picture || acc.picture, sub: "Dòng thời gian của bạn" }];
    else items = (ui.tab === "page" ? d.pages : ui.tab === "group" ? d.groups : d.instagram).map((x) => ({ ...x, sub: ui.tab === "page" ? "Trang bạn quản lý" : ui.tab === "group" ? "Nhóm đã tham gia" : "Instagram" }));
    const q = ui.q.toLowerCase();
    if (q && ui.tab !== "profile") items = items.filter((x) => x.name.toLowerCase().includes(q));
    if (!items.length) {
      const msg = ui.tab === "instagram" ? "Chưa thấy tài khoản Instagram nào liên kết với các trang của bạn." : q ? "Không có kết quả." : ui.tab === "page" ? "Tài khoản này chưa quản lý trang nào." : "Chưa tải được danh sách nhóm. Bấm nút tải lại để thử lại.";
      list.innerHTML = `<div class="dest-empty">${msg}${d.errors?.length ? `<br/><small>${esc(d.errors.join("; "))}</small>` : ""}</div>`;
      return;
    }
    list.innerHTML = items.map((x) => {
      const t = { accountId: ui.acc, type: ui.tab, targetId: ui.tab === "profile" ? "" : String(x.id), targetName: ui.tab === "profile" ? "" : x.name, picture: x.picture || "" };
      const k = tKey(t);
      return `<label class="dest-item"><input type="checkbox" data-t='${esc(JSON.stringify(t))}' ${picked.has(k) ? "checked" : ""} />
        ${pic(x.picture, x.name, ui.tab !== "group")}<div><div class="nm">${esc(x.name)}</div><div class="sub">${x.sub}</div></div></label>`;
    }).join("");
  };
  const renderPicked = () => {
    const arr = [...picked.values()];
    $("#cmp-pcount", m).textContent = arr.length ? `${arr.length} nơi` : "";
    $("#cmp-picked", m).innerHTML = arr.map((t) => `<span class="pk">${pic(t.picture || account(t.accountId)?.picture, targetName(t), true)}<span class="t">${esc(targetName(t))}</span><span class="ty">${TYPE_LABEL[t.type]}</span><button data-unpick="${esc(tKey(t))}" aria-label="Bỏ" title="Bỏ"><svg class="ico" aria-hidden="true"><use href="/icons.svg#i-x"/></svg></button></span>`).join("");
    const sel = $("#cmp-pv", m);
    if (ui.pv >= arr.length) ui.pv = 0;
    sel.innerHTML = arr.length ? arr.map((t, i) => `<option value="${i}" ${i === ui.pv ? "selected" : ""}>${esc(targetName(t))} (${TYPE_LABEL[t.type]})</option>`).join("") : `<option>Chưa chọn nơi đăng</option>`;
    sel.disabled = !arr.length;
    checkFormat();
    preview();
  };

  /* kind + format */
  const setKind = (k) => {
    draft.kind = k;
    $$("[data-kind]", m).forEach((b) => b.classList.toggle("on", b.dataset.kind === k));
    $("#cmp-url-sec", m).hidden = k !== "comment";
    $("#cmp-fmt-sec", m).hidden = k === "comment";
    $("#cmp-text", m).placeholder = k === "comment" ? "Viết bình luận…" : "Bạn muốn chia sẻ điều gì?";
    setFormat(k === "comment" ? "status" : draft.format);
  };
  const setFormat = (f) => {
    if (draft.kind !== "comment") draft.format = f;
    $$("[data-fmt]", m).forEach((b) => b.classList.toggle("on", b.dataset.fmt === f));
    $("#cmp-link-f", m).hidden = f !== "link" || draft.kind === "comment";
    const video = f === "video" || f === "reel";
    $("#cmp-file", m).accept = video ? "video/*" : f === "story" ? "image/*,video/*" : "image/*";
    $("#cmp-file-t", m).textContent = video ? "Video" : f === "story" ? "Ảnh hoặc video" : "Ảnh";
    $("#cmp-file-l", m).hidden = f === "status" || f === "link" || f === "background";
    $("#cmp-bg", m).hidden = f !== "background" || draft.kind === "comment";
    $$("[data-bg]", m).forEach((b) => b.classList.toggle("on", Number(b.dataset.bg) === draft.background));
    checkFormat();
    preview();
  };
  const checkFormat = () => {
    const note = $("#cmp-fmt-note", m);
    const arr = [...picked.values()];
    const f = draft.format;
    let msg = "";
    if ((f === "reel" || f === "story") && arr.some((t) => t.type === "group")) msg = `<b>${f === "reel" ? "Reel" : "Story"}</b> không đăng được vào nhóm. Bỏ chọn các nhóm hoặc đổi loại bài.`;
    else if (f === "story" && arr.some((t) => t.type === "instagram") === false && arr.length && arr.every((t) => t.type === "group")) msg = "Story chỉ có trên trang cá nhân, Trang và Instagram.";
    else if (f === "reel" && !draft.media.some((x) => String(x.type || "").startsWith("video/"))) msg = "Reel cần một tệp video (dọc 9:16 là đẹp nhất).";
    else if (f === "story" && !draft.media.length) msg = "Story cần một ảnh hoặc một video.";
    else if (f === "story" && draft.media.length > 1) msg = "Story chỉ đăng tệp đầu tiên; các tệp sau bị bỏ qua.";
    else if ((f === "photo" || f === "video") && !draft.media.length) msg = "Thêm ít nhất một tệp cho loại bài này.";
    else if (f === "background" && (draft.content || "").length > 130) msg = `Chữ nền màu tối đa 130 ký tự (đang ${draft.content.length}). Dài hơn thì Facebook tự bỏ nền.`;
    note.hidden = !msg || draft.kind === "comment";
    note.innerHTML = msg;
  };

  const renderMedia = () => {
    $("#cmp-media", m).innerHTML = draft.media
      .map((x, i) => `<div class="thumb">${x.type.startsWith("video") ? `<video src="${x.dataUrl}" muted></video>` : `<img src="${x.dataUrl}" alt="${esc(x.name)}" />`}<button data-rm="${i}" aria-label="Bỏ tệp" title="Bỏ tệp"><svg class="ico" aria-hidden="true"><use href="/icons.svg#i-x"/></svg></button></div>`)
      .join("");
    checkFormat();
    preview();
  };

  /* preview */
  const mediaEl = (x) => x.type.startsWith("video") ? `<video src="${x.dataUrl}" muted></video>` : `<img src="${x.dataUrl}" alt="" />`;
  const preview = () => {
    draft.content = $("#cmp-text", m).value;
    $("#cmp-count", m).textContent = draft.content.length;
    const arr = [...picked.values()];
    const t = arr[ui.pv];
    const acc = account(t?.accountId) || state.accounts[0];
    const me = acc ? acc.profileName || acc.label : "Bạn";
    const mePic = acc?.picture;
    // Who appears as the author: a Page posts as itself; profile and groups post as you.
    const author = t?.type === "page" || t?.type === "instagram" ? { name: t.targetName, picture: t.picture } : { name: me, picture: mePic };
    const text = esc(draft.content) || `<span style="color:#8a8d91">${draft.kind === "comment" ? "Bình luận của bạn…" : "Nội dung bài viết…"}</span>`;
    const out = $("#cmp-preview", m);
    if (draft.kind === "comment") {
      out.innerHTML = `<div class="pv"><div class="pv-ref">${draft.postUrl ? esc(draft.postUrl) : "Bài viết gốc"}</div>
        <div class="pv-cm">${pic(mePic, me, true)}<div class="bubble"><b>${esc(me)}</b>${text}</div></div></div>`;
      return;
    }
    if (draft.format === "reel" || draft.format === "story") {
      const x = draft.media[0];
      out.innerHTML = `<div class="pv-tall">${x ? mediaEl(x) : ""}<div class="top">${pic(author.picture, author.name, true)}${esc(author.name)}</div><div class="bot">${esc(draft.content.slice(0, 140))}</div></div>
        <div class="pv-caption">${draft.format === "reel" ? "Reel" : "Story, tự ẩn sau 24 giờ"}</div>`;
      return;
    }
    const where = t?.type === "group" ? `<span class="grp"><svg class="ico" aria-hidden="true"><use href="/icons.svg#i-chevron"/></svg> ${esc(t.targetName)}</span><br/>` : "";
    if (draft.format === "background") {
      const bg = BG_LIST[(draft.background || 1) - 1][1];
      out.innerHTML = `<div class="pv"><div class="pv-h">${pic(author.picture, author.name, true)}<div><b>${esc(author.name)}</b><small>${where}Vừa xong · Công khai</small></div></div>
        <div class="pv-bg" style="background:${bg}">${text}</div><div class="pv-f"><span>Thích</span><span>Bình luận</span><span>Chia sẻ</span></div></div>
        ${arr.length > 1 ? `<div class="pv-caption">Bài sẽ đăng lên ${arr.length} nơi</div>` : ""}`;
      return;
    }
    const imgs = draft.media.length && draft.format !== "status" && draft.format !== "link"
      ? `<div class="pv-imgs n${Math.min(draft.media.length, 4)}">${draft.media.slice(0, 4).map(mediaEl).join("")}</div>` : "";
    let host = "";
    try { host = new URL(draft.link).host; } catch {}
    const link = draft.format === "link" ? `<div class="pv-link"><small>${esc(host || "liên kết")}</small><b>${esc(draft.link || "Dán liên kết để xem thẻ")}</b></div>` : "";
    out.innerHTML = `<div class="pv"><div class="pv-h">${pic(author.picture, author.name, true)}<div><b>${esc(author.name)}</b><small>${where}${draft.scheduledAt || $("#cmp-at", m).value ? "Đã lên lịch" : "Vừa xong"} · Công khai</small></div></div>
      <div class="pv-t">${text}</div>${imgs}${link}<div class="pv-f"><span>Thích</span><span>Bình luận</span><span>Chia sẻ</span></div></div>
      ${arr.length > 1 ? `<div class="pv-caption">Bài sẽ đăng lên ${arr.length} nơi</div>` : ""}`;
  };

  /* events */
  m.onclick = (e) => {
    const kb = e.target.closest("[data-kind]");
    if (kb) return setKind(kb.dataset.kind);
    const bgb = e.target.closest("[data-bg]");
    if (bgb) { draft.background = Number(bgb.dataset.bg); $$("[data-bg]", m).forEach((b) => b.classList.toggle("on", b === bgb)); return preview(); }
    const fb = e.target.closest("[data-fmt]");
    if (fb) return setFormat(fb.dataset.fmt);
    const da = e.target.closest("[data-dacc]");
    if (da) { ui.acc = da.dataset.dacc; ui.q = ""; return renderDest(); }
    const dt = e.target.closest("[data-dtab]");
    if (dt) { ui.tab = dt.dataset.dtab; ui.q = ""; return renderDest(); }
    if (e.target.closest("#cmp-dre")) { delete destCache[ui.acc]; destinationsFor(ui.acc, true).then(renderDest).catch((err) => toast(err.message, "bad")); return renderDest(); }
    const up = e.target.closest("[data-unpick]");
    if (up) { picked.delete(up.dataset.unpick); drawList(); renderDest(); return renderPicked(); }
    const rm = e.target.closest("[data-rm]");
    if (rm) { draft.media.splice(Number(rm.dataset.rm), 1); return renderMedia(); }
    const q = e.target.closest("[data-q]");
    if (q) {
      const d = new Date();
      if (q.dataset.q === "1") d.setHours(d.getHours() + 1, d.getMinutes(), 0, 0);
      else if (q.dataset.q === "20") { d.setHours(20, 0, 0, 0); if (d < new Date()) d.setDate(d.getDate() + 1); }
      else { d.setDate(d.getDate() + 1); d.setHours(8, 0, 0, 0); }
      $("#cmp-at", m).value = toLocalInput(d);
      preview();
    }
  };
  m.onchange = (e) => {
    const raw = e.target.dataset?.t;
    if (raw) {
      const t = JSON.parse(raw);
      e.target.checked ? picked.set(tKey(t), t) : picked.delete(tKey(t));
      renderPicked();
      const c = $(`[data-dacc="${ui.acc}"]`, m);
      if (c) { const n = [...picked.values()].filter((x) => x.accountId === ui.acc).length; let b = $(".cnt", c); if (!n) b?.remove(); else { if (!b) { b = document.createElement("span"); b.className = "cnt"; c.append(b); } b.textContent = n; } }
    }
    if (e.target.id === "cmp-pv") { ui.pv = Number(e.target.value); preview(); }
  };
  $("#cmp-text", m).oninput = preview;
  $("#cmp-url", m).oninput = (e) => { draft.postUrl = e.target.value.trim(); preview(); };
  $("#cmp-link", m).oninput = (e) => { draft.link = e.target.value.trim(); preview(); };
  $("#cmp-file", m).onchange = async (e) => {
    for (const f of e.target.files) {
      const max = f.type.startsWith("video") ? 30 : 4;
      if (f.size > max * 1024 * 1024) { toast(`${f.name} lớn hơn ${max}MB`, "warn"); continue; }
      const dataUrl = await new Promise((ok) => { const r = new FileReader(); r.onload = () => ok(r.result); r.readAsDataURL(f); });
      draft.media.push({ name: f.name, type: f.type, dataUrl });
    }
    e.target.value = "";
    renderMedia();
  };
  $("#cmp-x", m).onclick = closeModal;

  const save = async (mode) => {
    const at = $("#cmp-at", m).value;
    const body = {
      kind: draft.kind,
      format: draft.kind === "comment" ? "status" : draft.format,
      link: draft.link,
      background: draft.format === "background" ? draft.background : 0,
      content: $("#cmp-text", m).value,
      media: ["status", "link", "background"].includes(draft.format) ? [] : draft.media,
      postUrl: draft.postUrl,
      targets: [...picked.values()],
    };
    if (mode === "draft") Object.assign(body, { scheduledAt: at ? new Date(at).toISOString() : null, status: "draft" });
    if (mode === "now") Object.assign(body, { scheduledAt: new Date().toISOString(), status: "scheduled" });
    if (mode === "sched") {
      if (!at) return toast("Chọn thời gian đăng trước", "warn");
      if (new Date(at) < new Date()) return toast("Thời gian đăng đã qua", "warn");
      Object.assign(body, { scheduledAt: new Date(at).toISOString(), status: "scheduled" });
    }
    try {
      if (existing) await api("PATCH", `/api/posts/${existing.id}`, body);
      else { const created = await api("POST", "/api/posts", body); window.dispatchEvent(new CustomEvent("post:created", { detail: created })); }
      toast(mode === "draft" ? "Đã lưu nháp" : mode === "now" ? "Đã đưa vào hàng chờ đăng" : "Đã hẹn giờ", "ok");
      closeModal();
      await loadAll();
    } catch (err) {
      toast(err.message, "bad");
    }
  };
  const approve = $("#cmp-approve", m);
  if (approve) approve.onclick = async () => {
    try { await api("POST", `/api/posts/${existing.id}/approve`); toast("Đã duyệt, bài sẽ đăng đúng giờ hẹn", "ok"); closeModal(); await loadAll(); }
    catch (err) { toast(err.message, "bad"); }
  };
  $("#cmp-draft", m).onclick = () => save("draft");
  $("#cmp-now", m).onclick = () => save("now");
  $("#cmp-sched", m).onclick = () => save("sched");
  const retry = $("#cmp-retry", m);
  if (retry) retry.onclick = async () => {
    await api("POST", `/api/posts/${existing.id}/publish`, { onlyFailed: true });
    toast("Đã đưa lại vào hàng chờ", "ok");
    closeModal();
    await loadAll();
  };
  const del = $("#cmp-del", m);
  if (del) {
    del.onclick = async () => {
      if (del.dataset.armed !== "1") { del.dataset.armed = "1"; del.textContent = "Bấm lần nữa để xoá"; return; }
      await api("DELETE", `/api/posts/${existing.id}`);
      toast("Đã xoá bài", "ok");
      closeModal();
      await loadAll();
    };
  }

  setKind(draft.kind);
  renderDest();
  renderMedia();
  renderPicked();
}

/* ------------------------------ add channel ------------------------------ */

function openAddChannel() {
  const m = modal(`
    <div class="card-head"><h2>Thêm kênh</h2><div class="spacer"></div><button class="ghost sm" id="ac-x" aria-label="Đóng" title="Đóng"><svg class="ico" aria-hidden="true"><use href="/icons.svg#i-x"/></svg></button></div>
    <div class="pf-pick">${["facebook", "tiktok", "zalo", "threads", "instagram"].map((p, i, all) => `<label class="pf-opt"><input type="radio" name="ac-pf" value="${p}" ${(all.includes(window.__pf) ? p === window.__pf : !i) ? "checked" : ""} /><span class="ch-av" data-pf="${p}">${p[0].toUpperCase()}</span>${shortPlatform(p)}</label>`).join("")}</div>
    <div class="methods">
      <section class="method">
        <h3>Dùng extension DANGKHOAGMS - Social AI</h3>
        <p>Đăng nhập trong Chrome của bạn như bình thường. Extension thấy phiên đăng nhập và tự gửi về đây.</p>
        <ol><li>Cài và bật extension DANGKHOAGMS - Social AI</li><li>Mở trang đăng nhập bên dưới, đăng nhập tài khoản</li><li>Quay lại đây, kênh mới sẽ tự xuất hiện</li></ol>
        <button class="primary sm" id="ac-ext">Mở trang đăng nhập</button>
        <div class="wait" id="ac-wait" hidden><span class="spin"></span> Đang chờ extension gửi phiên…</div>
      </section>
      <section class="method">
        <h3>Đăng nhập trực tiếp</h3>
        <p>Mở một cửa sổ trình duyệt riêng cho kênh này (hồ sơ riêng, proxy riêng). Bạn tự đăng nhập; khi xong, cookie được lưu lại. Mật khẩu không được lưu.</p>
        <label class="field"><span>Tên gợi nhớ</span><input id="ac-label" placeholder="vd: Acc bán hàng 2" /></label>
        <label class="field"><span>Proxy (không bắt buộc)</span><input id="ac-proxy" placeholder="http://user:pass@host:port" /></label>
        <button class="sm" id="ac-direct">Mở cửa sổ đăng nhập</button>
        <div class="wait" id="ac-wait2" hidden><span class="spin"></span> Đang chờ đăng nhập…</div>
      </section>
    </div>
    <p class="muted alt">Đã có cookie sẵn? <a href="#" id="ac-paste">Dán cookie thủ công</a></p>`);
  m.classList.remove("xwide");
  const pf = () => $("input[name=ac-pf]:checked", m).value;
  const URLS = { facebook: "https://www.facebook.com/", tiktok: "https://www.tiktok.com/login", zalo: "https://chat.zalo.me/", threads: "https://www.threads.com/login", instagram: "https://www.instagram.com/accounts/login/" };
  $("#ac-x", m).onclick = closeModal;
  $("#ac-paste", m).onclick = (e) => { e.preventDefault(); openAddAccount(); };
  $("#ac-ext", m).onclick = () => {
    window.open(URLS[pf()], "_blank", "noopener");
    const before = new Set(state.accounts.map((a) => a.id));
    $("#ac-wait", m).hidden = false;
    const started = Date.now();
    const timer = setInterval(async () => {
      if (!document.body.contains(m) || !$("#ac-wait", m)) return clearInterval(timer);
      await loadAll();
      const fresh = state.accounts.find((a) => !before.has(a.id));
      if (fresh) { clearInterval(timer); toast(`Đã thêm kênh ${fresh.label}`, "ok"); closeModal(); }
      else if (Date.now() - started > 180000) { clearInterval(timer); $("#ac-wait", m).innerHTML = "Chưa nhận được phiên. Kiểm tra extension đã bật và đã đăng nhập xong."; }
    }, 4000);
  };
  $("#ac-direct", m).onclick = async (e) => {
    const btn = e.currentTarget;
    const wait = $("#ac-wait2", m);
    btn.disabled = true;
    btn.textContent = "Đang mở cửa sổ…";
    try {
      const r = await api("POST", "/api/login-sessions", { platform: pf(), label: $("#ac-label", m).value, proxy: $("#ac-proxy", m).value });
      toast(r.message || "Đã mở cửa sổ đăng nhập", "ok");
      wait.hidden = false;
      wait.className = "hint";
      wait.textContent = "Đang chờ đăng nhập…";
      const sid = r.id;
      const started = Date.now();
      const timer = setInterval(async () => {
        if (!document.body.contains(m) || !$("#ac-wait2", m)) return clearInterval(timer);
        let s;
        try {
          s = await api("GET", `/api/login-sessions/${sid}`);
        } catch { return; }
        if (s.status === "done") {
          clearInterval(timer);
          wait.className = "hint ok";
          wait.textContent = s.message || "Đăng nhập thành công";
          await loadAll();
          setTimeout(closeModal, 900);
        } else if (["error", "timeout", "cancelled", "closed"].includes(s.status)) {
          clearInterval(timer);
          wait.className = "hint warn";
          wait.textContent = s.message || "Đăng nhập thất bại";
          btn.disabled = false;
          btn.textContent = "Mở cửa sổ đăng nhập";
        } else {
          wait.textContent = s.message || "Đang chờ đăng nhập…";
          if (Date.now() - started > 11 * 60000) {
            clearInterval(timer);
            wait.className = "hint warn";
            wait.textContent = "Hết thời gian chờ.";
            btn.disabled = false;
            btn.textContent = "Mở cửa sổ đăng nhập";
          }
        }
      }, 2000);
    } catch (err) {
      toast(err.message, "warn");
      btn.disabled = false;
      btn.textContent = "Mở cửa sổ đăng nhập";
    }
  };
}

/* --------------------------------- hooks --------------------------------- */

function currentTab() { return $("#nav button.active")?.dataset.tab; }

window.__planner = {
  openAddChannel,
  openComposer,
  render() {
    const t = currentTab();
    if (t === "calendar") renderCalendar();
  },
  onTab(tab) {
    if (tab === "calendar") renderCalendar();
  },
};
$("#btn-compose").onclick = () => openComposer({});
window.addEventListener("accchange", () => { if (currentTab() === "calendar") renderCalendar(); });
// While something is due or publishing, refresh every 8s so results show up.
setInterval(() => {
  const now = Date.now();
  const live = posts().some((p) => p.status === "publishing" || (p.status === "scheduled" && p.scheduledAt && Date.parse(p.scheduledAt) <= now));
  if (live && !document.querySelector("#modal-host.open")) loadAll();
}, 8000);
