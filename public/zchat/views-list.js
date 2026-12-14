/* Vẽ cột trái: danh sách cuộc trò chuyện, danh bạ, chọn nhân viên. */
const { esc } = window.__app;
import { ico, avatar, shortTime } from "./util.js";
import { S, tagsOf, chip, muted, contactAccs, contactList } from "./state.js";

export function listHtml(list) {
  const f = S.q.toLowerCase();
  const tf = S.tagFilter;
  const shown = list.filter((t) => (!S.unreadOnly || t.unread)
    && (!f || `${t.name} ${t.preview} ${tagsOf(t.key).map((x) => x.name).join(" ")}`.toLowerCase().includes(f))
    && (!tf || (tf === "__none" ? !tagsOf(t.key).length : (S.crm?.threadTags?.[t.key] || []).includes(tf))));
  if (!shown.length) return `<div class="zc-empty-list">${list.length ? "Không có cuộc trò chuyện khớp." : "Chưa có tin nào."}</div>`;
  return shown.map((t) => {
    const tags = tagsOf(t.key);
    return `<button type="button" class="zc-th ${t.key === S.sel ? "on" : ""} ${t.unread ? "unread" : ""}" data-th="${esc(t.key)}">
      <span class="zc-av-wrap">${avatar(t.name, t.avatar)}${t.ai === "auto" ? `<span class="zc-ai-dot" title="AI tự trả lời">AI</span>` : ""}</span>
      <span class="zc-th-main"><span class="zc-th-top"><b>${t.group ? `<span class="zc-grp" title="Nhóm">${ico("users")}</span>` : ""}${esc(t.name)}</b>${t.pinned ? `<span class="zc-mini" title="Đã ghim">${ico("pin")}</span>` : ""}${muted(t.key) ? `<span class="zc-mini" title="Đã tắt thông báo">${ico("bell-off")}</span>` : ""}<time>${shortTime(t.lastAt)}</time></span>
        <span class="zc-th-bot"><span class="zc-prev">${esc(t.preview)}</span>${t.unread ? `<span class="zc-unread">${t.unread > 99 ? "99+" : t.unread}</span>` : ""}</span>
        ${tags.length ? `<span class="zc-tags">${tags.map((x) => chip(x)).join("")}</span>` : ""}</span>
    </button>`;
  }).join("");
}

export function contactsHtml() {
  const all = contactList();
  const f = S.q.toLowerCase().trim();
  const shown = all.filter((x) => (!f || `${x.name} ${x.zaloName || ""} ${x.phone || ""}`.toLowerCase().includes(f)) && (!S.tagFilter || (S.tagFilter === "__none" ? !tagsOf(x.key).length : (S.crm?.threadTags?.[x.key] || []).includes(S.tagFilter))));
  const last = contactAccs().map((a) => S.contacts[a.id]?.at).filter(Boolean).sort().pop();
  const head = `<div class="zc-ct-head"><span class="muted">${all.length ? `${all.length} liên hệ${last ? ` · cập nhật ${shortTime(last)}` : ""}` : "Chưa có danh bạ"}</span><button type="button" class="sm ghost" data-zc="csync">${ico("refresh")} Đồng bộ danh bạ</button></div>`;
  if (!all.length) return `${head}<div class="zc-empty-list">Bấm "Đồng bộ danh bạ" để lấy toàn bộ bạn bè và nhóm từ Zalo.</div>`;
  if (!shown.length) return `${head}<div class="zc-empty-list">Không có ai khớp.</div>`;
  return head + shown.slice(0, 500).map((x) => {
    const tags = tagsOf(x.key);
    return `<button type="button" class="zc-th ${S.newChat?.key === x.key ? "on" : ""}" data-ct="${esc(x.key)}">
      <span class="zc-av-wrap">${avatar(x.name, x.avatar)}</span>
      <span class="zc-th-main"><span class="zc-th-top"><b>${x.group ? `<span class="zc-grp" title="Nhóm">${ico("users")}</span>` : ""}${esc(x.name || x.id)}</b></span>
        <span class="zc-th-bot"><span class="zc-prev">${esc(x.group ? `${x.members || 0} thành viên` : [x.alias && x.zaloName ? x.zaloName : "", x.phone].filter(Boolean).join(" · "))}</span></span>
        ${tags.length ? `<span class="zc-tags">${tags.map((t) => chip(t)).join("")}</span>` : ""}</span>
    </button>`;
  }).join("") + (shown.length > 500 ? `<div class="zc-empty-list">Còn ${shown.length - 500} người nữa — gõ tên để tìm.</div>` : "");
}

export function staffPick() {
  const staff = S.crm?.staff || [];
  if (!staff.length) return "";
  return `<label class="zc-staff" title="Thẻ chỉ định chỉ hiện với nhân viên được giao"><span class="muted">Bạn là</span><select id="zc-staff"><option value="">Quản lý (thấy mọi thẻ)</option>${staff.map((s) => `<option value="${esc(s.id)}" ${s.id === S.staff ? "selected" : ""}>${esc(s.name)}</option>`).join("")}</select></label>`;
}
