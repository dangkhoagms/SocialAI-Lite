/**
 * API Zalo đầy đủ cho Claude (MCP socialai-zalo): POST /api/claude/zalo-app/<hành động>, body JSON, khoá X-API-KEY.
 *   read.js  đọc: tài khoản, hộp thư, cuộc trò chuyện, tìm người / tin, ảnh
 *   crm.js   quản lý trong app: thẻ, ghi chú, đơn, mẫu, ảnh, nhân viên, đồng bộ, nháp chiến dịch
 *   send.js  khách nhìn thấy: gửi tin, cảm xúc, hẹn giờ, kết bạn, nhóm, chạy chiến dịch
 * Hành động trong GATED (send.js + xoá) luôn 2 bước: lần đầu trả { needConfirm, preview, confirm }, không làm gì;
 * gọi lại y hệt kèm confirm mới làm thật. Đăng nhập QR không mở cho Claude: người dùng tự quét trong app.
 */
import { checkKey } from "../claude-api.js";
import * as read from "./read.js";
import { FREE_ACTIONS, DELETE_ACTIONS } from "./crm.js";
import { SEND_ACTIONS } from "./send.js";
import { issueCode, useCode, fail } from "./core.js";

const FREE = { accounts: read.accounts, inbox: read.overview, skip: read.skipList, find: read.find, thread: read.thread, search: read.search, history: read.history, image: read.image, ...FREE_ACTIONS };
const GATED = { ...SEND_ACTIONS, ...DELETE_ACTIONS };

export async function act(name, b = {}) {
  if (Object.hasOwn(FREE, name)) return FREE[name](b);
  if (!Object.hasOwn(GATED, name)) fail(`không có hành động ${name}`, 404);
  const preview = await GATED[name].preview(b);
  if (b.confirm && useCode(b.confirm, name, preview)) return GATED[name].run(b);
  return {
    needConfirm: true, done: false, preview, confirm: issueCode(name, preview),
    note: b.confirm ? "CHƯA LÀM GÌ: mã cũ đã dùng, hết hạn, hoặc nội dung / cuộc trò chuyện đã thay đổi. Cho người dùng xem lại bản mới."
      : "CHƯA LÀM GÌ. Cho người dùng xem bản này, chờ đồng ý, rồi gọi lại y hệt kèm confirm.",
  };
}

export function registerClaudeZaloRoutes(route, readJson) {
  route("POST", /^\/api\/claude\/zalo-app\/([\w-]+)$/, async (req, [name]) => {
    checkKey(req);
    if (!/^application\/json/.test(req.headers["content-type"] || "")) fail("cần JSON");
    // Bọc { result }: kết quả của app có thể trùng tên trường status/body mà handleRequest hiểu là phản hồi HTTP.
    return { result: await act(name, (await readJson(req)) || {}) };
  });
}
