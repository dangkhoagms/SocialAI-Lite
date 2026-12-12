/**
 * TikTok — logic thật cho kênh TikTok.
 *
 * Nguyên tắc của file này: KHÔNG giả lập thành công. Hàm nào không chắc chắn thì
 * trả `{ ok: false, reason }` bằng tiếng Việt để UI/agent nói đúng với người dùng,
 * và hàm dựng URL thì trả `""` khi đầu vào là rác.
 *
 * Vì sao một nửa danh mục phải chạy trong trình duyệt (transport = "browser"):
 *   • TikTok ký mọi request web API bằng `X-Bogus` (kèm `msToken`, có nơi còn
 *     `_signature`) do chính JS trên trang tính từ query + UA + thời điểm. Server
 *     không tự tính lại được nếu không chạy đúng bundle của TikTok — mà bundle đó
 *     đổi vài tuần một lần. Fetch thô (từ server hay từ tab) đều trả
 *     `status_code: 10201` / danh sách rỗng.
 *   • Các thao tác GHI còn cần cookie CSRF `tt_csrf_token` gửi kèm header/field.
 *   • Hộp thư (DM) chạy trên WebSocket protobuf (`im-api.tiktok.com`), không có
 *     REST tương đương.
 *   • Upload video là quy trình nhiều bước (xin token → PUT theo chunk → create),
 *     không phải một POST.
 * Vì vậy `OPERATIONS[].transport` tách rõ "http" (server tự GET bằng cookie được)
 * và "browser" (phải qua extension/Chrome của người dùng). Op nào transport
 * "browser" thì bị `ops.js` đánh `captureNeeded: true` ⇒ `runnable: false`.
 *
 * Lý do thứ ba, đo được ngày 17/11/2026 và khác hẳn chuyện chữ ký: các trang HTML
 * (`/@handle`, `/@handle/video/<id>`) KHÔNG trả HTML cho IP máy chủ nữa mà trả
 * trang thử thách của SlardarWAF (1.462 byte, `slardarClient:"SlardarWAF"`,
 * `Please wait...`, `_wafchallengeid`, không có `__UNIVERSAL_DATA_FOR_REHYDRATION__`).
 * Nghĩa là 4 op từng tưởng "GET tĩnh, không cần chữ ký" cũng không chạy được từ
 * server. Chúng mang thêm cờ `wafBlocked: true` để `ops.js` nói đúng nguyên nhân
 * với người dùng thay vì đổ lỗi cho cookie. Chỉ `account.check` (passport JSON)
 * và `video.oembed` (endpoint công khai) là thật sự gọi được từ server.
 */
import { safeJson } from "./util.js";

export const PLATFORM = "tiktok";

/** Host + cookie của kênh. `sessionid` là cookie DUY NHẤT chứng minh đã đăng nhập. */
export const HOSTS = ["www.tiktok.com", "tiktok.com"];
export const LOGIN_URL = "https://www.tiktok.com/";
export const COOKIE_DOMAIN = ".tiktok.com";
export const REQUIRED_COOKIES = ["sessionid"];
/**
 * Cookie phụ — không dùng để kết luận "còn phiên", nhưng thiếu thì một số thao
 * tác hỏng: `tt_csrf_token` là CSRF token mà thao tác GHI phải gửi kèm,
 * `msToken`/`ttwid`/`uid_tt`/`tt_chain_token` là định danh phiên cho API web.
 */
export const OPTIONAL_COOKIES = ["tt_csrf_token", "msToken", "ttwid", "uid_tt", "tt_chain_token", "odin_tt"];

/* ══════════════════════════════ 1. Endpoint ══════════════════════════════ */

/**
 * Endpoint thật đang dùng. Chỉ những endpoint dưới đây được nhắc trong notes
 * của ops.js, để không có URL "trên trời" nào lọt vào danh mục.
 */
export const ENDPOINTS = {
  // GET thuần, chỉ cần cookie — server tự gọi được.
  accountInfo: "https://www.tiktok.com/passport/web/account/info/?aid=1459",
  profilePage: "https://www.tiktok.com/@", // + handle
  videoPage: "https://www.tiktok.com/@", // + handle + /video/ + id
  oembed: "https://www.tiktok.com/oembed?url=",
  // API web — cần chữ ký X-Bogus/msToken ⇒ chỉ chạy trong trình duyệt.
  postItemList: "https://www.tiktok.com/api/post/item_list/",
  itemDetail: "https://www.tiktok.com/api/item/detail/",
  recommendList: "https://www.tiktok.com/api/recommend/item_list/",
  commentList: "https://www.tiktok.com/api/comment/list/",
  commentPublish: "https://www.tiktok.com/api/comment/publish/",
  itemDigg: "https://www.tiktok.com/api/commit/item/digg/",
  itemCollect: "https://www.tiktok.com/api/commit/item/collect/",
  followUser: "https://www.tiktok.com/api/commit/follow/user/",
  searchItem: "https://www.tiktok.com/api/search/item/full/",
  searchUser: "https://www.tiktok.com/api/search/user/full/",
  searchChallenge: "https://www.tiktok.com/api/search/challenge/full/",
  // Upload + hộp thư: không phải một HTTP request đơn.
  uploadAuth: "https://www.tiktok.com/api/v1/video/upload/auth/",
  videoCreate: "https://www.tiktok.com/api/v1/video/create/",
  itemDelete: "https://www.tiktok.com/api/item/delete/",
  imWebSocket: "wss://im-api.tiktok.com/ws/v2",
};

/* ═══════════════════════════ 2. Danh mục thao tác ═══════════════════════════ */

/**
 * Nguồn duy nhất cho `label` / `category` / `notes` của kênh TikTok.
 * `src/ops.js` đọc bảng này rồi ghép với phần wire (method/url/params/headers),
 * nên nhãn và ghi chú không thể lệch giữa hai file.
 *
 * transport: "http"    → server tự gọi bằng cookie của kênh (GET thuần).
 *            "browser" → phải chạy trong Chrome của người dùng qua extension
 *                        (cần chữ ký, cần DOM, hoặc nhiều bước).
 * needsSignature: request có `X-Bogus`/`msToken`/`_signature` hay không.
 */
export const OPERATIONS = [
  /* ------------------------------- Account ------------------------------- */
  {
    id: "account.check",
    label: "Kiểm tra đăng nhập",
    category: "Account",
    transport: "http",
    needsSignature: false,
    notes:
      "GET passport/web/account/info/?aid=1459 bằng cookie của kênh — endpoint này KHÔNG cần X-Bogus nên server tự gọi được. message=success + data.user_id ⇒ phiên còn sống; đối chiếu lại bằng isValidSession() trong src/tiktok.js. Đây là request chỉ đọc, không tính vào hạn mức đăng bài.",
  },
  {
    id: "account.profile",
    label: "Xem hồ sơ kênh",
    category: "Account",
    transport: "browser",
    needsSignature: false,
    wafBlocked: true,
    notes:
      "ĐO LẠI 17/11/2026: KHÔNG chạy được từ server. GET https://www.tiktok.com/@handle từ IP máy chủ nhận trang thử thách SlardarWAF (1.462 byte: slardarClient:\"SlardarWAF\", \"Please wait...\", _wafchallengeid) — không có <script id=\"__UNIVERSAL_DATA_FOR_REHYDRATION__\"> nên parseProfileHtml() trả ok:false. Phải chạy trong Chrome đang đăng nhập qua extension; muốn biết phiên còn sống thì dùng account.check (endpoint passport, không qua WAF).",
  },
  {
    id: "account.stats",
    label: "Thống kê follower và lượt tim",
    category: "Account",
    transport: "browser",
    needsSignature: false,
    wafBlocked: true,
    notes:
      "Cùng lần tải trang hồ sơ với account.profile — và cùng bị SlardarWAF chặn khi gọi từ server (đo 17/11/2026): trang thử thách không có blob rehydration nên không đọc được followerCount / heartCount / videoCount. Chỉ chạy được trong trình duyệt. Nếu đã chạy account.profile trong trình duyệt thì dùng lại kết quả, đừng tải trang hai lần — TikTok tính số lần tải trang hồ sơ vào dấu hiệu bất thường.",
  },

  /* -------------------------------- Video -------------------------------- */
  {
    id: "video.list",
    label: "Danh sách video của kênh",
    category: "Video",
    transport: "browser",
    needsSignature: true,
    notes:
      "API web post/item_list bắt buộc X-Bogus + msToken do JS của TikTok tính; gọi thiếu chữ ký chỉ nhận status_code 10201 hoặc danh sách rỗng. Vì vậy phải chạy qua trình duyệt/extension và capture request đã ký. Trang hồ sơ đôi khi có sẵn vài item đầu trong blob ⇒ dùng parseVideoList() nếu blob có itemList.",
  },
  {
    id: "video.detail",
    label: "Chi tiết một video",
    category: "Video",
    transport: "browser",
    needsSignature: false,
    wafBlocked: true,
    notes:
      "ĐO LẠI 17/11/2026: KHÔNG chạy được từ server. GET https://www.tiktok.com/@user/video/id từ IP máy chủ cũng nhận trang thử thách SlardarWAF như trang hồ sơ, nên không có blob rehydration để đọc mô tả/tác giả/nhạc/số liệu. Chạy trong trình duyệt, hoặc dùng video.oembed (endpoint công khai, xác minh đang chạy được) để lấy title/author_name/thumbnail_url khi chỉ cần biết video còn tồn tại.",
  },
  {
    id: "video.stats",
    label: "Số liệu chi tiết của video",
    category: "Video",
    transport: "browser",
    needsSignature: true,
    notes:
      "Số liệu realtime nằm ở api/item/detail (itemId) — endpoint này cần chữ ký X-Bogus nên chỉ chạy được trong trình duyệt. Còn trang video tĩnh (video.detail) cũng không dùng được từ server vì SlardarWAF, nên muốn có số liệu thì bắt buộc qua extension.",
  },
  {
    id: "video.comment",
    label: "Bình luận vào video",
    category: "Video",
    transport: "browser",
    needsSignature: true,
    notes:
      "POST api/comment/publish cần chữ ký X-Bogus + cookie tt_csrf_token gửi kèm request; server gọi thẳng sẽ bị từ chối (verify/10201). Body form-urlencoded thật còn vài field do trang tự thêm ⇒ phải capture từ extension rồi xác nhận trước khi dùng. Đây là hành động GHI: giữ nhịp 35 giây/lượt, tối đa 60 lượt/ngày mỗi kênh.",
  },
  {
    id: "video.like",
    label: "Thả tim một video",
    category: "Video",
    transport: "browser",
    needsSignature: true,
    notes:
      "POST api/commit/item/digg kèm chữ ký X-Bogus và tt_csrf_token — không thể gọi từ server. Thao tác ghi nên chỉ chạy trong trình duyệt; nhịp an toàn 35 giây/lượt (jitter 35–45 giây) và tối đa 60 lượt/ngày mỗi kênh để không bị TikTok gắn cờ spam.",
  },
  {
    id: "video.favorite",
    label: "Lưu video vào bộ sưu tập",
    category: "Video",
    transport: "browser",
    needsSignature: true,
    notes:
      "POST api/commit/item/collect cần chữ ký X-Bogus + tt_csrf_token, và bộ sưu tập phải tồn tại sẵn trên tài khoản. Chỉ chạy trong trình duyệt; nhịp 35 giây/lượt, tối đa 60 lượt/ngày mỗi kênh.",
  },
  {
    id: "video.oembed",
    label: "Metadata công khai của video",
    category: "Video",
    transport: "http",
    needsSignature: false,
    notes:
      "GET https://www.tiktok.com/oembed?url=<link video> là endpoint công khai, KHÔNG cần cookie và không cần chữ ký — trả title, author_name, thumbnail_url. Dùng để xác minh một video còn tồn tại khi kênh đang mất phiên, nhưng không có số liệu lượt xem.",
  },

  /* ------------------------------- Content ------------------------------- */
  {
    id: "video.publish",
    label: "Đăng video lên kênh",
    category: "Content",
    transport: "browser",
    needsSignature: true,
    notes:
      "Upload KHÔNG phải một POST: (1) xin upload token, (2) PUT file theo chunk rồi finalize, (3) POST api/v1/video/create kèm chữ ký. Cả ba bước đều cần chữ ký do JS TikTok tính và cần file thật trong trang ⇒ chỉ chạy được qua extension/Chrome (điều khiển DOM TikTok Studio), không dispatch từ server. Cần người duyệt nội dung trước khi đăng.",
  },
  {
    id: "video.delete",
    label: "Xoá một video của kênh",
    category: "Content",
    transport: "browser",
    needsSignature: true,
    notes:
      "Request xoá do TikTok Studio phát ra có chữ ký + tt_csrf_token; URL/body chưa được xác nhận nên phải capture từ extension rồi kiểm tra lại trước khi dùng. Không xoá được bằng HTTP thô từ server, và không có cách hoàn tác — luôn xác nhận với người dùng trước.",
  },

  /* -------------------------------- Social ------------------------------- */
  {
    id: "user.profile",
    label: "Xem hồ sơ người dùng khác",
    category: "Social",
    transport: "browser",
    needsSignature: false,
    wafBlocked: true,
    notes:
      "ĐO LẠI 17/11/2026: KHÔNG chạy được từ server. Hồ sơ công khai vẫn bị SlardarWAF chặn theo IP máy chủ (trang thử thách 1.462 byte, không có blob rehydration) — không phụ thuộc cookie, nên đừng tưởng thiếu cookie là nguyên nhân. Phải chạy trong trình duyệt của người dùng; hồ sơ riêng tư thì dù chạy trình duyệt cũng không có số liệu.",
  },
  {
    id: "user.follow",
    label: "Theo dõi người dùng",
    category: "Social",
    transport: "browser",
    needsSignature: true,
    notes:
      "POST api/commit/follow/user (type=1) cần chữ ký X-Bogus + tt_csrf_token ⇒ chỉ chạy trong trình duyệt. Không follow hàng loạt: giữ nhịp 35 giây/lượt và tối đa 60 lượt/ngày mỗi kênh, nếu không TikTok sẽ chặn tính năng theo dõi.",
  },
  {
    id: "user.unfollow",
    label: "Bỏ theo dõi người dùng",
    category: "Social",
    transport: "browser",
    needsSignature: true,
    notes:
      "Cùng endpoint api/commit/follow/user nhưng type=0, vẫn cần chữ ký X-Bogus + tt_csrf_token nên chỉ chạy trong trình duyệt. Bỏ theo dõi hàng loạt là dấu hiệu bot rõ nhất — giữ nhịp 35 giây/lượt và cân nhắc nói trước với người dùng.",
  },
  {
    id: "user.search",
    label: "Tìm người dùng theo từ khoá",
    category: "Social",
    transport: "browser",
    needsSignature: true,
    notes:
      "GET api/search/user/full cần chữ ký X-Bogus + msToken; JSON chỉ trả khi request do trang TikTok phát ra. Trong trình duyệt có thể đọc DOM trang /search?q= thay vì gọi API, nhưng cả hai đều phải chạy qua extension.",
  },

  /* -------------------------------- Inbox -------------------------------- */
  {
    id: "message.list",
    label: "Danh sách hội thoại riêng",
    category: "Inbox",
    transport: "browser",
    needsSignature: true,
    notes:
      "Hộp thư TikTok chạy trên WebSocket protobuf (im-api.tiktok.com), không có REST đơn giản: server không mở được phiên chat chỉ bằng cookie. Phải chạy qua trình duyệt — extension mở tab tin nhắn và đọc DOM, hoặc đăng ký conversation qua websocket của trang.",
  },
  {
    id: "message.send",
    label: "Gửi tin nhắn riêng",
    category: "Inbox",
    transport: "browser",
    needsSignature: true,
    notes:
      "Gửi DM cũng qua WebSocket im-api với khung protobuf đã ký theo phiên, chỉ làm được trong tab TikTok đang đăng nhập. Giữ nhịp 35 giây/lượt, tối đa 60 lượt/ngày mỗi kênh và phải có người duyệt nội dung trước khi gửi.",
  },
  {
    id: "message.read",
    label: "Đọc nội dung một hội thoại",
    category: "Inbox",
    transport: "browser",
    needsSignature: true,
    notes:
      "Mở hội thoại là đăng ký conversation qua WebSocket rồi nhận khung protobuf; không có endpoint HTTP để lấy nội dung. Extension phải mở đúng tab hội thoại và đọc DOM, nên op này chỉ chạy trong trình duyệt.",
  },

  /* ------------------------------ Discovery ------------------------------ */
  {
    id: "feed.recommended",
    label: "Feed đề xuất (For You)",
    category: "Discovery",
    transport: "browser",
    needsSignature: true,
    notes:
      "GET api/recommend/item_list cần msToken + X-Bogus; thiếu chữ ký thì trả danh sách rỗng chứ không báo lỗi rõ ràng. Chỉ chạy trong trình duyệt, và feed For You khác nhau theo từng phiên nên kết quả không tái lập được.",
  },
  {
    id: "search.videos",
    label: "Tìm video theo từ khoá",
    category: "Discovery",
    transport: "browser",
    needsSignature: true,
    notes:
      "GET api/search/item/full cần chữ ký X-Bogus + msToken, phân trang bằng offset; server gọi thẳng sẽ nhận danh sách rỗng. Chỉ chạy trong trình duyệt/extension, và nên giới hạn số trang mỗi lần tìm.",
  },
  {
    id: "search.hashtags",
    label: "Tìm hashtag theo từ khoá",
    category: "Discovery",
    transport: "browser",
    needsSignature: true,
    notes:
      "GET api/search/challenge/full cần chữ ký X-Bogus nên chỉ chạy trong trình duyệt. Trang /tag/<tag> thì tải tĩnh được nhưng chỉ có vài video đầu và không có số liệu đầy đủ của hashtag.",
  },
  {
    id: "video.comments",
    label: "Đọc bình luận của video",
    category: "Discovery",
    transport: "browser",
    needsSignature: true,
    notes:
      "GET api/comment/list (aweme_id, cursor) cần chữ ký X-Bogus; server không gọi được. Trong trình duyệt có thể cuộn trang video và đọc DOM thay vì gọi API, nhưng vẫn phải qua extension và nên dừng sau vài trang để không bị chặn.",
  },

  /* ------------------------------- Advanced ------------------------------ */
  {
    id: "http.request",
    label: "HTTP tuỳ ý",
    category: "Advanced",
    transport: "http",
    needsSignature: false,
    notes:
      "Gọi endpoint bất kỳ bằng cookie TikTok của kênh — KHÔNG tự thêm chữ ký. Chỉ dùng cho endpoint không cần X-Bogus (passport, oembed, trang HTML); endpoint API cần chữ ký thì phải capture từ trình duyệt rồi dán nguyên query đã ký vào đây.",
  },
];

const BY_ID = new Map(OPERATIONS.map((o) => [o.id, o]));

/** Lấy mô tả một thao tác (hoặc null). */
export function getOperation(action) {
  return BY_ID.get(String(action || "")) || null;
}

/** Tập id thao tác — dùng cho test đối chiếu với ops.js. */
export const OPERATION_IDS = OPERATIONS.map((o) => o.id);

/* ═════════════════════════════ 3. Cookie / phiên ═════════════════════════════ */

// user_id TikTok có 19 chữ số — lớn hơn 2^53 nên JSON.parse đã làm tròn mất vài
// chữ số cuối. Vì vậy đọc lại nguyên văn từ chuỗi JSON gốc để giữ đúng từng số.
const ID_KEYS = ["user_id", "userId", "uid"];
const ID_RE = /^\d{5,25}$/;

function exactIdFromRaw(raw) {
  if (typeof raw !== "string" || !raw) return "";
  for (const key of ID_KEYS) {
    const m = raw.match(new RegExp(`"${key}"\\s*:\\s*"?(\\d{5,25})"?`));
    if (m) return m[1];
  }
  return "";
}

/**
 * Kiểm tra body của `https://www.tiktok.com/passport/web/account/info/?aid=1459`.
 *
 *   {"message":"success","data":{"user_id":6812345678901234567,"username":"abc",...}}
 *
 * Chỉ coi là hợp lệ khi `message === "success"` VÀ có user id dạng số. Mọi field
 * khác đều có thể vắng ở một số phiên, nên đọc phòng thủ từng cái.
 *
 * Nên truyền NGUYÊN VĂN chuỗi JSON (input dạng string) như body HTTP trả về: id 19
 * chữ số vượt Number.MAX_SAFE_INTEGER, nếu đưa object đã parse sẵn thì vài chữ số
 * cuối đã bị làm tròn và userId trả về sẽ lệch.
 */
export function isValidSession(input) {
  const rawText = typeof input === "string" ? input : "";
  const body = typeof input === "string" ? safeJson(input, null) : input;
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, userId: "", username: "", reason: "phản hồi không phải JSON object (có thể bị chặn hoặc hết phiên)" };
  }
  const data = body.data && typeof body.data === "object" ? body.data : {};
  const message = String(body.message ?? body.msg ?? "").trim();

  const pickId = () => {
    const exact = exactIdFromRaw(rawText);
    if (exact) return exact;
    for (const v of [data.user_id, data.userId, data.uid, body.user_id, body.userId]) {
      if (v === undefined || v === null) continue;
      const s = String(v).trim();
      if (ID_RE.test(s)) return s;
    }
    return "";
  };
  const pickName = () => {
    for (const v of [data.username, data.unique_id, data.uniqueId, data.handle, data.nickname]) {
      if (typeof v !== "string") continue;
      const s = v.trim();
      if (s) return s;
    }
    return "";
  };

  const userId = pickId();
  const username = pickName();

  if (message.toLowerCase() !== "success") {
    return {
      ok: false,
      userId,
      username,
      reason: message
        ? `TikTok trả message="${message}" — phiên không dùng được (hết hạn hoặc chưa đăng nhập)`
        : "phản hồi không có message, không kết luận được là còn phiên",
    };
  }
  if (!userId) {
    return { ok: false, userId: "", username, reason: 'message="success" nhưng thiếu data.user_id — không coi là phiên hợp lệ' };
  }
  return { ok: true, userId, username, reason: "phiên còn hiệu lực" };
}

/* ═══════════════════════════════ 4. URL / handle ═══════════════════════════════ */

// Handle TikTok: 2–24 ký tự, chữ/số/chấm/gạch dưới. Không có dấu cách, không "/".
const HANDLE_RE = /^[A-Za-z0-9._]{2,24}$/;
const VIDEO_ID_RE = /^\d{6,25}$/;

/**
 * Chuẩn hoá handle: nhận "@name", "name", hoặc link đầy đủ
 * ("https://www.tiktok.com/@name?lang=vi") → "name".
 * Trả "" cho mọi thứ không phải handle (link video, domain khác, chuỗi rỗng…).
 */
export function normHandle(value) {
  let s = String(value ?? "").trim();
  if (!s) return "";

  const looksLikeUrl = /:\/\//.test(s) || /(^|\.)tiktok\.com(\/|$)/i.test(s) || s.startsWith("//");
  if (looksLikeUrl) {
    let url;
    try {
      url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(s) ? s : `https://${s.replace(/^\/+/, "")}`);
    } catch {
      return "";
    }
    const host = url.hostname.toLowerCase();
    if (host !== "tiktok.com" && !host.endsWith(".tiktok.com")) return "";
    const seg = url.pathname.split("/").filter(Boolean).find((p) => p.startsWith("@"));
    if (!seg) return "";
    s = seg.slice(1);
    try {
      s = decodeURIComponent(s);
    } catch {
      return "";
    }
  } else {
    // Không phải URL: chỉ nhận chuỗi thuần, không nhận đường dẫn/truy vấn.
    if (/[/\\?#:\s]/.test(s)) return "";
  }

  s = s.replace(/^@+/, "").trim();
  if (!HANDLE_RE.test(s)) return "";
  // Toàn dấu chấm/gạch dưới thì không phải handle thật.
  if (!/[A-Za-z0-9]/.test(s)) return "";
  return s;
}

/** URL hồ sơ chuẩn; "" nếu handle không hợp lệ. */
export function profileUrl(handle) {
  const h = normHandle(handle);
  return h ? `https://www.tiktok.com/@${h}` : "";
}

/** URL video chuẩn; "" nếu handle hoặc video id không hợp lệ. */
export function videoUrl(username, videoId) {
  const h = normHandle(username);
  const vid = String(videoId ?? "").trim();
  if (!h || !VIDEO_ID_RE.test(vid)) return "";
  return `https://www.tiktok.com/@${h}/video/${vid}`;
}

/* ═══════════════════════════ 5. Bóc dữ liệu trang ═══════════════════════════ */

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
};
const str = (v) => (typeof v === "string" ? v.trim() : v === undefined || v === null ? "" : String(v).trim());

/** 12.345 — định dạng số kiểu Việt Nam (tự làm, không phụ thuộc ICU/locale). */
export function formatCount(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return "0";
  return Math.floor(n).toLocaleString("en-US").replace(/,/g, ".");
}

/** Độ dài video: 95 → "1:35". 0/không hợp lệ → "". */
export function clockText(seconds) {
  const total = Math.round(Number(seconds) || 0);
  if (total <= 0) return "";
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

const REHYDRATION_ID = "__UNIVERSAL_DATA_FOR_REHYDRATION__";

/** Tìm <script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" …>…</script> — chịu được
 *  thứ tự attribute và cả trường hợp TikTok đặt id sau type. */
function findRehydrationScript(html) {
  const src = String(html || "");
  const strict = new RegExp(`<script\\b[^>]*\\bid=["']${REHYDRATION_ID}["'][^>]*>([\\s\\S]*?)</script>`, "i");
  const loose = new RegExp(`<script\\b[^>]*${REHYDRATION_ID}[^>]*>([\\s\\S]*?)</script>`, "i");
  const m = strict.exec(src) || loose.exec(src);
  return m ? m[1] : "";
}

function parseJsonLoose(text) {
  const first = safeJson(text, null);
  if (first !== null) return first;
  // Một số bản trang escape HTML trong blob — thử giải mã rồi parse lại.
  const unescaped = String(text)
    .replace(/&quot;/g, '"')
    .replace(/&#34;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
  return unescaped === text ? null : safeJson(unescaped, null);
}

/**
 * Bóc hồ sơ từ HTML trang https://www.tiktok.com/@handle.
 *
 * Blob thật có dạng:
 *   {"__DEFAULT_SCOPE__":{"webapp.user-detail":{"userInfo":{
 *       "user":{"id":"…","uniqueId":"…","nickname":"…","signature":"…",
 *               "stats":{"followerCount":…,"heartCount":…,"videoCount":…}},
 *       "stats":{…}}}}}
 * Nhưng `stats` có bản nằm trong `user`, có bản nằm cạnh `userInfo`, nên đọc cả hai.
 */
export function parseProfileHtml(html) {
  const src = String(html || "");
  if (!src.trim()) return { ok: false, reason: "HTML rỗng — chưa tải được trang hồ sơ" };

  const raw = findRehydrationScript(src);
  if (!raw || !raw.trim()) {
    return {
      ok: false,
      reason: `không thấy <script id="${REHYDRATION_ID}"> trong HTML — trang có thể là captcha/xác minh hoặc TikTok đã đổi cấu trúc`,
    };
  }
  const blob = parseJsonLoose(raw);
  if (!blob || typeof blob !== "object") {
    return { ok: false, reason: `JSON trong ${REHYDRATION_ID} không hợp lệ (có thể bị cắt do tải trang lỗi)` };
  }

  const scope = blob.__DEFAULT_SCOPE__ || blob.props?.pageProps || {};
  const detail = scope["webapp.user-detail"] || scope.webapp?.["user-detail"] || null;
  const user = detail?.userInfo?.user || detail?.userInfo || detail?.user || null;
  if (!user || typeof user !== "object") {
    return { ok: false, reason: "blob có nhưng thiếu webapp.user-detail.userInfo — không phải trang hồ sơ người dùng" };
  }

  const stats = user.stats || detail?.userInfo?.stats || detail?.stats || {};
  const userId = str(user.id || user.userId || user.uid);
  const uniqueId = str(user.uniqueId || user.unique_id);
  if (!userId && !uniqueId) {
    return { ok: false, reason: "blob thiếu cả id và uniqueId — không xác định được hồ sơ nào" };
  }

  return {
    ok: true,
    userId,
    uniqueId,
    nickname: str(user.nickname),
    followerCount: num(stats.followerCount ?? user.followerCount),
    followingCount: num(stats.followingCount ?? user.followingCount),
    heartCount: num(stats.heartCount ?? user.heartCount), // tổng lượt tim của kênh
    videoCount: num(stats.videoCount ?? user.videoCount),
    diggCount: num(stats.diggCount ?? user.diggCount),
    signature: str(user.signature), // tiểu sử
    verified: Boolean(user.verified),
    privateAccount: Boolean(user.privateAccount),
    url: uniqueId ? profileUrl(uniqueId) : "",
  };
}

/**
 * Chuẩn hoá danh sách video (itemList) thành mảng phẳng, dễ hiển thị.
 * Nhận object, JSON string, hoặc mảng thô; trả [] với dữ liệu rác.
 */
export function parseVideoList(input) {
  const body = typeof input === "string" ? safeJson(input, null) : input;
  if (!body) return [];
  const list = Array.isArray(body)
    ? body
    : [body.itemList, body.items, body.data?.itemList, body.data?.items, body.aweme_list, body.item_list].find((v) => Array.isArray(v));
  if (!Array.isArray(list)) return [];

  const out = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const id = str(item.id || item.itemId || item.aweme_id);
    if (!VIDEO_ID_RE.test(id)) continue;

    const stats = item.stats || item.statistics || {};
    const author = item.author || item.authorInfo || {};
    const video = item.video || {};
    const uniqueId = str(author.uniqueId || author.unique_id);
    const createTime = num(item.createTime ?? item.create_time);
    const durationSec = num(video.duration ?? item.duration);

    out.push({
      id,
      desc: str(item.desc || item.title),
      createTime,
      createdAt: createTime ? new Date(createTime * 1000).toISOString() : null,
      plays: num(stats.playCount),
      likes: num(stats.diggCount),
      comments: num(stats.commentCount),
      shares: num(stats.shareCount),
      playsText: formatCount(num(stats.playCount)),
      likesText: formatCount(num(stats.diggCount)),
      durationSec,
      durationText: clockText(durationSec),
      author: { uniqueId, nickname: str(author.nickname) },
      url: videoUrl(uniqueId, id),
      cover: str(video.cover || video.originCover || video.dynamicCover),
      isPinned: Boolean(item.isPinnedItem),
    });
  }
  return out;
}

/* ═══════════════════════════ 6. Nhịp nghỉ (pacing) ═══════════════════════════ */

/**
 * Bảng nhịp an toàn cho kênh TikTok.
 *
 * TikTok phạt BURST nặng hơn phạt tổng số lượng: một người thật không bấm 10 lượt
 * trong 20 giây. Vì vậy mỗi loại việc có khoảng cách tối thiểu + jitter (để nhịp
 * không đều như máy), và một trần cứng mỗi ngày thấp hơn nhiều so với hạn mức
 * TikTok công bố — thà chậm còn hơn mất kênh.
 *
 *   read    : chỉ đọc (kiểm tra phiên, tải trang hồ sơ) — 20–27 giây/lượt, 240/ngày
 *   write   : tương tác ghi (thích, bình luận, follow, DM) — 35–45 giây/lượt, 60/ngày
 *   publish : đăng video — 45–60 giây/lượt, 6/ngày (và tốn thêm thời gian upload)
 */
export const RATE_LIMITS = {
  read: { kind: "read", label: "đọc dữ liệu", minGapMs: 20_000, jitterMs: 7_000, dailyCap: 240, overheadMs: 0 },
  write: { kind: "write", label: "tương tác ghi", minGapMs: 35_000, jitterMs: 10_000, dailyCap: 60, overheadMs: 0 },
  publish: { kind: "publish", label: "đăng video", minGapMs: 45_000, jitterMs: 15_000, dailyCap: 6, overheadMs: 120_000 },
};

const PUBLISH_ACTIONS = new Set(["video.publish"]);
const WRITE_ACTIONS = new Set([
  "video.comment",
  "video.like",
  "video.favorite",
  "video.delete",
  "user.follow",
  "user.unfollow",
  "message.send",
]);

/** Thao tác này thuộc nhóm nhịp nào ("read" | "write" | "publish"). */
export function kindOfAction(action) {
  const id = String(action || "").trim();
  if (PUBLISH_ACTIONS.has(id)) return "publish";
  if (WRITE_ACTIONS.has(id)) return "write";
  return "read";
}

/**
 * Trạng thái nhịp nằm TRONG BỘ NHỚ (Map theo accountId) — không ghi vào db.json.
 * Lý do: store.js không lưu bộ đếm tần suất nào (chỉ accounts/jobs/logs/settings),
 * còn guard.js đã có bảng `actionLog` nhưng đó là hạn mức giờ/ngày của chiến dịch
 * Facebook và bị `checkAccount`/`noteFailure` dùng để đặt cờ blockedUntil 24 giờ.
 * Ghi chung vào đó sẽ khiến một lượt đọc TikTok bị tính như một hành động Facebook.
 * Đổi lại: restart server là mất bộ đếm (chấp nhận được — coi như "nghỉ đủ lâu").
 */
const rateState = new Map();

/** Xoá toàn bộ trạng thái nhịp (dùng cho test và khi xoá tài khoản). */
export function resetRateState() {
  rateState.clear();
}

const isoOf = (ms) => new Date(ms).toISOString();
const dayKeyOf = (now) => new Date(now).toISOString().slice(0, 10);
const MS_DAY = 86_400_000;
const nextDayMs = (now) => Math.ceil((Math.floor(now / MS_DAY) + 1) * MS_DAY - now);

function stateFor(accountId, now) {
  const key = String(accountId || "");
  let s = rateState.get(key);
  if (!s) {
    s = { lastAt: 0, day: dayKeyOf(now), counts: {}, lastAction: null };
    rateState.set(key, s);
  }
  if (s.day !== dayKeyOf(now)) {
    s.day = dayKeyOf(now);
    s.counts = {};
  }
  return s;
}

/** Jitter tất định theo (account, action, lần hoạt động trước) — để test không phụ
 *  thuộc Math.random mà nhịp vẫn không đều nhau giữa các lượt. */
export function jitterFor(accountId, action, seed = 0) {
  const spec = RATE_LIMITS[kindOfAction(action)];
  let h = 2166136261;
  const text = `${accountId}|${action}|${seed}`;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h) % (spec.jitterMs + 1);
}

/**
 * Có được phép làm thao tác này ngay bây giờ không?
 *   checkRate("acc_1", { action: "video.like", now: 1_700_000_000_000 })
 * → { allowed, kind, waitMs, reason, remainingToday, cap, nextAllowedAt }
 */
export function checkRate(accountId, { action = "read", now = Date.now() } = {}) {
  const kind = kindOfAction(action);
  const spec = RATE_LIMITS[kind];
  const s = stateFor(accountId, now);
  const used = s.counts[kind] || 0;
  const remainingToday = Math.max(0, spec.dailyCap - used);

  if (used >= spec.dailyCap) {
    const waitMs = nextDayMs(now);
    return {
      allowed: false,
      kind,
      waitMs,
      reason: `đã đủ ${spec.dailyCap} lượt ${spec.label} trong ngày — chờ sang ngày mới (TikTok phạt burst và cả tổng lượt/ngày)`,
      remainingToday: 0,
      cap: spec.dailyCap,
      nextAllowedAt: isoOf(now + waitMs),
    };
  }

  const gap = spec.minGapMs + jitterFor(accountId, action, s.lastAt || 0);
  const waitMs = Math.max(0, (Number(s.lastAt) || 0) + gap - now);
  if (waitMs > 0) {
    return {
      allowed: false,
      kind,
      waitMs,
      reason: `vừa có thao tác ${Math.round((now - s.lastAt) / 1000)} giây trước — nghỉ thêm ${Math.ceil(waitMs / 1000)} giây cho giống người thật`,
      remainingToday,
      cap: spec.dailyCap,
      nextAllowedAt: isoOf(now + waitMs),
    };
  }
  return {
    allowed: true,
    kind,
    waitMs: 0,
    reason: "được phép chạy",
    remainingToday,
    cap: spec.dailyCap,
    nextAllowedAt: isoOf(now),
  };
}

/**
 * Ghi nhận ĐÃ làm một thao tác (sau khi chạy xong, dù thành công hay không).
 * Luôn gọi checkRate() trước; hàm này chỉ ghi sổ.
 */
export function noteAction(accountId, { action = "read", now = Date.now() } = {}) {
  const kind = kindOfAction(action);
  const spec = RATE_LIMITS[kind];
  const s = stateFor(accountId, now);
  s.lastAt = now;
  s.lastAction = action;
  s.counts[kind] = (s.counts[kind] || 0) + 1;
  const remainingToday = Math.max(0, spec.dailyCap - s.counts[kind]);
  const gap = spec.minGapMs + jitterFor(accountId, action, now);
  return {
    kind,
    action,
    usedToday: s.counts[kind],
    remainingToday,
    cap: spec.dailyCap,
    waitMs: gap,
    nextAllowedAt: isoOf(now + gap),
  };
}

/** Còn bị chặn tới lúc nào? ISO string, hoặc null nếu được làm ngay. */
export function blockedUntil(accountId, { action = "read", now = Date.now() } = {}) {
  const r = checkRate(accountId, { action, now });
  return r.allowed ? null : r.nextAllowedAt;
}

/** Ảnh chụp trạng thái nhịp của một kênh — để UI hiển thị "còn N lượt hôm nay". */
export function rateSnapshot(accountId, now = Date.now()) {
  const s = stateFor(accountId, now);
  const out = {};
  for (const spec of Object.values(RATE_LIMITS)) {
    out[spec.kind] = {
      usedToday: s.counts[spec.kind] || 0,
      cap: spec.dailyCap,
      remainingToday: Math.max(0, spec.dailyCap - (s.counts[spec.kind] || 0)),
      minGapSec: Math.round(spec.minGapMs / 1000),
    };
  }
  return { accountId: String(accountId || ""), lastAt: s.lastAt ? isoOf(s.lastAt) : null, lastAction: s.lastAction, limits: out };
}

/* ══════════════════════════ 7. Mô tả kế hoạch (cho agent) ══════════════════════════ */

/** Khoảng thời gian bằng tiếng Việt: 80_000 → "1 phút 20 giây". */
export function durationText(ms) {
  const total = Math.max(0, Math.round(Number(ms) || 0));
  const sec = Math.round(total / 1000);
  if (sec < 60) return `${sec} giây`;
  const m = Math.floor(sec / 60);
  const r = sec % 60;
  return r ? `${m} phút ${r} giây` : `${m} phút`;
}

const ACTION_VERBS = {
  "account.check": "kiểm tra phiên đăng nhập",
  "account.profile": "tải hồ sơ kênh",
  "account.stats": "đọc thống kê kênh",
  "video.list": "lấy danh sách video",
  "video.detail": "tải chi tiết video",
  "video.stats": "lấy số liệu video",
  "video.comment": "bình luận video",
  "video.like": "thả tim video",
  "video.favorite": "lưu video",
  "video.oembed": "lấy metadata video",
  "video.publish": "đăng video",
  "video.delete": "xoá video",
  "user.profile": "tải hồ sơ người dùng",
  "user.follow": "theo dõi người dùng",
  "user.unfollow": "bỏ theo dõi người dùng",
  "user.search": "tìm người dùng",
  "message.list": "lấy danh sách hội thoại",
  "message.send": "gửi tin nhắn riêng",
  "message.read": "đọc hội thoại",
  "feed.recommended": "lấy feed đề xuất",
  "search.videos": "tìm video",
  "search.hashtags": "tìm hashtag",
  "video.comments": "đọc bình luận",
  "http.request": "gọi HTTP",
};

/**
 * Mô tả bằng tiếng Việt việc sắp làm + thời gian dự kiến, để agent nói trước cho
 * người dùng (không tự chạy hàng loạt im lặng).
 *
 *   describePlan({ action: "video.comment", count: 3 })
 * → { text: 'Kế hoạch: bình luận video ×3 — … dự kiến khoảng 1 phút 20 giây …',
 *     etaMs, etaText, count, kind, perActionMs, dailyCap, transport, referenceOnly }
 */
export function describePlan({ action = "read", count = 1 } = {}) {
  const id = String(action || "read");
  const kind = kindOfAction(id);
  const spec = RATE_LIMITS[kind];
  const op = getOperation(id);
  const n = Math.max(1, Math.floor(Number(count) || 1));
  const per = spec.minGapMs + Math.round(spec.jitterMs / 2); // trung bình của jitter
  const etaMs = spec.overheadMs + (n - 1) * per;
  const etaText = durationText(etaMs);
  const verb = ACTION_VERBS[id] || op?.label || (kind === "read" ? "đọc dữ liệu" : "tương tác");

  const lines = [
    `Kế hoạch: ${verb} ×${n} (${spec.label}).`,
    n > 1
      ? `Mỗi lượt cách nhau ${Math.round(spec.minGapMs / 1000)}–${Math.round((spec.minGapMs + spec.jitterMs) / 1000)} giây, dự kiến mất khoảng ${etaText}.`
      : `Dự kiến khoảng ${etaText}.`,
    `Giới hạn an toàn: tối đa ${spec.dailyCap} lượt ${spec.label} mỗi ngày cho mỗi kênh.`,
  ];
  if (op?.transport === "browser") {
    lines.push("Việc này phải chạy trong Chrome đang đăng nhập TikTok qua extension (TikTok yêu cầu chữ ký X-Bogus hoặc thao tác DOM).");
  }
  if (n > spec.dailyCap) {
    lines.push(`Số lượt xin làm (${n}) vượt hạn mức/ngày — hệ thống sẽ dừng ở ${spec.dailyCap} lượt và để phần còn lại sang hôm sau.`);
  }

  return {
    action: id,
    label: op?.label || verb,
    count: n,
    kind,
    transport: op?.transport || "http",
    referenceOnly: Boolean(op && op.transport === "browser"),
    perActionMs: per,
    overheadMs: spec.overheadMs,
    etaMs,
    etaText,
    dailyCap: spec.dailyCap,
    text: lines.join(" "),
  };
}
