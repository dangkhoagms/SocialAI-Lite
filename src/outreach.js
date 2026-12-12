/**
 * Nhắn tin chăm khách (Lead Outreach) — bản rút gọn của "lead-outreach" (fbaimkt).
 *
 * Ý tưởng: sau khi Săn khách tìm được lead (bài viết + SĐT + tác giả), bước tiếp
 * theo là nhắn tin riêng cho từng người. Module này lo phần SOẠN và HÀNG ĐỢI:
 *
 *   lead ──▶ soạn tin (template + spin, hoặc AI nếu có openaiApiKey)
 *        ──▶ duyệt (approved) ──▶ extension gửi (sending) ──▶ sent / failed
 *
 * Nguyên tắc an toàn:
 *  - Không bao giờ gửi trùng: mỗi lead tối đa 1 tin ở trạng thái đã gửi.
 *  - Mặc định KHÔNG tự gửi — phải duyệt tay, trừ khi bật autoSend.
 *  - Hạn mức riêng cho nhắn tin (khác hạn mức bình luận) qua guard.checkAccount.
 *  - Mọi tin đều lưu lại để xem/CSV, không mất khi restart.
 */
import { getDb, saveDb, log } from "./store.js";
import { id, nowIso } from "./util.js";
import { render, renderVariants, variantCount } from "./spin.js";
import { checkAccount, quota, recordAction, noteFailure } from "./guard.js";

/* --------------------------------- cấu hình -------------------------------- */

export const DM_LIMITS = { hourly: 12, daily: 40, perRun: 10 };
export const MAX_ITEMS = 5000;
export const MAX_LEN = 600;

/**
 * Mẫu tin mặc định. Cú pháp spin: {a|b|c} chọn ngẫu nhiên, {{bien}} thay biến.
 * Biến có sẵn: author, phone, group, snippet, keyword, page.
 */
/* ------------------------- phân loại ý định bài viết ------------------------ */

/**
 * Bài viết trong nhóm rất khác nhau: người thì cần mua, người thì đang bán,
 * người thì tuyển người, người thì khoe sản phẩm. Nếu dùng một mẫu chung thì
 * tin nhắn sẽ nói sai ý người ta (vd bài "tìm nhà đầu tư" mà mình chào "bên em
 * có sẵn hàng"). Hàm dưới đây đoán ý định để chọn mẫu cho khớp.
 *
 * Chỉ dùng từ khoá tiếng Việt đơn giản — cố ý KHÔNG gọi AI, để soạn tin vẫn
 * chạy được khi chưa có khoá API.
 */
export const INTENT_SIGNS = {
  // người đang CẦN MUA / tìm hàng
  buy: [
    "cần mua", "muốn mua", "tìm mua", "đang tìm mua", "ai bán", "chỗ nào bán",
    "cần tìm chỗ", "báo giá giúp", "xin giá", "hỏi giá", "cần nhập hàng",
    "tìm nguồn hàng", "cần lấy hàng", "đặt hàng", "cần đặt", "mua sỉ",
    "cần hàng", "tìm hàng", "ai có hàng", "cần tìm hàng",
  ],
  // người đang BÁN / chào hàng
  sell: [
    "bán buôn", "bán sỉ", "bán lẻ", "nhận làm", "nhận đặt", "có sẵn hàng",
    "sỉ giá tận gốc", "tổng kho", "xưởng may", "xưởng sản xuất", "thanh lý",
    "chốt đơn", "giá sỉ", "bán hàng", "cửa hàng mình", "shop mình",
    // Người bán hay chào mời kiểu: "ai cần thì ib em", "bảo hành đầy đủ"…
    "ai cần", "ai có nhu cầu", "ib em", "inbox em", "nhắn em", "liên hệ em",
    "bảo hành", "uy tín", "ship cod", "freeship", "sll", "hàng có sẵn",
    "giá tốt", "giá rẻ", "khuyến mãi", "combo",
  ],
  // người đang TUYỂN NGƯỜI
  hire: [
    "tuyển dụng", "cần tuyển", "tuyển nhân viên", "tuyển ctv", "tuyển cộng tác viên",
    "tìm người làm", "cần người làm", "việc làm", "ứng tuyển", "hiring",
    "tuyển gấp", "cần tìm nhân sự",
    // tín hiệu mạnh của bài tuyển dụng
    "ctv", "cộng tác viên", "lương cứng", "lương cơ bản", "thu nhập",
    "mô tả công việc", "yêu cầu công việc", "số lượng tuyển", "làm full time",
    "làm part time", "fulltime", "parttime",
  ],
  // người đang TÌM VIỆC
  job: ["tìm việc", "cần việc", "xin việc", "đang tìm việc", "tìm việc làm thêm", "cần tìm việc"],
  // người đang GỌI VỐN / tìm đối tác
  invest: [
    "gọi vốn", "nhà đầu tư", "tìm nhà đầu tư", "kêu gọi đầu tư", "hợp tác kinh doanh",
    "tìm đối tác", "cần hợp tác", "cofounder", "co-founder", "cùng làm dự án",
  ],
  // người đang CHIA SẺ sản phẩm/bài viết của mình (khoe, giới thiệu, mời dùng thử)
  share: [
    "chia sẻ", "mình đang phát triển", "em đang phát triển", "mời mọi người",
    "mời anh em", "dùng thử", "người dùng thử", "nhận góp ý", "lần đầu ra mắt",
    "khoá học", "khóa học", "hướng dẫn", "kinh nghiệm",
  ],
  // người đang HỎI / nhờ tư vấn
  ask: [
    "ai rành", "ai biết", "ai giúp", "cho em hỏi", "cho mình hỏi", "nhờ mọi người",
    "nhờ anh em", "có ai biết", "tư vấn giúp", "hỏi kinh nghiệm",
  ],
  // người đang QUẢNG CÁO sản phẩm/dịch vụ của mình
  promote: [
    "ra mắt", "sản phẩm mới", "dịch vụ mới", "khuyến mãi", "giảm giá",
    "website", "ứng dụng", "app của", "fanpage", "đăng ký dùng thử",
  ],
};

/**
 * Đoán ý định chính của bài viết. Trả về { intent, score, matched }.
 * Điểm = số cụm khớp (cụm dài được ưu tiên hơn vì đã bao gồm cụm ngắn).
 */
export function detectIntent(text) {
  const t = ` ${String(text || "").toLowerCase().replace(/\s+/g, " ")} `;
  let best = { intent: "other", score: 0, matched: [] };
  for (const [intent, phrases] of Object.entries(INTENT_SIGNS)) {
    const matched = phrases.filter((p) => t.includes(` ${p}`));
    // Cụm dài đáng tin hơn: cộng thêm độ dài làm trọng số nhẹ.
    const score = matched.reduce((n, p) => n + 1 + p.split(" ").length * 0.25, 0);
    if (score > best.score) best = { intent, score, matched };
  }
  return best;
}

/* --------------------------------- mẫu tin -------------------------------- */

/*
 * Nguyên tắc viết mẫu:
 *  - Tên khách chỉ xuất hiện MỘT lần (lặp tên đọc rất máy móc).
 *  - Không khẳng định điều mình không biết: câu giữa đổi theo ý định bài viết.
 *  - Không hứa giá/số lượng cụ thể — chỉ mời trao đổi.
 *  - Mỗi mẫu đủ ngắn để đọc hết trên điện thoại (dưới ~250 ký tự).
 */

/** Mẫu dùng khi KHÔNG đoán được ý định, hoặc ý định không có mẫu riêng. */
export const DEFAULT_TEMPLATES = [
  "{Chào|Hi|Alo} {{author|bạn}} ạ, em {đọc|thấy} bài {viết|đăng}{#if group} trong nhóm {{group}}{/if}. " +
    "{Bên em|Bên mình} {có|đang có} {mặt hàng|sản phẩm} {liên quan|hợp} nhu cầu, " +
    "em {gửi|share} {báo giá|thông tin} {ngay|liền} ạ.",
  "{Dạ|Vâng|Chào} {{author|bạn}}, em {thấy|đọc} bài của {bạn|mình}{#if group} ở nhóm {{group}}{/if}. " +
    "Em {đang|đang} {làm|bán} {mảng|nhóm hàng} {này|tương tự}, " +
    "{gửi|share} {báo giá|thông tin} {được không|nhé} ạ?",
];

/** Mẫu riêng cho từng ý định — chọn câu giữa cho khớp với bài viết. */
export const INTENT_TEMPLATES = {
  // Bài đang cần mua -> chào như người bán, xác nhận đúng nhu cầu
  buy: [
    "{Chào|Hi|Alo} {{author|bạn}} ạ, em {thấy|đọc} bài {cần|đang tìm} mua{#if group} trong nhóm {{group}}{/if}. " +
      "{Bên em|Bên mình} {có sẵn|đang có} {hàng|sản phẩm} {đúng|hợp} nhu cầu — " +
      "em {gửi|share} báo giá {luôn|ngay} được không ạ?",
    "Dạ {{author|bạn}}, em {đọc|thấy} bài {tìm mua|cần hàng}{#if group} ở nhóm {{group}}{/if}. " +
      "{Bên em|Bên mình} {có|đang có} {loại|mặt hàng} này, " +
      "{báo|gửi} giá {cho|để} {bạn|mình} {so|tham khảo} {được không|nhé} ạ?",
  ],
  // Bài đang bán -> ngỏ ý làm khách/nhập hàng, không chào ngược
  sell: [
    "{Chào|Hi} {{author|bạn}} ạ, em {đọc|thấy} bài {bạn|mình} {bán|giới thiệu} hàng{#if group} trong nhóm {{group}}{/if}. " +
      "Em đang {tìm|tìm} {nguồn|chỗ} {nhập|cung cấp} {mặt hàng|mảng} này — " +
      "{cho|để} em {hỏi|hỏi} {thêm|thêm} {về|về} {giá sỉ|điều kiện} {được không|nhé} ạ?",
  ],
  // Bài tuyển người -> ngỏ ý ứng tuyển/giới thiệu
  hire: [
    "{Chào|Hi} {{author|bạn}}, em {đọc|thấy} bài {tuyển|tìm người}{#if group} trong nhóm {{group}}{/if}. " +
      "Em {đang|đang} {tìm|tìm} {cơ hội|việc} {này|phù hợp} — " +
      "em {gửi|gửi} {thông tin|hồ sơ} {để|cho} {bạn|mình} {xem|tham khảo} {được không|nhé} ạ?",
  ],
  // Bài tìm việc -> ngỏ ý có việc
  job: [
    "{Chào|Hi} {{author|bạn}} ạ, em {đọc|thấy} bài {tìm việc|ứng tuyển}{#if group} trong nhóm {{group}}{/if}. " +
      "{Bên em|Bên mình} {đang|đang} {cần|tuyển} {người|nhân sự} {vị trí|mảng} này — " +
      "{gửi|share} {thông tin|mô tả} {để|cho} {bạn|mình} {xem|tham khảo} {được không|nhé} ạ?",
  ],
  // Bài gọi vốn / tìm đối tác -> không chào hàng, chỉ xin trao đổi
  invest: [
    "{Chào|Hi} {{author|bạn}} ạ, em {đọc|thấy} bài {của bạn|mình}{#if group} trong nhóm {{group}}{/if} " +
      "về {việc|kế hoạch} {gọi vốn|tìm đối tác}. " +
      "Em {cũng|đang} {làm|quan tâm} {mảng|hướng} này, {trao đổi|nói chuyện} thêm {được không|nhé} ạ?",
  ],
  // Bài chia sẻ sản phẩm/dự án của chính họ -> khen + kết nối, KHÔNG chào hàng
  share: [
    "{Chào|Hi} {{author|bạn}}, em {đọc|thấy} bài {chia sẻ|giới thiệu} {của bạn|mình}{#if group} trong nhóm {{group}}{/if}. " +
      "Ý tưởng {hay|thú vị} đấy ạ — em {cũng|đang} {làm|quan tâm} {mảng|hướng} này, " +
      "{kết nối|trao đổi} thêm {được không|nhé} ạ?",
  ],
  // Bài hỏi/nhờ tư vấn -> trả lời như người có kinh nghiệm
  ask: [
    "{Chào|Hi} {{author|bạn}} ạ, em {thấy|đọc} bài {bạn|mình} {hỏi|nhờ tư vấn}{#if group} trong nhóm {{group}}{/if}. " +
      "Vụ này em {có|từng} {gặp|trải qua} rồi, {chia sẻ|góp ý} {với bạn|cho mình} {một chút|đôi điều} {được không|nhé} ạ?",
  ],
  // Bài quảng cáo sản phẩm -> khen/ngỏ ý hợp tác
  promote: [
    "{Chào|Hi} {{author|bạn}} ạ, em {đọc|thấy} bài {giới thiệu|ra mắt}{#if group} trong nhóm {{group}}{/if}. " +
      "{Sản phẩm|Dịch vụ} {của bạn|mình} {khá|rất} {phù hợp|hợp} {tệp|nhóm} khách em đang có — " +
      "{bàn|trao đổi} {hợp tác|kết nối} {được không|nhé} ạ?",
  ],
};

/** Mẫu SĐT: CHỈ dùng khi bài viết thật sự có số điện thoại. */
export const PHONE_TEMPLATE =
  "{Chào|Alo|Hi} {{author|bạn}} ạ, em {thấy|đọc} số {{phone}} trong bài {đăng|viết}. " +
  "Em {liên hệ|gọi} qua đây cho {tiện|đỡ phiền} ạ — {bên em|bên mình} {có|đang có} " +
  "{hàng|sản phẩm} {đúng|hợp} nhu cầu, {gửi|share} báo giá {được không|nhé} ạ?";

/**
 * Mẫu mặc định KHÔNG được lưu vào db. Nếu lưu, người dùng nâng cấp code sẽ vẫn
 * chạy mẫu cũ đã ghi trong db.json và sửa mẫu trong code không có tác dụng.
 * Chỉ mẫu do người dùng tự nhập mới được lưu (customTemplates / templateOverride).
 */
export const TEMPLATE_VERSION = 2;

export const DEFAULT_SETTINGS = {
  templateOverride: "", // rỗng = dùng DEFAULT_TEMPLATES
  customTemplates: [], // mẫu người dùng tự thêm (được lưu)
  autoSend: false,
  requirePhone: false,
  maxPerLead: 1,
  hourly: DM_LIMITS.hourly,
  daily: DM_LIMITS.daily,
  perRun: DM_LIMITS.perRun,
  useAi: false,
  aiModel: "",
  aiPrompt: "",
};

function db() {
  const d = getDb();
  d.outreach ||= { settings: {}, items: [] };
  const st = (d.outreach.settings ||= {});
  // Di trú: bản cũ lưu cứng template/extraTemplates trong db → bỏ đi để dùng mẫu mới.
  if (st.templateVersion !== TEMPLATE_VERSION) {
    delete st.template;
    delete st.extraTemplates;
    st.templateVersion = TEMPLATE_VERSION;
  }
  if (!Array.isArray(st.customTemplates)) st.customTemplates = [];
  d.outreach.settings = { ...DEFAULT_SETTINGS, ...st };
  d.outreach.items ||= [];
  return d;
}

/** Toàn bộ mẫu dựng sẵn (mọi ý định), không gồm mẫu người dùng thêm. */
export const BUILTIN_TEMPLATES = [
  ...DEFAULT_TEMPLATES,
  ...Object.values(INTENT_TEMPLATES).flat(),
  PHONE_TEMPLATE,
];

/**
 * Toàn bộ mẫu đang dùng.
 * Nếu người dùng đã đặt mẫu riêng (templateOverride / customTemplates) thì
 * CHỈ dùng mẫu của họ — họ chủ động thì mình không trộn mẫu mặc định vào.
 */
export function allTemplates(settings = null) {
  const st = settings || getSettings();
  const own = [st.templateOverride, ...(st.customTemplates || [])].filter(
    (x) => typeof x === "string" && x.trim(),
  );
  return own.length ? own : BUILTIN_TEMPLATES;
}

export function getSettings() {
  const st = db().outreach.settings;
  return { ...st, templates: allTemplates(st) };
}

export function saveSettings(patch = {}) {
  const d = db();
  const allow = Object.keys(DEFAULT_SETTINGS);
  for (const [k, v] of Object.entries(patch)) {
    if (k === "customTemplates") {
      if (Array.isArray(v)) {
        d.outreach.settings.customTemplates = v
          .filter((x) => typeof x === "string" && x.trim())
          .slice(0, 30)
          .map((x) => x.slice(0, 4000));
      }
      continue;
    }
    if (!allow.includes(k)) continue;
    if (["hourly", "daily", "perRun", "maxPerLead"].includes(k)) {
      const n = Math.floor(Number(v));
      if (Number.isFinite(n) && n >= 1) d.outreach.settings[k] = n;
    } else if (["autoSend", "requirePhone", "useAi"].includes(k)) {
      d.outreach.settings[k] = !!v;
    } else if (typeof v === "string") {
      d.outreach.settings[k] = v.slice(0, 4000);
    }
  }
  saveDb();
  return getSettings();
}

/* --------------------------------- soạn tin -------------------------------- */

/** Rút gọn nội dung bài viết để làm ngữ cảnh cho mẫu tin. */
function snippet(text, n = 140) {
  const s = String(text || "").replace(/\s+/g, " ").trim();
  return s.length > n ? `${s.slice(0, n).trim()}…` : s;
}

/** Tên gọi khi xưng hô: "Nguyễn Văn A" -> giữ nguyên; rỗng -> "bạn". */
function authorName(lead) {
  const a = String(lead?.author || "")
    .replace(/[·•]/g, " ")
    .replace(/Theo dõi/gi, "")
    .trim();
  return a.split(/\s+/).slice(0, 4).join(" ") || "";
}

export function buildContext(lead, extra = {}) {
  return {
    author: authorName(lead),
    phone: (lead?.phones || [])[0] || "",
    group: lead?.groupName || lead?.group || "",
    snippet: snippet(lead?.text),
    // rawText: toàn văn bài viết, dùng để đoán ý định (không in vào tin nhắn).
    rawText: String(lead?.text || "").slice(0, 2000),
    keyword: (lead?.keywords || [])[0] || "",
    page: extra.page || "",
    ...extra,
  };
}

/** Bỏ các khối {#if x}…{/if} mà x rỗng, để biết mẫu có dùng biến nào thật sự. */
function stripFalseBlocks(tpl, ctx) {
  let out = String(tpl);
  const re = /\{#if ([A-Za-z_$][\w$]*)\}([\s\S]*?)\{\/if\}/g;
  for (let i = 0; i < 10 && re.test(out); i += 1) {
    out = out.replace(re, (_m, name, body) => (String(ctx[name] ?? "").trim() ? body : ""));
  }
  return out;
}

/**
 * Mẫu này có dùng được với ngữ cảnh hiện tại không?
 *  - Biến không có fallback (vd {{phone}}) mà ctx rỗng -> loại.
 *  - Khối {#if} đã bị cắt nếu rỗng, nên {{group}} trong đó không bị tính oan.
 */
export function templateFits(tpl, ctx) {
  const body = stripFalseBlocks(tpl, ctx);
  for (const m of body.matchAll(/\{\{([A-Za-z_$][\w$]*)(\|[^}]*)?\}\}/g)) {
    if (m[2] !== undefined) continue; // có fallback -> luôn dùng được
    if (!String(ctx[m[1]] ?? "").trim()) return false;
  }
  return true;
}

/**
 * Chọn mẫu phù hợp nhất.
 *
 * Thứ tự ưu tiên:
 *  1. Mẫu SĐT — chỉ khi bài viết THẬT SỰ có số, và người dùng không tự đặt mẫu.
 *  2. Mẫu của chính ý định bài viết (buy/sell/hire/…).
 *  3. Mẫu chung.
 *  4. Mẫu người dùng tự thêm.
 */
export function chooseTemplate(settings = getSettings(), ctx = {}, opts = {}) {
  const rng = typeof opts.rng === "function" ? opts.rng : Math.random;
  const pick = (arr) => arr[Math.floor(rng() * arr.length) % arr.length];

  if (opts.template) {
    return templateFits(opts.template, ctx) ? opts.template : null;
  }

  const own = [settings.templateOverride, ...(settings.customTemplates || [])].filter(
    (x) => typeof x === "string" && x.trim(),
  );
  if (own.length) {
    const myFits = own.filter((t) => templateFits(t, ctx));
    const usable = myFits.filter((t) =>
      t.includes("{{phone}}") ? !!ctx.phone : true,
    );
    if (usable.length) return pick(usable);
  }

  const fits = (arr) => arr.filter((t) => templateFits(t, ctx));

  // SĐT: chỉ dùng khi có số, vì mẫu này nhắc tới số cụ thể.
  if (ctx.phone) {
    const phonePool = fits([PHONE_TEMPLATE]);
    if (phonePool.length && rng() < 0.5) return pick(phonePool);
  }

  const intent = opts.intent || detectIntent(ctx.rawText || ctx.snippet).intent;
  const intentPool = fits(INTENT_TEMPLATES[intent] || []);
  if (intentPool.length) return pick(intentPool);

  const general = fits(DEFAULT_TEMPLATES);
  if (general.length) return pick(general);

  // Cuối cùng: mẫu nào chạy được thì dùng (thường là mẫu chỉ có fallback).
  return DEFAULT_TEMPLATES[0];
}

/** Soạn 1 tin cho 1 lead bằng template + spin. */
export function draftFromTemplate(lead, settings = getSettings(), opts = {}) {
  const ctx = buildContext(lead, opts.context);
  const tpl = opts.template || chooseTemplate(settings, ctx, opts) || DEFAULT_TEMPLATES[0];
  const text = render(tpl, ctx, { maxLength: MAX_LEN, rng: opts.rng });
  const intent = detectIntent(lead?.text || "").intent;
  return { text, template: tpl, ctx, intent };
}

/** Xem trước N phương án cho 1 lead (không ghi vào db). */
export function previewTemplate(template, lead, n = 3, opts = {}) {
  const ctx = buildContext(lead, opts.context);
  const settings = getSettings();
  const tpl = template || chooseTemplate(settings, ctx, opts) || DEFAULT_TEMPLATES[0];
  return renderVariants(tpl, ctx, n, { maxLength: MAX_LEN, rng: opts.rng });
}

/* ---------------------------------- AI ----------------------------------- */

const AI_SYSTEM = [
  "Bạn là nhân viên kinh doanh người Việt, viết tin nhắn chào hàng qua Facebook Messenger.",
  "Yêu cầu bắt buộc:",
  "- Tiếng Việt, lịch sự, ngắn gọn (tối đa 400 ký tự), không dùng emoji.",
  "- Xưng 'em', gọi người nhận theo tên nếu có.",
  "- Nêu đúng nhu cầu đọc được từ bài viết của họ, không bịa sản phẩm.",
  "- Kết thúc bằng một câu hỏi để họ trả lời.",
  "- Chỉ trả về nội dung tin nhắn, không giải thích, không đặt trong ngoặc kép.",
].join("\n");

function aiUserPrompt(settings, ctx) {
  const base = settings.aiPrompt?.trim();
  if (base) return render(base, ctx, { maxLength: 1500 });
  return [
    `Tên người nhận: ${ctx.author || "chưa rõ"}`,
    ctx.group ? `Nhóm Facebook: ${ctx.group}` : "",
    ctx.phone ? `Số điện thoại họ để lại: ${ctx.phone}` : "",
    ctx.snippet ? `Bài viết của họ: "${ctx.snippet}"` : "",
    "Viết 1 tin nhắn chào hàng phù hợp.",
  ]
    .filter(Boolean)
    .join("\n");
}

/**
 * Soạn tin bằng AI (đi qua RevidAPI đã cấu hình trong dashboard).
 * Trả { text, model } hoặc ném lỗi để nơi gọi fallback về template.
 */
export async function draftFromAi(lead, settings = getSettings(), opts = {}) {
  if (!settings.useAi) throw new Error("chưa bật AI");
  const { chat } = await import("./revid.js");
  const ctx = buildContext(lead, opts.context);
  const messages = [
    { role: "system", content: AI_SYSTEM },
    { role: "user", content: aiUserPrompt(settings, ctx) },
  ];
  // Model do danh mục live quyết định (rẻ nhất còn sống), không hard-code.
  const M = await import("./models.js");
  const model = await M.resolveChat(opts.model || settings.aiModel || null);
  const r = await chat(messages, model);
  let text = String(r.text || "").trim();
  text = text.replace(/^["'“”]+|["'“”]+$/g, "").trim();
  if (!text) throw new Error("AI không trả về nội dung");
  return { text: text.slice(0, MAX_LEN), model, credits: r.credits };
}

/* --------------------------------- hàng đợi -------------------------------- */

const STATUSES = ["draft", "approved", "sending", "sent", "failed", "skipped"];

function itemFromLead(lead, draft, extra = {}) {
  return {
    id: id("dm"),
    leadId: lead?.id || null,
    accountId: extra.accountId || null,
    author: authorName(lead),
    profileUrl: lead?.authorUrl || lead?.profileUrl || "",
    postUrl: lead?.postUrl || "",
    phone: (lead?.phones || [])[0] || "",
    groupId: lead?.groupId || "",
    groupName: lead?.groupName || "",
    snippet: snippet(lead?.text, 200),
    text: draft.text,
    source: draft.model ? "ai" : "template",
    model: draft.model || "",
    template: draft.template || "",
    status: "draft",
    attempts: 0,
    threadUrl: "",
    error: "",
    createdAt: nowIso(),
    draftedAt: nowIso(),
    approvedAt: "",
    sentAt: "",
  };
}

/**
 * Soạn tin cho một loạt lead.
 * input: { leadIds?: string[], limit?: number, accountId?: string, useAi?: boolean }
 * Trả { created, skipped, items }.
 */
export async function draftBatch(input = {}) {
  const d = db();
  const settings = getSettings();
  const limit = Math.max(1, Math.min(Math.floor(Number(input.limit) || 10), 100));

  // Lead nguồn: ưu tiên danh sách chỉ định, không thì lấy lead mới nhất.
  let leads = Array.isArray(input.leadIds) && input.leadIds.length
    ? (d.leads || []).filter((l) => input.leadIds.includes(l.id))
    : (d.leads || []).slice(0, limit * 3);

  if (settings.requirePhone) leads = leads.filter((l) => (l.phones || []).length);

  // Không soạn cho lead đã có tin đang chờ/gửi/đã gửi.
  const busy = new Set(
    d.outreach.items.filter((it) => ["draft", "approved", "sending", "sent"].includes(it.status)).map((it) => it.leadId),
  );
  leads = leads.filter((l) => l?.id && !busy.has(l.id));

  const created = [];
  const skipped = [];
  for (const lead of leads) {
    if (created.length >= limit) break;
    let draft;
    if (input.useAi ?? settings.useAi) {
      try {
        draft = await draftFromAi(lead, settings);
      } catch (err) {
        log("warn", `soạn tin AI thất bại, dùng mẫu: ${err.message}`);
        draft = draftFromTemplate(lead, settings);
      }
    } else {
      draft = draftFromTemplate(lead, settings);
    }
    if (!draft.text) {
      skipped.push({ leadId: lead.id, reason: "mẫu tin rỗng" });
      continue;
    }
    const item = itemFromLead(lead, draft, { accountId: input.accountId });
    d.outreach.items.unshift(item);
    created.push(item);
  }

  d.outreach.items = d.outreach.items.slice(0, MAX_ITEMS);
  saveDb();
  if (created.length) log("info", `soạn ${created.length} tin nhắn chăm khách`);
  return { created: created.length, skipped: skipped.length, items: created, reasons: skipped };
}

export function listItems({ status, q, limit = 100 } = {}) {
  const items = db().outreach.items || [];
  let out = items;
  if (status && STATUSES.includes(status)) out = out.filter((x) => x.status === status);
  if (q) {
    const s = String(q).toLowerCase();
    out = out.filter((x) =>
      [x.author, x.phone, x.text, x.groupName, x.snippet].some((v) => String(v || "").toLowerCase().includes(s)),
    );
  }
  return out.slice(0, Math.max(1, Math.min(Number(limit) || 100, 500)));
}

export function getItem(itemId) {
  return (db().outreach.items || []).find((x) => x.id === itemId) || null;
}

export function updateItem(itemId, patch = {}) {
  const d = db();
  const it = d.outreach.items.find((x) => x.id === itemId);
  if (!it) throw new Error("không tìm thấy tin nhắn");
  if (typeof patch.text === "string") it.text = patch.text.slice(0, MAX_LEN);
  if (typeof patch.accountId === "string") it.accountId = patch.accountId;
  if (STATUSES.includes(patch.status)) it.status = patch.status;
  if (typeof patch.error === "string") it.error = patch.error.slice(0, 500);
  saveDb();
  return it;
}

/** Duyệt để cho phép gửi. */
export function approve(ids) {
  const d = db();
  const list = Array.isArray(ids) ? ids : [ids];
  const out = [];
  for (const it of d.outreach.items) {
    if (!list.includes(it.id)) continue;
    if (!["draft", "failed"].includes(it.status)) continue;
    it.status = "approved";
    it.approvedAt = nowIso();
    out.push(it);
  }
  saveDb();
  return out;
}

export function skip(ids) {
  const d = db();
  const list = Array.isArray(ids) ? ids : [ids];
  const out = [];
  for (const it of d.outreach.items) {
    if (!list.includes(it.id)) continue;
    if (it.status === "sent") continue;
    it.status = "skipped";
    out.push(it);
  }
  saveDb();
  return out;
}

export function remove(itemId) {
  const d = db();
  const before = d.outreach.items.length;
  d.outreach.items = d.outreach.items.filter((x) => x.id !== itemId);
  saveDb();
  return before !== d.outreach.items.length;
}

/** Xoá toàn bộ tin đã huỷ/đã gửi (dọn danh sách). */
export function clear({ statuses = ["skipped", "sent", "failed"] } = {}) {
  const d = db();
  const before = d.outreach.items.length;
  d.outreach.items = d.outreach.items.filter((x) => !statuses.includes(x.status));
  saveDb();
  return before - d.outreach.items.length;
}

/* --------------------------------- gửi tin -------------------------------- */

/**
 * Lấy danh sách tin đủ điều kiện gửi ngay, đã trừ hạn mức.
 * Trả { items, blocked } — blocked nêu lý do nếu không gửi được.
 */
export function claimSendable({ accountId = null, limit = null } = {}) {
  const d = db();
  const settings = getSettings();
  let max = Math.max(1, Math.min(Math.floor(Number(limit) || settings.perRun || DM_LIMITS.perRun), 50));
  const picked = [];
  const blocked = [];

  // Cắt lượt chạy đúng bằng phần hạn mức còn lại, để không vượt trần giữa đường.
  if (accountId) {
    const q = quota(accountId, { kind: "dm", hourly: settings.hourly, daily: settings.daily });
    if (q.left === 0) {
      return {
        items: [],
        blocked: [{ id: null, reason: `tài khoản đã hết hạn mức nhắn tin (đã gửi ${q.usedDay}/${q.daily} trong 24 giờ)` }],
      };
    }
    max = Math.min(max, q.left);
  }

  for (const it of d.outreach.items) {
    if (picked.length >= max) break;
    if (it.status !== "approved") continue;
    if (accountId && it.accountId && it.accountId !== accountId) continue;
    if (!it.profileUrl && !it.leadId) {
      blocked.push({ id: it.id, reason: "thiếu link hồ sơ để mở hộp thư" });
      continue;
    }
    const acc = accountId || it.accountId;
    if (acc) {
      try {
        checkAccount(acc, Date.now(), { kind: "dm", hourly: settings.hourly, daily: settings.daily });
      } catch (err) {
        blocked.push({ id: it.id, reason: err.message });
        break; // hết hạn mức thì dừng cả lượt
      }
    }
    it.status = "sending";
    it.sendingAt = nowIso();
    it.attempts = (it.attempts || 0) + 1;
    picked.push(it);
  }
  saveDb();
  return { items: picked, blocked };
}

export function markSent(itemId, { threadUrl = "" } = {}) {
  const d = db();
  const it = d.outreach.items.find((x) => x.id === itemId);
  if (!it) throw new Error("không tìm thấy tin nhắn");
  it.status = "sent";
  it.sentAt = nowIso();
  delete it.sendingAt;
  it.error = "";
  if (threadUrl) it.threadUrl = threadUrl;
  if (it.accountId) recordAction(it.accountId, it.threadUrl || it.profileUrl || it.postUrl, { kind: "dm", log: { target: it.author, text: it.text, note: "Tin chăm khách · qua extension" } });
  saveDb();
  return it;
}

export function markFailed(itemId, err) {
  const d = db();
  const it = d.outreach.items.find((x) => x.id === itemId);
  if (!it) return null;
  it.status = "failed";
  it.error = String(err?.message || err || "lỗi không rõ").slice(0, 500);
  delete it.sendingAt;
  if (it.accountId) noteFailure(it.accountId, it.error);
  saveDb();
  return it;
}

/** Trả tin về trạng thái chờ nếu lượt gửi bị huỷ giữa đường. */
export function releaseStale({ olderThanMs = 5 * 60_000 } = {}) {
  const d = db();
  const now = Date.now();
  let n = 0;
  for (const it of d.outreach.items) {
    if (it.status !== "sending") continue;
    const at = Date.parse(it.sendingAt || it.approvedAt || it.draftedAt || it.createdAt) || now;
    if (now - at >= olderThanMs) {
      it.status = "approved";
      delete it.sendingAt;
      n += 1;
    }
  }
  if (n) saveDb();
  return n;
}

/* -------------------------------- thống kê -------------------------------- */

export function stats() {
  const d = db();
  const items = d.outreach.items || [];
  const by = Object.fromEntries(STATUSES.map((s) => [s, items.filter((x) => x.status === s).length]));
  const sentToday = items.filter(
    (x) => x.status === "sent" && x.sentAt && Date.now() - Date.parse(x.sentAt) < 86400_000,
  ).length;
  const settings = getSettings();
  return {
    total: items.length,
    ...by,
    sentToday,
    limits: { hourly: settings.hourly, daily: settings.daily, perRun: settings.perRun },
    leftToday: Math.max(0, settings.daily - sentToday),
    autoSend: settings.autoSend,
    useAi: settings.useAi,
    // Số biến thể có thể tràn số thực (10^40). Chặn trần để API luôn trả số dùng được.
    variantCount: Math.min(variantCount(allTemplates(settings).join(" ")), 1_000_000_000),
  };
}

/* --------------------------------- gửi thật -------------------------------- */

/**
 * Rút ra đích mở hội thoại Messenger từ một lead.
 *
 * Facebook nhận cả id số (`profile.php?id=1000...`) và tên riêng
 * (`facebook.com/ten.rieng`) trong `/messages/t/<x>`. Ưu tiên id số vì ổn định
 * hơn khi người dùng đổi username.
 */
export function dmTarget(item) {
  const url = String(item?.profileUrl || item?.threadUrl || "");
  const numeric = url.match(/profile\.php\?id=(\d+)/)?.[1] || url.match(/\/messages\/t\/(\d+)/)?.[1];
  if (numeric) return { userId: numeric, threadId: numeric };
  const vanity = url.match(/facebook\.com\/([A-Za-z0-9.]{3,})/)?.[1];
  if (vanity && !["messages", "profile.php", "groups", "watch", "photo"].includes(vanity)) {
    return { userId: vanity, threadId: null };
  }
  const lead = (db().leads || []).find((l) => l.id === item?.leadId);
  const leadNumeric = String(lead?.authorUrl || "").match(/profile\.php\?id=(\d+)/)?.[1];
  if (leadNumeric) return { userId: leadNumeric, threadId: leadNumeric };
  return { userId: null, threadId: null };
}

/**
 * Đưa MỘT tin đã duyệt vào hàng đợi bridge để extension gửi thật.
 *
 * Tách khỏi `claimSendable` (vốn lấy cả lô) vì nút "Gửi ngay" chỉ gửi một tin và
 * người dùng cần biết ngay kết quả. Vẫn đi qua đúng `quota`/`checkAccount` nên
 * không lách được hạn mức.
 */
export async function queueSend(itemId, { accountId = null } = {}) {
  const d = db();
  const it = d.outreach.items.find((x) => x.id === itemId);
  if (!it) throw new Error("không tìm thấy tin nhắn");
  if (it.status === "sent") throw new Error("tin này đã gửi rồi");
  if (it.status === "sending") throw new Error("tin này đang được gửi");
  if (it.status !== "approved") throw new Error("phải duyệt tin trước khi gửi");
  if (!String(it.text || "").trim()) throw new Error("tin nhắn rỗng");

  const settings = getSettings();
  const acc = accountId || it.accountId || null;
  if (acc) {
    const q = quota(acc, { kind: "dm", hourly: settings.hourly, daily: settings.daily });
    if (q.left === 0) {
      throw new Error(`tài khoản đã hết hạn mức nhắn tin (${q.usedDay}/${q.daily} trong 24 giờ)`);
    }
  }

  const target = dmTarget(it);
  if (!target.userId) {
    throw new Error("thiếu link hồ sơ của khách nên không mở được hội thoại Messenger");
  }

  const { enqueueDmTask } = await import("./bridge.js");
  const task = enqueueDmTask({
    accountId: acc,
    accountLabel: "",
    ref: it.id,
    userId: target.userId,
    threadId: target.threadId,
    text: it.text,
    // Tên khách để extension đối chiếu tiêu đề hội thoại trước khi gõ — chống
    // trường hợp link hồ sơ sai làm tin nhắn rơi vào người khác.
    author: it.author || "",
  });

  it.status = "sending";
  it.sendingAt = nowIso();
  it.attempts = (it.attempts || 0) + 1;
  it.taskId = task.id;
  it.error = "";
  saveDb();
  log("info", `Đã xếp tin ${it.id} vào hàng đợi gửi (bridge ${task.id})`, { to: it.author });
  return { item: it, task: { id: task.id, platform: task.platform } };
}

/**
 * Nhận kết quả từ extension cho một việc gửi tin và cập nhật đúng bản ghi.
 * Trả về bản ghi đã cập nhật (hoặc null nếu không khớp việc nào).
 */
export function applyDmResult(ref, result = {}) {
  if (!ref) return null;
  const ok = result?.ok !== false && result?.sent !== false;
  if (!ok) return markFailed(ref, result?.error || "extension không gửi được");
  const d = db();
  const it = d.outreach.items.find((x) => x.id === ref);
  if (!it) return null;
  const target = dmTarget(it);
  return markSent(ref, {
    threadUrl: target.userId ? `https://www.facebook.com/messages/t/${target.userId}` : "",
  });
}

export function outreachCsv() {
  const esc = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const head = ["Tên", "SĐT", "Nhóm", "Nội dung tin", "Trạng thái", "Nguồn", "Soạn lúc", "Gửi lúc", "Lỗi"];
  const rows = (db().outreach.items || []).map((x) =>
    [x.author, x.phone, x.groupName, x.text, x.status, x.source, x.draftedAt, x.sentAt, x.error].map(esc).join(","),
  );
  return `\ufeff${[head.map(esc).join(","), ...rows].join("\n")}`;
}
