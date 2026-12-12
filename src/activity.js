import fs from "node:fs";
import path from "node:path";
import { AsyncLocalStorage } from "node:async_hooks";
import { DATA_DIR, getDb } from "./store.js";
import { id, nowIso } from "./util.js";

/**
 * Lịch sử hoạt động: mọi việc tool đã làm ra bên ngoài (bình luận, trả lời khách,
 * đăng bài, xin vào nhóm, nhắn tin) và mọi lần bạn duyệt/bỏ — để xem lại sau.
 *
 * Ghi nối đuôi vào data/activity.jsonl, KHÔNG bị cắt như Nhật ký (db.logs chỉ giữ
 * vài trăm dòng). Mỗi dòng ghi rõ AI LÀM hay BẠN LÀM:
 *   ai    = AI tự làm (chế độ "AI tự làm", chiến dịch tự bình luận)
 *   duyet = AI soạn, bạn bấm duyệt rồi tool gửi
 *   tay   = bạn tự bấm trên dashboard
 *   lich  = đăng theo giờ đã hẹn
 *   he-thong = việc nền không rõ ai khởi động
 */
const FILE = path.join(DATA_DIR, "activity.jsonl");
const als = new AsyncLocalStorage();

export const BY = { ai: "AI tự làm", duyet: "Bạn duyệt", tay: "Bạn tự làm", lich: "Theo lịch", "he-thong": "Hệ thống", claude: "Claude" };
export const TYPE = { comment: "Bình luận", reply: "Trả lời khách", post: "Đăng bài", join: "Xin vào nhóm", dm: "Nhắn tin", approve: "Duyệt", reject: "Bỏ qua" };

/** Chạy fn với "ai làm" = by; mọi hành động bên trong (kể cả await) mang nhãn này. */
export function asActor(by, fn) { return als.run({ by }, fn); }
export function currentActor() { return als.getStore()?.by || ""; }

function accountLabel(accountId) {
  const a = (getDb().accounts || []).find((x) => x.id === accountId);
  return a ? { label: a.label || a.id, platform: a.platform } : { label: accountId || "", platform: "" };
}

const clip = (s, n) => String(s ?? "").slice(0, n);

/** Ghi một hoạt động. Không bao giờ ném lỗi — ghi lịch sử hỏng không được làm hỏng việc chính. */
export function addActivity(e = {}) {
  try {
    const acc = accountLabel(e.accountId);
    const rec = {
      id: id("act"),
      at: e.at || nowIso(),
      type: e.type || "action",
      by: e.by || currentActor() || "he-thong",
      status: e.status || "ok",
      accountId: e.accountId || "",
      account: acc.label,
      platform: e.platform || acc.platform,
      url: clip(e.url, 500),
      target: clip(e.target, 200),
      text: clip(e.text, 2000),
      note: clip(e.note, 300),
      error: clip(e.error, 300),
    };
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    fs.appendFileSync(FILE, JSON.stringify(rec) + "\n");
    return rec;
  } catch {
    return null;
  }
}

function readAll() {
  if (!fs.existsSync(FILE)) return [];
  const out = [];
  for (const line of fs.readFileSync(FILE, "utf8").split("\n")) {
    if (!line) continue;
    try { out.push(JSON.parse(line)); } catch { /* dòng hỏng thì bỏ */ }
  }
  return out;
}

const fold = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/đ/g, "d").replace(/Đ/g, "D").toLowerCase();

/** Lọc + phân trang, mới nhất trước. */
export function listActivity({ type = "", by = "", status = "", accountId = "", platform = "", q = "", days = 0, limit = 200, offset = 0 } = {}) {
  let rows = readAll();
  if (platform) rows = rows.filter((r) => r.platform === platform);
  if (days > 0) { const since = Date.now() - days * 864e5; rows = rows.filter((r) => Date.parse(r.at) >= since); }
  if (type) rows = rows.filter((r) => r.type === type);
  if (by) rows = rows.filter((r) => r.by === by);
  if (status) rows = rows.filter((r) => r.status === status);
  if (accountId) rows = rows.filter((r) => r.accountId === accountId);
  if (q) { const f = fold(q); rows = rows.filter((r) => fold(`${r.text} ${r.target} ${r.url} ${r.account} ${r.note} ${r.error}`).includes(f)); }
  rows.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
  const total = rows.length;
  const today = new Date().toDateString();
  const summary = { today: 0, todayAi: 0, todayFailed: 0 };
  for (const r of readAll()) {
    if (new Date(r.at).toDateString() !== today) continue;
    summary.today++;
    if (r.by === "ai") summary.todayAi++;
    if (r.status === "failed") summary.todayFailed++;
  }
  return { total, summary, items: rows.slice(offset, offset + Math.min(1000, limit)) };
}

export function activityCsv(filter) {
  const { items } = listActivity({ ...filter, limit: 100000 });
  const esc = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const head = ["Thời gian", "Ai làm", "Việc", "Kết quả", "Tài khoản", "Nơi", "Link", "Nội dung", "Ghi chú", "Lỗi"];
  const rows = items.map((r) => [r.at, BY[r.by] || r.by, TYPE[r.type] || r.type, r.status, r.account, r.target, r.url, r.text, r.note, r.error].map(esc).join(","));
  return "﻿" + [head.map(esc).join(","), ...rows].join("\n");
}

/**
 * Lần đầu chạy: nạp lại những gì đã làm trước khi có sổ lịch sử (từ lịch sử chiến
 * dịch, bài đã đăng, tin đã trả lời, mục đã duyệt/bỏ). Chỉ chạy khi file chưa có.
 */
export function backfillOnce() {
  if (fs.existsSync(FILE)) return 0;
  const d = getDb();
  const rows = [];
  for (const c of d.campaigns || []) {
    for (const h of c.history || []) {
      if (!["ok", "failed"].includes(h.status)) continue;
      const approved = /đã duyệt/.test(h.note || "");
      rows.push({ at: h.at, type: "comment", by: approved ? "duyet" : "ai", status: h.status, accountId: c.accountId, url: h.url, target: h.group, text: h.text, note: `Chiến dịch: ${c.name}${h.note ? " · " + h.note : ""}`, error: h.error });
    }
  }
  for (const p of d.posts || []) {
    for (const [k, r] of Object.entries(p.results || {})) {
      if (!["ok", "failed"].includes(r.status)) continue;
      const t = (p.targets || []).find((x) => `${x.accountId}:${x.type}:${x.targetId}` === k) || {};
      rows.push({ at: r.at || p.updatedAt, type: p.kind === "comment" ? "comment" : "post", by: p.source === "user" ? "tay" : "lich", status: r.status, accountId: t.accountId || k.split(":")[0], url: r.url || p.postUrl, target: t.targetName || t.groupName || t.type, text: p.content, error: r.error });
    }
  }
  for (const it of d.inbox || []) {
    if (it.fromMe || !it.reply?.text) continue;
    rows.push({ at: it.reply.at, type: "reply", by: it.reply.by || "he-thong", status: "ok", accountId: it.accountId, platform: it.platform, url: it.url || it.postUrl, target: it.author, text: it.reply.text, note: `Trả lời: ${clip(it.text, 150)}` });
  }
  for (const a of d.approvals || []) {
    if (a.status !== "rejected") continue;
    rows.push({ at: a.doneAt || a.at, type: "reject", by: "tay", status: "ok", accountId: a.args?.accountId, url: a.args?.url, target: a.args?.group, text: a.args?.text, note: "Bạn bỏ qua bản nháp AI" });
  }
  rows.sort((a, b) => (a.at < b.at ? -1 : 1));
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  fs.writeFileSync(FILE, "");
  for (const r of rows) addActivity({ ...r, note: r.note ? `${r.note} · (nạp lại từ dữ liệu cũ)` : "(nạp lại từ dữ liệu cũ)" });
  return rows.length;
}
