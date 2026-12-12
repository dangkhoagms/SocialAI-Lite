/**
 * Song ngữ EN/VI cho giao diện.
 *
 * Giao diện được viết bằng tiếng Việt. Khi chọn tiếng Anh, lớp này dịch chữ ngay trên trang:
 * mọi text node và các thuộc tính title / placeholder / aria-label / alt được tra trong từ điển
 * window.__I18N_EN (public/i18n/en.js, sinh bởi scripts/i18n-build.mjs). Chuỗi có số / tên
 * chèn vào (vd "Đã gửi 5 tin") khớp theo mẫu "Đã gửi {} tin".
 *
 * Nạp là script thường (không phải module) trong <head>, nên chạy trước mọi module khác và
 * bắt được cả phần HTML trình duyệt đang dựng. Đổi ngôn ngữ thì tải lại trang.
 * Phần nào là nội dung của khách / bài viết (không được dịch) thì gắn data-no-i18n.
 */
(() => {
  const KEY = "dkg.lang";
  let lang = "vi";
  try {
    const saved = localStorage.getItem(KEY);
    lang = saved === "en" || saved === "vi" ? saved : /^vi\b/i.test(navigator.language || "") ? "vi" : "en";
  } catch { /* localStorage bị chặn: giữ tiếng Việt */ }

  const setLang = (l) => {
    if (l !== "en" && l !== "vi") return;
    try { localStorage.setItem(KEY, l); } catch {}
    location.reload();
  };

  // Phải giống hệt LEAD/TRAIL trong scripts/i18n-extract.mjs.
  const LEAD = /^[\s·•|:,;()\-–—→←↗✓✕×+*#/]+/;
  const TRAIL = /[\s·•|,;(\-–—→←↗✓✕×+*#/]+$/;
  const VI = /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/i;

  const dict = window.__I18N_EN || {};
  const exact = new Map();
  const patterns = []; // { re, out }
  const byWord = new Map(); // từ đầu của đoạn chữ dài nhất → các mẫu
  const loose = []; // mẫu không có từ nào đủ dài để lọc

  const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const strip = (x) => x.replace(LEAD, "").replace(TRAIL, "").replace(/^[.)\]]+\s*/, "");
  const partMap = []; // đoạn chữ giữa hai chỗ chèn, khi chỗ chèn là thẻ HTML tách text node
  for (const [vi, en] of Object.entries(dict)) {
    if (!en) continue;
    if (!vi.includes("{}")) { exact.set(vi, en); continue; }
    const re = new RegExp(`^${vi.split("{}").map(escRe).join("([\\s\\S]*?)")}$`);
    const p = { re, out: en, lit: vi.replace(/\{\}/g, "").length };
    patterns.push(p);
    // "{} việc" cũng dùng khi phần {} là một thẻ HTML (text node chỉ còn " việc").
    const bare = vi.replace(/^\{\}\s*/, "").replace(/\s*\{\}$/, "");
    if (bare !== vi && !bare.includes("{}") && !exact.has(bare)) {
      const enBare = en.replace(/^\{\d*\}\s*/, "").replace(/\s*\{\d*\}$/, "");
      if (!/\{\d*\}/.test(enBare)) partMap.push([bare, enBare]);
    }
    // Từng đoạn giữa các chỗ chèn (chỉ khi bản dịch giữ đúng thứ tự {}): đoạn dài mới dùng, tránh dịch nhầm từ lẻ.
    const vp = vi.split("{}"), ep = en.split(/\{\}/);
    if (vp.length === ep.length && !/\{\d+\}/.test(en))
      vp.forEach((v, i) => { const k = strip(v.trim()); if (k.length >= 12 && VI.test(k)) partMap.push([k, strip(ep[i].trim())]); });
    const chunk = vi.split("{}").map((x) => x.trim()).sort((x, y) => y.length - x.length)[0] || "";
    const word = chunk.split(/\s+/)[0]?.toLowerCase();
    if (word && word.length >= 2) {
      if (!byWord.has(word)) byWord.set(word, []);
      byWord.get(word).push(p);
    } else loose.push(p);
  }
  for (const [k, v] of partMap) if (!exact.has(k) && v) exact.set(k, v);

  // Chuỗi tiếng Việt không dấu (vd "AI cho Zalo") vẫn dịch nếu có trong từ điển.
  const isVi = (s) => VI.test(s) || exact.has(s.trim().replace(/\s+/g, " "));
  const cache = new Map();
  let depth = 0;
  function core(s) {
    if (exact.has(s)) return exact.get(s);
    const cands = new Set(loose);
    for (const w of s.toLowerCase().split(/\s+/)) for (const p of byWord.get(w) || []) cands.add(p);
    for (const p of cands) {
      const m = s.match(p.re);
      if (!m) continue;
      // Chữ tiếng Việt trong chỗ chèn cũng phải dịch được; nếu không, mẫu đang "nuốt" nhầm cả câu
      // quanh một từ khớp (vd "{} việc" khớp "AI tóm tắt việc trong ngày") — bỏ qua.
      const short = p.lit >= 0.4 * s.length;
      let bad = false;
      const vals = m.slice(1).map((v) => {
        const k = v.trim();
        if (!k || !VI.test(k)) return v;
        const tr = depth < 3 ? (depth++, translate(k)) : null;
        if (tr == null && !short) bad = true;
        return tr == null ? v : v.replace(k, tr);
      });
      if (bad) continue;
      let i = 0;
      return p.out.replace(/\{(\d*)\}/g, (_, n) => vals[n === "" ? i++ : Number(n)] ?? "");
    }
    return null;
  }
  const SEPS = [" · ", " — ", " → ", ": "];
  function translate(inner) {
    const d = depth;
    try { return translate1(inner); } finally { depth = d; }
  }
  function translate1(inner) {
    let hit = core(inner);
    if (hit != null) return hit;
    // tách dấu / ký hiệu ở hai đầu ("• Đã gửi:" → "Đã gửi:"), dịch phần giữa, ghép lại
    const lead = (inner.match(LEAD)?.[0] || "") + "";
    let rest = inner.slice(lead.length);
    const trail = rest.match(TRAIL)?.[0] || "";
    let mid = rest.slice(0, rest.length - trail.length);
    let pre = lead;
    const dot = mid.match(/^[.)\]]+\s*/)?.[0] || "";
    if (dot) { pre += dot; mid = mid.slice(dot.length); }
    if (mid && mid !== inner && (hit = core(mid)) != null) return pre + hit + trail;
    // "Mới (3)" → "New (3)"
    const num = inner.match(/^(.*?)(\s*\([\d.,/\s]+\))$/);
    if (num && (hit = core(num[1])) != null) return hit + num[2];
    // "Fanpage · Kết nối", "Chế độ: Người chăm sóc" → dịch từng phần
    for (const sep of SEPS) {
      if (!inner.includes(sep)) continue;
      const parts = inner.split(sep);
      const outs = parts.map((x) => (x.trim() ? translate(x.trim()) ?? x : x));
      if (outs.some((o, i) => o !== parts[i])) return outs.join(sep);
    }
    // Nhiều câu ghép trong một đoạn chữ: dịch từng câu, chỉ nhận khi câu nào cũng dịch được.
    const sents = inner.split(/(?<=[.!?…])\s+(?=\S)/);
    if (sents.length > 1) {
      const outs = sents.map((x) => core(x) ?? null);
      if (outs.every((o) => o != null)) return outs.join(" ");
    }
    return null;
  }
  /** Dịch một chuỗi tiếng Việt; không có trong từ điển thì trả nguyên. */
  function t(text) {
    if (lang !== "en" || text == null) return text;
    const s = String(text);
    if (!isVi(s)) return s;
    if (cache.has(s)) return cache.get(s);
    const l = s.match(/^\s*/)[0], r = s.match(/\s*$/)[0];
    const hit = translate(s.trim().replace(/\s+/g, " "));
    const out = hit != null ? l + hit + r : s;
    if (cache.size > 5000) cache.clear();
    cache.set(s, out);
    return out;
  }

  window.__i18n = { lang, t, setLang };
  document.documentElement.lang = lang;

  // Nút VI | EN ở chân thanh bên (index.html #lang-switch).
  document.addEventListener("DOMContentLoaded", () => {
    for (const b of document.querySelectorAll("#lang-switch [data-lang]")) {
      const on = b.dataset.lang === lang;
      b.classList.toggle("on", on);
      b.setAttribute("aria-pressed", String(on));
      b.addEventListener("click", () => { if (!on) setLang(b.dataset.lang); });
    }
  });
  if (lang !== "en") return;

  const ATTRS = ["title", "placeholder", "aria-label", "alt"];
  const SKIP = new Set(["SCRIPT", "STYLE", "TEXTAREA", "CODE", "PRE", "NOSCRIPT"]);
  const skipped = (el) => !el || SKIP.has(el.nodeName) || el.isContentEditable || !!el.closest?.("[data-no-i18n]");
  // Ô nhập: không đụng chữ người dùng gõ, nhưng vẫn dịch placeholder / title.
  const attrSkipped = (el) => !el || el.nodeName === "SCRIPT" || el.nodeName === "STYLE" || !!el.closest?.("[data-no-i18n]");

  function doText(node) {
    const v = node.nodeValue;
    if (!v || !isVi(v) || skipped(node.parentElement)) return;
    const out = t(v);
    if (out !== v) node.nodeValue = out;
  }
  function doAttrs(el) {
    for (const a of ATTRS) {
      const v = el.getAttribute(a);
      if (v && isVi(v)) { const out = t(v); if (out !== v) el.setAttribute(a, out); }
    }
  }
  function walk(root) {
    if (root.nodeType === 3) return doText(root);
    if (root.nodeType !== 1 || attrSkipped(root)) return;
    doAttrs(root);
    if (skipped(root)) return;
    const tw = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => (n.nodeType === 1 && attrSkipped(n) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
    });
    for (let n = tw.nextNode(); n; n = tw.nextNode()) n.nodeType === 3 ? doText(n) : doAttrs(n);
  }

  new MutationObserver((list) => {
    for (const m of list) {
      if (m.type === "childList") m.addedNodes.forEach(walk);
      else if (m.type === "characterData") doText(m.target);
      else if (m.type === "attributes" && m.target.nodeType === 1 && !attrSkipped(m.target)) doAttrs(m.target);
    }
  }).observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRS });

  // Hộp thoại của trình duyệt không nằm trong DOM.
  const wrap = (name) => { const f = window[name]; window[name] = (msg, ...rest) => f.call(window, t(msg), ...rest); };
  ["alert", "confirm", "prompt"].forEach(wrap);

  const titleEl = () => document.querySelector("title");
  document.addEventListener("DOMContentLoaded", () => { walk(document.body); const te = titleEl(); if (te) te.textContent = t(te.textContent); });
})();
