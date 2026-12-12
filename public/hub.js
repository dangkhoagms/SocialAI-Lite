/**
 * Bàn trực: công tắc chế độ chăm sóc + hàng chờ duyệt.
 *
 * Hàng chờ hiện ở hai nơi: cột giữa trang Tổng quan (#desk-queue) và tab Chờ duyệt
 * (#duyet-root, có thêm "Duyệt tất cả"). Nháp AI hiển thị giống bong bóng tin nhắn /
 * bình luận / bài đăng thật để người duyệt thấy đúng cái sẽ được gửi.
 * Phím tắt: A duyệt, E sửa, X bỏ, J/K chuyển nháp; trong ô sửa: Ctrl/⌘+Enter duyệt, Esc thoát.
 */
const { $, $$, api, esc, toast } = window.__app;

const HINT = {
  tay: "Bạn tự trả lời và đăng. AI không soạn sẵn, không gửi gì.",
  duyet: "AI soạn sẵn câu trả lời, bài, tin chăm khách. Không gì được gửi khi bạn chưa bấm Duyệt.",
  "tu-dong": "AI tự trả lời và gửi trong giới hạn mỗi ngày ở Trợ lý AI. Bạn vẫn xem lại được ở Nhật ký.",
};
const KIND = { agent: "Trợ lý AI", post: "Bài viết", outreach: "Chăm khách", inbox: "Hộp thư", join: "Xin vào nhóm" };
// Câu hỏi đòi thông tin riêng: AI để trống, bạn tự điền (khớp isSensitiveQuestion ở server).
const SENSITIVE = /(số điện thoại|sđt|sdt|điện thoại|phone|zalo|email|e-mail|gmail|địa chỉ nhà|cccd|cmnd|căn cước|số tài khoản|password|mật khẩu)/i;
const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

let mode = "duyet";
let modeLabel = "";
let items = [];
let allItems = [];
// Lọc theo nền tảng rồi theo "Tài khoản đang xem": như chọn chi nhánh, nháp không thuộc tài khoản đó thì ẩn.
// Mục không có trường accountId (server cũ chưa khởi động lại) thì vẫn hiện, khỏi mất nháp.
const ofAcc = (x, acc) => !("accountId" in x) || x.accountId === acc || (x.accountIds || []).includes(acc);
const byPf = (list) => {
  const pf = window.__pf, acc = window.__acc || "";
  return list.filter((x) => (!pf || !x.platform || x.platform === pf) && (!acc || ofAcc(x, acc)));
};
let current = 0;
let namePrefix = "desk";

/* --------------------------- chế độ chăm sóc --------------------------- */
const care = document.createElement("div");
care.className = "care";
care.innerHTML = `<span class="care-label" id="care-label">Chế độ</span>
  <div class="care-seg" role="radiogroup" aria-labelledby="care-label">
    <button type="button" data-mode="tay" role="radio">Tự tay</button>
    <button type="button" data-mode="duyet" role="radio">AI soạn, tôi duyệt</button>
    <button type="button" data-mode="tu-dong" role="radio">AI tự làm</button>
  </div>`;
if (document.body.dataset.edition !== "sale") $("#btn-compose").before(care); // bản sale: không có chế độ, luôn tự tay

function paintCare() {
  $$(".care-seg button", care).forEach((b) => {
    const on = b.dataset.mode === mode;
    b.classList.toggle("on", on);
    b.setAttribute("aria-checked", on);
    b.title = HINT[b.dataset.mode];
  });
  care.dataset.mode = mode;
}
care.onclick = async (e) => {
  const b = e.target.closest("button[data-mode]");
  if (!b || b.dataset.mode === mode) return;
  try {
    const r = await api("POST", "/api/cham-soc", { mode: b.dataset.mode });
    mode = r.mode;
    paintCare();
    toast(`Đã chuyển sang "${r.label}". ${HINT[mode]}`, "ok");
    load();
  } catch (err) {
    toast(err.message, "bad");
  }
};

/* ------------------------------ hiển thị ------------------------------ */
const roots = () => [$("#desk-queue"), $("#duyet-root")];
const activeTab = () => $(".tab.active")?.dataset.tab;
const visibleRoot = () => (activeTab() === "duyet" ? $("#duyet-root") : activeTab() === "overview" ? $("#desk-queue") : null);

function when(at) {
  if (!at) return "";
  const d = new Date(at);
  if (Number.isNaN(+d)) return "";
  const today = new Date().toDateString() === d.toDateString();
  return today ? d.toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" }) : d.toLocaleDateString("vi-VN", { day: "2-digit", month: "2-digit" });
}
const rows = (t) => Math.min(10, Math.max(2, Math.ceil(String(t || "").length / 70) + String(t || "").split("\n").length - 1));
const editor = (x, cls) => `<textarea class="dy-edit ${cls}" id="dy-${esc(x.id)}" rows="${rows(x.text)}" aria-label="Nội dung nháp — sửa trước khi duyệt">${esc(x.text)}</textarea>`;

function joinForm(x) {
  const ans = x.answers || [];
  const qs = (x.form || []).map((q, k) => {
    const a = ans[k];
    const head = `<div class="jq-q">${esc(q.question || `Câu ${k + 1}`)}${q.required ? ' <span class="jq-req">bắt buộc</span>' : ""}</div>`;
    if (q.type === "rules") return `<label class="jq-rules"><input type="checkbox" data-q="${k}" ${a !== false ? "checked" : ""}> ${esc(q.question || "Đồng ý với quy tắc nhóm")}</label>`;
    if (q.type === "radio") return `<div class="jq-item">${head}<div class="jq-opts">${q.options.map((o) => `<label><input type="radio" name="jq-${namePrefix}-${esc(x.id)}-${k}" data-q="${k}" value="${esc(o)}" ${o === a ? "checked" : ""}> ${esc(o)}</label>`).join("")}</div></div>`;
    if (q.type === "checkbox") return `<div class="jq-item">${head}<div class="jq-opts">${q.options.map((o) => `<label><input type="checkbox" data-q="${k}" value="${esc(o)}" ${(Array.isArray(a) ? a : []).includes(o) ? "checked" : ""}> ${esc(o)}</label>`).join("")}</div></div>`;
    const warn = SENSITIVE.test(q.question) ? `<p class="jq-warn">Câu này hỏi thông tin riêng: AI để trống, bạn tự điền nếu muốn.</p>` : "";
    return `<div class="jq-item">${head}${warn}<div class="bb out"><textarea class="dy-edit" data-q="${k}" rows="${rows(a)}" aria-label="Trả lời: ${esc(q.question)}">${esc(a || "")}</textarea></div></div>`;
  }).join("");
  const err = x.error ? `<p class="alert warn sm">${esc(x.error)}. Bạn có thể tự điền rồi duyệt.</p>` : "";
  return `${x.note ? `<p class="ctx">${esc(x.note)}</p>` : ""}${err}<div class="jq">${qs || `<p class="ctx">Hộp xác nhận không có câu hỏi.</p>`}</div>`;
}

function body(x) {
  if (x.kind === "join") return joinForm(x);
  const editable = !(x.kind === "agent" && !/^".*"$/.test(x.text) && x.title !== "Trả lời khách");
  if (x.kind === "inbox") {
    const said = String(x.note || "").replace(/^Khách:\s*/, "");
    return `<div class="thread">
      <div class="bb in"><span class="who">${esc(String(x.title).split("·").pop().trim() || "Khách")}</span>${esc(said)}</div>
      <div class="bb out">${editor(x, "")}</div></div>`;
  }
  if (x.kind === "outreach") {
    return `<div class="thread">${x.note ? `<p class="ctx">Trong nhóm ${esc(x.note)}</p>` : ""}<div class="bb out">${editor(x, "")}</div></div>`;
  }
  if (x.kind === "post") {
    return `<div class="post-pv"><div class="post-h"><span class="av" aria-hidden="true"></span><div><b>Bài đăng của bạn</b><small>${esc(x.note || "")}</small></div></div>${editor(x, "post-t")}</div>`;
  }
  // Trợ lý AI: bình luận vào bài trong group thì hiện bài gốc + bong bóng bình luận.
  const m = /bài:\s*(.*)$/s.exec(x.note || "");
  if (m && editable) {
    const where = String(x.note).split("· bài:")[0].trim();
    return `<div class="thread"><blockquote class="src"><small>${esc(where)}</small>${esc(m[1])}</blockquote>
      <div class="bb cmt"><span class="who">Bạn bình luận</span>${editor(x, "")}</div></div>`;
  }
  return `${x.note ? `<p class="ctx">${esc(x.note)}</p>` : ""}${editable ? `<div class="bb out">${editor(x, "")}</div>` : `<div class="action-text">${esc(x.text)}</div>`}`;
}

function card(x, i) {
  const hasEdit = /<textarea/.test(body(x));
  return `<article class="q-item k-${esc(x.kind)}${i === current ? " current" : ""}" data-id="${esc(x.id)}" tabindex="-1" aria-label="${esc(KIND[x.kind] || x.kind)}: ${esc(x.title)}">
    <header class="q-meta"><span class="q-kind">${esc(KIND[x.kind] || x.kind)}</span><b>${esc(x.title)}</b><time>${when(x.at)}</time>${x.url ? `<a href="${esc(x.url)}" target="_blank" rel="noopener">${x.kind === "join" ? "Mở nhóm" : "Mở bài"}</a>` : ""}</header>
    ${body(x)}
    <footer class="q-act">
      <button type="button" class="ghost sm" data-a="bo">Bỏ <kbd>X</kbd></button>
      ${hasEdit ? `<button type="button" class="sm" data-a="edit">Sửa <kbd>E</kbd></button>` : ""}
      <button type="button" class="primary sm" data-a="ok">Duyệt <kbd>A</kbd></button>
    </footer>
    <div class="stamp" aria-hidden="true">Đã duyệt</div>
  </article>`;
}

function emptyText() {
  const base = "Không có gì chờ duyệt. Khi AI soạn câu trả lời, bài viết hay tin chăm khách, chúng sẽ hiện ở đây trước khi gửi.";
  if (mode === "tu-dong") return `${base}<br><span class="muted">Đang ở chế độ <b>AI tự làm</b>: AI gửi thẳng, không qua hàng chờ. Chọn “AI soạn, tôi duyệt” ở thanh trên nếu muốn xem trước.</span>`;
  if (document.body.dataset.edition === "sale") return base; // bản sale: không có chế độ
  if (mode === "tay") return `${base}<br><span class="muted">Đang ở chế độ <b>Tự tay</b>: AI không soạn sẵn.</span>`;
  return base;
}

function paint() {
  current = Math.min(current, Math.max(0, items.length - 1));
  // Hàng chờ vẽ ở hai nơi: mỗi bản cần tên nhóm radio riêng, kẻo hai bản giành nhau ô đã chọn.
  const list = (where) => {
    namePrefix = where;
    return items.length ? `<div class="q-list">${items.map(card).join("")}</div>` : `<div class="empty big q-empty">${emptyText()}</div>`;
  };
  const head = `<div class="q-head"><div><h2>${esc(modeLabel || "Chờ duyệt")}</h2><p>${esc(HINT[mode] || "")}</p></div>
    ${items.length > 1 ? `<button type="button" class="sm" id="dy-all">Duyệt tất cả (${items.length})</button>` : ""}</div>`;
  const [desk, full] = roots();
  if (desk) desk.innerHTML = list("desk");
  if (full) full.innerHTML = head + list("full");
  const c = $("#desk-count");
  if (c) c.textContent = items.length ? items.length : "";
  const badge = $("#badge-duyet");
  if (badge) { badge.textContent = items.length; badge.hidden = !items.length; }
}

let loading = null;
async function load() {
  // Đang gõ trong ô sửa thì không vẽ lại, kẻo mất chữ.
  if (document.activeElement?.classList.contains("dy-edit")) return;
  if (loading) return loading;
  loading = (async () => {
    try {
      const r = await api("GET", "/api/duyet");
      allItems = r.items || [];
      items = byPf(allItems);
      mode = r.mode;
      modeLabel = r.label;
      paintCare();
      paint();
    } catch (err) {
      for (const r of roots()) if (r) r.innerHTML = `<div class="alert err">Không tải được hàng chờ duyệt: ${esc(err.message)}. Bấm làm mới ở thanh trên để thử lại.</div>`;
    } finally { loading = null; }
  })();
  return loading;
}

/* ------------------------------ thao tác ------------------------------ */
// Nội dung gửi kèm khi duyệt: câu trả lời từng câu hỏi (xin vào nhóm) hoặc chữ đã sửa.
function payload(el) {
  const qs = $$("[data-q]", el);
  if (qs.length) {
    const answers = [];
    for (const inp of qs) {
      const k = +inp.dataset.q;
      if (inp.type === "radio") { if (inp.checked) answers[k] = inp.value; else answers[k] ??= ""; }
      else if (inp.type === "checkbox" && inp.closest(".jq-rules")) answers[k] = inp.checked;
      else if (inp.type === "checkbox") { answers[k] ||= []; if (inp.checked) answers[k].push(inp.value); }
      else answers[k] = inp.value;
    }
    return { answers };
  }
  const ta = $("textarea", el);
  return ta ? { text: ta.value } : {};
}

async function decide(el, a) {
  const id = el.dataset.id;
  const btns = $$("button", el);
  btns.forEach((b) => (b.disabled = true));
  try {
    // Node giữ nguyên dấu ":" đã mã hoá trong pathname; ID duyệt chiến dịch có dạng "ag:".
    const approvalId = encodeURIComponent(id).replace(/%3A/gi, ":");
    await api("POST", `/api/duyet/${approvalId}/${a}`, a === "ok" ? payload(el) : {});
  } catch (err) {
    toast(err.message, "bad");
    btns.forEach((b) => (b.disabled = false));
    return false;
  }
  // Chuyển động tự động duy nhất của app: dấu "Đã duyệt" rồi thẻ trượt đi.
  const idx = items.findIndex((x) => x.id === id);
  if (!reduced()) {
    el.classList.add(a === "ok" ? "approved" : "skipped");
    await new Promise((r) => setTimeout(r, a === "ok" ? 650 : 200));
    el.classList.add("leaving");
    await new Promise((r) => setTimeout(r, 220));
  }
  items = items.filter((x) => x.id !== id);
  current = Math.max(0, Math.min(idx, items.length - 1));
  paint();
  focusCurrent();
  return true;
}

function focusCurrent() {
  const root = visibleRoot();
  if (!root) return;
  const els = $$(".q-item", root);
  els.forEach((e, i) => e.classList.toggle("current", i === current));
  const el = els[current];
  if (el && !el.contains(document.activeElement)) el.focus({ preventScroll: true });
  el?.scrollIntoView({ block: "nearest", behavior: reduced() ? "auto" : "smooth" });
}
function editCurrent(el) {
  const ta = el && $("textarea", el);
  if (!ta) return;
  ta.focus();
  ta.setSelectionRange(ta.value.length, ta.value.length);
}

document.addEventListener("click", async (e) => {
  if (e.target.id === "dy-all") {
    e.target.disabled = true;
    let n = 0;
    for (const el of $$("#duyet-root .q-item")) {
      try {
        await api("POST", `/api/duyet/${encodeURIComponent(el.dataset.id).replace(/%3A/gi, ":")}/ok`, payload(el));
        n++;
      } catch (err) { toast(err.message, "bad"); }
    }
    toast(`Đã duyệt ${n} mục`, "ok");
    return load();
  }
  const b = e.target.closest(".q-item button[data-a]");
  if (!b) {
    const art = e.target.closest(".q-item");
    if (art) { current = $$(".q-item", art.parentElement).indexOf(art); $$(".q-item", art.parentElement).forEach((x) => x.classList.toggle("current", x === art)); }
    return;
  }
  const el = b.closest(".q-item");
  current = $$(".q-item", el.parentElement).indexOf(el);
  if (b.dataset.a === "edit") return editCurrent(el);
  if (await decide(el, b.dataset.a)) toast(b.dataset.a === "ok" ? "Đã duyệt" : "Đã bỏ qua", "ok");
});

document.addEventListener("keydown", async (e) => {
  const root = visibleRoot();
  if (!root || $("#modal-host.open") || e.metaKey && e.key !== "Enter" || e.altKey) return;
  const t = e.target;
  if (t.classList?.contains("dy-edit")) {
    const el = t.closest(".q-item");
    if (e.key === "Escape") { e.preventDefault(); el.focus(); }
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); if (await decide(el, "ok")) toast("Đã duyệt", "ok"); }
    return;
  }
  if (e.ctrlKey || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable) return;
  const els = $$(".q-item", root);
  if (!els.length) return;
  const el = els[current];
  const k = e.key.toLowerCase();
  if (k === "j" || k === "k") {
    e.preventDefault();
    current = Math.max(0, Math.min(els.length - 1, current + (k === "j" ? 1 : -1)));
    focusCurrent();
  } else if (k === "a" && el) {
    e.preventDefault();
    if (await decide(el, "ok")) toast("Đã duyệt", "ok");
  } else if (k === "x" && el) {
    e.preventDefault();
    if (await decide(el, "bo")) toast("Đã bỏ qua", "ok");
  } else if (k === "e" && el) {
    e.preventDefault();
    editCurrent(el);
  }
});

/* ------------------------------ làm mới ------------------------------ */
let lastTab = activeTab();
new MutationObserver(() => {
  const t = activeTab();
  if (t === lastTab) return;
  lastTab = t;
  if (t === "overview" || t === "duyet") load();
}).observe($(".main"), { subtree: true, attributes: true, attributeFilter: ["class"] });
$("#btn-refresh").addEventListener("click", () => load());

paintCare();
load();
setInterval(load, 30_000);

window.__queue = { load };
window.addEventListener("pfchange", () => { items = byPf(allItems); current = 0; paint(); });
window.addEventListener("accchange", () => { items = byPf(allItems); current = 0; paint(); });
