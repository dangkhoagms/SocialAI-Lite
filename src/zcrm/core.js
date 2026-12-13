/** Lõi dùng chung của Quản lý Zalo: kho dữ liệu db.zcrm, kiểm tra đầu vào, kết nối zca-js, nhật ký liên hệ. */
import path from "node:path";
import { getDb, DATA_DIR } from "../store.js";
import { id, nowIso } from "../util.js";
import * as inbox from "../inbox.js";

export const LIB_DIR = path.join(DATA_DIR, "zlib");
export const TAG_COLORS = ["#1A8FA6", "#E8862A", "#0B63D6", "#F05A28", "#0E8A6A", "#D9539E", "#2C3E5A", "#0F6B2E", "#E8283A", "#7B4BB8"];
export const ORDER_STATUS = { moi: "Mới", "dang-sx": "Đang sản xuất", "dang-giao": "Đang giao", "da-giao": "Đã giao", huy: "Huỷ" };

export function z() {
  const d = getDb();
  const c = (d.zcrm ||= {});
  for (const k of ["tags", "templates", "library", "banned", "staff", "contacts", "contactLog", "campaigns", "scheduled"]) c[k] ||= [];
  for (const k of ["threadTags", "notes", "orders", "pins", "mutes", "sync", "requests"]) c[k] ||= {};
  return c;
}
export const clean = (s, n = 200) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, n);
export const needKey = (key) => { if (!/^[\w-]+\|[\w.:-]{1,80}$/.test(String(key || ""))) throw new Error("mã cuộc trò chuyện không hợp lệ"); return String(key); };
export const splitKey = (key) => { const [accountId, threadId] = needKey(key).split("|"); return { accountId, threadId }; };
export const accLabel = (accId) => getDb().accounts.find((a) => a.id === accId)?.label || accId;
export function api(accId) {
  const a = inbox.zaloApi(accId);
  if (!a) throw new Error("Zalo chưa kết nối — vào Tin nhắn bấm nút làm mới trước");
  return a;
}
export const needUid = (uid) => { if (!/^\d{1,30}$/.test(String(uid || ""))) throw new Error("mã Zalo không hợp lệ"); return String(uid); };
export const tType = (group) => (group ? 1 : 0);
export function addLog(accountId, type, target, text = "") {
  const c = z();
  c.contactLog.unshift({ id: id("zl"), at: nowIso(), accountId, type, target: clean(target, 120), text: clean(text, 300) });
  if (c.contactLog.length > 3000) c.contactLog.length = 3000;
}
