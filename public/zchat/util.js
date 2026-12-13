/* Hàm nhỏ dùng chung của khung chat Zalo: avatar, giờ, loại tin (ảnh/cuộc gọi/tệp), icon. */
const { esc } = window.__app;

export const COLORS = ["#2D7FF9", "#E8663D", "#16A37F", "#9B5DE5", "#E0417A", "#D99A00", "#0F9BB5", "#5C6BC0"];

export const hash = (s) => { let h = 0; for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) | 0; return Math.abs(h); };

export const initials = (n) => String(n || "?").trim().split(/\s+/).slice(-2).map((w) => w[0]).join("").toUpperCase() || "?";

export const ico = (n) => `<svg class="ico" aria-hidden="true"><use href="/icons.svg#i-${n}"/></svg>`;

export function avatar(name, url, size = 48) {
  const st = `width:${size}px;height:${size}px;font-size:${Math.round(size * 0.36)}px;background:${COLORS[hash(name) % COLORS.length]}`;
  return url
    ? `<span class="zc-av" style="${st}"><img src="${esc(url)}" alt="" referrerpolicy="no-referrer" loading="lazy">${esc(initials(name))}</span>`
    : `<span class="zc-av" style="${st}">${esc(initials(name))}</span>`;
}

export const sameDay = (a, b) => a.toDateString() === b.toDateString();

export function shortTime(iso) {
  const d = new Date(iso), now = new Date();
  if (sameDay(d, now)) return d.toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" });
  const y = new Date(now); y.setDate(now.getDate() - 1);
  if (sameDay(d, y)) return "Hôm qua";
  return d.toLocaleDateString("vi-VN", { day: "2-digit", month: "2-digit" });
}

export function dayLabel(d) {
  const now = new Date(), y = new Date(now); y.setDate(now.getDate() - 1);
  if (sameDay(d, now)) return "Hôm nay";
  if (sameDay(d, y)) return "Hôm qua";
  return d.toLocaleDateString("vi-VN", { weekday: "long", day: "2-digit", month: "2-digit", year: "numeric" });
}

export const hm = (iso) => new Date(iso).toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" });

export const isGroup = (it) => Number(it.threadType) === 1;

export const IMG_URL = /^https?:\/\/\S+$/i;

export function mediaOf(it) {
  if (it.media) return it.media;
  const t = String(it.text || "").trim();
  if (t === "sendBubbleMessage") return { type: "call", missed: !it.fromMe };
  if (IMG_URL.test(t) && /jpg|jpeg|png|webp|photo/.test(t)) return { type: "photo", url: t, thumb: t };
  return null;
}

export function previewOf(it) {
  const m = mediaOf(it);
  if (!m) return it.text;
  return { photo: "[Hình ảnh]", call: m.missed ? "[Cuộc gọi nhỡ]" : "[Cuộc gọi thoại]", video: "[Video]", file: "[Tệp]", sticker: "[Sticker]" }[m.type] || "[Tệp đính kèm]";
}

export const linkify = (s) => esc(s).replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" target="_blank" rel="noopener">$1</a>');

export const fmtSize = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)}MB` : `${Math.max(1, Math.round(n / 1024))}KB`);

export const readB64 = (f) => new Promise((ok, bad) => { const r = new FileReader(); r.onload = () => ok(String(r.result)); r.onerror = () => bad(new Error(`không đọc được ${f.name}`)); r.readAsDataURL(f); });

export function grow(ta) { ta.style.height = "auto"; ta.style.height = Math.min(160, ta.scrollHeight) + "px"; }
