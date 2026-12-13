/* Màn "Quản lý Zalo": menu trái + mục đang chọn. Mỗi mục là một đối tượng { id, label, render(el) }
   (mẫu Strategy) — thêm mục mới chỉ cần thêm vào SECTIONS, không sửa phần khung. */
const { esc, toast } = window.__app;
import { accountsSection, syncSection } from "./settings-accounts.js";
import { tagsSection, staffSection } from "./settings-tags.js";
import { templatesSection, librarySection, bannedSection } from "./settings-content.js";

export const SECTIONS = [accountsSection, tagsSection, staffSection, templatesSection, librarySection, bannedSection, syncSection];
let current = "accounts";

export const settingsSub = () => current;

export async function renderSettings(root, sub) {
  if (sub && SECTIONS.some((s) => s.id === sub)) current = sub;
  const sec = SECTIONS.find((s) => s.id === current) || SECTIONS[0];
  root.innerHTML = `<div class="zs"><nav class="zs-nav" aria-label="Quản lý Zalo">${SECTIONS.map((s) => `<button type="button" class="${s.id === sec.id ? "on" : ""}" data-sec="${s.id}">${esc(s.label)}</button>`).join("")}</nav><section class="zs-body" id="zs-body"><p class="muted">Đang tải…</p></section></div>`;
  root.onclick = (e) => {
    const b = e.target.closest("[data-sec]");
    if (!b) return;
    current = b.dataset.sec;
    renderSettings(root);
    window.__zcrm?.onSubChange?.();
  };
  const el = root.querySelector("#zs-body");
  try { await sec.render(el); } catch (err) { el.innerHTML = `<p class="err">${esc(err.message)}</p>`; toast(err.message, "bad"); }
}
