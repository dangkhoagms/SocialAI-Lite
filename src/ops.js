import fs from "node:fs";
import path from "node:path";
import { ROOT } from "./store.js";
import { safeJson } from "./util.js";

const OPS_DIR = path.join(ROOT, "ops");

/**
 * Built-in operations guarantee the dashboard is usable before/without
 * extracted manifests. Manifests merged later take precedence by id.
 */
const BUILTIN = {
  facebook: {
    platform: "facebook",
    label: "Facebook",
    hosts: ["www.facebook.com", "web.facebook.com", "m.facebook.com", "facebook.com"],
    loginUrl: "https://www.facebook.com/",
    cookieDomain: ".facebook.com",
    requiredCookies: ["c_user", "xs"],
    ops: [
      {
        id: "account.check",
        label: "Kiểm tra đăng nhập",
        category: "Account",
        method: "GET",
        url: "https://www.facebook.com/me",
        // Top-level navigation: browsers send no Origin here, and FB answers a
        // stray Origin (or missing sec-fetch-*) with a generic 400 error page.
        origin: false,
        redirect: "manual",
        headers: {
          accept: "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
          "sec-fetch-dest": "document",
          "sec-fetch-mode": "navigate",
          "sec-fetch-site": "none",
          "sec-fetch-user": "?1",
          "upgrade-insecure-requests": "1",
        },
        params: [],
        expect: {
          status: [200, 301, 302],
          // 3xx to these = session gone; any 4xx/5xx = blocked, not "expired".
          authFailLocation: "/(login|checkpoint|recover|help)",
          // A real session redirects /me to the profile permalink, never to
          // the bare homepage. Anything else counts as "not signed in".
          authOkLocation: "^https://www\\.facebook\\.com/(profile\\.php\\?id=\\d+|[A-Za-z0-9._-]{3,})/?$",
        },
        captureNeeded: false,
        notes: "200 hoặc 302 về trang cá nhân (profile.php?id=… hoặc /tên.người.dùng) = còn phiên. 302 về /login, /checkpoint, hoặc về trang chủ = hết phiên. 4xx (trang \"Sorry, something went wrong\") = FB chặn request theo IP, chưa kết luận được — thử \"Chạy trong trình duyệt\".",
      },
      {
        id: "graphql.raw",
        label: "GraphQL thô (doc_id)",
        category: "Advanced",
        method: "POST",
        url: "https://www.facebook.com/api/graphql/",
        headers: { "content-type": "application/x-www-form-urlencoded", "x-fb-friendly-name": "{{friendly_name}}" },
        bodyTemplate:
          "av={{c_user}}&__user={{c_user}}&__a=1&__req=1&fb_api_caller_class=RelayModern&fb_api_req_friendly_name={{friendly_name}}&doc_id={{doc_id}}&variables={{variables|url}}",
        params: [
          { name: "friendly_name", label: "Tên friendly (vd ComposerStoryCreateMutation)", type: "string", required: true },
          { name: "doc_id", label: "doc_id", type: "string", required: true },
          { name: "variables", label: "Variables (JSON)", type: "json", required: true, example: "{}" },
        ],
        captureNeeded: false,
        notes: "Dùng doc_id lấy từ extension recorder hoặc từ report features-facebook.md.",
      },
      {
        id: "http.request",
        label: "HTTP tuỳ ý",
        category: "Advanced",
        method: "POST",
        url: "{{url}}",
        headers: { "content-type": "application/json" },
        bodyTemplate: "{{body}}",
        params: [
          { name: "url", label: "URL", type: "string", required: true },
          { name: "body", label: "Body", type: "textarea", required: false, example: "{}" },
        ],
        captureNeeded: false,
        notes: "Gọi endpoint bất kỳ bằng cookie của account.",
      },
    ],
  },
  zalo: {
    platform: "zalo",
    label: "Zalo",
    hosts: ["chat.zalo.me", "zalo.me"],
    loginUrl: "https://chat.zalo.me/",
    cookieDomain: ".zalo.me",
    requiredCookies: ["zpsid"],
    ops: [
      {
        id: "account.check",
        label: "Kiểm tra đăng nhập",
        category: "Account",
        method: "GET",
        url: "https://chat.zalo.me/api/social/profile/me",
        headers: { accept: "application/json" },
        params: [],
        captureNeeded: false,
        notes: "Trả JSON profile nếu zpsid còn hạn.",
      },
      {
        id: "http.request",
        label: "HTTP tuỳ ý",
        category: "Advanced",
        method: "POST",
        url: "{{url}}",
        headers: { "content-type": "application/json" },
        bodyTemplate: "{{body}}",
        params: [
          { name: "url", label: "URL", type: "string", required: true },
          { name: "body", label: "Body", type: "textarea", required: false },
        ],
        captureNeeded: false,
        notes: "Gọi API Zalo bất kỳ bằng cookie của account.",
      },
    ],
  },
};

let cache = null;
let cacheAt = 0;

function readManifests() {
  const out = {};
  if (!fs.existsSync(OPS_DIR)) return out;
  for (const file of fs.readdirSync(OPS_DIR)) {
    if (!file.endsWith(".json")) continue;
    const full = path.join(OPS_DIR, file);
    try {
      const parsed = safeJson(fs.readFileSync(full, "utf8"));
      if (!parsed || !parsed.platform || !Array.isArray(parsed.ops)) continue;
      parsed._source = file;
      out[parsed.platform] = parsed;
    } catch (err) {
      console.error(`[ops] ${file}: ${err.message}`);
    }
  }
  return out;
}

export function getPacks({ customOps = [] } = {}) {
  const now = Date.now();
  if (cache && now - cacheAt < 1500) return cache;
  const manifests = readManifests();
  const merged = {};
  for (const [platform, builtin] of Object.entries(BUILTIN)) {
    const manifest = manifests[platform];
    const opsById = new Map(builtin.ops.map((o) => [o.id, o]));
    if (manifest) {
      for (const op of manifest.ops) opsById.set(op.id, { ...op, platform });
    }
    for (const op of customOps.filter((o) => o.platform === platform)) {
      opsById.set(op.id, { ...op, platform, custom: true });
    }
    merged[platform] = {
      ...builtin,
      ...(manifest || {}),
      ops: [...opsById.values()].sort((a, b) => (a.category || "").localeCompare(b.category || "") || a.id.localeCompare(b.id)),
    };
  }
  // Platforms that only exist as manifests (future additions).
  for (const [platform, manifest] of Object.entries(manifests)) {
    if (merged[platform]) continue;
    merged[platform] = { ...manifest, ops: manifest.ops.map((o) => ({ ...o, platform })) };
  }
  // Gắn `platform` cho MỌI op (op builtin không tự khai báo) để nơi gọi không phải
  // nhớ op đến từ pack nào — manifests và custom ops trước đây có, builtin thì không.
  for (const pack of Object.values(merged)) {
    pack.ops = pack.ops
      .map((op) => (op.platform ? op : { ...op, platform: pack.platform }))
      .map(normalizeOp)
      .map(markRunnable);
  }
  cache = merged;
  cacheAt = now;
  return merged;
}

const HTTP_METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"]);

/** Manifests produced by the reverse-engineering pass use `{param}` placeholders
 *  (single braces) and sometimes an opaque URL `{opaque: ...}`. Normalise them
 *  to the runtime's `{{param}}` convention so both manifest generations run the
 *  same code path. */
function normalizeOp(op) {
  const params = Array.isArray(op.params) ? op.params : [];
  const names = params.map((p) => p.name).filter(Boolean);
  const hasParam = (n) => names.includes(n);
  const fieldsParam = () =>
    params.find((p) => p.name === "fields") || {
      name: "fields",
      label: "fields",
      type: "string",
      required: false,
      default: "id,name,category,category_list,picture.width(720),picture.height(720)",
      desc: "Danh sách field Graph API (mặc định lấy từ node).",
    };

  let url = String(op.url || "");
  const addParam = [];
  // `{...}` = field list resolved at runtime by the node.
  if (url.includes("{...}")) {
    url = url.replace(/\{\.\.\.\}/g, "{{fields}}");
    if (!hasParam("fields")) addParam.push(fieldsParam());
  }
  // `{name}` single-brace placeholders for declared parameters.
  url = url.replace(/(?<!\{)\{([A-Za-z_][\w]*)\}(?!\})/g, (m, name) => (hasParam(name) ? `{{${name}}}` : m));

  const out = { ...op, url, params: addParam.length ? [...params, ...addParam] : params };
  // Body JSON built from declared params for ops that only document the wire.
  if (!out.bodyTemplate && ["POST", "PUT", "PATCH"].includes(String(out.method || "").toUpperCase()) && out.wire === "json") {
    out.bodyFromParams = true;
    out.bodyNote =
      "Body JSON gửi đúng tên tham số của node. Graph API có thể cần map field (vd text → message) — chưa xác minh, hãy kiểm tra response lỗi để chỉnh.";
  }
  return out;
}

/** Ops that document a browser-only / multi-step / websocket flow cannot be
 *  dispatched from the server as a single HTTP request. Keep them in the
 *  catalogue (they are the reverse-engineering record) but flag them. */
function markRunnable(op) {
  const method = String(op.method || "").toUpperCase();
  const url = String(op.url || "");
  const problems = [];
  if (!HTTP_METHODS.has(method)) problems.push(`phương thức ${method || "(trống)"} chỉ chạy được trong ngữ cảnh trình duyệt/websocket`);
  if (!url) problems.push("không có URL tĩnh");
  if (url.includes("{opaque:")) problems.push("endpoint do host runtime cung cấp (opaque), phải capture");
  if (url.includes("<") || url.includes(" -> ")) problems.push("URL dựng động, cần nhiều bước");
  if (op.captureNeeded && problems.length === 0) {
    // Op khai báo `transport: "browser"` biết rõ vì sao nó không chạy được từ
    // server (chữ ký X-Bogus/msToken, DOM-only, nhiều bước) — nói đúng lý do đó
    // thay vì câu chung "cần capture".
    const reason = op.transport === "browser"
      ? "phải chạy trong Chrome đang đăng nhập qua extension (xem notes)"
      : "cần capture runtime để chốt URL/params";
    return { ...op, runnable: false, referenceOnly: true, referenceReason: reason };
  }
  if (problems.length) return { ...op, runnable: false, referenceOnly: true, referenceReason: problems.join("; ") };
  return { ...op, runnable: true };
}

export function listPlatforms(opts) {
  return Object.values(getPacks(opts)).map((p) => ({
    platform: p.platform,
    label: p.label,
    hosts: p.hosts || [],
    loginUrl: p.loginUrl || "",
    cookieDomain: p.cookieDomain || "",
    requiredCookies: p.requiredCookies || [],
    opCount: p.ops.length,
    categories: [...new Set(p.ops.map((o) => o.category || "Other"))],
    source: p._source || "builtin",
  }));
}

export function getOp(platform, opId, opts = {}) {
  const pack = getPacks(opts)[platform];
  if (!pack) return null;
  return pack.ops.find((o) => o.id === opId) || null;
}

export function validateParams(op, params = {}) {
  const errors = [];
  for (const p of op.params || []) {
    const val = params[p.name];
    if (p.required && (val === undefined || val === null || val === "")) {
      errors.push(`thiếu tham số bắt buộc: ${p.label || p.name}`);
    }
    if (val !== undefined && p.type === "json" && typeof val === "string" && val.trim()) {
      try {
        JSON.parse(val);
      } catch {
        errors.push(`${p.label || p.name} không phải JSON hợp lệ`);
      }
    }
    if (val !== undefined && p.type === "number" && Number.isNaN(Number(val))) {
      errors.push(`${p.label || p.name} phải là số`);
    }
  }
  return errors;
}