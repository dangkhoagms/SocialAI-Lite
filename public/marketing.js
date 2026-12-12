/* Săn nhóm: tìm nhóm theo từ khoá, xin vào nhóm, quét bài theo từ khoá. */
const { state, $, api, esc, toast } = window.__app;

const TABS = ["mk-groups"];
const fbAccounts = () => state.accounts.filter((a) => a.platform === "facebook");
const accName = (aid) => state.accounts.find((a) => a.id === aid)?.label || "tài khoản đã xoá";
const accGone = (aid) => !state.accounts.some((a) => a.id === aid);
/** Chọn trang cá nhân (tài khoản Facebook) sẽ xin vào nhóm — mặc định tài khoản đã tìm nhóm nếu còn dùng được. */
const accOk = (a) => a.status !== "bad" && !a.pool?.resting && a.pool?.role !== "read";
const joinAccPick = (j) => {
  const fbs = fbAccounts();
  const def = fbs.find((a) => a.id === j.accountId && accOk(a)) || fbs.find(accOk) || fbs[0];
  const note = (a) => (a.status === "bad" ? " — đang bị đăng xuất" : a.pool?.resting ? " — đang nghỉ" : a.pool?.role === "read" ? " — chỉ đọc" : "");
  // Mỗi tài khoản: trang cá nhân + các trang (fanpage) của tài khoản đó. Giá trị "tàiKhoản|idTrang".
  return fbs.length ? `<label class="muted">Tham gia bằng <select class="gj-acc" aria-label="Trang cá nhân hoặc trang sẽ xin vào nhóm">${fbs.map((a) => `<optgroup label="${esc(a.label)}${note(a)}"><option value="${esc(a.id)}|" ${a.id === def?.id ? "selected" : ""}>${esc(a.profileName || a.label)} (trang cá nhân)${note(a)}</option>${(a.pages || []).map((p) => `<option value="${esc(a.id)}|${esc(p.id)}">Trang: ${esc(p.name)}</option>`).join("")}</optgroup>`).join("")}</select></label>`
    : `<span class="muted">Chưa có tài khoản Facebook nào — thêm ở mục Tài khoản để tham gia.</span>`;
};
const fmt = (iso) => (iso ? new Date(iso).toLocaleString("vi-VN", { hour: "2-digit", minute: "2-digit", day: "2-digit", month: "2-digit" }) : "—");
const lines = (s) => String(s || "").split("\n").map((x) => x.trim()).filter(Boolean);
const stats = (items) => `<div class="mk-stats">${items.map(([label, value, tone]) => `<div class="card mk-stat ${tone || ""}"><div class="stat-label">${esc(label)}</div><div class="mk-num">${esc(String(value))}</div></div>`).join("")}</div>`;
const top = (desc, btn) => `<div class="cp-top"><p class="muted">${desc}</p>${btn || ""}</div>`;
const err = (root, e) => { root.innerHTML = `<div class="alert err">${esc(e.message)}</div>`; };
const accSelect = (idAttr, val) => `<select id="${idAttr}">${fbAccounts().map((a) => `<option value="${a.id}" ${a.id === val ? "selected" : ""}>${esc(a.label)}</option>`).join("")}</select>`;
let current = "";
let pollTimer = null;

async function act(fn, okMsg) {
  try { const r = await fn(); if (okMsg) toast(okMsg, "ok"); return r; } catch (e) { toast(e.message, "bad"); return null; }
}

/** Group picker shared by the rotation editor and keyword scan. Returns { picked, load } */
function groupPicker(m, accSel, initial = []) {
  const picked = new Map(initial.map((g) => [g.id, g]));
  let groups = [], meta = {};
  const box = $(".mk-gbox", m), q = $(".mk-gq", m), count = $(".mk-gc", m);
  const badge = (gid) => {
    const a = meta[gid]?.approval;
    return a === "required" ? `<em class="mk-tag warn" title="${esc(meta[gid].why || "")}">cần duyệt</em>` : a === "instant" ? `<em class="mk-tag ok">đăng ngay</em>` : "";
  };
  const draw = () => {
    const s = q.value.toLowerCase();
    count.textContent = picked.size ? `${picked.size} đã chọn` : "";
    box.innerHTML = groups.filter((g) => !s || g.name.toLowerCase().includes(s)).map((g) =>
      `<label class="ce-g"><input type="checkbox" data-g='${esc(JSON.stringify({ id: g.id, name: g.name }))}' ${picked.has(g.id) ? "checked" : ""}/>${g.picture ? `<img src="${esc(g.picture)}" alt=""/>` : ""}<span>${esc(g.name)}</span>${badge(g.id)}</label>`).join("") || `<span class="muted">Không có nhóm. Vào Tài khoản để tải danh sách nhóm.</span>`;
  };
  const load = async (fresh) => {
    box.innerHTML = `<span class="spin"></span> <span class="muted">đang đọc nhóm…</span>`;
    try {
      const base = `/api/accounts/${accSel.value}/groups`;
      let d = await api("GET", base + "?cached=1");
      if (fresh || !(d.groups || []).length) d = await api("GET", base);
      groups = d.groups || [];
      meta = await api("GET", `/api/mk/approvals/${accSel.value}`).catch(() => ({}));
      for (const g of picked.values()) if (!groups.some((x) => x.id === g.id)) groups.unshift(g);
    } catch (e) { groups = [...picked.values()]; box.innerHTML = `<span class="bad-t">${esc(e.message)}</span>`; return; }
    draw();
  };
  q.oninput = draw;
  box.onchange = (e) => {
    const g = e.target.dataset.g && JSON.parse(e.target.dataset.g);
    if (!g) return;
    e.target.checked ? picked.set(g.id, g) : picked.delete(g.id);
    count.textContent = picked.size ? `${picked.size} đã chọn` : "";
  };
  $(".mk-gall", m).onclick = () => { for (const g of groups) if (meta[g.id]?.approval !== "required") picked.set(g.id, { id: g.id, name: g.name }); draw(); };
  $(".mk-gnone", m).onclick = () => { picked.clear(); draw(); };
  const chk = $(".mk-gcheck", m);
  if (chk) chk.onclick = async () => {
    if (!picked.size) return toast("Chọn nhóm trước rồi bấm kiểm tra", "bad");
    await act(() => api("POST", "/api/mk/approvals", { accountId: accSel.value, groupIds: [...picked.keys()] }), `Đang kiểm ${picked.size} nhóm ngầm, mất khoảng ${Math.ceil(picked.size * 12 / 60)} phút. Mở lại trang này để xem nhãn.`);
  };
  accSel.addEventListener("change", () => { picked.clear(); load(); });
  return { picked, load, refresh: () => load(true) };
}

const groupField = (label, withCheck) => `<div class="field"><span>${label} <b class="mk-gc"></b></span>
  <div class="mk-grow"><input class="mk-gq" placeholder="Tìm nhóm…"/><button type="button" class="ghost sm mk-gall">Chọn hết (trừ nhóm cần duyệt)</button><button type="button" class="ghost sm mk-gnone">Bỏ chọn</button>${withCheck ? `<button type="button" class="ghost sm mk-gcheck">Kiểm tra nhóm cần duyệt</button>` : ""}</div>
  <div class="ce-groups mk-gbox"><span class="spin"></span></div></div>`;

/* ───────────────────────── 4. group hunting ───────────────────────── */

let gsView = "search";

const JOIN_TAG = { joined: ["ok", "đã tham gia"], pending: ["warn", "chờ admin duyệt"], questions: ["warn", "có câu hỏi · chờ duyệt ở Tổng quan"], queued: ["", "đang xin vào…"], failed: ["bad", "lỗi"], open: ["", "có nút tham gia (thử)"] };
const canJoin = (g) => !g.joined && !["pending", "queued", "joined"].includes(g.joinState);
function groupCard(g, accId) {
  const st = g.joined ? "joined" : g.joinState;
  const [cls, label] = JOIN_TAG[st] || ["", "chưa tham gia"];
  return `<div class="mk-group" data-gid="${esc(g.id)}">
    <div class="mk-group-h">${canJoin(g) ? `<input type="checkbox" class="gj-pick" data-gid="${esc(g.id)}" data-url="${esc(g.url)}" aria-label="Chọn nhóm"/>` : ""}<a href="${esc(g.url)}" target="_blank" rel="noopener"><b>${esc(g.name)}</b></a></div>
    <span class="muted">${esc(g.meta || "")}</span>
    <div class="mk-group-f"><em class="mk-tag ${cls}" ${g.joinError ? `title="${esc(g.joinError)}"` : ""}>${label}${st && g.joinAsName ? ` · bằng trang ${esc(g.joinAsName)}` : g.joinAcc && g.joinAcc !== accId && st ? ` · bằng ${esc(accName(g.joinAcc))}` : ""}</em>${g.approval === "required" ? `<em class="mk-tag warn">bài cần duyệt</em>` : ""}
    ${canJoin(g) ? `<button class="sm gj-one" data-acc="${esc(accId)}" data-gid="${esc(g.id)}" data-url="${esc(g.url)}">Tham gia</button>` : ""}</div>
    ${g.joinError ? `<div class="muted mk-err">${esc(g.joinError)}</div>` : ""}
  </div>`;
}
async function joinGroups(root, who, groups, jobId = "") {
  const [accountId, actAs = ""] = String(who || "").split("|");
  if (!accountId) return toast("Chọn tài khoản Facebook để tham gia nhóm", "bad");
  if (await act(() => api("POST", "/api/mk/groups/join", { accountId, actAs, groups, jobId }), `Đã xếp lịch xin vào ${groups.length} nhóm${actAs ? " bằng trang" : ""}, chạy ngầm`)) renderGroups(root);
}


async function renderGroups(root) {
  let jobs;
  try { jobs = await api("GET", "/api/mk/groupscans"); } catch (e) { return err(root, e); }
  // "Tài khoản đang xem" ở thanh bên: chỉ lượt săn/quét của tài khoản đó, ô Tài khoản chọn sẵn nó.
  const acc = window.__acc || "";
  if (acc) jobs = jobs.filter((j) => j.accountId === acc);
  const fbs = fbAccounts();
  const searches = jobs.filter((j) => j.kind === "search"), scans = jobs.filter((j) => j.kind === "scan");
  const hits = scans.reduce((n, j) => n + j.items.length, 0);
  root.innerHTML = `
    ${top("Tìm nhóm mới theo từ khoá, hoặc đọc bài mới trong các nhóm bạn đã vào để bắt người đang hỏi mua (“cần mua”, “báo giá”…).", "")}
    ${stats([["Lượt tìm nhóm", searches.length], ["Nhóm tìm được", searches.reduce((n, j) => n + j.items.length, 0)], ["Bài khớp từ khoá", hits, hits ? "warn" : ""]])}
    <div class="seg mk-seg"><button data-v="search" class="${gsView === "search" ? "on" : ""}">Săn nhóm</button><button data-v="scan" class="${gsView === "scan" ? "on" : ""}">Quét bài theo từ khoá</button></div>
    <div class="card mk-form" id="mk-gs-form"></div>
    <div id="mk-gs-res"></div>`;
  const form = $("#mk-gs-form", root);
  if (!fbs.length) form.innerHTML = `<div class="muted">Cần thêm một tài khoản Facebook trước.</div>`;
  else if (gsView === "search") {
    form.innerHTML = `<div class="mk-grow"><label class="field grow"><span>Từ khoá nhóm</span><input id="gs-q" placeholder="VD: mua bán đồ cũ Hà Nội"/></label><label class="field"><span>Tài khoản</span>${accSelect("gs-acc", acc)}</label><button class="primary sm" id="gs-go">Tìm nhóm</button></div>`;
    $("#gs-go", form).onclick = async () => { if (await act(() => api("POST", "/api/mk/groupsearch", { accountId: $("#gs-acc", form).value, q: $("#gs-q", form).value }), "Đang tìm, mất khoảng 30–60 giây")) renderGroups(root); };
    $("#gs-q", form).onkeydown = (e) => { if (e.key === "Enter") $("#gs-go", form).click(); };
  } else {
    form.innerHTML = `<div class="row2"><label class="field"><span>Tài khoản</span>${accSelect("gk-acc", acc)}</label><label class="field"><span>Từ khoá (mỗi dòng một từ, không phân biệt dấu)</span><textarea id="gk-kw" rows="2">cần mua\nbáo giá\nai bán</textarea></label></div>${groupField("Nhóm sẽ quét (tối đa 20)", false)}<div class="cp-f"><div class="spacer"></div><button class="primary sm" id="gk-go">Quét bài</button></div>`;
    const gp = groupPicker(form, $("#gk-acc", form), []);
    gp.load();
    $("#gk-go", form).onclick = async () => { if (await act(() => api("POST", "/api/mk/keywordscan", { accountId: $("#gk-acc", form).value, groups: [...gp.picked.values()], keywords: lines($("#gk-kw", form).value) }), "Đang quét ngầm, mỗi nhóm mất khoảng 30 giây")) renderGroups(root); };
  }
  const res = $("#mk-gs-res", root);
  const mine = gsView === "search" ? searches : scans;
  res.innerHTML = mine.slice(0, 8).map((j) => `<section class="card mk-job" data-job="${esc(j.id)}">
    <div class="mk-lead-h"><b>${esc(j.q)}</b><span class="muted">${fmt(j.at)} · ${esc(accName(j.accountId))}${j.groups ? ` · ${j.groups.length} nhóm` : ""}</span>${j.status === "running" ? `<span class="pill s-publishing"><span class="spin"></span> đang chạy${j.groups ? ` ${j.progress}/${j.groups.length}` : ""}</span>` : j.status === "failed" ? `<span class="pill bad">lỗi</span>` : `<span class="pill s-published">${j.items.length} kết quả</span>`}</div>
    ${j.error ? `<div class="alert err">${esc(j.error)}</div>` : ""}${(j.errors || []).length ? `<div class="muted">${j.errors.map(esc).join("<br/>")}</div>` : ""}
    ${j.kind === "search" ? (j.items.length ? `${j.items.some(canJoin) ? `<div class="mk-join-bar"><label><input type="checkbox" class="gj-all"/> Chọn tất cả nhóm chưa vào</label>${joinAccPick(j)}<span class="muted">Mỗi tài khoản tối đa 10 nhóm/ngày, cách nhau ~1 phút</span><button class="sm primary gj-many" data-acc="${esc(j.accountId)}" disabled>Tham gia nhóm đã chọn</button></div>` : ""}<div class="mk-groups">${j.items.map((g) => groupCard(g, j.accountId)).join("")}</div>` : "")
      : (j.items.length ? `<div class="mk-table-wrap"><table class="mk-table"><thead><tr><th>Nhóm</th><th>Người đăng</th><th>Nội dung</th><th>Từ khớp</th><th></th></tr></thead><tbody>${j.items.map((p) => `<tr><td>${esc(p.group)}</td><td>${esc(p.author || "")}${p.phone ? `<div class="muted"><svg class="ico" aria-hidden="true"><use href="/icons.svg#i-phone"/></svg> ${esc(p.phone)}</div>` : ""}</td><td class="mk-txt">${esc(p.text)}</td><td>${p.hit.map((h) => `<span class="tag">${esc(h)}</span>`).join(" ")}</td><td><a href="${esc(p.url)}" target="_blank" rel="noopener">mở bài</a></td></tr>`).join("")}</tbody></table></div>` : (j.status === "done" ? `<div class="muted">Không có bài nào khớp.</div>` : ""))}
  </section>`).join("");
  root.querySelector(".mk-seg").onclick = (e) => { const b = e.target.closest("button"); if (b) { gsView = b.dataset.v; renderGroups(root); } };
  res.onclick = (e) => {
    // Tài khoản của lượt săn đã xoá → dùng tài khoản chọn ở ô "Tham gia bằng".
    const accOf = (b) => { const sec = b.closest(".mk-job"); const pick = sec?.querySelector(".gj-acc"); return [pick ? pick.value : (accGone(b.dataset.acc) ? "" : b.dataset.acc), sec?.dataset.job || ""]; };
    const one = e.target.closest(".gj-one");
    if (one) { const [acc, job] = accOf(one); if (!acc) return toast("Chọn tài khoản Facebook để tham gia nhóm", "bad"); one.disabled = true; return joinGroups(root, acc, [{ id: one.dataset.gid, url: one.dataset.url }], job); }
    const many = e.target.closest(".gj-many");
    if (many) {
      const sec = many.closest(".mk-job");
      const picked = [...sec.querySelectorAll(".gj-pick:checked")].map((x) => ({ id: x.dataset.gid, url: x.dataset.url }));
      const [acc, job] = accOf(many);
      if (picked.length && acc) { many.disabled = true; joinGroups(root, acc, picked, job); }
      else if (!acc) toast("Chọn tài khoản Facebook để tham gia nhóm", "bad");
    }
  };
  res.onchange = (e) => {
    const sec = e.target.closest(".mk-job");
    if (!sec) return;
    if (e.target.matches(".gj-all")) sec.querySelectorAll(".gj-pick").forEach((x) => (x.checked = e.target.checked));
    const n = sec.querySelectorAll(".gj-pick:checked").length;
    const btn = sec.querySelector(".gj-many");
    if (btn) { btn.disabled = !n; btn.textContent = n ? `Tham gia ${n} nhóm đã chọn` : "Tham gia nhóm đã chọn"; }
  };
  return jobs.some((j) => j.status === "running");
}

/* ───────────────────────── wiring ───────────────────────── */

const RENDER = { "mk-groups": renderGroups };

async function refresh() {
  if (!current) return;
  const root = $(`#${current}-root`);
  if (!root || document.querySelector("#modal-host.open")) return;
  await RENDER[current](root);
}


window.addEventListener("accchange", () => { if (current) refresh(); });
window.__marketing = {
  onTab(tab) {
    clearInterval(pollTimer);
    current = TABS.includes(tab) ? tab : "";
    if (!current) return;
    refresh();
    // Keep progress live while a tab is open (skipped while a dialog is open or a reply is being typed).
    pollTimer = setInterval(() => { if (!document.activeElement?.matches("textarea, input")) refresh(); }, 20_000);
  },
};
