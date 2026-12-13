/* Màn "Danh bạ Zalo": tất cả liên hệ / bạn bè / nhóm (có thẻ, biệt danh, phân trang),
   danh bạ app, lời mời kết bạn, nhật ký liên hệ. Mỗi mục bên trái là một View trong VIEWS. */
const { api, esc, toast } = window.__app;
import { ico, avatar, zaloAccounts, accLabel, accSelect, store, fmtDate, tagChip, dialog, closeModal } from "./common.js";
import { addFriend, createGroup, alias } from "./dialogs-people.js";
import { assignTags } from "./dialogs-compose.js";

const PER_PAGE = 20;
const P = { view: "all", kind: "all", q: "", tag: "", page: 1, acc: "" };
let crm = { tags: [], threadTags: {} };
let hidden = new Set();

const openChat = (c) => { window.__app.goto("inbox", c.group ? "group" : "message"); setTimeout(() => window.__zchat?.open(c), 300); };

/* ----------------------------- Danh sách liên hệ ----------------------------- */
async function contactRows() {
  const c = await store.contacts(P.acc).catch(() => ({ friends: [], groups: [] }));
  const rows = [
    ...(P.view !== "groups" ? (c.friends || []).map((f) => ({ ...f, group: false })) : []),
    ...(P.view !== "friends" ? (c.groups || []).map((g) => ({ ...g, group: true })) : []),
  ];
  return { rows, counts: { friends: c.friends?.length || 0, groups: c.groups?.length || 0 }, at: c.at };
}
function filterRows(rows) {
  const q = P.q.toLowerCase();
  return rows.filter((x) => {
    const key = `${P.acc}|${x.id}`, tags = crm.threadTags[key] || [];
    if (P.kind === "personal" && x.group) return false;
    if (P.kind === "group" && !x.group) return false;
    if (P.kind === "hidden" && !hidden.has(x.id)) return false;
    if (P.tag && (P.tag === "__none" ? tags.length : !tags.includes(P.tag))) return false;
    return !q || `${x.name} ${x.zaloName || ""} ${x.alias || ""} ${x.phone || ""}`.toLowerCase().includes(q);
  }).sort((a, b) => a.name.localeCompare(b.name, "vi"));
}
function rowHtml(x) {
  const key = `${P.acc}|${x.id}`;
  const tags = crm.tags.filter((t) => (crm.threadTags[key] || []).includes(t.id));
  return `<div class="zk-row" data-key="${esc(key)}">${avatar(x.name, x.avatar, 48)}
    <div class="zk-main"><div class="zk-name"><b>${x.group ? "Nhóm: " : ""}${esc(x.name || x.id)}</b>
      ${!x.group ? `<button type="button" class="zc-ibtn" data-alias="${esc(x.id)}" title="Đổi biệt danh" aria-label="Đổi biệt danh">${ico("pen")}</button>` : ""}
      <button type="button" class="zc-ibtn" data-tags="${esc(x.id)}" title="Gắn thẻ" aria-label="Gắn thẻ">${ico("tag")}</button>
      ${x.group && x.members ? `<span class="muted">| ${x.members} thành viên</span>` : ""}${hidden.has(x.id) ? `<span class="pill">Đang ẩn trên Zalo</span>` : ""}</div>
      ${x.alias && x.zaloName && x.alias !== x.zaloName ? `<div class="zk-alias">Biệt danh: ${esc(x.alias)} · tên Zalo: ${esc(x.zaloName)}</div>` : ""}
      ${x.phone ? `<div class="muted">${esc(x.phone)}</div>` : ""}
      ${tags.length ? `<div class="zp-tags">${tags.map(tagChip).join("")}</div>` : ""}</div>
    <button type="button" class="sm" data-chat="${esc(x.id)}">${ico("send")} Nhắn tin</button></div>`;
}
function pager(total) {
  const pages = Math.max(1, Math.ceil(total / PER_PAGE));
  P.page = Math.min(P.page, pages);
  const btn = (p, l = p) => `<button type="button" class="sm ${p === P.page ? "primary" : ""}" data-page="${p}" ${p < 1 || p > pages ? "disabled" : ""}>${l}</button>`;
  const near = [...new Set([1, P.page - 1, P.page, P.page + 1, pages])].filter((p) => p >= 1 && p <= pages).sort((a, b) => a - b);
  return `<div class="zk-pager">${btn(1, "«")}${btn(P.page - 1, "‹")}${near.map((p, i) => (i && p - near[i - 1] > 1 ? "<span>…</span>" : "") + btn(p)).join("")}${btn(P.page + 1, "›")}${btn(pages, "»")}
    <span class="muted">Đến trang</span><input type="number" min="1" max="${pages}" value="${P.page}" id="zk-go" aria-label="Đến trang"><span class="muted">/ ${pages} (${total} mục)</span></div>`;
}
async function listView(el) {
  const { rows, at } = await contactRows();
  const shown = filterRows(rows);
  const nPersonal = rows.filter((x) => !x.group).length, nGroup = rows.length - nPersonal;
  const tabs = [["all", `Tất cả (${rows.length})`], ["personal", `Cá nhân (${nPersonal})`], ["group", `Nhóm (${nGroup})`], ["hidden", `Liên hệ ẩn (${rows.filter((x) => hidden.has(x.id)).length})`]];
  el.innerHTML = `<div class="zk-bar"><div class="zc-tabs zk-tabs">${tabs.map(([k, l]) => `<button type="button" class="${P.kind === k ? "on" : ""}" data-kind="${k}">${l}</button>`).join("")}</div><span class="spacer"></span>
      <input type="search" id="zk-q" placeholder="Tìm kiếm…" value="${esc(P.q)}">
      <select id="zk-tag" aria-label="Lọc theo thẻ"><option value="">Tất cả thẻ đã gắn</option><option value="__none" ${P.tag === "__none" ? "selected" : ""}>Chưa gắn thẻ</option>${crm.tags.map((t) => `<option value="${esc(t.id)}" ${t.id === P.tag ? "selected" : ""}>${esc(t.name)}</option>`).join("")}</select>
      <button type="button" class="sm ghost" data-csync title="Lấy lại danh bạ từ Zalo">${ico("refresh")}</button></div>
    ${at ? `<p class="muted zk-at">Danh bạ cập nhật ${fmtDate(at)}</p>` : `<p class="muted zk-at">Chưa đồng bộ danh bạ — bấm nút làm mới bên phải.</p>`}
    <div class="zk-list">${shown.slice((P.page - 1) * PER_PAGE, P.page * PER_PAGE).map(rowHtml).join("") || `<p class="muted zk-empty">Không có liên hệ khớp.</p>`}</div>
    ${pager(shown.length)}`;
  el._rows = rows;
}

/* ----------------------------- Danh bạ app ----------------------------- */
function appContactForm(c, onDone) {
  c ||= {};
  const m = dialog(c.id ? "Sửa liên hệ" : "Thêm liên hệ", `<form id="ac"><label class="field"><span>Tên</span><input name="name" value="${esc(c.name || "")}" required maxlength="80"></label>
    <label class="field"><span>Số điện thoại</span><input name="phone" value="${esc(c.phone || "")}" maxlength="20"></label>
    <label class="field"><span>Ghi chú</span><input name="note" value="${esc(c.note || "")}" maxlength="300"></label></form>`, { foot: `<button type="button" data-close>Huỷ</button><button type="button" class="primary" id="ac-ok">Lưu</button>` });
  m.querySelector("#ac-ok").onclick = async () => {
    try { await api("POST", "/api/zcrm/contacts", { ...c, ...Object.fromEntries(new FormData(m.querySelector("#ac"))) }); closeModal(); toast("Đã lưu", "ok"); onDone(); } catch (err) { toast(err.message, "bad"); }
  };
}
async function appView(el) {
  const list = await api("GET", "/api/zcrm/contacts");
  const q = P.q.toLowerCase();
  el.innerHTML = `<div class="zk-bar"><h3>Danh bạ app</h3><span class="spacer"></span><input type="search" id="zk-q" placeholder="Tìm…" value="${esc(P.q)}"><button type="button" class="primary sm" data-appnew>${ico("plus")} Thêm liên hệ</button></div>
    <p class="muted">Sổ liên hệ riêng của app (khách chưa có Zalo, số lưu từ "Thêm bạn"…). Bấm Tìm Zalo để tìm theo số.</p>
    <table class="zs-table"><thead><tr><th>Tên</th><th>Số điện thoại</th><th>Ghi chú</th><th>Tài khoản</th><th></th></tr></thead><tbody>
    ${list.filter((c) => !q || `${c.name} ${c.phone} ${c.note}`.toLowerCase().includes(q)).map((c) => `<tr><td><b>${esc(c.name)}</b></td><td>${esc(c.phone)}</td><td>${esc(c.note)}</td><td>${esc(accLabel(c.accountId))}</td>
      <td class="zs-acts">${c.phone ? `<button type="button" class="sm" data-findphone="${esc(c.phone)}">${ico("search")} Tìm Zalo</button>` : ""}<button type="button" class="sm ghost" data-appedit="${esc(c.id)}" aria-label="Sửa">${ico("pen")}</button><button type="button" class="sm ghost" data-appdel="${esc(c.id)}" aria-label="Xoá">${ico("trash")}</button></td></tr>`).join("") || `<tr><td colspan="5" class="muted">Chưa có liên hệ.</td></tr>`}</tbody></table>`;
  el._app = list;
}

/* ----------------------------- Lời mời kết bạn ----------------------------- */
async function requestsView(el) {
  el.innerHTML = `<p class="muted">Đang lấy lời mời từ Zalo…</p>`;
  let r;
  try { r = await api("GET", `/api/zcrm/friend-requests/${encodeURIComponent(P.acc)}`); } catch (err) { el.innerHTML = `<p class="err">${esc(err.message)}</p>`; return; }
  const item = (x, kind) => `<div class="zk-row">${avatar(x.name, x.avatar, 44)}<div class="zk-main"><b>${esc(x.name || x.uid)}</b>${x.msg ? `<div class="muted">"${esc(x.msg)}"</div>` : ""}<div class="muted">${fmtDate(x.at)}${x.phone ? ` · ${esc(x.phone)}` : ""}</div></div>
    ${kind === "rec" ? `<button type="button" class="sm primary" data-accept="${esc(x.uid)}" data-name="${esc(x.name)}">Đồng ý</button>` : `<button type="button" class="sm" data-undo="${esc(x.uid)}" data-name="${esc(x.name)}">Thu hồi</button>`}
    <button type="button" class="sm ghost" data-chatuid="${esc(x.uid)}" data-name="${esc(x.name)}">${ico("send")} Nhắn tin</button></div>`;
  el.innerHTML = `<h3>Lời mời đã nhận (${r.received.length})</h3><div class="zk-list">${r.received.map((x) => item(x, "rec")).join("") || `<p class="muted zk-empty">Không có lời mời mới.</p>`}</div>
    <h3>Đã gửi, chờ đồng ý (${r.sent.length})</h3><div class="zk-list">${r.sent.map((x) => item(x, "sent")).join("") || `<p class="muted zk-empty">Không có lời mời đang chờ.</p>`}</div>`;
}

/* ----------------------------- Nhật ký liên hệ ----------------------------- */
const LOG_TYPE = { "tim-sdt": "Tìm theo SĐT", "ket-ban": "Gửi lời mời", "thu-hoi": "Thu hồi lời mời", "dong-y": "Đồng ý kết bạn", "biet-danh": "Biệt danh", "tao-nhom": "Tạo nhóm", chan: "Chặn", "bo-chan": "Bỏ chặn", "chien-dich": "Chiến dịch" };
async function logView(el) {
  const list = await api("GET", `/api/zcrm/contact-log?accountId=${encodeURIComponent(P.acc)}&limit=500`);
  el.innerHTML = `<h3>Nhật ký liên hệ</h3><table class="zs-table"><thead><tr><th>Thời gian</th><th>Loại</th><th>Liên hệ</th><th>Nội dung</th></tr></thead><tbody>
    ${list.map((x) => `<tr><td>${fmtDate(x.at)}</td><td><span class="pill">${esc(LOG_TYPE[x.type] || x.type)}</span></td><td>${esc(x.target)}</td><td class="muted">${esc(x.text)}</td></tr>`).join("") || `<tr><td colspan="4" class="muted">Chưa có hoạt động.</td></tr>`}</tbody></table>`;
}

const VIEWS = { all: ["Tất cả liên hệ", listView], friends: ["Danh sách bạn bè", listView], groups: ["Danh sách nhóm", listView], app: ["Danh bạ app", appView], requests: ["Lời mời kết bạn", requestsView], log: ["Nhật ký liên hệ", logView] };

export async function renderContacts(root) {
  const accs = zaloAccounts();
  if (!accs.length) { root.innerHTML = `<div class="card"><p>Chưa có tài khoản Zalo. Thêm ở <a href="#" data-goto="accounts">Tài khoản</a>.</p></div>`; return; }
  if (!accs.some((a) => a.id === P.acc)) P.acc = window.__acc && accs.some((a) => a.id === window.__acc) ? window.__acc : accs[0].id;
  [crm] = await Promise.all([api("GET", "/api/zcrm/state"), api("GET", `/api/zcrm/hidden/${encodeURIComponent(P.acc)}`).then((h) => { hidden = new Set(h.map((x) => x.id)); }).catch(() => { hidden = new Set(); })]);
  const ct = await store.contacts(P.acc).catch(() => ({}));
  const n = { all: (ct.friends?.length || 0) + (ct.groups?.length || 0), friends: ct.friends?.length || 0, groups: ct.groups?.length || 0 };
  root.innerHTML = `<div class="zk"><div class="zk-top"><b>Chọn tài khoản</b>${accSelect("zk-acc", P.acc)}<span class="spacer"></span>
      <button type="button" class="primary" data-find>${ico("user-plus")} Tìm liên hệ</button><button type="button" data-newgroup>${ico("users")} Tạo nhóm mới</button></div>
    <div class="zk-body"><nav class="zs-subnav">${Object.entries(VIEWS).map(([k, [l]]) => `<button type="button" class="${P.view === k ? "on" : ""}" data-view="${k}">${l}${n[k] !== undefined ? ` (${n[k]})` : ""}</button>`).join("")}</nav>
    <section class="zk-main-col" id="zk-view"></section></div></div>`;
  await VIEWS[P.view][1](root.querySelector("#zk-view"));
  bind(root);
}
function bind(root) {
  const view = root.querySelector("#zk-view");
  const redraw = () => VIEWS[P.view][1](view);
  root.onchange = (e) => {
    if (e.target.id === "zk-acc") { P.acc = e.target.value; P.page = 1; renderContacts(root); }
    if (e.target.id === "zk-tag") { P.tag = e.target.value; P.page = 1; redraw(); }
    if (e.target.id === "zk-go") { P.page = Math.max(1, Number(e.target.value) || 1); redraw(); }
  };
  root.oninput = (e) => { if (e.target.id === "zk-q") { P.q = e.target.value; P.page = 1; clearTimeout(root._t); root._t = setTimeout(async () => { await redraw(); const q = root.querySelector("#zk-q"); q?.focus(); q?.setSelectionRange(q.value.length, q.value.length); }, 250); } };
  root.onclick = async (e) => {
    const d = (k) => e.target.closest(`[data-${k}]`);
    const rows = view._rows || [];
    const byId = (id) => rows.find((x) => x.id === id);
    try {
      if (d("view")) { P.view = d("view").dataset.view; P.page = 1; P.q = ""; P.kind = "all"; return renderContacts(root); }
      if (d("kind")) { P.kind = d("kind").dataset.kind; P.page = 1; return redraw(); }
      if (d("page")) { P.page = Number(d("page").dataset.page); return redraw(); }
      if (d("find")) return addFriend({ accountId: P.acc, onOpen: openChat });
      if (d("newgroup")) return createGroup({ accountId: P.acc, onDone: () => store.forget(`ct:${P.acc}`) });
      if (d("chat")) { const x = byId(d("chat").dataset.chat); return openChat({ accountId: P.acc, id: x.id, name: x.name, avatar: x.avatar, group: x.group, phone: x.phone }); }
      if (d("chatuid")) return openChat({ accountId: P.acc, id: d("chatuid").dataset.chatuid, name: d("chatuid").dataset.name, group: false, stranger: true });
      if (d("alias")) { const x = byId(d("alias").dataset.alias); return alias({ accountId: P.acc, uid: x.id, name: x.alias || x.name, onDone: () => renderContacts(root) }); }
      if (d("tags")) { const x = byId(d("tags").dataset.tags); return assignTags({ key: `${P.acc}|${x.id}`, name: x.name, onDone: (tags) => { crm.threadTags[`${P.acc}|${x.id}`] = tags; redraw(); } }); }
      if (d("csync")) { toast("Đang lấy danh bạ từ Zalo…", "info"); const r = await api("POST", `/api/inbox/zalo-contacts/${encodeURIComponent(P.acc)}`); store.forget(`ct:${P.acc}`); toast(`Đã đồng bộ ${r.friends} bạn bè, ${r.groups} nhóm`, "ok"); return renderContacts(root); }
      if (d("appnew")) return appContactForm(null, redraw);
      if (d("appedit")) return appContactForm(view._app.find((c) => c.id === d("appedit").dataset.appedit), redraw);
      if (d("appdel") && confirm("Xoá liên hệ này?")) { await api("DELETE", `/api/zcrm/contacts/${d("appdel").dataset.appdel}`); return redraw(); }
      if (d("findphone")) return addFriend({ accountId: P.acc, phone: d("findphone").dataset.findphone, onOpen: openChat });
      if (d("accept")) { await api("POST", "/api/zcrm/friend-accept", { accountId: P.acc, uid: d("accept").dataset.accept, name: d("accept").dataset.name }); toast("Đã đồng ý kết bạn", "ok"); return redraw(); }
      if (d("undo") && confirm("Thu hồi lời mời này?")) { await api("POST", "/api/zcrm/friend-undo", { accountId: P.acc, uid: d("undo").dataset.undo, name: d("undo").dataset.name }); toast("Đã thu hồi", "ok"); return redraw(); }
    } catch (err) { toast(err.message, "bad"); }
  };
}
