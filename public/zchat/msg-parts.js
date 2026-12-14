/* Phần phụ của một bong bóng tin: khung trích dẫn, cảm xúc, nút thao tác khi rê chuột,
   ảnh sticker, khung "Đang trả lời" trên ô soạn. Chỉ dựng HTML (không gọi API). */
const { esc } = window.__app;
import { ico } from "./util.js";
import { S } from "./state.js";

/** Cảm xúc nhanh giống Zalo (mã icon Zalo → emoji). Khớp src/zalo-msg.js. */
export const REACTIONS = [["/-heart", "❤️"], ["/-strong", "👍"], [":>", "😆"], [":o", "😮"], [":-((", "😢"], [":-h", "😡"]];
const EMOJI = { ...Object.fromEntries(REACTIONS), ":-*": "😘", ":')": "😂", "/-rose": "🌹", "/-ok": "👌", "/-thanks": "🙏", "_()_": "🙏" };

/** Tin có mã Zalo thì trả lời trích dẫn / thả cảm xúc được. */
export const canAct = (it) => !!it && it.platform === "zalo" && (/^\d+$/.test(String(it.zq?.msgId || String(it.key || "").split(":").pop())));

export function stickerHtml(it, md) {
  if (!md?.id || !it?.accountId) return `<span class="muted">[Sticker]</span>`;
  return `<img class="zc-sticker" src="/api/zcrm/sticker-img/${encodeURIComponent(it.accountId)}/${Number(md.id)}" alt="Sticker" loading="lazy">`;
}

export function quoteHtml(q) {
  if (!q) return "";
  return `<div class="zc-quote"><b>${esc(q.from || "Tin nhắn")}</b><span>${esc(q.text || "")}</span></div>`;
}

export function reactsHtml(it) {
  const list = Object.entries(it?.reacts || {});
  if (!list.length) return "";
  const counts = {};
  for (const [, icon] of list) counts[icon] = (counts[icon] || 0) + 1;
  const mine = it.reacts.me;
  return `<button type="button" class="zc-reacts ${mine ? "mine" : ""}" data-mact="react" data-mid="${esc(it.id)}" title="${mine ? "Bấm để đổi / gỡ cảm xúc của bạn" : "Thả cảm xúc"}">${Object.entries(counts).map(([icon, n]) => `<span>${EMOJI[icon] || "👍"}${n > 1 ? `<small>${n}</small>` : ""}</span>`).join("")}</button>`;
}

/** Nút hiện khi rê chuột vào bong bóng: trả lời, thả cảm xúc, thêm (menu). */
export function msgToolsHtml(it) {
  if (!canAct(it)) return "";
  return `<span class="zc-mtools">
    <button type="button" data-mact="reply" data-mid="${esc(it.id)}" title="Trả lời" aria-label="Trả lời tin này">${ico("swap")}</button>
    <button type="button" data-mact="react" data-mid="${esc(it.id)}" title="Thả cảm xúc" aria-label="Thả cảm xúc">${ico("smile")}</button>
    <button type="button" data-mact="more" data-mid="${esc(it.id)}" title="Thêm" aria-label="Thao tác khác">${ico("dots")}</button>
  </span>`;
}

/** Khung "Đang trả lời …" ngay trên ô soạn. */
export function replyBarHtml() {
  const q = S.quote;
  if (!q || q.key !== S.sel) return "";
  return `<div class="zc-replybar">${ico("swap")}<div><b>Trả lời ${esc(q.author || "")}</b><span>${esc(q.text || "")}</span></div><button type="button" class="ghost sm" data-zc="unquote" aria-label="Bỏ trả lời">×</button></div>`;
}

/** Bảng chọn cảm xúc (vẽ trong menu nổi). */
export function reactPickHtml(it) {
  const mine = it?.reacts?.me || "";
  return `<div class="zc-reactpick">${REACTIONS.map(([icon, e]) => `<button type="button" class="${icon === mine ? "on" : ""}" data-react="${esc(icon)}" title="${icon === mine ? "Gỡ cảm xúc" : "Thả cảm xúc"}">${e}</button>`).join("")}</div>`;
}
