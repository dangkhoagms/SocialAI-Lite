/** AI cho hộp thư: học giọng văn chủ tài khoản, gợi ý câu trả lời, tự trả lời theo từng cuộc trò chuyện. */
import { saveDb, log } from "../store.js";
import { asActor } from "../activity.js";
import * as revid from "../revid.js";
import { agentSettings, checkQuota, useQuota } from "../agent.js";
import * as fbgraph from "../fbgraph.js";
import { zalo, db } from "./shared.js";
import { isZaloGroup, threadKey, threadAiMode, isText, markThreadRead, sendReply } from "../inbox.js";

/* ------------------------------ AI + reply ------------------------------ */

/**
 * Phong cách + xưng hô của chính chủ tài khoản, học từ tin họ đã tự nhắn:
 *  - Xưng hô: lấy từ tin của họ TRONG cuộc trò chuyện này (a/em, anh/chị, mình/bạn…).
 *  - Giọng văn: thêm mẫu từ các cuộc trò chuyện khác (độ dài, viết tắt, emoji, dấu câu).
 */
function styleGuide(it) {
  const mineText = (x) => (x.fromMe && !x.media && x.text && !/^https?:\/\//.test(x.text) && x.text !== "sendBubbleMessage" ? x.text : "");
  const all = db().inbox.filter((x) => x.accountId === it.accountId);
  const here = all.filter((x) => String(x.threadId) === String(it.threadId));
  const hereMine = [...here.map(mineText), ...here.filter((x) => x.reply).map((x) => x.reply.text)].filter(Boolean).slice(-12);
  const otherMine = all.filter((x) => String(x.threadId) !== String(it.threadId)).map(mineText).filter(Boolean).slice(0, 25);
  let g = `
CÁCH VIẾT: bắt chước đúng phong cách của chủ tài khoản qua các tin mẫu bên dưới — độ dài câu, kiểu viết tắt (vd "a", "e", "k", "dc"), có/không viết hoa đầu câu, có/không dấu chấm, emoji, mức thân mật. Nhắn ngắn như chat thật, thường 1 câu, không văn mẫu, không chào hỏi dài dòng, không ký tên.`;
  g += `
XƯNG HÔ: giữ ĐÚNG cách xưng hô chủ tài khoản đang dùng với người này${hereMine.length ? " (xem các tin của họ trong cuộc trò chuyện này)" : ""}. Nếu chưa có, suy ra từ cách người kia gọi chủ tài khoản (vd khách gọi "anh" thì chủ xưng "anh"/"a" và gọi khách là "em"/"e"; khách gọi "em" thì chủ xưng "em" và gọi "anh/chị"). ${isZaloGroup(it) ? "Đây là nhóm: gọi đúng tên/vai người đang hỏi." : ""}`;
  if (hereMine.length) g += `\nTin chủ tài khoản đã nhắn CHO NGƯỜI NÀY (theo đúng xưng hô này):\n${hereMine.map((t) => "- " + t.slice(0, 200)).join("\n")}`;
  if (otherMine.length) g += `\nTin mẫu khác của chủ tài khoản (để học giọng văn, KHÔNG lấy xưng hô từ đây):\n${otherMine.map((t) => "- " + t.slice(0, 160)).join("\n")}`;
  return g;
}

/** 12 tin gần nhất của cuộc trò chuyện → hội thoại cho AI (tin của bạn = assistant). */
function threadContext(it) {
  if (!it.threadId) return [{ role: "user", content: `${it.author || "Khách"}: ${it.text}` }];
  const list = db().inbox.filter((x) => x.accountId === it.accountId && String(x.threadId) === String(it.threadId) && Date.parse(x.at) <= Date.parse(it.at) + 1000);
  const msgs = [];
  for (const x of list) {
    const txt = x.media ? `[${{ photo: "ảnh", call: "cuộc gọi", video: "video", file: "tệp", sticker: "sticker" }[x.media.type] || "tệp"}]` : x.text;
    msgs.push({ at: x.at, role: x.fromMe ? "assistant" : "user", content: x.fromMe ? txt : `${x.author || "Khách"}: ${txt}` });
    if (x.reply) msgs.push({ at: x.reply.at, role: "assistant", content: x.reply.text });
  }
  msgs.sort((a, b) => (a.at < b.at ? -1 : 1));
  const out = msgs.slice(-12).map(({ role, content }) => ({ role, content }));
  if (!out.length || out[out.length - 1].role !== "user") out.push({ role: "user", content: `${it.author || "Khách"}: ${it.text}` });
  return out;
}

/* -------- Tự trả lời theo từng cuộc trò chuyện (chế độ "auto") --------
 * Chờ 20 giây sau tin cuối của khách (khách hay nhắn nhiều tin liền), rồi AI
 * trả lời một lần cho cả cụm. Bỏ qua nếu bạn đã tự trả lời trong lúc chờ.
 * Mỗi cuộc trò chuyện tối đa 1 lần / phút; vẫn tính vào hạn mức nhắn tin/ngày. */
const autoTimers = new Map();
const autoLast = new Map();
export function scheduleAuto(accountId, threadId, delay = 20_000) {
  const k = threadKey(accountId, threadId);
  clearTimeout(autoTimers.get(k));
  autoTimers.set(k, setTimeout(() => { autoTimers.delete(k); asActor("ai", () => autoReply(accountId, threadId)).catch((e) => log("error", `AI tự trả lời: ${e.message}`)); }, delay));
}
async function autoReply(accountId, threadId) {
  const k = threadKey(accountId, threadId);
  const list = db().inbox.filter((x) => x.accountId === accountId && String(x.threadId) === String(threadId)).sort((a, b) => (a.at < b.at ? -1 : 1));
  const last = list[list.length - 1];
  if (!last || threadAiMode(last) !== "auto") return;
  if (last.fromMe || last.reply || last.status !== "new" || !isText(last)) return; // bạn đã trả lời / không có gì để trả lời
  if (Date.now() - Date.parse(last.at) > 30 * 60_000) return; // tin cũ (đồng bộ lại sau khi mất kết nối) → không trả lời muộn
  if (Date.now() - (autoLast.get(k) || 0) < 60_000) { scheduleAuto(accountId, threadId, 60_000); return; }
  autoLast.set(k, Date.now());
  const it = await suggestReply(last.id);
  if (!it.suggestion) return;
  // Trong lúc AI soạn, bạn có thể đã nhắn → không gửi chồng.
  const newer = db().inbox.some((x) => x.accountId === accountId && String(x.threadId) === String(threadId) && x.fromMe && x.at > last.at);
  if (newer) return;
  await sendReply(last.id, it.suggestion);
  markThreadRead(accountId, threadId);
}

export async function suggestReply(itemId) {
  const it = db().inbox.find((x) => x.id === itemId);
  if (!it) throw new Error("không tìm thấy tin");
  checkQuota(null, 0, 1);
  const brief = (await import("./javis.js")).context();
  const M = await import("./models.js");
  const chatModel = await M.resolveChat(agentSettings().model);
  const { text, credits } = await revid.chat([
    { role: "system", content: `Bạn trả lời ${it.via === "graph" ? `${it.kind === "comment" ? "bình luận" : "tin nhắn Messenger"} gửi tới Fanpage, với tư cách Page (xưng "shop"/"mình" theo giọng Page, lịch sự, thân thiện)${it.postText ? `. Bài viết khách bình luận: "${it.postText}"` : ""}. Bỏ qua phần "bắt chước chủ tài khoản" nếu không có mẫu. Bạn` : ""}${it.kind === "comment" ? "bình luận Facebook" : it.platform === "zalo" ? "tin nhắn Zalo" : "tin nhắn Messenger"} thay cho chủ tài khoản, như thể chính họ đang gõ. Tiếng Việt, không bịa thông tin giá/cam kết. Chỉ trả về nội dung câu trả lời.${fbgraph.replyRules(it)}${styleGuide(it)}${brief ? "\nThông tin doanh nghiệp: " + brief : ""}` },
    ...threadContext(it),
  ], chatModel);
  useQuota(null, 0, credits);
  it.suggestion = String(text).trim().replace(/^"|"$/g, "");
  saveDb();
  return it;
}
