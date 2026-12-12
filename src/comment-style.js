/**
 * Phong cách bình luận của chủ tài khoản — để AI viết bình luận "như chính tôi".
 *
 * Ba nguồn, gộp lại thành một khối hướng dẫn đưa vào prompt của chiến dịch:
 *  - description: người dùng tự mô tả giọng văn (hoặc nhờ AI tóm tắt từ mẫu);
 *  - samples:     bình luận thật người dùng dán vào;
 *  - learned:     bản người dùng tự sửa từ nháp AI trước khi duyệt (tự học).
 *
 * Mẫu chỉ để bắt chước GIỌNG (xưng hô, độ dài, dấu câu, emoji, từ hay dùng),
 * không phải để chép ý — prompt dặn rõ điều đó.
 */
import { getDb, saveDb, log } from "./store.js";
import { nowIso } from "./util.js";
import * as revid from "./revid.js";

const MAX_SAMPLES = 40;
const MAX_LEARNED = 40;
const MAX_LEN = 600;

function store() {
  const d = getDb();
  d.settings ||= {};
  const s = (d.settings.commentStyle ||= {});
  s.description ||= "";
  s.samples ||= [];
  s.learned ||= [];
  if (s.engage === undefined) s.engage = true;
  if (s.learn === undefined) s.learn = true;
  return s;
}

const clip = (t) => String(t || "").replace(/\s+/g, " ").trim().slice(0, MAX_LEN);
const lines = (v) => (Array.isArray(v) ? v : String(v || "").split(/\n\s*\n|\n/)).map(clip).filter((t) => t.length >= 2);

export function getStyle() {
  const s = store();
  return { description: s.description, samples: s.samples, learned: s.learned, engage: s.engage, learn: s.learn, updatedAt: s.updatedAt || null, facebookAt: s.facebookAt || null };
}

export function saveStyle(patch = {}) {
  const s = store();
  if (patch.description !== undefined) s.description = String(patch.description).trim().slice(0, 2000);
  if (patch.samples !== undefined) s.samples = [...new Set(lines(patch.samples))].slice(0, MAX_SAMPLES);
  if (patch.learned !== undefined) s.learned = (Array.isArray(patch.learned) ? patch.learned : []).map((x) => (typeof x === "string" ? { text: clip(x), at: nowIso() } : { ...x, text: clip(x.text) })).filter((x) => x.text).slice(0, MAX_LEARNED);
  if (patch.engage !== undefined) s.engage = Boolean(patch.engage);
  if (patch.learn !== undefined) s.learn = Boolean(patch.learn);
  s.updatedAt = nowIso();
  saveDb();
  return getStyle();
}

/**
 * Lưu chữ chính bạn viết trên Facebook (extension đọc từ nhật ký bình luận và
 * trang cá nhân) làm mẫu. Bình luận đứng trước bài đăng vì gần giọng cần bắt chước hơn.
 */
// Dòng thông báo của Facebook lọt vào khi đọc nhật ký hoạt động — không phải chữ bạn viết.
const FB_META = /(đã (phản hồi|bình luận|trả lời|thích|bày tỏ)|commented on|replied to|responded to|reacted to|^(nhóm công khai|nhóm riêng tư|public group|private group|công khai|bạn bè|chỉ mình tôi)$)/i;
const key = (t) => String(t || "").toLowerCase().replace(/\s+/g, " ").trim().slice(0, 60);

/** Bình luận app đã soạn/đăng (chiến dịch, hàng chờ duyệt): là giọng AI, không học theo. */
function appWritten() {
  const d = getDb();
  const out = new Set();
  for (const c of d.campaigns || []) for (const h of c.history || []) if (h.text) out.add(key(h.text));
  for (const a of d.approvals || []) if (a.args?.text) out.add(key(a.args.text));
  for (const e of d.engagements || []) for (const t of e.comments || []) out.add(key(t));
  return out;
}

/**
 * Lọc chữ đọc từ Facebook thành mẫu GIỌNG NÓI CHUYỆN: bỏ dòng thông báo, bỏ chữ
 * do app/AI viết, bỏ bài chia sẻ link hay bài dài kiểu quảng bá, bỏ emoji đơn lẻ.
 */
export function filterFacebookTexts(texts = []) {
  const mine = appWritten();
  return lines(texts).filter((t) =>
    t.length >= 4 &&
    !FB_META.test(t) &&
    !/https?:\/\/|www\./i.test(t) &&
    t.length <= 280 &&
    !/^[\p{Emoji}\s\p{P}]+$/u.test(t) &&
    !mine.has(key(t)),
  );
}

export function addFacebookSamples({ comments = [], posts = [] } = {}) {
  const s = store();
  const fresh = [...filterFacebookTexts(comments), ...filterFacebookTexts(posts)];
  const before = new Set(s.samples);
  // Lọc cả mẫu cũ: lần đọc trước có thể đã lẫn dòng thông báo hoặc chữ do app viết.
  s.samples = [...new Set([...fresh, ...filterFacebookTexts(s.samples)])].slice(0, MAX_SAMPLES);
  s.facebookAt = nowIso();
  s.updatedAt = nowIso();
  saveDb();
  const added = s.samples.filter((t) => !before.has(t)).length;
  log("info", `Phong cách bình luận: lấy ${added} mẫu mới từ Facebook của bạn`);
  return { added, total: s.samples.length, comments: lines(comments).length, posts: lines(posts).length };
}

/** Người dùng sửa nháp AI rồi duyệt → bản đã sửa là giọng thật của họ. */
export function learnFromEdit(draft, final) {
  const s = store();
  const text = clip(final);
  if (!s.learn || !text || text === clip(draft) || /^\W*skip\W*$/i.test(text)) return false;
  s.learned = [{ text, at: nowIso() }, ...s.learned.filter((x) => x.text !== text)].slice(0, MAX_LEARNED);
  saveDb();
  log("info", "Phong cách bình luận: học thêm 1 mẫu từ bản bạn sửa");
  return true;
}

export function hasStyle() {
  const s = store();
  return Boolean(s.description || s.samples.length || s.learned.length);
}

/** Lấy tối đa n mẫu, ưu tiên bản tự sửa gần đây, phần còn lại lấy ngẫu nhiên để đa dạng. */
function pickExamples(n = 12) {
  const s = store();
  const learned = s.learned.slice(0, Math.ceil(n / 2)).map((x) => x.text);
  const pool = [...s.samples].sort(() => Math.random() - 0.5);
  return [...new Set([...learned, ...pool])].slice(0, n);
}

/** Khối hướng dẫn nối vào system prompt của chiến dịch. Rỗng nếu chưa có phong cách. */
export function styleBlock() {
  const s = store();
  const ex = pickExamples();
  const parts = [];
  if (s.description || ex.length) {
    parts.push("PHONG CÁCH CỦA TÔI (người sẽ đăng bình luận này) — viết sao cho người quen đọc thấy đúng là tôi viết:");
    if (s.description) parts.push(`Mô tả giọng văn: ${s.description}`);
    if (ex.length) {
      parts.push("Bình luận thật của tôi (chỉ bắt chước GIỌNG: xưng hô, độ dài, dấu câu, emoji, từ hay dùng; KHÔNG chép ý hay câu chữ):");
      parts.push(ex.map((t) => `- ${t}`).join("\n"));
    }
  }
  if (s.engage) {
    parts.push("TĂNG TƯƠNG TÁC: khi hợp với bài, kết bằng một câu hỏi ngắn tự nhiên hoặc một góc nhìn mời người đăng/thành viên trả lời. Không xin like/share, không câu kéo tương tác lộ liễu.");
  }
  return parts.length ? `\n\n${parts.join("\n")}` : "";
}

/** Nhờ AI tóm tắt giọng văn từ các mẫu → gợi ý mô tả (người dùng xem rồi mới lưu). */
export async function analyzeStyle() {
  const s = store();
  const ex = [...s.learned.map((x) => x.text), ...s.samples].slice(0, 40);
  if (ex.length < 3) throw new Error("cần ít nhất 3 bình luận mẫu để AI phân tích giọng văn");
  const M = await import("./models.js");
  const { agentSettings } = await import("./agent.js");
  const model = await M.resolveChat(agentSettings().model);
  const r = await revid.chat(
    [
      { role: "system", content: "Bạn phân tích giọng văn bình luận mạng xã hội. Trả về 4–7 gạch đầu dòng ngắn bằng tiếng Việt mô tả: cách xưng hô, độ dài thường gặp, mức trang trọng, dấu câu/emoji, từ hoặc cụm hay dùng, cách mở đầu/kết thúc. Chỉ mô tả cái thấy được trong mẫu, không bịa. Không lời dẫn." },
      { role: "user", content: ex.map((t) => `- ${t}`).join("\n").slice(0, 6000) },
    ],
    model,
  );
  const description = String(r.text || "").trim();
  if (!description) throw new Error("AI không trả về mô tả");
  return { description };
}
