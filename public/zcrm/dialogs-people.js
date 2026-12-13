/* Hộp thoại về người: Thêm bạn bằng số điện thoại, Tạo nhóm, Đổi biệt danh, Chọn danh thiếp. */
const { api, esc, toast } = window.__app;
import { ico, avatar, zaloAccounts, accSelect, store, dialog, closeModal } from "./common.js";

/* ----------------------------- Thêm bạn ----------------------------- */
function personHtml(p, accountId) {
  const rel = p.isFriend ? `<span class="pill ok">Đã là bạn bè</span>` : p.sent ? `<span class="pill info">Đã gửi lời mời, chờ đồng ý</span>` : p.received ? `<span class="pill warn">Người này đã gửi lời mời cho bạn</span>` : `<span class="pill">Chưa kết bạn</span>`;
  return `<div class="zd-person">${avatar(p.name, p.avatar, 84)}<b>${esc(p.name || "(không tên)")}</b><span class="muted">+${esc(p.phone)}${p.zaloName && p.zaloName !== p.name ? ` · ${esc(p.zaloName)}` : ""}</span>${rel}
    ${p.status ? `<p class="muted">"${esc(p.status)}"</p>` : ""}
    <div class="zd-acts">
      <button type="button" class="primary" data-af="chat">${ico("send")} Nhắn tin</button>
      ${p.isFriend ? "" : p.sent ? `<button type="button" data-af="undo">Thu hồi lời mời</button>` : p.received ? `<button type="button" data-af="accept">Đồng ý kết bạn</button>` : ""}
      <button type="button" class="ghost" data-af="save" title="Lưu vào Danh bạ app">${ico("book")} Lưu danh bạ</button>
    </div>
    ${!p.isFriend && !p.sent && !p.received ? `<label class="field zd-msg"><span>Lời chào kèm lời mời kết bạn</span><textarea id="af-msg" rows="2" maxlength="150">Xin chào, mình kết bạn để tiện trao đổi nhé!</textarea></label><button type="button" data-af="send">${ico("user-plus")} Gửi lời mời kết bạn</button>` : ""}
    <input type="hidden" id="af-acc-used" value="${esc(accountId)}"></div>`;
}
export function addFriend({ accountId = "", phone = "", onOpen } = {}) {
  if (!zaloAccounts().length) return toast("Chưa có tài khoản Zalo — thêm ở mục Tài khoản", "bad");
  const m = dialog("Thêm bạn", `<form class="zd-find" id="af-form"><span class="zd-cc">🇻🇳 +84</span><input id="af-phone" inputmode="tel" placeholder="Nhập số điện thoại" value="${esc(phone)}" required>${accSelect("af-acc", accountId)}<button class="primary" type="submit">${ico("search")} Tìm</button></form>
    <div class="zd-split"><div class="zd-left" id="af-left"><div class="zd-ill">${ico("users")}<p class="muted">Nhập số điện thoại để tìm và kết nối cùng bạn bè bốn phương!</p></div></div>
    <div class="zd-right" id="af-right"><p class="muted">Thông tin hội thoại sẽ hiển thị tại đây.</p></div></div>
    <p class="muted zd-note">Zalo giới hạn số lần tìm theo số điện thoại mỗi ngày. Mọi thao tác được ghi ở Danh bạ → Nhật ký liên hệ.</p>`, { cls: "zd-wide" });
  let found = null;
  const acc = () => m.querySelector("#af-acc").value;
  const show = () => { m.querySelector("#af-right").innerHTML = personHtml(found, acc()); };
  m.querySelector("#af-form").onsubmit = async (e) => {
    e.preventDefault();
    const btn = e.target.querySelector("button[type=submit]"); btn.disabled = true;
    m.querySelector("#af-right").innerHTML = `<p class="muted">Đang tìm…</p>`;
    try { found = await api("POST", "/api/zcrm/find-phone", { accountId: acc(), phone: m.querySelector("#af-phone").value }); show(); m.querySelector("#af-left").innerHTML = `<div class="zd-ill">${avatar(found.name, found.avatar, 120)}</div>`; }
    catch (err) { m.querySelector("#af-right").innerHTML = `<p class="err">${esc(err.message)}</p>`; }
    finally { btn.disabled = false; }
  };
  m.onclick = async (e) => {
    const b = e.target.closest("[data-af]");
    if (!b || !found) return;
    const a = acc(), body = { accountId: a, uid: found.uid, name: found.name };
    b.disabled = true;
    try {
      if (b.dataset.af === "chat") { closeModal(); if (onOpen) onOpen({ accountId: a, id: found.uid, name: found.name, avatar: found.avatar, group: false, phone: found.phone, stranger: !found.isFriend }); else { window.__app.goto("inbox", "message"); setTimeout(() => window.__zchat.open({ accountId: a, id: found.uid, name: found.name, avatar: found.avatar, group: false }), 400); } return; }
      if (b.dataset.af === "send") { await api("POST", "/api/zcrm/friend-request", { ...body, msg: m.querySelector("#af-msg").value }); found.sent = true; toast("Đã gửi lời mời kết bạn", "ok"); }
      if (b.dataset.af === "undo") { await api("POST", "/api/zcrm/friend-undo", body); found.sent = false; toast("Đã thu hồi lời mời", "ok"); }
      if (b.dataset.af === "accept") { await api("POST", "/api/zcrm/friend-accept", body); found.isFriend = true; found.received = false; toast("Đã đồng ý kết bạn", "ok"); }
      if (b.dataset.af === "save") { await api("POST", "/api/zcrm/contacts", { name: found.name, phone: `+${found.phone}`, accountId: a, zaloId: found.uid }); toast("Đã lưu vào Danh bạ app", "ok"); }
      show();
    } catch (err) { toast(err.message, "bad"); b.disabled = false; }
  };
  m.querySelector("#af-phone").focus();
}

/* ----------------------------- Tạo nhóm ----------------------------- */
export async function createGroup({ accountId = "", preset = [], onDone } = {}) {
  if (!zaloAccounts().length) return toast("Chưa có tài khoản Zalo", "bad");
  const picked = new Map(preset.map((p) => [p.id, p.name]));
  const m = dialog("Tạo nhóm mới", `<div class="zd-row">${accSelect("cg-acc", accountId)}<input id="cg-name" placeholder="Tên nhóm (vd: AMAC - Đội FC Lê Tấn)" maxlength="80"></div>
    <input id="cg-q" type="search" placeholder="Tìm bạn bè theo tên hoặc số điện thoại">
    <div class="zd-chips" id="cg-picked"></div><div class="zd-list" id="cg-list"><p class="muted">Đang tải danh bạ…</p></div>`, { foot: `<span class="muted" id="cg-n"></span><button type="button" data-close>Huỷ</button><button type="button" class="primary" id="cg-ok">Tạo nhóm</button>` });
  let friends = [];
  const draw = () => {
    const q = m.querySelector("#cg-q").value.toLowerCase().trim();
    const list = friends.filter((f) => !q || `${f.name} ${f.phone || ""}`.toLowerCase().includes(q)).slice(0, 200);
    m.querySelector("#cg-list").innerHTML = list.length ? list.map((f) => `<label class="zd-li"><input type="checkbox" value="${esc(f.id)}" ${picked.has(f.id) ? "checked" : ""}>${avatar(f.name, f.avatar, 32)}<span>${esc(f.name)}<br><small class="muted">${esc(f.phone || "")}</small></span></label>`).join("") : `<p class="muted">${friends.length ? "Không có ai khớp." : "Chưa có danh bạ — vào Tin nhắn → Danh bạ → Đồng bộ danh bạ."}</p>`;
    m.querySelector("#cg-picked").innerHTML = [...picked].map(([id, n]) => `<span class="zd-chip">${esc(n)} <button type="button" data-unpick="${esc(id)}" aria-label="Bỏ ${esc(n)}">×</button></span>`).join("");
    m.querySelector("#cg-n").textContent = `Đã chọn ${picked.size} người`;
  };
  const load = async () => { try { friends = (await store.contacts(m.querySelector("#cg-acc").value)).friends || []; } catch { friends = []; } draw(); };
  m.querySelector("#cg-acc").onchange = () => { picked.clear(); load(); };
  m.querySelector("#cg-q").oninput = draw;
  m.onchange = (e) => { if (e.target.matches("#cg-list input")) { const f = friends.find((x) => x.id === e.target.value); e.target.checked ? picked.set(f.id, f.name) : picked.delete(f.id); draw(); } };
  m.onclick = (e) => { const u = e.target.closest("[data-unpick]"); if (u) { picked.delete(u.dataset.unpick); draw(); } };
  m.querySelector("#cg-ok").onclick = async (e) => {
    if (!picked.size) return toast("Chọn ít nhất một người", "bad");
    e.target.disabled = true;
    try {
      const accId = m.querySelector("#cg-acc").value, name = m.querySelector("#cg-name").value;
      const r = await api("POST", "/api/zcrm/group", { accountId: accId, name, members: [...picked.keys()] });
      toast(`Đã tạo nhóm${r.failed ? ` (${r.failed} người không thêm được)` : ""}`, "ok");
      closeModal();
      onDone?.(r);
      if (r.groupId && window.__zchat) { window.__app.goto("inbox", "group"); setTimeout(() => window.__zchat.open({ accountId: accId, id: r.groupId, name: name || "Nhóm mới", group: true }), 400); }
    } catch (err) { toast(err.message, "bad"); e.target.disabled = false; }
  };
  load();
}

/* ----------------------------- Biệt danh ----------------------------- */
export function alias({ accountId, uid, name, onDone }) {
  const m = dialog("Đổi tên gợi nhớ", `<p class="muted">Tên gợi nhớ (biệt danh) chỉ bạn thấy, đồng bộ lên Zalo của tài khoản này. Để trống để xoá.</p><input id="al-v" maxlength="60" value="${esc(name || "")}" placeholder="vd: 106898 - Lê Tấn - áo pitch">`, { foot: `<button type="button" data-close>Huỷ</button><button type="button" class="primary" id="al-ok">Lưu</button>` });
  const inp = m.querySelector("#al-v"); inp.focus(); inp.select();
  const save = async () => {
    try { const r = await api("POST", "/api/zcrm/alias", { accountId, uid, alias: inp.value }); toast("Đã đổi tên gợi nhớ", "ok"); store.forget(`ct:${accountId}`); closeModal(); onDone?.(r); }
    catch (err) { toast(err.message, "bad"); }
  };
  m.querySelector("#al-ok").onclick = save;
  inp.onkeydown = (e) => { if (e.key === "Enter") save(); };
}

/* ----------------------------- Danh thiếp ----------------------------- */
export async function pickCard({ accountId, onPick }) {
  const m = dialog("Gửi danh thiếp", `<button type="button" class="zd-me" data-card="me">${ico("card")} Gửi danh thiếp của chính tài khoản này</button>
    <input id="pc-q" type="search" placeholder="Hoặc tìm một người trong danh bạ"><div class="zd-list" id="pc-list"><p class="muted">Đang tải…</p></div>`);
  let friends = [];
  try { friends = (await store.contacts(accountId)).friends || []; } catch { /* trống */ }
  const draw = () => {
    const q = m.querySelector("#pc-q").value.toLowerCase().trim();
    m.querySelector("#pc-list").innerHTML = friends.filter((f) => !q || `${f.name} ${f.phone || ""}`.toLowerCase().includes(q)).slice(0, 100).map((f) => `<button type="button" class="zd-li" data-card="${esc(f.id)}">${avatar(f.name, f.avatar, 32)}<span>${esc(f.name)}<br><small class="muted">${esc(f.phone || "")}</small></span></button>`).join("") || `<p class="muted">Không có ai.</p>`;
  };
  m.querySelector("#pc-q").oninput = draw;
  m.onclick = (e) => { const b = e.target.closest("[data-card]"); if (!b) return; const f = b.dataset.card === "me" ? { id: "me" } : friends.find((x) => x.id === b.dataset.card); closeModal(); onPick(f); };
  draw();
}
