/** Đồng bộ dữ liệu từng tài khoản (thông tin, danh bạ, thẻ, ghim/tắt thông báo) + bảng Liên kết tài khoản. */
import { getDb, saveDb, log } from "../store.js";
import { nowIso } from "../util.js";
import * as inbox from "../inbox.js";
import { z, accLabel, api } from "./core.js";
import { importZaloLabels } from "./tags.js";

/* ================================= Đồng bộ dữ liệu ================================= */

const syncing = new Set();
/** what: contacts | labels | info | pins | all. Ghi lại thời điểm từng phần. */
export async function syncAccount(accId, what = "all") {
  if (syncing.has(accId)) throw new Error("tài khoản này đang đồng bộ, chờ chút");
  api(accId);
  syncing.add(accId);
  const c = z();
  const s = (c.sync[accId] ||= {});
  const out = {};
  try {
    if (what === "all" || what === "info") {
      const r = await api(accId).fetchAccountInfo();
      const p = r?.profile || {};
      s.info = { at: nowIso(), name: p.displayName || p.zaloName || "", phone: p.phoneNumber || "", avatar: p.avatar || "", uid: String(p.userId || "") };
      out.info = s.info;
    }
    if (what === "all" || what === "contacts") { out.contacts = await inbox.syncZaloContacts(accId); s.contacts = { at: nowIso(), friends: out.contacts.friends, groups: out.contacts.groups }; }
    if (what === "all" || what === "labels") { out.labels = await importZaloLabels(accId); s.labels = { at: nowIso(), ...out.labels }; }
    if (what === "all" || what === "pins") {
      const a = api(accId);
      const p = await a.getPinConversations().catch(() => null);
      for (const k of Object.keys(c.pins)) if (k.startsWith(`${accId}|`)) delete c.pins[k];
      for (const conv of p?.conversations || []) { const tid = String(conv).replace(/^[gu]/, ""); if (/^\d+$/.test(tid)) c.pins[`${accId}|${tid}`] = nowIso(); }
      const m = await a.getMute().catch(() => null);
      for (const k of Object.keys(c.mutes)) if (k.startsWith(`${accId}|`)) delete c.mutes[k];
      for (const e of [...(m?.chatEntries || []), ...(m?.groupChatEntries || [])]) c.mutes[`${accId}|${e.id}`] = { at: nowIso(), until: e.duration > 0 ? new Date(Number(e.startTime) * 1000 + e.duration * 1000).toISOString() : null };
      s.pins = { at: nowIso(), pins: (p?.conversations || []).length };
      out.pins = s.pins;
    }
    s.lastAt = nowIso();
    s.error = "";
    log("info", `Zalo: đồng bộ dữ liệu (${what}) ${accLabel(accId)}`);
    return out;
  } catch (e) { s.error = e.message; throw e; } finally { syncing.delete(accId); saveDb(); }
}
/** Bảng "Đồng bộ dữ liệu" + "Liên kết tài khoản". */
export function syncOverview() {
  const d = getDb(), c = z();
  return d.accounts.filter((a) => a.platform === "zalo").map((a) => {
    const s = c.sync[a.id] || {};
    const ct = d.zaloContacts?.[a.id];
    const last = s.lastAt || ct?.at || null;
    return {
      id: a.id, label: a.label || a.id, status: a.status || "unknown", live: !!inbox.zaloApi(a.id), busy: syncing.has(a.id),
      phone: s.info?.phone || "", avatar: s.info?.avatar || a.picture || "", friends: ct?.friends?.length || 0, groups: ct?.groups?.length || 0,
      updatedAt: a.updatedAt || a.createdAt || null, lastAt: last, nextAt: last ? new Date(Date.parse(last) + 864e5).toISOString() : null,
      parts: { info: s.info?.at || null, contacts: s.contacts?.at || ct?.at || null, labels: s.labels?.at || null, pins: s.pins?.at || null }, error: s.error || "",
    };
  });
}
/** Mỗi giờ: tài khoản đang trực tuyến mà danh bạ cũ hơn 24 giờ thì tự đồng bộ lại (chỉ đọc). */
export async function autoSync() {
  const c = z();
  for (const a of syncOverview()) {
    // Chỉ tài khoản bạn đã bấm đồng bộ ít nhất một lần; lần đầu luôn do bạn bấm.
    if (!a.live || a.busy || !c.sync[a.id]?.lastAt) continue;
    if (Date.now() - Date.parse(c.sync[a.id].lastAt) < 864e5) continue;
    try { await syncAccount(a.id, "all"); } catch (e) { log("warn", `Zalo: tự đồng bộ ${a.label} lỗi: ${e.message}`); }
  }
}
/** Bảng tài khoản xuất Excel (CSV mở được bằng Excel). */
export function accountsCsv() {
  const q = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const rows = [["STT", "Tên đăng nhập", "Số điện thoại", "Bạn bè", "Nhóm", "Trạng thái", "Cập nhật lúc"]];
  syncOverview().forEach((a, i) => rows.push([i + 1, a.label, a.phone, a.friends, a.groups, a.live ? "Đang kết nối" : a.status === "ok" ? "Hoạt động" : "Chưa kết nối", a.lastAt ? new Date(a.lastAt).toLocaleString("vi-VN") : ""]));
  return { status: 200, headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": 'attachment; filename="tai-khoan-zalo.csv"' }, body: "﻿" + rows.map((r) => r.map(q).join(",")).join("\r\n") };
}
