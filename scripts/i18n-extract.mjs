#!/usr/bin/env node
/**
 * Gom mọi chuỗi tiếng Việt trên giao diện (public/*.js, public/index.html) để dịch.
 * Chạy: node scripts/i18n-extract.mjs  → in ra các chuỗi CHƯA có trong public/i18n/en.js (JSON).
 *       node scripts/i18n-extract.mjs --all → in tất cả.
 * Chuỗi template `...${x}...` thành mẫu "...{}..."; HTML trong chuỗi bị cắt theo thẻ,
 * mỗi đoạn chữ giữa hai thẻ là một mục (đúng như một text node trên trang).
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PUB = path.join(ROOT, "public");
const VI = /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/i;

// Đọc chuỗi trong mã JS: '..', "..", `..${..}..` (bỏ qua comment, regex đơn giản).
function jsStrings(src) {
  const out = [];
  let i = 0;
  const n = src.length;
  function readTemplate() { // i trỏ sau dấu `
    let s = "";
    while (i < n) {
      const c = src[i];
      if (c === "\\") { s += src[i + 1] === "n" ? "\n" : src[i + 1]; i += 2; continue; }
      if (c === "`") { i++; return s; }
      if (c === "$" && src[i + 1] === "{") {
        i += 2; let depth = 1;
        while (i < n && depth) {
          const d = src[i];
          if (d === "{") depth++;
          else if (d === "}") { depth--; if (!depth) { i++; break; } }
          else if (d === "`") { i++; const inner = readTemplate(); out.push(inner); continue; }
          else if (d === '"' || d === "'") { i++; out.push(readQuoted(d)); continue; }
          i++;
        }
        s += "\u0000"; continue;
      }
      s += c; i++;
    }
    return s;
  }
  function readQuoted(q) {
    let s = "";
    while (i < n && src[i] !== q) {
      if (src[i] === "\\") { const e = src[i + 1]; s += e === "n" ? "\n" : e === "u" ? String.fromCharCode(parseInt(src.slice(i + 2, i + 6), 16)) : e; i += e === "u" ? 6 : 2; continue; }
      if (src[i] === "\n") break;
      s += src[i++];
    }
    i++; return s;
  }
  while (i < n) {
    const c = src[i];
    if (c === "/" && src[i + 1] === "/") { while (i < n && src[i] !== "\n") i++; continue; }
    if (c === "/" && src[i + 1] === "*") { i = src.indexOf("*/", i + 2); i = i < 0 ? n : i + 2; continue; }
    if (c === "`") { i++; out.push(readTemplate()); continue; }
    if (c === '"' || c === "'") { i++; out.push(readQuoted(c)); continue; }
    i++;
  }
  return out;
}

function decode(s) {
  return s.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, " ").replace(/&#10;/g, "\n");
}
// Tệp server có chữ hiện thẳng lên giao diện (danh mục, mẫu workflow, chế độ, lỗi trả về).
const SUB_DIRS = ["zchat", "zcrm", "fbchat"];
const SERVER_FILES = ["src/workflows.js", "src/cham-soc.js", "src/boot.js", "src/leadcrm.js", "src/app.js", "src/zalo-qr.js", "src/zcrm/core.js", "src/zcrm/tags.js", "src/zcrm/content.js", "src/zcrm/people.js", "src/zcrm/friends.js", "src/zcrm/messaging.js", "src/zcrm/sync.js", "src/zcrm/campaigns.js", "src/zcrm/messenger.js"];
export const LEAD = /^[\s·•|:,;()\-–—→←↗✓✕×+*#/]+/;
export const TRAIL = /[\s·•|,;(\-–—→←↗✓✕×+*#/]+$/;
const norm = (s) => s.replace(/\s+/g, " ").trim();

// Cắt một chuỗi (có thể chứa HTML) thành các đoạn chữ + giá trị thuộc tính.
function pieces(raw) {
  const res = [];
  const s = raw;
  // thuộc tính có chữ: title="..", placeholder="..", aria-label="..", alt=".."
  for (const m of s.matchAll(/\b(?:title|placeholder|aria-label|alt|data-tip|label)\s*=\s*"([^"]*)"/g)) res.push(m[1]);
  for (const m of s.matchAll(/\b(?:title|placeholder|aria-label|alt|data-tip|label)\s*=\s*'([^']*)'/g)) res.push(m[1]);
  const text = s.replace(/<!--[\s\S]*?-->/g, "").replace(/<(script|style)[\s\S]*?<\/\1>/gi, "\u0001").replace(/<[^>]*>/g, "\u0001");
  for (const part of text.split("\u0001")) res.push(part);
  return res;
}

function clean(p) {
  let t = norm(decode(p)).replace(/\u0000/g, "{}");
  // bỏ đầu/cuối chỉ là chỗ trống, dấu câu rời, hay {} trơ trọi
  // Cùng quy tắc cắt đầu/cuối như public/i18n.js (LEAD/TRAIL) để khoá khớp lúc chạy.
  t = t.replace(LEAD, "").replace(TRAIL, "");
  return t;
}

export function extract() {
  const found = new Map(); // chuỗi → file đầu tiên
  const files = fs.readdirSync(PUB).filter((f) => (f.endsWith(".js") || f.endsWith(".html")) && f !== "i18n.js").map((f) => path.join(PUB, f));
  // Mô-đun giao diện chia trong thư mục con (vd. public/zchat/, public/zcrm/).
  for (const dir of SUB_DIRS) {
    const d = path.join(PUB, dir);
    if (fs.existsSync(d)) for (const f of fs.readdirSync(d)) if (f.endsWith(".js")) files.push(path.join(d, f));
  }
  for (const f of SERVER_FILES) files.push(path.join(ROOT, f));
  for (const full of files) {
    const f = path.relative(ROOT, full);
    const src = fs.readFileSync(full, "utf8");
    let strs = f.endsWith(".html") ? [src] : jsStrings(src);
    // Ở server chỉ lấy nhãn / thông báo ngắn, bỏ lời nhắc (prompt) dài gửi cho AI.
    if (!f.startsWith("public")) strs = strs.filter((x) => x.length <= 260 && !x.includes("\n"));
    for (const s of strs) {
      if (!VI.test(s)) continue;
      for (const p of pieces(s)) {
        const t = clean(p);
        if (!t || !VI.test(t) || /[\w-]+="/.test(t)) continue; // mảnh thuộc tính HTML, không phải chữ
        if (!found.has(t)) found.set(t, f);
      }
    }
  }
  return found;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const all = process.argv.includes("--all");
  const found = extract();
  let dict = {};
  try {
    const src = fs.readFileSync(path.join(PUB, "i18n", "en.js"), "utf8");
    const start = src.indexOf("{", src.indexOf("__I18N_EN"));
    dict = JSON.parse(src.slice(start, src.lastIndexOf("}") + 1));
  } catch {}
  const out = {};
  for (const [k, f] of found) if (all || !(k in dict)) out[k] = f;
  if (process.argv.includes("--count")) console.log(Object.keys(out).length, "/", found.size);
  else console.log(JSON.stringify(out, null, 1));
}
