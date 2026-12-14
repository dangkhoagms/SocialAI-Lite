/**
 * Quản lý Zalo kiểu CRM (mặt tiền — Facade): gom các module con để nơi khác chỉ cần
 * `import * as zcrm from "./zcrm/index.js"`.
 *   tags.js       thẻ màu + nhập thẻ "Phân loại" của Zalo
 *   content.js    tin nhắn mẫu, thư viện ảnh, từ khoá cấm
 *   people.js     nhân viên, ghi chú, đơn hàng, danh bạ app, nhật ký liên hệ
 *   friends.js    kết bạn theo SĐT, biệt danh, ghim, tắt thông báo, tạo nhóm, chặn
 *   messaging.js  sticker, danh thiếp, mã QR, hẹn giờ gửi (Zalo + Messenger)
 *   messenger.js  Messenger: gửi ảnh thư viện / từ máy, gửi tin đã hẹn
 *   sync.js       đồng bộ dữ liệu + bảng tài khoản
 *   campaigns.js  chiến dịch remarketing có giới hạn an toàn
 *   chat.js       từng tin: thả cảm xúc, ảnh sticker, ảnh để copy, tải thêm tin cũ
 * Khoá một cuộc trò chuyện: "<accountId>|<threadId>" (giống khung chat). Dữ liệu ở db.zcrm.
 */
import { log } from "../store.js";
import * as tasks from "../tasks.js";
import { z, TAG_COLORS, ORDER_STATUS } from "./core.js";
import { listTags } from "./tags.js";
import { runScheduled } from "./messaging.js";
import { autoSync } from "./sync.js";
import { runCampaigns } from "./campaigns.js";

export * from "./tags.js";
export * from "./content.js";
export * from "./people.js";
export * from "./friends.js";
export * from "./messaging.js";
export * from "./messenger.js";
export * from "./sync.js";
export * from "./campaigns.js";
export * from "./chat.js";
export { TAG_COLORS, ORDER_STATUS };

/** Một lần gọi cho khung chat: thẻ, thẻ đã gắn, ghim, tắt thông báo, nhân viên, mẫu, số ghi chú/đơn. */
export function chatState() {
  const c = z();
  const counts = {};
  for (const k of Object.keys(c.notes)) if (c.notes[k]?.length) (counts[k] ||= {}).notes = c.notes[k].length;
  for (const k of Object.keys(c.orders)) if (c.orders[k]?.length) (counts[k] ||= {}).orders = c.orders[k].length;
  return {
    tags: listTags(), threadTags: c.threadTags, pins: c.pins, mutes: c.mutes, staff: c.staff,
    templates: c.templates, counts, requests: c.requests, banned: c.banned.map((b) => b.word),
    colors: TAG_COLORS, orderStatus: ORDER_STATUS,
  };
}

export function startZcrm() {
  tasks.registerTicker("zcrm-scheduled", 20_000, () => runScheduled().catch((e) => log("error", `Hẹn giờ gửi tin: ${e.message}`)));
  tasks.registerTicker("zcrm-campaigns", 20_000, () => runCampaigns().catch((e) => log("error", `Chiến dịch Zalo: ${e.message}`)));
  tasks.registerTicker("zcrm-autosync", 3600_000, () => autoSync().catch(() => {}));
}
