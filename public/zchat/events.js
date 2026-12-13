/* Sự kiện nhập liệu của khung chat: gõ, phím tắt, đổi lựa chọn, gửi form, theo dõi đồng bộ. */
const { $, api, toast } = window.__app;
import { grow } from "./util.js";
import { S, threads, current } from "./state.js";
import { listHtml, contactsHtml } from "./views-list.js";
import { popHtml } from "./views-chat.js";
import { paint, keepDraft } from "./render.js";
import { send, applyTemplate } from "./compose.js";

export function onInput(e) {
  if (e.target.id === "zc-input") {
    const key = S.newChat && !threads().some((x) => x.key === S.sel) ? S.newChat.key : S.sel;
    S.drafts[key] = e.target.value; grow(e.target);
    // Gõ "/" ở đầu ô soạn → hiện danh sách tin nhắn mẫu.
    const m = e.target.value.match(/^\/(\S*)$/);
    const want = m ? { type: "tpl", q: m[1] } : null;
    if (want || S.pop?.type === "tpl") {
      const was = JSON.stringify(S.pop);
      S.pop = want || (S.pop?.type === "tpl" && !m ? null : S.pop);
      if (JSON.stringify(S.pop) !== was) {
        const old = $(".zc-pop", S.root);
        const html = popHtml();
        if (old) { if (html) old.outerHTML = html; else old.remove(); }
        else if (html) $(".zc-tools", S.root)?.insertAdjacentHTML("afterend", html);
      }
    }
  }
  if (e.target.id === "zc-q") { S.q = e.target.value; $(".zc-list", S.root).innerHTML = S.view === "contacts" ? contactsHtml() : listHtml(threads()); }
  if (e.target.id === "zc-find") { S.find = e.target.value.trim(); clearTimeout(S.findT); S.findT = setTimeout(() => keepDraft(() => {}), 250); }
}

export function onKey(e) {
  if (e.target.id === "zc-input" && S.pop?.type === "tpl" && (e.key === "Enter" || e.key === "Tab") && !e.shiftKey) {
    const first = $(".zc-pop [data-tpl]", S.root);
    if (first) { e.preventDefault(); applyTemplate(first.dataset.tpl); return; }
  }
  if (e.key === "Escape" && S.pop) { e.stopPropagation(); S.pop = null; keepDraft(() => {}); return; }
  if (e.target.id === "zc-input" && e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(S.root); }
}

export async function setAi(t, on) {
  if (on && !confirm(`AI sẽ tự trả lời tin mới của "${t.name}" mà không chờ bạn duyệt. Bật?`)) return paint(S.root, { keepScroll: true });
  try {
    await api("PATCH", "/api/inbox/thread-ai", { accountId: t.accountId, threadId: t.threadId, mode: on ? "auto" : "" });
    toast(on ? `AI tự trả lời: ${t.name}` : `Đã tắt AI tự trả lời: ${t.name}`, "ok");
  } catch (err) { toast(err.message, "bad"); }
  await window.__zchat.reload();
}

export async function onChange(e) {
  if (e.target.matches("[data-zc-ai]")) { const t = threads().find((x) => x.key === S.sel); if (t) setAi(t, e.target.checked); return; }
  if (e.target.id === "zc-tagf") { S.tagFilter = e.target.value; return paint(S.root, { keepScroll: true }); }
  if (e.target.id === "zc-staff") { S.staff = e.target.value; localStorage.setItem("zc.staff", S.staff); return paint(S.root, { keepScroll: true }); }
  const os = e.target.closest("[data-order-st]");
  if (os) {
    const cur = current();
    const o = (S.extra[cur?.key]?.orders || []).find((x) => x.id === os.dataset.orderSt);
    if (!o) return;
    try { S.extra[cur.key].orders = await api("POST", "/api/zcrm/orders", { key: cur.key, ...o, status: os.value }); toast("Đã cập nhật trạng thái đơn", "ok"); } catch (err) { toast(err.message, "bad"); }
  }
}

export async function onSubmit(e) {
  const f = e.target.closest("form[data-form]");
  if (!f) return;
  e.preventDefault();
  const cur = current();
  if (!cur) return;
  const fd = Object.fromEntries(new FormData(f));
  const by = (S.crm?.staff || []).find((s) => s.id === S.staff)?.name || "";
  try {
    if (f.dataset.form === "note") S.extra[cur.key] = { ...(S.extra[cur.key] || {}), notes: await api("POST", "/api/zcrm/notes", { key: cur.key, text: fd.text, by }) };
    else S.extra[cur.key] = { ...(S.extra[cur.key] || {}), orders: await api("POST", "/api/zcrm/orders", { key: cur.key, ...fd, by }) };
    toast("Đã lưu", "ok");
    paint(S.root, { keepScroll: true });
  } catch (err) { toast(err.message, "bad"); }
}

// Theo dõi tiến độ đồng bộ chat riêng; chỉ sửa dòng trạng thái, không vẽ lại cả khung chat.
export function watchSync(ids) {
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
