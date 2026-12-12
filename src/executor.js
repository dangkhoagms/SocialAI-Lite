import { assertAllowed } from "./network-policy.js";
import crypto from "node:crypto";
import { cookieHeader, mergeSetCookie, parseCookies, renderTemplate, truncate } from "./util.js";

/**
 * Default Zalo service hosts (fallback until /api/login/getServerInfo returns
 * the real zpw_service_map_v3 for the signed-in session).
 */
export const ZALO_DEFAULT_SERVICES = {
  friend: "https://friend.chat.zalo.me",
  group: "https://group.chat.zalo.me",
  jr: "https://jr.chat.zalo.me",
  id: "https://id.zalo.me",
  wpa: "https://wpa.chat.zalo.me",
  media: "https://media.chat.zalo.me",
  file: "https://file.chat.zalo.me",
  board: "https://board.chat.zalo.me",
  poll: "https://poll.chat.zalo.me",
  chat: "https://chat.zalo.me",
  profile: "https://profile.zalo.me",
  sapi: "https://sapi.zalo.me",
};

/**
 * Zalo web encrypts `params` with AES-256-CBC, zero IV, PKCS7, key = secretKey
 * (UTF-8; md5 fallback when the key is not exactly 32 bytes). Output is base64.
 * Matches encodeAES() recovered from the n8n Zalo SDK (`zalo-api` bundled lib).
 */
export function encodeZaloParams(secretKey, payload) {
  const plaintext = JSON.stringify(payload ?? {});
  let keyBytes = Buffer.from(String(secretKey), "utf8");
  if (keyBytes.length !== 32) keyBytes = crypto.createHash("md5").update(keyBytes).digest();
  const iv = Buffer.alloc(16, 0);
  const cipher = crypto.createCipheriv("aes-256-cbc", keyBytes, iv);
  const out = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return out.toString("base64");
}

/**
 * Coerce a UI string into the JSON type an op declares. Union type strings
 * like "string | number | boolean | object" are treated as "leave as-is" so an
 * ID that looks numeric is never silently turned into a number.
 */
function coerceParam(value, type = "string") {
  if (value === undefined || value === null || value === "") return undefined;
  const raw = String(type || "").toLowerCase().trim();
  const isUnion = raw.includes("|");
  const t = isUnion ? "" : raw;
  if (t === "json" || t === "object" || t === "array") {
    if (typeof value === "object") return value;
    const str = String(value).trim();
    if ((str.startsWith("{") && str.endsWith("}")) || (str.startsWith("[") && str.endsWith("]"))) {
      try { return JSON.parse(str); } catch { return value; }
    }
    return value;
  }
  if ((t === "number" || t === "int" || t === "float") && typeof value === "string" && value.trim() !== "" && !Number.isNaN(Number(value))) {
    return Number(value);
  }
  if (t === "bool" || t === "boolean") {
    if (value === "true" || value === true) return true;
    if (value === "false" || value === false) return false;
  }
  return value;
}
import { requestViaProxy } from "./proxy.js";

const DEFAULT_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

function hostOf(url) {
  try {
    return new URL(url).hostname;
  } catch {
    return "";
  }
}

function originFor(url) {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

const enc = new TextEncoder();

function buildMultipart(fields = {}, files = []) {
  const boundary = `----RevidAPI${Date.now().toString(16)}${Math.random().toString(16).slice(2)}`;
  const chunks = [];
  for (const [name, value] of Object.entries(fields)) {
    if (value === undefined || value === null) continue;
    chunks.push(enc.encode(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`));
  }
  for (const file of files) {
    const bytes = Buffer.from(file.base64 || "", "base64");
    chunks.push(enc.encode(`--${boundary}\r\nContent-Disposition: form-data; name="${file.field || "file"}"; filename="${file.filename || "file.bin"}"\r\nContent-Type: ${file.contentType || "application/octet-stream"}\r\n\r\n`));
    chunks.push(bytes, enc.encode("\r\n"));
  }
  chunks.push(enc.encode(`--${boundary}--\r\n`));
  return { body: Buffer.concat(chunks), contentType: `multipart/form-data; boundary=${boundary}` };
}

/**
 * Build the final request (URL, method, headers, body) for an op without
 * sending it. Used by both the local executor and the browser bridge.
 */
export function prepareRequest({ account, op, params = {}, settings = {}, extraHeaders = {}, includeCookieHeader = true }) {
  // Apply manifest defaults for anything the caller left empty.
  const withDefaults = { ...params };
  for (const p of op.params || []) {
    if (p.default === undefined) continue;
    if (withDefaults[p.name] === undefined || withDefaults[p.name] === null || withDefaults[p.name] === "") {
      withDefaults[p.name] = p.default;
    }
  }
  params = withDefaults;

  const cookies = { ...(account.cookies || {}) };
  const cookiesObj = parseCookies(cookies);
  const userAgent = account.userAgent || DEFAULT_UA;

  const vars = {
    ...params,
    cookie: cookiesObj,
    cookies: cookiesObj,
    account: { id: account.id, label: account.label, platform: account.platform, userAgent },
    docIds: account.docIds || op.docIds || {},
    env: { userAgent },
  };
  if (op.docIds) vars.docIds = { ...op.docIds, ...vars.docIds };

  const extra = account.extra || {};
  vars.extra = extra;
  vars.secretKey = extra.zaloSecretKey || "";

  // Resolve {svc:key} virtual hosts (Zalo service map).
  let rawUrl = op.url || "";
  if (rawUrl.includes("{svc:")) {
    const serviceMap = { ...ZALO_DEFAULT_SERVICES, ...(settings.zaloServiceMap || {}), ...(extra.serviceMap || {}) };
    rawUrl = rawUrl.replace(/\{svc:([\w.-]+)\}/g, (_, key) => {
      const host = serviceMap[key];
      if (!host) {
        throw new Error(`Chưa biết host cho service "${key}". Cập nhật map trong Tài khoản → Sửa → extra.serviceMap.`);
      }
      return host;
    });
  }

  let url = renderTemplate(rawUrl, vars);

  // Facebook Graph API authenticates with a user/page access token, not the
  // browser cookie jar. Inject it when the account carries one.
  if (account.platform === "facebook" && /(^|\.)graph\.facebook\.com$/.test(hostOf(url))) {
    const token = extra.accessToken || extra.fbAccessToken;
    if (token && !/[?&]access_token=/.test(url)) {
      url += (url.includes("?") ? "&" : "?") + `access_token=${encodeURIComponent(token)}`;
    }
  }
  assertAllowed(url);
  const method = (op.method || "GET").toUpperCase();

  const headers = {};
  for (const [k, v] of Object.entries(op.headers || {})) {
    headers[k.toLowerCase()] = renderTemplate(v, vars, { strict: false });
  }
  headers["user-agent"] ||= userAgent;
  headers["accept-language"] ||= "vi-VN,vi;q=0.9,en;q=0.8";
  const origin = originFor(url);
  if (origin && op.origin !== false) {
    headers["origin"] ||= origin;
    headers["referer"] ||= `${origin}/`;
  }
  // Navigation-style ops: add Chrome client hints matching the UA version.
  if (headers["sec-fetch-mode"] === "navigate") {
    const ver = /Chrome\/(\d+)/.exec(headers["user-agent"] || "")?.[1];
    if (ver && !headers["sec-ch-ua"]) {
      headers["sec-ch-ua"] = `"Chromium";v="${ver}", "Google Chrome";v="${ver}", "Not.A/Brand";v="99"`;
      headers["sec-ch-ua-mobile"] = /Mobile/.test(headers["user-agent"]) ? "?1" : "?0";
      const ua = headers["user-agent"];
      headers["sec-ch-ua-platform"] = /Windows/.test(ua) ? '"Windows"' : /Android/.test(ua) ? '"Android"' : /Mac OS X/.test(ua) ? '"macOS"' : '"Linux"';
    }
  }
  for (const [k, v] of Object.entries(extraHeaders)) headers[k.toLowerCase()] = v;

  const cookieStr = cookieHeader(cookiesObj);
  if (cookieStr && includeCookieHeader) headers["cookie"] = cookieStr;

  let body = null;
  let files = null;
  if (method !== "GET" && method !== "HEAD") {
    if (op.bodyType === "multipart" || (op.params || []).some((p) => p.type === "file" && params[p.name])) {
      const fields = {};
      files = [];
      for (const p of op.params || []) {
        const val = params[p.name];
        if (val === undefined || val === null) continue;
        if (p.type === "file") {
          files.push({
            field: p.name,
            filename: val.filename || `${p.name}.bin`,
            contentType: val.contentType || "application/octet-stream",
            base64: val.base64 || "",
          });
        } else {
          fields[p.name] = typeof val === "object" ? JSON.stringify(val) : String(val);
        }
      }
      if (op.staticFields) Object.assign(fields, op.staticFields);
      const mp = buildMultipart(fields, files);
      body = mp.body;
      headers["content-type"] = mp.contentType;
    } else if (op.wire === "aes-params") {
      const secretKey = extra.zaloSecretKey;
      if (!secretKey) {
        throw new Error(
          "Zalo cần secretKey của phiên đăng nhập. Thêm ở Tài khoản → Sửa → Extra (zaloSecretKey), hoặc chuyển sang chế độ \"Chạy trong trình duyệt\"."
        );
      }
      const payload = {};
      for (const p of op.params || []) {
        const val = coerceParam(params[p.name], p.type);
        if (val !== undefined) payload[p.name] = val;
      }
      for (const [k, v] of Object.entries(extra.zaloPayload || {})) payload[k] = v;
      body = `params=${encodeURIComponent(encodeZaloParams(secretKey, payload))}`;
      headers["content-type"] = "application/x-www-form-urlencoded";
      headers["zpw_ver"] ||= String(extra.zpwVer || 631);
      headers["zpw_type"] ||= String(extra.zpwType || 30);
      if (!headers["accept"]) headers["accept"] = "application/json, text/plain, */*";
      if (!headers["origin"]) headers["origin"] = "https://chat.zalo.me";
      if (!headers["referer"]) headers["referer"] = "https://chat.zalo.me/";
    } else if (op.bodyFromParams) {
      const payload = {};
      for (const p of op.params || []) {
        const val = params[p.name];
        if (val === undefined || val === null || val === "") continue;
        if (op.url.includes(`{{${p.name}}}`)) continue; // path/query param, not body
        payload[p.name] = coerceParam(val, p.type);
      }
      for (const [k, v] of Object.entries(extra.payload || {})) payload[k] = v;
      body = JSON.stringify(payload);
      headers["content-type"] ||= "application/json";
    } else if (op.bodyTemplate != null) {
      const rendered = renderTemplate(op.bodyTemplate, vars);
      body = rendered;
      if (!headers["content-type"]) {
        headers["content-type"] = op.bodyType === "json" || rendered.trim().startsWith("{") || rendered.trim().startsWith("[")
          ? "application/json"
          : "application/x-www-form-urlencoded";
      }
    }
  }


  return { url, method, headers, body, cookies, userAgent };
}

/**
 * Execute one operation manifest against a signed-in account.
 * Returns the network result and the refreshed cookie jar (never mutates the account).
 */
export async function executeOp({ account, op, params = {}, settings = {}, extraHeaders = {} }) {
  const prepared = prepareRequest({ account, op, params, settings, extraHeaders });
  const { url, method, headers, cookies } = prepared;
  const body = prepared.body;
  const timeoutMs = Number(op.timeoutMs || account.timeoutMs || settings.requestTimeoutMs || 30000);
  const started = Date.now();
  let status = 0;
  let statusText = "";
  let respHeaders = {};
  let bodyText = "";

  try {
    if (account.proxy) {
      const resp = await requestViaProxy(account.proxy, { url, method, headers, body, timeoutMs });
      status = resp.status;
      statusText = resp.statusText;
      respHeaders = resp.headers;
      bodyText = resp.bodyBuffer.toString("utf8");
    } else {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const resp = await fetch(url, {
          method,
          headers,
          body,
          redirect: op.redirect || "follow",
          signal: controller.signal,
        });
        status = resp.status;
        statusText = resp.statusText;
        resp.headers.forEach((v, k) => {
          if (k.toLowerCase() === "set-cookie") (respHeaders["set-cookie"] ||= []).push(v);
          else respHeaders[k] = v;
        });
        const buf = Buffer.from(await resp.arrayBuffer());
        bodyText = buf.toString("utf8");
      } finally {
        clearTimeout(timer);
      }
    }
  } catch (err) {
    return {
      ok: false,
      error: err.name === "AbortError" ? `timeout sau ${timeoutMs}ms` : err.message,
      durationMs: Date.now() - started,
      nextCookies: cookies,
    };
  }

  const nextCookies = mergeSetCookie(cookies, respHeaders["set-cookie"]);

  const expect = op.expect || {};
  let ok = status >= 200 && status < 400;
  if (expect.status && !expect.status.includes(status)) ok = false;
  if (expect.notStatus && expect.notStatus.includes(status)) ok = false;
  if (expect.contains && !bodyText.includes(expect.contains)) ok = false;
  if (expect.notContains && bodyText.includes(expect.notContains)) ok = false;
  // Session verdict for login checks: "ok" | "expired" | "blocked".
  let verdict;
  let error;
  if (expect.authFailLocation) {
    const location = String(respHeaders["location"] || "");
    const isRedirect = status >= 300 && status < 400;
    if (isRedirect && new RegExp(expect.authFailLocation).test(location)) {
      ok = false;
      verdict = "expired";
      error = `Hết phiên / bị checkpoint (chuyển hướng về ${location})`;
    } else if (isRedirect && expect.authOkLocation && !new RegExp(expect.authOkLocation).test(location)) {
      // Signed-in accounts redirect /me to their profile page. A redirect
      // anywhere else (usually the bare homepage) means no live session —
      // Facebook serves that 302 even for garbage cookies.
      ok = false;
      verdict = "expired";
      error = `Không còn phiên đăng nhập (chuyển hướng về ${location || "trang khác"})`;
    } else if (status >= 400 || status === 0) {
      ok = false;
      verdict = "blocked";
      error = `HTTP ${status}: nền tảng chặn request (không phải hết phiên) — thử chạy qua trình duyệt/extension`;
    } else if (ok) {
      verdict = "ok";
    }
  }
  if (expect.jsonError === true) {
    try {
      const parsed = JSON.parse(bodyText);
      if (parsed && (parsed.error || parsed.errors)) ok = false;
    } catch {
      /* not json */
    }
  }

  return {
    ok,
    ...(verdict ? { verdict } : {}),
    ...(error ? { error } : {}),
    status,
    statusText,
    durationMs: Date.now() - started,
    headers: Object.fromEntries(Object.entries(respHeaders).map(([k, v]) => [k, Array.isArray(v) ? v : String(v)])),
    body: truncate(bodyText),
    nextCookies,
    request: {
      method,
      url,
      headers: Object.fromEntries(
        Object.entries(headers).map(([k, v]) => [k, k === "cookie" ? `${String(v).slice(0, 60)}…` : String(v)]),
      ),
      bodyPreview: body ? truncate(typeof body === "string" ? body : `[binary ${body.length} bytes]`, 2000) : null,
    },
  };
}

export function maskAccount(account) {
  if (!account) return account;
  return {
    ...account,
    cookies: Object.fromEntries(Object.entries(account.cookies || {}).map(([k, v]) => [k, `${String(v).slice(0, 4)}***`])),
    hasExtra: Boolean(account.extra && Object.keys(account.extra).length),
    extraKeys: Object.keys(account.extra || {}),
  };
}