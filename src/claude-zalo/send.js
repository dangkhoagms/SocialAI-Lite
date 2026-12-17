/**
 * Phần KHÁCH NHÌN THẤY của API Zalo cho Claude: gửi tin, sticker, cảm xúc, hẹn giờ, kết bạn, tạo nhóm, chiến dịch.
 * Mỗi hành động = { preview(b) → thứ người dùng cần duyệt, run(b) }. preview không gửi gì;
 * src/claude-zalo/index.js chỉ gọi run khi mã xác nhận khớp với bản xem trước.
 */
import { getDb } from "../store.js";
import * as inbox from "../inbox.js";
import * as zcrm from "../zcrm/index.js";
import { needUid } from "../zcrm/core.js";
import { REACTION_EMOJI } from "../zalo-msg.js";
import { account, target, describe, zaloItem, nameOf, localFile, clip, fail } from "./core.js";
import { message } from "./read.js";

const online = (accountId) => { if (!inbox.zaloApi(accountId)) fail("Zalo chưa kết nối — mở app kiểm tra tài khoản, hoặc gọi zalo_sync what=refresh"); };
const person = (b) => { const a = account(b.account); needUid(b.uid); return { a, uid: String(b.uid), name: b.name || nameOf(b.uid, false) || String(b.uid) }; };
const list = (x) => (Array.isArray(x) ? x : x ? [x] : []).map(String);

/* -------------------------------- Gửi tin -------------------------------- */
function compose(b) {
  const t = target(b.key, b.group);
  const tpl = b.templateId ? zcrm.listTemplates().find((x) => x.id === b.templateId) || fail("không tìm thấy tin mẫu") : null;
  const text = String(b.text || (tpl ? tpl.text.replace(/\{\{\s*(ten|name)\s*\}\}/gi, t.name) : "")).trim();
  const images = [...new Set([...list(b.imageIds), ...(b.imageIds ? [] : tpl?.imageIds || [])])].map((id) => { const { file, it } = zcrm.libraryPath(id); return { ...localFile(file), name: it.name }; });
  const files = [...list(b.files).map(localFile), ...images];
  if (!text && !files.length) fail("chưa có nội dung, ảnh hoặc tệp để gửi");
  if (files.length > 10) fail("gửi tối đa 10 tệp mỗi lần");
  for (const f of files) {
    if (!f.size) fail(`tệp rỗng: ${f.name}`);
    if (f.size > 50 * 1048576) fail(`tệp quá lớn (tối đa 50MB): ${f.name}`);
  }
  const quote = b.quoteId ? zaloItem(b.quoteId) : null;
  if (quote && `${quote.accountId}|${quote.threadId}` !== t.key) fail("tin trích dẫn không thuộc cuộc trò chuyện này");
  if (quote && files.length) fail("trả lời trích dẫn chỉ gửi được chữ, không kèm tệp");
  if (text) inbox.checkBanned(text);
  return { t, text, files, quote, tpl, last: t.items.findLast((x) => !x.fromMe) };
}
const send = {
  preview(b) {
    const c = compose(b);
    online(c.t.accountId);
    return {
      ...describe(c.t), text: c.text,
      ...(c.files.length ? { files: c.files.map((f) => ({ name: f.name, path: f.path, size: f.size, mtime: f.mtime })) } : {}),
      ...(c.quote ? { quote: message(c.quote, 200) } : {}),
      // Chat riêng: khách nhắn thêm sau bản xem trước thì mã hết đúng, phải xem lại. Nhóm thì không (nhóm nhắn liên tục).
      ...(!c.t.group && c.last ? { lastFromThem: { itemId: c.last.id, at: c.last.at, text: clip(c.last.text, 200) } } : {}),
    };
  },
  async run(b) {
    const { t, text, files, quote, tpl, last } = compose(b);
    const paths = files.map((f) => ({ path: f.path, name: f.name }));
    if (files.length) await (last ? inbox.sendMediaReply(last.id, paths, text) : inbox.sendZaloMediaTo(t.accountId, t.threadId, t.group, paths, text));
    else if (last || quote) await inbox.sendReply((last || quote).id, text, { quoteId: quote?.id || "" });
    else await inbox.sendZaloTo(t.accountId, t.threadId, t.group, text);
    if (last) inbox.markReadBefore(t.accountId, t.threadId, last.at || last.createdAt);
    if (tpl) zcrm.useTemplate(tpl.id);
    return { sent: true, to: t.name };
  },
};

const KIND = { sticker: "sticker", card: "danh thiếp", qr: "mã QR kết bạn của tài khoản" };
const special = {
  preview(b) {
    const t = target(b.key, b.group);
    online(t.accountId);
    if (!KIND[b.kind]) fail("kind chỉ nhận sticker, card, qr");
    if (b.kind === "sticker" && !(b.sticker?.id && b.sticker?.cateId)) fail("cần sticker {id, cateId, type} từ zalo_stickers");
    if (b.kind === "card" && b.userId !== "me") needUid(b.userId);
    return { ...describe(t), send: KIND[b.kind], ...(b.kind === "sticker" ? { sticker: b.sticker } : {}), ...(b.kind === "card" ? { card: b.userId === "me" ? "của chính tài khoản" : nameOf(b.userId, false) || b.userId, userId: b.userId, phone: b.phone || "" } : {}) };
  },
  async run(b) {
    const t = target(b.key, b.group);
    if (b.kind === "sticker") await zcrm.sendSticker(t.key, t.group, b.sticker);
    else if (b.kind === "card") await zcrm.sendCard(t.key, t.group, String(b.userId), b.phone || "");
    else await zcrm.sendMyQr(t.key, t.group);
    return { sent: true, to: t.name };
  },
};

const iconOf = (v) => { const s = String(v || "").trim(); return REACTION_EMOJI[s] ? s : Object.entries(REACTION_EMOJI).find(([, e]) => e.replace(/\uFE0F/g, "") === s.replace(/\uFE0F/g, ""))?.[0] || ""; };
const react = {
  preview(b) {
    const it = zaloItem(b.itemId), icon = iconOf(b.emoji);
    if (b.emoji && !icon) fail(`cảm xúc không dùng được. Chọn: ${[...new Set(Object.values(REACTION_EMOJI))].join(" ")}`);
    online(it.accountId);
    return { ...describe(target(`${it.accountId}|${it.threadId}`)), react: icon ? REACTION_EMOJI[icon] : "gỡ cảm xúc", message: message(it, 200).text || `[${it.media?.type || "tin"}]`, itemId: it.id };
  },
  run: (b) => zcrm.react(b.itemId, iconOf(b.emoji)),
};

const schedule = {
  preview(b) {
    const t = target(b.key, b.group), text = String(b.text || "").trim(), at = Date.parse(b.at);
    if (!text) fail("tin hẹn giờ đang trống");
    if (text.length > 4000) fail("tin hẹn giờ tối đa 4000 ký tự");
    inbox.checkBanned(text);
    if (!(at > Date.now() + 30_000)) fail("chọn thời điểm sau ít nhất 1 phút (ISO, vd 2026-12-20T09:00:00+07:00)");
    if (at > Date.now() + 60 * 864e5) fail("chỉ hẹn trong vòng 60 ngày");
    return { ...describe(t), at: new Date(at).toISOString(), text, note: "App phải đang chạy và Zalo trực tuyến vào lúc hẹn" };
  },
  run(b) { const t = target(b.key, b.group); return zcrm.scheduleMessage({ key: t.key, group: t.group, name: t.name, text: b.text, at: b.at, platform: "zalo" }); },
};

/* ------------------------- Kết bạn, nhóm, chặn ------------------------- */
const FRIEND = {
  send: ["gửi lời mời kết bạn", (a, uid, b, name) => zcrm.sendFriendRequest(a, uid, b.message, name)],
  undo: ["thu hồi lời mời kết bạn", (a, uid, _b, name) => zcrm.undoFriendRequest(a, uid, name)],
  accept: ["đồng ý kết bạn", (a, uid, _b, name) => zcrm.acceptFriend(a, uid, name)],
  block: ["chặn người này", (a, uid, _b, name) => zcrm.blockUser(a, uid, true, name)],
  unblock: ["bỏ chặn người này", (a, uid, _b, name) => zcrm.blockUser(a, uid, false, name)],
};
const friend = {
  preview(b) {
    if (!Object.hasOwn(FRIEND, b.action || "")) fail("action chỉ nhận send, undo, accept, block, unblock");
    const { a, uid, name } = person(b);
    online(a.id);
    if (b.message) inbox.checkBanned(b.message);
    if (String(b.message || "").length > 150) fail("lời mời kết bạn tối đa 150 ký tự");
    return { do: FRIEND[b.action][0], person: name, uid, account: a.label || a.id, ...(b.action === "send" ? { message: b.message || "(câu mặc định) Xin chào, mình kết bạn để tiện trao đổi nhé!" } : {}) };
  },
  run(b) { const { a, uid, name } = person(b); return FRIEND[b.action][1](a.id, uid, b, name); },
};
const group = {
  preview(b) {
    const a = account(b.account), members = [...new Set(list(b.members))];
    online(a.id);
    if (!members.length) fail("chọn ít nhất một thành viên");
    if (members.length > 100) fail("tối đa 100 thành viên mỗi lần tạo nhóm");
    members.forEach(needUid);
    return { do: "tạo nhóm Zalo", name: b.name || "(không đặt tên)", account: a.label || a.id, members: members.map((uid) => ({ uid, name: nameOf(uid, false) || uid })) };
  },
  run: (b) => zcrm.createGroup(account(b.account).id, b.name, [...new Set(list(b.members))]),
};

/* ------------------------------ Chiến dịch ------------------------------ */
export const campaignBrief = ({ targets, log: _log, ...c }) => ({ ...c, failedTargets: targets.filter((t) => t.status === "loi").slice(0, 20).map(({ name, error }) => ({ name, error })), sample: targets.slice(0, 10).map((t) => t.name) });
const CAMPAIGN = { start: "BẮT ĐẦU gửi hàng loạt", retry: "đưa các người lỗi về hàng chờ để gửi lại", delete: "xoá chiến dịch" };
const campaign = {
  preview(b) {
    if (!Object.hasOwn(CAMPAIGN, b.action || "")) fail("action chỉ nhận start, retry, delete");
    const c = zcrm.getCampaign(b.id);
    if (b.action === "start") online(c.accountId);
    return {
      do: CAMPAIGN[b.action], id: c.id, name: c.name, status: c.status, account: getDb().accounts.find((a) => a.id === c.accountId)?.label || c.accountId,
      text: c.text, images: c.imageIds.length, recipients: c.total, waiting: c.pending, perHour: c.perHour, perDayMax: zcrm.CAMPAIGN_LIMITS.perDayMax, sample: c.targets.slice(0, 10).map((t) => t.name), updatedAt: c.updatedAt,
    };
  },
  run: (b) => (b.action === "delete" ? zcrm.deleteCampaign(b.id) : campaignBrief(zcrm.setCampaignStatus(b.id, b.action))),
};

/* -------------------- Xin điện thoại gửi lại tin chat riêng -------------------- */
const phoneSync = {
  preview(b) {
    const a = account(b.account);
    online(a.id);
    return { do: "xin điện thoại gửi lại tin chat riêng", account: a.label || a.id, days: Math.min(14, Math.max(1, Number(b.days) || 7)), note: "Điện thoại sẽ hiện yêu cầu; người dùng mở Zalo và bấm đồng ý trong 2 phút" };
  },
  run: (b) => inbox.startZaloSync(account(b.account).id, b.days),
};

export const SEND_ACTIONS = { send, special, react, schedule, friend, group, campaign, "phone-sync": phoneSync };
