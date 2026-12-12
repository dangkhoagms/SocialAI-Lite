import crypto from "node:crypto";

export const nowIso = () => new Date().toISOString();

export function id(prefix = "id") {
  return `${prefix}_${crypto.randomBytes(8).toString("hex")}`;
}

export function safeJson(text, fallback = null) {
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

export function truncate(s, n = 200_000) {
  if (typeof s !== "string") return s;
  return s.length > n ? `${s.slice(0, n)}\n…[truncated ${s.length - n} chars]` : s;
}

/** Parse "a=1; b=2" or [{name,value}] or {a:"1"} into a plain cookie map. */
export function parseCookies(input) {
  if (!input) return {};
  if (Array.isArray(input)) {
    const out = {};
    for (const c of input) {
      if (c && typeof c.name === "string" && c.name) out[c.name] = String(c.value ?? "");
    }
    return out;
  }
  if (typeof input === "object") {
    const out = {};
    for (const [k, v] of Object.entries(input)) out[k] = String(v ?? "");
    return out;
  }
  const out = {};
  for (const part of String(input).split(";")) {
    const eq = part.indexOf("=");
    if (eq > 0) out[part.slice(0, eq).trim()] = part.slice(eq + 1).trim();
  }
  return out;
}

export function cookieHeader(cookies = {}) {
  return Object.entries(cookies)
    .filter(([k]) => k)
    .map(([k, v]) => `${k}=${v}`)
    .join("; ");
}

/** Merge Set-Cookie response headers into a cookie map. */
export function mergeSetCookie(cookies, setCookieHeaders = []) {
  const next = { ...cookies };
  for (const line of [].concat(setCookieHeaders || [])) {
    const first = String(line).split(";")[0];
    const eq = first.indexOf("=");
    if (eq <= 0) continue;
    const name = first.slice(0, eq).trim();
    const value = first.slice(eq + 1).trim();
    if (!name) continue;
    if (/max-age=0/i.test(line) || /expires=thu, 01 jan 1970/i.test(line)) delete next[name];
    else next[name] = value;
  }
  return next;
}

const FILTERS = {
  url: (v) => encodeURIComponent(String(v)),
  raw: (v) => String(v),
  json: (v) => JSON.stringify(v),
  b64: (v) => Buffer.from(String(v)).toString("base64"),
  num: (v) => String(Number(v)),
  bool: (v) => (v ? "true" : "false"),
};

/**
 * Render a template with {{var}} and {{var|filter}} placeholders.
 * Unknown vars throw with a clear message so ops fail loudly rather than silently
 * posting empty content.
 */
export function renderTemplate(template, vars = {}, { strict = true } = {}) {
  if (template == null) return template;
  return String(template).replace(/\{\{([^}]+)\}\}/g, (_, expr) => {
    const [keyRaw, filterRaw] = expr.split("|").map((s) => s.trim());
    const key = keyRaw;
    let value = key.split(".").reduce((acc, k) => (acc == null ? undefined : acc[k]), vars);
    if (value === undefined || value === null) {
      if (strict) throw new Error(`missing variable: ${key}`);
      return "";
    }
    const filter = filterRaw && FILTERS[filterRaw];
    return filter ? filter(value) : String(value);
  });
}

export function maskSecret(value, keep = 4) {
  const s = String(value ?? "");
  if (s.length <= keep * 2) return "***";
  return `${s.slice(0, keep)}…${s.slice(-keep)}`;
}

export function delay(ms) {
  return new Promise((r) => setTimeout(r, ms));
}