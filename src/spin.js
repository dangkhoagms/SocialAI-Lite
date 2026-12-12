/**
 * Spin / template engine — dùng chung cho Săn khách (outreach) và Group Hunter.
 *
 * Cú pháp hỗ trợ (cố tình nhỏ, dễ hiểu, không phụ thuộc thư viện):
 *
 *   {a|b|c}                 chọn ngẫu nhiên 1 trong các phương án
 *   {a|{b|c}}               lồng nhau
 *   {{name}}                biến từ context (vd: {{author}}, {{phone}})
 *   {{name|mặc định}}       biến có fallback khi rỗng/không có
 *   \|  \{  \}  \\          escape — in ra ký tự thật
 *   {#if phone}…{/if}       in khối nếu biến có giá trị
 *   {#ifnot phone}…{/ifnot} in khối nếu biến rỗng
 *
 * Nguyên tắc:
 *  - Rỗng/không có biến -> chuỗi rỗng (trừ khi có fallback).
 *  - Kết quả được chuẩn hoá khoảng trắng, không trim đầu/cuối câu trả lời
 *    của người dùng ngoài ý muốn.
 *  - Có thể truyền `rng` để test tất định (100% tái lập).
 */

const MAX_DEPTH = 8;

/** Bộ sinh số ngẫu nhiên tất định — dùng cho test. */
export function seededRng(seed = 1) {
  let s = seed >>> 0 || 1;
  return function next() {
    // xorshift32
    s ^= s << 13;
    s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5;
    s >>>= 0;
    return s / 4294967296;
  };
}

const pick = (arr, rng) => arr[Math.floor(rng() * arr.length) % arr.length];

/* ------------------------------- tokenize -------------------------------- */

/**
 * Tách chuỗi thành token: literal | choice | var | block.
 * Trả về mảng token phẳng; block được gom bằng ngăn xếp.
 */
function tokenize(src) {
  const root = [];
  const stack = [{ body: root }];
  let buf = "";

  const cur = () => stack[stack.length - 1].body;
  const flush = () => {
    if (buf) {
      cur().push({ t: "lit", v: buf });
      buf = "";
    }
  };

  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];

    if (ch === "\\") {
      const nxt = src[i + 1];
      if (nxt === "{" || nxt === "}" || nxt === "|" || nxt === "\\") {
        buf += nxt;
        i += 1;
      } else {
        buf += ch;
      }
      continue;
    }

    // {{var}} hoặc {{var|fallback}}
    if (ch === "{" && src[i + 1] === "{") {
      const end = src.indexOf("}}", i + 2);
      if (end === -1) {
        buf += ch;
        continue;
      }
      flush();
      const inner = src.slice(i + 2, end);
      const [name, ...rest] = inner.split("|");
      cur().push({
        t: "var",
        name: name.trim(),
        fallback: rest.length ? rest.join("|").trim() : null,
      });
      i = end + 1;
      continue;
    }

    if (ch === "{") {
      // block mở: {#if x} / {#ifnot x}
      const m = /^\{#(if|ifnot)\s+([A-Za-z_$][\w$]*)\}/.exec(src.slice(i));
      if (m) {
        flush();
        const node = { t: "block", kind: m[1], name: m[2], body: [] };
        cur().push(node);
        stack.push(node);
        i += m[0].length - 1;
        continue;
      }
      const close = /^\{\/(if|ifnot)\}/.exec(src.slice(i));
      if (close) {
        flush();
        if (stack.length > 1) stack.pop();
        i += close[0].length - 1;
        continue;
      }
      // choice: tìm dấu } đóng, tôn trọng lồng nhau
      let depth = 0;
      let end = -1;
      for (let j = i; j < src.length; j += 1) {
        const c = src[j];
        if (c === "\\") {
          j += 1;
          continue;
        }
        if (c === "{") depth += 1;
        else if (c === "}") {
          depth -= 1;
          if (depth === 0) {
            end = j;
            break;
          }
        }
      }
      if (end === -1) {
        buf += ch;
        continue;
      }
      flush();
      cur().push({ t: "choice", raw: src.slice(i + 1, end) });
      i = end;
      continue;
    }

    buf += ch;
  }

  flush();
  return root;
}

/** Tách phần thân của choice thành các phương án ở mức ngoài cùng. */
function splitChoices(raw) {
  const out = [];
  let depth = 0;
  let buf = "";
  for (let i = 0; i < raw.length; i += 1) {
    const c = raw[i];
    if (c === "\\") {
      buf += c + (raw[i + 1] ?? "");
      i += 1;
      continue;
    }
    if (c === "{") depth += 1;
    else if (c === "}") depth -= 1;
    if (c === "|" && depth === 0) {
      out.push(buf);
      buf = "";
      continue;
    }
    buf += c;
  }
  out.push(buf);
  return out;
}

/* -------------------------------- render --------------------------------- */

function valueOf(ctx, name) {
  const v = ctx?.[name];
  if (v === undefined || v === null) return "";
  return String(v).trim();
}

function renderNodes(nodes, ctx, rng, depth) {
  if (depth > MAX_DEPTH) return "";
  let out = "";
  for (const n of nodes) {
    if (n.t === "lit") {
      out += n.v;
    } else if (n.t === "var") {
      const v = valueOf(ctx, n.name);
      out += v || (n.fallback !== null ? n.fallback : "");
    } else if (n.t === "choice") {
      const opts = splitChoices(n.raw);
      const chosen = opts.length ? pick(opts, rng) : "";
      out += renderSource(chosen, ctx, rng, depth + 1);
    } else if (n.t === "block") {
      const has = !!valueOf(ctx, n.name);
      const show = n.kind === "if" ? has : !has;
      if (show) out += renderNodes(n.body, ctx, rng, depth + 1);
    }
  }
  return out;
}

function renderSource(src, ctx, rng, depth) {
  return renderNodes(tokenize(src), ctx, rng, depth);
}

/**
 * Render một template.
 * @param {string} template
 * @param {object} [ctx]     biến thay thế
 * @param {object} [opts]    { rng, maxLength, fallback }
 * @returns {string}
 */
export function render(template, ctx = {}, opts = {}) {
  const rng = typeof opts.rng === "function" ? opts.rng : Math.random;
  let out = renderSource(String(template ?? ""), ctx, rng, 0);
  out = tidy(out);
  if (opts.maxLength && out.length > opts.maxLength) {
    out = cutWords(out, opts.maxLength);
  }
  return out;
}

/**
 * Render N phương án KHÁC NHAU (dùng khi gửi nhiều lead, tránh trùng câu).
 * Nếu template không đủ biến thể để tạo đủ N câu khác nhau, trả về ít hơn.
 */
export function renderVariants(template, ctx = {}, n = 5, opts = {}) {
  const rng = typeof opts.rng === "function" ? opts.rng : Math.random;
  const seen = new Set();
  const out = [];
  const maxTries = Math.max(n * 12, 40);
  for (let i = 0; i < maxTries && out.length < n; i += 1) {
    let s = render(template, ctx, { ...opts, rng });
    if (!s) continue;
    if (seen.has(s)) continue;
    seen.add(s);
    out.push(s);
  }
  return out;
}

/** Chuẩn hoá khoảng trắng: gộp space, bỏ space thừa trước dấu câu. */
export function tidy(s) {
  return String(s ?? "")
    .replace(/[ \t\u00a0]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/ +([,.!?;:…)])/g, "$1")
    .replace(/\(\s+/g, "(")
    .trim();
}

/** Cắt theo ranh giới từ, không vượt max ký tự. */
export function cutWords(s, max) {
  const t = String(s ?? "");
  if (t.length <= max) return t;
  const cut = t.slice(0, max + 1);
  const sp = cut.lastIndexOf(" ");
  return (sp > max * 0.6 ? cut.slice(0, sp) : t.slice(0, max)).replace(/[\s,;:.-]+$/, "") + "…";
}

/**
 * Đếm số biến thể lý thuyết.
 *
 * Quy tắc: một DÃY node nhân số biến thể của từng node với nhau; một CHOICE
 * thì CỘNG số biến thể của các phương án (vì mỗi lần chỉ in một phương án).
 * Vì thế "{a|b} {c|d|e}" = 2*3 = 6, còn "{a|{b|c}}" = 1 + 2 = 3 (không phải 4).
 *
 * Khối {#if}/{#ifnot} phụ thuộc context lúc chạy nên chỉ ước lượng theo thân
 * khối — đây là cận trên, không phải con số chính xác.
 */
export function variantCount(template) {
  const countSeq = (nodes) =>
    nodes.reduce((acc, n) => {
      if (n.t === "choice") {
        const opts = splitChoices(n.raw);
        const sum = opts.reduce((s, o) => s + countSeq(tokenize(o)), 0);
        return acc * Math.max(sum, 1);
      }
      if (n.t === "block") return acc * Math.max(countSeq(n.body), 1);
      return acc;
    }, 1);
  return countSeq(tokenize(String(template ?? "")));
}

export const spin = { render, renderVariants, variantCount, tidy, cutWords, seededRng };
export default spin;
