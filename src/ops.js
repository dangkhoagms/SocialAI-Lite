import fs from "node:fs";
import path from "node:path";
import { ROOT } from "./store.js";
import { safeJson } from "./util.js";
import { OPERATIONS as TIKTOK_OPERATIONS } from "./tiktok.js";

const OPS_DIR = path.join(ROOT, "ops");

/* ------------------------------ tiện ích TikTok ------------------------------ */

// Nhãn/ghi chú của kênh TikTok sống ở src/tiktok.js (một nguồn duy nhất), phần
// wire (method/url/params/headers) khai báo ngay trong pack bên dưới. Nhờ vậy
// không thể có chuyện notes nói "chạy được bằng HTTP" mà op lại cần chữ ký.
const TIKTOK_META = new Map(TIKTOK_OPERATIONS.map((o) => [o.id, o]));

/**
 * Dựng một op TikTok từ bảng mô tả trong src/tiktok.js.
 *
 * captureNeeded suy ra từ `transport`: op "browser" (cần chữ ký X-Bogus/msToken,
 * cần DOM, hoặc nhiều bước) không thể dispatch bằng một HTTP request ⇒ phải
 * capture/chạy qua extension, và markRunnable() sẽ đánh referenceOnly. Nhờ suy ra
 * mà không op nào "quên" cờ này.
 *
 * `wafBlocked` là lý do RIÊNG (đo 17/11/2026): trang HTML của TikTok trả thử thách
 * SlardarWAF cho IP máy chủ, nên op không chạy được dù không cần chữ ký. Cờ này
 * chỉ để markRunnable() nói đúng nguyên nhân, không đổi cách dispatch.
 */
function tt(id, wire) {
  const meta = TIKTOK_META.get(id);
  if (!meta) throw new Error(`[ops] thiếu mô tả TikTok cho op "${id}" trong src/tiktok.js`);
  return {
    id,
    label: meta.label,
    category: meta.category,
    transport: meta.transport,
    needsSignature: Boolean(meta.needsSignature),
    wafBlocked: Boolean(meta.wafBlocked),
    notes: meta.notes,
    captureNeeded: meta.transport === "browser",
    ...wire,
  };
}

// Header của một lần ĐIỀU HƯỚNG thật (mở trang HTML): trình duyệt không gửi
// Origin, và TikTok trả trang lỗi nếu thấy sec-fetch-* không khớp.
const TT_NAV_HEADERS = {
  accept: "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
  "sec-fetch-dest": "document",
  "sec-fetch-mode": "navigate",
  "sec-fetch-site": "none",
  "sec-fetch-user": "?1",
  "upgrade-insecure-requests": "1",
};

const TT_JSON_HEADERS = { accept: "application/json, text/plain, */*" };
const TT_FORM_HEADERS = {
  accept: "application/json, text/plain, */*",
  "content-type": "application/x-www-form-urlencoded",
};

const ttCount = (label = "Số lượng mỗi trang", def = 20) => ({
  name: "count",
  label,
  type: "number",
  required: false,
  default: def,
  desc: "TikTok thường trả tối đa 20–35 item mỗi lần; đừng xin quá lớn.",
});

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
  tiktok: {
    platform: "tiktok",
    label: "TikTok",
    hosts: ["www.tiktok.com", "tiktok.com"],
    loginUrl: "https://www.tiktok.com/",
    cookieDomain: ".tiktok.com",
    // sessionid là cookie DUY NHẤT chứng minh đã đăng nhập; các cookie khác chỉ
    // là định danh phiên và CSRF (xem cookieNotes).
    requiredCookies: ["sessionid"],
    cookieNotes:
      "sessionid = phiên đăng nhập (bắt buộc). tt_csrf_token = CSRF token mà mọi thao tác GHI (bình luận, thích, lưu, follow, xoá, đăng) phải gửi kèm — thiếu thì TikTok trả lỗi verify dù sessionid còn hạn. msToken/ttwid/uid_tt/tt_chain_token do trang tự sinh, không cần nhập tay.",
    ops: [
      /* ------------------------------- Account ------------------------------- */
      tt("account.check", {
        method: "GET",
        url: "https://www.tiktok.com/passport/web/account/info/?aid=1459",
        headers: { accept: "application/json" },
        params: [],
        // Hết phiên TikTok vẫn trả 200, chỉ đổi message → phải loại trường hợp đó.
        // Kết luận cuối cùng nên lấy từ tiktok.isValidSession(response.body).
        expect: { status: [200], notContains: "user_not_login" },
      }),
      tt("account.profile", {
        method: "GET",
        url: "https://www.tiktok.com/@{{handle}}",
        origin: false,
        redirect: "follow",
        headers: TT_NAV_HEADERS,
        params: [
          {
            name: "handle",
            label: "Tên kênh (handle)",
            type: "string",
            required: true,
            example: "@tiktok",
            desc: "Chỉ phần tên, không cần @. Người dùng dán link thì chuẩn hoá bằng tiktok.normHandle() trước.",
          },
        ],
        expect: { status: [200] },
      }),
      tt("account.stats", {
        // Cùng một GET với account.profile — khác nhau ở chỗ đọc kết quả. Tách op
        // để agent chọn đúng việc, nhưng đừng gọi cả hai cho một lần cần số liệu.
        method: "GET",
        url: "https://www.tiktok.com/@{{handle}}",
        origin: false,
        redirect: "follow",
        headers: TT_NAV_HEADERS,
        params: [
          {
            name: "handle",
            label: "Tên kênh (handle)",
            type: "string",
            required: true,
            example: "@tiktok",
            desc: "Handle của chính kênh đang dùng (hoặc kênh muốn xem).",
          },
        ],
        expect: { status: [200] },
      }),

      /* -------------------------------- Video -------------------------------- */
      tt("video.list", {
        method: "GET",
        url: "https://www.tiktok.com/api/post/item_list/?aid=1988&count={{count}}&cursor=0&secUid={{secUid}}",
        headers: TT_JSON_HEADERS,
        params: [
          {
            name: "secUid",
            label: "secUid của kênh",
            type: "string",
            required: true,
            desc: "Lấy trong blob hồ sơ (user.secUid) hoặc từ request đã capture; không phải user id.",
          },
          ttCount(),
        ],
        expect: { status: [200] },
      }),
      tt("video.detail", {
        method: "GET",
        url: "https://www.tiktok.com/@{{username}}/video/{{videoId}}",
        origin: false,
        redirect: "follow",
        headers: TT_NAV_HEADERS,
        params: [
          { name: "username", label: "Handle tác giả", type: "string", required: true, example: "@tiktok" },
          { name: "videoId", label: "ID video", type: "string", required: true, example: "7300000000000000000" },
        ],
        expect: { status: [200] },
      }),
      tt("video.stats", {
        method: "GET",
        url: "https://www.tiktok.com/api/item/detail/?itemId={{videoId}}",
        headers: TT_JSON_HEADERS,
        params: [{ name: "videoId", label: "ID video", type: "string", required: true, example: "7300000000000000000" }],
        expect: { status: [200] },
      }),
      tt("video.comment", {
        method: "POST",
        url: "https://www.tiktok.com/api/comment/publish/",
        headers: TT_FORM_HEADERS,
        bodyTemplate: "aweme_id={{videoId}}&text={{text|url}}&comment_id=0",
        params: [
          { name: "videoId", label: "ID video", type: "string", required: true, example: "7300000000000000000" },
          { name: "text", label: "Nội dung bình luận", type: "textarea", required: true, example: "Video hay quá!" },
        ],
        expect: { status: [200] },
      }),
      tt("video.like", {
        method: "POST",
        url: "https://www.tiktok.com/api/commit/item/digg/",
        headers: TT_FORM_HEADERS,
        bodyTemplate: "aweme_id={{videoId}}&type=1",
        params: [{ name: "videoId", label: "ID video", type: "string", required: true, example: "7300000000000000000" }],
        expect: { status: [200] },
      }),
      tt("video.favorite", {
        method: "POST",
        url: "https://www.tiktok.com/api/commit/item/collect/",
        headers: TT_FORM_HEADERS,
        bodyTemplate: "aweme_id={{videoId}}",
        params: [{ name: "videoId", label: "ID video", type: "string", required: true, example: "7300000000000000000" }],
        expect: { status: [200] },
      }),
      tt("video.oembed", {
        method: "GET",
        url: "https://www.tiktok.com/oembed?url={{url|url}}",
        headers: TT_JSON_HEADERS,
        params: [
          {
            name: "url",
            label: "Link video công khai",
            type: "string",
            required: true,
            example: "https://www.tiktok.com/@tiktok/video/7300000000000000000",
            desc: "Dùng tiktok.videoUrl(handle, videoId) để dựng link chuẩn.",
          },
        ],
        expect: { status: [200] },
      }),

      /* ------------------------------- Content ------------------------------- */
      tt("video.publish", {
        // Không có URL tĩnh: upload là 3 bước (auth → PUT chunk → create) trong
        // trang TikTok Studio. Giữ method "BROWSER" để markRunnable() chặn rõ ràng.
        method: "BROWSER",
        url: "",
        params: [
          { name: "caption", label: "Mô tả video", type: "textarea", required: false, example: "Mẹo nhỏ mỗi ngày #tiktok" },
          { name: "privacy", label: "Chế độ hiển thị", type: "string", required: false, default: "public", desc: "public | friends | private (theo đúng lựa chọn trong TikTok Studio)." },
        ],
      }),
      tt("video.delete", {
        method: "POST",
        url: "https://www.tiktok.com/api/item/delete/",
        headers: TT_FORM_HEADERS,
        bodyTemplate: "aweme_id={{videoId}}",
        params: [{ name: "videoId", label: "ID video cần xoá", type: "string", required: true, example: "7300000000000000000" }],
        expect: { status: [200] },
      }),

      /* -------------------------------- Social ------------------------------- */
      tt("user.profile", {
        method: "GET",
        url: "https://www.tiktok.com/@{{handle}}",
        origin: false,
        redirect: "follow",
        headers: TT_NAV_HEADERS,
        params: [{ name: "handle", label: "Handle người dùng", type: "string", required: true, example: "@tiktok" }],
        expect: { status: [200] },
      }),
      tt("user.follow", {
        method: "POST",
        url: "https://www.tiktok.com/api/commit/follow/user/",
        headers: TT_FORM_HEADERS,
        bodyTemplate: "user_id={{userId}}&type=1&sec_user_id={{secUid}}",
        params: [
          { name: "userId", label: "User id người được theo dõi", type: "string", required: true },
          { name: "secUid", label: "secUid (nếu có)", type: "string", required: false, default: "" },
        ],
        expect: { status: [200] },
      }),
      tt("user.unfollow", {
        method: "POST",
        url: "https://www.tiktok.com/api/commit/follow/user/",
        headers: TT_FORM_HEADERS,
        bodyTemplate: "user_id={{userId}}&type=0&sec_user_id={{secUid}}",
        params: [
          { name: "userId", label: "User id người bỏ theo dõi", type: "string", required: true },
          { name: "secUid", label: "secUid (nếu có)", type: "string", required: false, default: "" },
        ],
        expect: { status: [200] },
      }),
      tt("user.search", {
        method: "GET",
        url: "https://www.tiktok.com/api/search/user/full/?keyword={{keyword|url}}&count={{count}}&cursor=0",
        headers: TT_JSON_HEADERS,
        params: [
          { name: "keyword", label: "Từ khoá", type: "string", required: true, example: "bất động sản" },
          ttCount(),
        ],
        expect: { status: [200] },
      }),

      /* -------------------------------- Inbox -------------------------------- */
      tt("message.list", {
        method: "WS",
        url: "wss://im-api.tiktok.com/ws/v2",
        params: [{ name: "cursor", label: "Con trỏ phân trang (nếu có)", type: "string", required: false, default: "" }],
      }),
      tt("message.send", {
        method: "WS",
        url: "wss://im-api.tiktok.com/ws/v2",
        params: [
          { name: "threadId", label: "ID hội thoại", type: "string", required: true },
          { name: "text", label: "Nội dung tin nhắn", type: "textarea", required: true, example: "Chào bạn, mình gửi thông tin nhé." },
        ],
      }),
      tt("message.read", {
        method: "WS",
        url: "wss://im-api.tiktok.com/ws/v2",
        params: [{ name: "threadId", label: "ID hội thoại", type: "string", required: true }],
      }),

      /* ------------------------------ Discovery ------------------------------ */
      tt("feed.recommended", {
        method: "GET",
        url: "https://www.tiktok.com/api/recommend/item_list/?aid=1988&count={{count}}&cursor=0",
        headers: TT_JSON_HEADERS,
        params: [ttCount("Số video muốn lấy")],
        expect: { status: [200] },
      }),
      tt("search.videos", {
        method: "GET",
        url: "https://www.tiktok.com/api/search/item/full/?keyword={{keyword|url}}&count={{count}}&offset=0",
        headers: TT_JSON_HEADERS,
        params: [
          { name: "keyword", label: "Từ khoá", type: "string", required: true, example: "review quán ăn" },
          ttCount(),
        ],
        expect: { status: [200] },
      }),
      tt("search.hashtags", {
        method: "GET",
        url: "https://www.tiktok.com/api/search/challenge/full/?keyword={{keyword|url}}&count={{count}}&offset=0",
        headers: TT_JSON_HEADERS,
        params: [
          { name: "keyword", label: "Từ khoá hashtag", type: "string", required: true, example: "ẩm thực" },
          ttCount(),
        ],
        expect: { status: [200] },
      }),
      tt("video.comments", {
        method: "GET",
        url: "https://www.tiktok.com/api/comment/list/?aweme_id={{videoId}}&count={{count}}&cursor=0",
        headers: TT_JSON_HEADERS,
        params: [
          { name: "videoId", label: "ID video", type: "string", required: true, example: "7300000000000000000" },
          ttCount("Số bình luận mỗi trang"),
        ],
        expect: { status: [200] },
      }),

      /* ------------------------------- Advanced ------------------------------ */
      tt("http.request", {
        method: "POST",
        url: "{{url}}",
        headers: { "content-type": "application/json" },
        bodyTemplate: "{{body}}",
        params: [
          { name: "url", label: "URL", type: "string", required: true },
          { name: "body", label: "Body", type: "textarea", required: false },
        ],
      }),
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
  // Instagram: phiên nằm ở cookie sessionid của .instagram.com (dùng cho Radar Instagram).
  instagram: {
    platform: "instagram",
    label: "Instagram",
    hosts: ["www.instagram.com", "instagram.com"],
    loginUrl: "https://www.instagram.com/accounts/login/",
    cookieDomain: ".instagram.com",
    requiredCookies: ["sessionid"],
    ops: [
      {
        id: "http.request",
        label: "HTTP tuỳ ý",
        category: "Advanced",
        method: "GET",
        url: "{{url}}",
        headers: { accept: "text/html,application/json" },
        params: [{ name: "url", label: "URL", type: "string", required: true }],
        captureNeeded: false,
        notes: "Gọi trang Instagram bất kỳ bằng cookie của account.",
      },
    ],
  },
  // Threads đăng nhập bằng tài khoản Instagram; phiên nằm ở cookie sessionid của .threads.com.
  threads: {
    platform: "threads",
    label: "Threads",
    hosts: ["www.threads.com", "threads.com", "www.threads.net", "threads.net"],
    loginUrl: "https://www.threads.com/login",
    cookieDomain: ".threads.com",
    requiredCookies: ["sessionid"],
    ops: [
      {
        id: "http.request",
        label: "HTTP tuỳ ý",
        category: "Advanced",
        method: "GET",
        url: "{{url}}",
        headers: { accept: "text/html,application/json" },
        params: [{ name: "url", label: "URL", type: "string", required: true }],
        captureNeeded: false,
        notes: "Gọi trang Threads bất kỳ bằng cookie của account.",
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
    const reason = op.wafBlocked
      ? "phải chạy trong Chrome đang đăng nhập qua extension: TikTok trả trang thử thách SlardarWAF cho IP máy chủ (đo 17/11/2026, trang 1.462 byte không có blob rehydration)"
      : op.transport === "browser"
        ? "phải chạy trong Chrome đang đăng nhập qua extension: TikTok yêu cầu chữ ký X-Bogus/msToken hoặc thao tác DOM (xem notes)"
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