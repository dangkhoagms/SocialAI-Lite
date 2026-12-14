/**
 * Xem ảnh phóng to trong khung chat Zalo (giống Zalo): bấm ảnh → phủ toàn màn hình,
 * lăn chuột / nút +− để phóng to, kéo để di chuyển, ← → qua ảnh khác trong cuộc trò chuyện,
 * nút xoay, sao chép ảnh, mở ảnh gốc. Esc hoặc bấm nền tối để đóng.
 */
const { toast, esc } = window.__app;
import { ico } from "./util.js";
import { copyImage } from "./ctx-menu.js";

const MIN = 0.25, MAX = 8;
let box = null;
let st = null; // { list, i, zoom, rot, x, y }

/** Ảnh trong cuộc trò chuyện đang mở, theo thứ tự trên màn hình. */
const photosIn = (root) => [...root.querySelectorAll("[data-zimg]")].map((a) => ({ url: a.getAttribute("href"), thumb: a.querySelector("img")?.getAttribute("src") || a.getAttribute("href") }));

export function openLightbox(el, root) {
  const list = photosIn(root || document);
  const i = Math.max(0, list.findIndex((p) => p.url === el.getAttribute("href")));
  if (!list.length) list.push({ url: el.getAttribute("href"), thumb: el.getAttribute("href") });
  st = { list, i, zoom: 1, rot: 0, x: 0, y: 0 };
  build();
  show();
}

function build() {
  box?.remove();
  box = document.createElement("div");
  box.className = "zc-lb";
  box.setAttribute("role", "dialog");
  box.setAttribute("aria-label", "Xem ảnh");
  box.innerHTML = `
    <div class="zc-lb-bar">
      <span class="zc-lb-count"></span>
      <span class="zc-lb-tools">
        <button type="button" data-lb="out" title="Thu nhỏ (−)" aria-label="Thu nhỏ">−</button>
        <button type="button" data-lb="fit" class="zc-lb-pct" title="Vừa màn hình (0)">100%</button>
        <button type="button" data-lb="in" title="Phóng to (+)" aria-label="Phóng to">+</button>
        <button type="button" data-lb="rot" title="Xoay (R)" aria-label="Xoay">${ico("rotate")}</button>
        <button type="button" data-lb="copy" title="Sao chép ảnh (Ctrl/Cmd+C)">${ico("image")} Sao chép ảnh</button>
        <button type="button" data-lb="open" title="Mở ảnh gốc trong tab mới">${ico("external")} Ảnh gốc</button>
        <button type="button" data-lb="close" title="Đóng (Esc)" aria-label="Đóng">${ico("x")}</button>
      </span>
    </div>
    <button type="button" class="zc-lb-nav prev" data-lb="prev" aria-label="Ảnh trước">‹</button>
    <div class="zc-lb-stage"><img class="zc-lb-img" alt="Hình ảnh" referrerpolicy="no-referrer" draggable="false"></div>
    <button type="button" class="zc-lb-nav next" data-lb="next" aria-label="Ảnh sau">›</button>
    <div class="zc-lb-strip"></div>`;
  document.body.append(box);
  box.addEventListener("click", onClick);
  box.addEventListener("wheel", onWheel, { passive: false });
  box.querySelector(".zc-lb-stage").addEventListener("pointerdown", onDrag);
  box.querySelector(".zc-lb-img").addEventListener("dblclick", () => setZoom(st.zoom > 1 ? 1 : 2, true));
  document.addEventListener("keydown", onKey, true);
}

function close() {
  document.removeEventListener("keydown", onKey, true);
  box?.remove();
  box = st = null;
}

/** Vẽ ảnh hiện tại + dải ảnh nhỏ. */
function show() {
  const p = st.list[st.i];
  const img = box.querySelector(".zc-lb-img");
  img.src = p.thumb; // hiện ảnh nhỏ ngay, ảnh gốc tải xong thì thay
  if (p.url !== p.thumb) { const full = new Image(); full.referrerPolicy = "no-referrer"; full.onload = () => { if (st?.list[st.i] === p) img.src = p.url; }; full.src = p.url; }
  box.querySelector(".zc-lb-count").textContent = st.list.length > 1 ? `${st.i + 1} / ${st.list.length}` : "";
  box.querySelector(".prev").hidden = box.querySelector(".next").hidden = st.list.length < 2;
  const strip = box.querySelector(".zc-lb-strip");
  strip.hidden = st.list.length < 2;
  strip.innerHTML = st.list.map((x, k) => `<button type="button" data-lb="go" data-k="${k}" class="${k === st.i ? "on" : ""}"><img src="${esc(x.thumb)}" alt="" referrerpolicy="no-referrer" loading="lazy"></button>`).join("");
  strip.querySelector(".on")?.scrollIntoView({ block: "nearest", inline: "center" });
  st.zoom = 1; st.rot = 0; st.x = st.y = 0;
  apply();
}

function apply() {
  const img = box.querySelector(".zc-lb-img");
  img.style.transform = `translate(${st.x}px, ${st.y}px) scale(${st.zoom}) rotate(${st.rot}deg)`;
  img.classList.toggle("zoomed", st.zoom > 1);
  box.querySelector(".zc-lb-pct").textContent = `${Math.round(st.zoom * 100)}%`;
}

function setZoom(z, reset = false) {
  st.zoom = Math.min(MAX, Math.max(MIN, z));
  if (reset || st.zoom <= 1) st.x = st.y = 0;
  apply();
}

function go(k) {
  const n = st.list.length;
  if (n < 2) return;
  st.i = (k + n) % n;
  show();
}

async function copy() {
  try { await copyImage(st.list[st.i].url); } catch (e) { toast(e.message, "bad"); }
}

const ACTIONS = {
  close, prev: () => go(st.i - 1), next: () => go(st.i + 1),
  in: () => setZoom(st.zoom * 1.25), out: () => setZoom(st.zoom / 1.25), fit: () => setZoom(1, true),
  rot: () => { st.rot = (st.rot + 90) % 360; apply(); },
  copy, open: () => window.open(st.list[st.i].url, "_blank", "noopener"),
  go: (b) => go(Number(b.dataset.k)),
};

function onClick(e) {
  const b = e.target.closest("[data-lb]");
  if (b) { e.preventDefault(); ACTIONS[b.dataset.lb]?.(b); return; }
  // Bấm vào nền tối (không trúng ảnh / thanh công cụ) → đóng.
  if (e.target.classList.contains("zc-lb-stage") || e.target === box) close();
}

function onWheel(e) {
  if (!e.target.closest(".zc-lb-stage")) return;
  e.preventDefault();
  setZoom(st.zoom * (e.deltaY < 0 ? 1.15 : 1 / 1.15));
}

function onDrag(e) {
  if (st.zoom <= 1 || e.button !== 0) return;
  e.preventDefault();
  const sx = e.clientX - st.x, sy = e.clientY - st.y, stage = e.currentTarget;
  stage.setPointerCapture(e.pointerId);
  const move = (ev) => { st.x = ev.clientX - sx; st.y = ev.clientY - sy; apply(); };
  const up = () => { stage.removeEventListener("pointermove", move); stage.removeEventListener("pointerup", up); };
  stage.addEventListener("pointermove", move);
  stage.addEventListener("pointerup", up);
}

function onKey(e) {
  if (!box) return;
  const k = e.key;
  const run = { Escape: close, ArrowLeft: ACTIONS.prev, ArrowRight: ACTIONS.next, "+": ACTIONS.in, "=": ACTIONS.in, "-": ACTIONS.out, "0": ACTIONS.fit, r: ACTIONS.rot, R: ACTIONS.rot }[k];
  if ((e.metaKey || e.ctrlKey) && (k === "c" || k === "C")) { if (!String(getSelection())) { e.preventDefault(); copy(); } return; }
  if (!run || e.metaKey || e.ctrlKey || e.altKey) return;
  e.preventDefault(); e.stopPropagation();
  run();
}
