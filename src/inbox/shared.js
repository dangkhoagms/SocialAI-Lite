/** Trạng thái dùng chung của hộp thư (src/inbox.js và các module con trong src/inbox/). */
import { getDb } from "../store.js";

export const MIN_GAP = 10 * 60_000;
export const JITTER = 5 * 60_000;
export const MAX_GROUP = 3000; // tổng tin nhóm giữ lại
export const MAX_PER_GROUP = 300; // mỗi nhóm
export const MAX_PRIVATE = 20000; // tin riêng + bình luận: gần như không bao giờ xoá
export const zalo = new Map(); // accountId -> { api, status, error }
// Đang đăng nhập dở: chặn lần kết nối thứ hai chạy song song (hai kết nối cùng phiên thì Zalo đá một cái, mã 3000).
export const zaloConnecting = new Map(); // accountId -> Promise

export function db() {
  const d = getDb();
  d.inbox ||= [];
  d.inboxState ||= {};
  return d;
}
export const st = (accId) => (db().inboxState[accId] ||= {});
export const nextGap = () => MIN_GAP + Math.random() * JITTER;
