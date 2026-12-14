/**
 * Zalo trực tiếp: kết nối zca-js, nhận tin / cảm xúc, lấy bù tin lỡ (nhóm, chat riêng qua điện thoại),
 * tải thêm tin cũ. Lưu tin qua addItem của src/inbox.js.
 */
import { saveDb, log } from "../store.js";
import { nowIso } from "../util.js";
import { quoteRef, quotedOf, reactionChanges, applyReaction } from "../zalo-msg.js";
import { MAX_PER_GROUP, zalo, db, st, nextGap } from "./shared.js";
import { addItem, markReadBefore } from "../inbox.js";

/**
 * Tải lịch sử gần nhất của một nhóm Zalo (gồm cả tin bạn gửi). Zalo chỉ cho tải
 * lịch sử nhóm; chat 1-1 thì chỉ có tin nhận/gửi từ lúc tool đang kết nối.
 * Tối đa 1 lần / 2 phút / nhóm.
 */
const histAt = new Map();
export async function zaloGroupHistory(accountId, threadId) {
  const z = zalo.get(accountId);
  if (!z) return { added: 0, note: "Zalo chưa kết nối" };
  const k = `${accountId}:${threadId}`;
  if (Date.now() - (histAt.get(k) || 0) < 120_000) return { added: 0 };
  histAt.set(k, Date.now());
  const acc = db().accounts.find((a) => a.id === accountId);
  const before = db().inbox.length;
  const r = z.api.getCloudMessage ? await z.api.getCloudMessage(String(threadId)) : await z.api.getGroupChatHistory(String(threadId), 50);
  for (const m of r?.groupMsgs || []) onZaloMessage(acc, m);
  return { added: db().inbox.length - before };
}

/* -------------------------------- Zalo -------------------------------- */

function zaloText(c) {
  if (typeof c === "string") return c;
  return c?.title || c?.description || c?.href || "[tệp đính kèm]";
}

/** Ảnh / cuộc gọi / tệp: lưu loại để khung chat hiện đúng như Zalo. */
function zaloMedia(d) {
  const c = d.content, t = String(d.msgType || "");
  if (/photo|image/.test(t) && c?.href) return { msgType: t, media: { type: "photo", url: c.href, thumb: c.thumb || c.href } };
  if (/call/.test(t) || /call/i.test(String(c?.action || "")) || c?.title === "sendBubbleMessage") return { msgType: t, media: { type: "call", missed: /miss/i.test(JSON.stringify(c || "")) } };
  if (/video/.test(t) && c?.href) return { msgType: t, media: { type: "video", url: c.href, thumb: c.thumb || "" } };
  if (/file|doc/.test(t) && c?.href) return { msgType: t, media: { type: "file", url: c.href, name: c.title || "Tệp" } };
  if (/sticker/.test(t)) return { msgType: t, media: { type: "sticker", id: Number(c?.id) || 0, catId: Number(c?.catId) || 0 } };
  return t ? { msgType: t } : {};
}

function onZaloMessage(acc, m, catchup = false) {
  const d = m.data || {};
  // Tin lấy bù: bỏ tin quá 3 ngày (đã dọn hoặc đã cũ); tin quá 1 ngày coi như đã đọc; không cho AI tự trả lời.
  // catchup = "history": tin cũ người dùng tự bấm tải thêm → giữ dù cũ, coi như đã đọc.
  const age = d.ts ? Date.now() - Number(d.ts) : 0;
  if (catchup === true && age > 3 * 864e5) return;
  const extra = catchup ? { catchup: true, ...(catchup === "history" || age > 864e5 ? { status: "read" } : {}) } : {};
  // Lịch sử tải về ghi uid thật của bạn thay vì "0" → so với uid của tài khoản.
  const own = zalo.get(acc.id)?.ownId;
  const self = !!(m.isSelf || (own && String(d.uidFrom) === own));
  const zq = quoteRef(d, own, self), quote = quotedOf(d.quote);
  const more = { ...(zq ? { zq } : {}), ...(quote ? { quote } : {}) };
  if (self) {
    // Tin bạn tự gửi (từ điện thoại, Zalo PC hoặc từ tool) → hiện bên phải khung chat.
    addItem({
      key: `zl:${acc.id}:${d.msgId}`, platform: "zalo", accountId: acc.id, kind: "message", fromMe: true, status: "read",
      threadId: m.threadId, threadType: m.type ?? 0, author: "Bạn", text: zaloText(d.content).slice(0, 2000), ...zaloMedia(d), ...more,
      at: d.ts ? new Date(Number(d.ts)).toISOString() : nowIso(),
    });
    // Bạn đã nhắn trong cuộc này (kể cả từ điện thoại / Zalo PC) → các tin khách gửi trước đó coi như đã đọc.
    markReadBefore(acc.id, m.threadId, d.ts ? new Date(Number(d.ts)).toISOString() : nowIso());
    return;
  }
  addItem({
    ...extra, key: `zl:${acc.id}:${d.msgId}`, platform: "zalo", accountId: acc.id, kind: "message",
    threadId: m.threadId, threadType: m.type ?? 0, author: d.dName || d.uidFrom, authorId: d.uidFrom || "", ...zaloMedia(d), ...more, text: zaloText(d.content).slice(0, 2000),
    at: d.ts ? new Date(Number(d.ts)).toISOString() : nowIso(),
  });
}

/** Ai đó thả / gỡ cảm xúc vào một tin → lưu vào tin đó để khung chat hiện. */
function onZaloReaction(acc, r) {
  let hit = false;
  for (const c of reactionChanges(r)) {
    const it = db().inbox.find((x) => x.key === `zl:${acc.id}:${c.msgId}`);
    if (it) { it.reacts = applyReaction(it.reacts, c.who, c.icon); hit = true; }
  }
  if (hit) saveDb();
}
/** Bạn thả cảm xúc từ app (Zalo không báo lại tin của chính mình) → ghi ngay. */
export function setOwnReaction(itemId, icon) {
  const it = db().inbox.find((x) => x.id === itemId);
  if (!it) return null;
  it.reacts = applyReaction(it.reacts, "me", icon);
  saveDb();
  return it.reacts;
}

/** Tin cũ tải thêm theo yêu cầu (vd. xem thêm ảnh): lưu như tin đã đọc, AI không đụng tới. Trả số tin mới. */
export function ingestZaloHistory(accId, msgs = []) {
  const acc = db().accounts.find((a) => a.id === accId);
  if (!acc) return 0;
  const before = db().inbox.length;
  for (const m of msgs) onZaloMessage(acc, m, "history");
  return db().inbox.length - before;
}

export async function connectZalo(acc) {
  const s = st(acc.id);
  s.lastPollAt = nowIso();
  s.nextAt = new Date(Date.now() + nextGap()).toISOString();
  const imei = acc.extra?.imei || acc.extra?.z_uuid;
  if (!imei) throw new Error("Zalo thiếu mã thiết bị (z_uuid) — mở chat.zalo.me trong Chrome có extension rồi bấm Đồng bộ lại, hoặc Đăng nhập lại trong cửa sổ riêng");
  if (!acc.cookies?.zpw_sek) throw new Error("cookie Zalo thiếu zpw_sek — đồng bộ lại từ chat.zalo.me");
  const { Zalo } = await import("zca-js");
  const cookie = Object.entries(acc.cookies).map(([name, value]) => ({ domain: ".zalo.me", path: "/", name, value: String(value), secure: true, httpOnly: false, hostOnly: false, session: true, sameSite: "no_restriction", storeId: "0", expirationDate: 0 }));
  const api = await new Zalo({ selfListen: true, logging: false }).login({ imei, cookie, userAgent: acc.userAgent || "Mozilla/5.0" });
  const entry = { api, status: "đang kết nối", ownId: "" };
  try { entry.ownId = String(api.getOwnId() || ""); } catch {}
  if (entry.ownId) {
    // Sửa tin của chính bạn từng bị lưu nhầm là tin khách.
    let fixed = 0;
    for (const it of db().inbox) if (it.accountId === acc.id && !it.fromMe && it.authorId === entry.ownId) { Object.assign(it, { fromMe: true, status: "read", author: "Bạn", suggestion: "" }); fixed++; }
    if (fixed) saveDb();
  }
  const prev = zalo.get(acc.id);
  zalo.set(acc.id, entry);
  if (prev && prev !== entry) { try { prev.api.listener.stop(); } catch {} }
  api.listener.on("connected", () => {
    entry.status = "trực tuyến"; entry.oldPages = {};
    try { api.listener.requestOldMessages(0); api.listener.requestOldMessages(1); } catch {}
    autoSyncAfterGap(acc, entry);
  });
  api.listener.on("message", (m) => onZaloMessage(acc, m));
  api.listener.on("reaction", (r) => onZaloReaction(acc, r));
  api.listener.on("old_messages", (list, type) => {
    const before = db().inbox.length;
    list.forEach((m) => onZaloMessage(acc, m));
    const added = db().inbox.length - before;
    const last = list.reduce((t, m) => Math.max(t, Number(m.data?.ts) || 0), 0);
    const k = type === 1 ? "group" : "user";
    const pages = (entry.oldPages ||= {});
    pages[k] = (pages[k] || 0) + 1;
    entry.old = { ...(entry.old || {}), [k]: { got: list.length, added, pages: pages[k], last: last ? new Date(last).toISOString() : null, at: nowIso() } };
    // Zalo trả tin lỡ theo từng lô. Cả lô đều là tin mới → có thể còn tin cũ hơn chưa về
    // (server tắt lâu): xin tiếp lô trước tin cũ nhất. Gặp tin đã có thì dừng. Tối đa 30 lô.
    if (list.length && added >= list.length && pages[k] < 30) {
      const oldest = list.reduce((a, m) => (Number(m.data?.ts) || Infinity) < (Number(a.data?.ts) || Infinity) ? m : a, list[0]);
      const lastId = oldest?.data?.msgId;
      if (lastId) setTimeout(() => { try { if (zalo.get(acc.id) === entry) api.listener.requestOldMessages(type, String(lastId)); } catch {} }, 800);
    } else if (pages[k] > 1 && (added || pages[k] >= 30)) log("info", `Zalo: lấy bù tin ${k === "group" ? "nhóm" : "chat riêng"} sau khi nối lại (${pages[k]} lô, ${acc.label || acc.id})`);
  });
  // Lỗi hoặc bị ngắt (vd. mở Zalo Web ở nơi khác): bỏ kết nối cũ để vòng quét nối lại và lấy bù tin đã lỡ.
  // Chỉ gỡ khỏi bảng nếu đây vẫn là kết nối hiện hành: kết nối cũ bị thay thế mà xoá nhầm kết nối mới
  // thì vòng quét nối thêm kết nối nữa, các kết nối đá nhau liên tục (báo nhầm "mở ở nơi khác").
  const current = () => zalo.get(acc.id) === entry;
  api.listener.on("error", (e) => { entry.status = "lỗi"; try { api.listener.stop(); } catch {} if (!current()) return; st(acc.id).error = String(e?.message || e).slice(0, 200); zalo.delete(acc.id); });
  api.listener.on("closed", (code) => {
    entry.status = "ngắt";
    if (!current()) return;
    zalo.delete(acc.id);
    if (Number(code) === 3000) {
      st(acc.id).error = "Phiên Zalo Web này vừa được mở ở chỗ khác (thường là tab chat.zalo.me trong Chrome đang dùng chung phiên với app) nên app bị ngắt; app sẽ tự nối lại";
      log("error", `Zalo ${acc.label || acc.id}: bị ngắt vì phiên được mở ở chỗ khác (mã 3000)`);
      saveDb();
    }
  });
  api.listener.start({ retryOnClose: false });
  s.error = "";
  saveDb();
}

/**
 * Lấy bù tin nhóm Zalo đã lỡ (khi kết nối chập chờn). Zalo cho tải tin gần nhất của từng nhóm,
 * nên hỏi lần lượt các nhóm có tin trong 14 ngày qua (tối đa 12 nhóm, mới nhất trước).
 * Chat riêng 1-1 Zalo không cho tải lại kiểu này: chỉ nhận được khi app đang trực tuyến.
 */
export async function zaloCatchUp(accId) {
  const z = zalo.get(accId);
  if (!z || z.status !== "trực tuyến") return { live: z?.status || "chưa kết nối", added: 0 };
  z.catchAt = Date.now();
  // Tin chat riêng 1-1 lỡ khi kết nối "im lặng": hỏi lại Zalo (kết quả về qua sự kiện old_messages).
  try { (z.oldPages ||= {}).user = 0; z.api.listener.requestOldMessages(0); } catch {}
  const acc = db().accounts.find((a) => a.id === accId);
  const since = Date.now() - 14 * 864e5, seen = new Map();
  for (const it of db().inbox) if (it.accountId === accId && it.platform === "zalo" && Number(it.threadType) === 1 && Date.parse(it.at || it.createdAt) > since) seen.set(String(it.threadId), Math.max(seen.get(String(it.threadId)) || 0, Date.parse(it.at || it.createdAt)));
  const groups = [...seen].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([g]) => g);
  const t0 = nowIso();
  let failed = 0;
  for (const g of groups) {
    try {
      const r = await z.api.getCloudMessage(g);
      // Nhóm đã đủ số tin giữ lại: không kéo về tin cũ hơn tin cũ nhất đang giữ (sẽ bị dọn ngay).
      const mine = db().inbox.filter((x) => x.accountId === accId && String(x.threadId) === g && !x.fromMe);
      const floor = mine.length >= MAX_PER_GROUP ? Math.min(...mine.map((x) => Date.parse(x.at || x.createdAt) || 0)) : 0;
      for (const m of r?.groupMsgs || []) if (Number(m.data?.ts) > floor) onZaloMessage(acc, m, true);
    } catch { failed++; }
    await new Promise((r) => setTimeout(r, 400));
  }
  const added = db().inbox.filter((x) => x.accountId === accId && x.createdAt >= t0).length;
  if (added) log("info", `Zalo: lấy bù ${added} tin nhóm (${acc?.label || accId})`);
  return { live: z.status, groups: groups.length, failed, added };
}

/**
 * Lấy lại tin chat riêng 1-1 đã lỡ bằng tính năng đồng bộ của Zalo: điện thoại hiện hộp hỏi,
 * người dùng bấm đồng ý thì điện thoại gửi tin N ngày qua sang. Chạy nền; xem tiến độ ở zaloSyncState.
 */
export const syncs = new Map();
const SYNC_TEXT = { 1: "Điện thoại đang hoạt động", 2: "Điện thoại đang rảnh", 3: "Mở Zalo trên điện thoại và bấm đồng ý", 4: "Đã đồng ý, đang nhận tin", 5: "Đang nhận tin", 6: "Bạn đã từ chối trên điện thoại", 7: "Bạn đã huỷ trên điện thoại", 8: "Điện thoại đang bận", 9: "Điện thoại hết bộ nhớ" };
export const zaloSyncState = (accId) => syncs.get(accId) || { status: "idle" };
function syncedContent(raw) {
  const t = String(raw ?? "");
  if (!/^\s*[[{]/.test(t)) return t;
  try { return JSON.parse(t); } catch { return t; }
}
/** App vừa trực tuyến lại sau một lúc tắt / mất mạng: tự xin điện thoại gửi bù tin chat riêng
 *  của quãng đó. Mặc định TẮT, giống Zalo Web: app giữ cùng mã thiết bị nên máy chủ Zalo đã gửi bù
 *  tin lỡ qua requestOldMessages khi nối lại. Bật trong Quản lý Zalo → Đồng bộ dữ liệu
 *  (settings.zaloAutoSync = true) nếu thấy thiếu tin chat riêng. */
const AUTO_SYNC_GAP = 10 * 60_000;
function autoSyncAfterGap(acc, entry) {
  const s = st(acc.id), now = Date.now();
  const liveAt = Date.parse(s.liveAt || "") || 0;
  s.liveAt = nowIso();
  saveDb();
  if (!liveAt || now - liveAt < AUTO_SYNC_GAP) return;
  if (db().settings.zaloAutoSync !== true) return;
  // Không hỏi dồn dập khi kết nối chập chờn: tối đa 1 lần / 30 phút.
  if (now - (Date.parse(s.autoSyncAt || "") || 0) < 30 * 60_000) return;
  s.autoSyncAt = nowIso();
  const mins = Math.round((now - liveAt) / 60_000);
  setTimeout(() => {
    if (zalo.get(acc.id) !== entry || entry.status !== "trực tuyến") return;
    try {
      // Lấy từ trước lúc tắt 10 phút cho chắc; tin đã có sẽ được bỏ qua.
      startZaloSync(acc.id, 7, { from: liveAt - 10 * 60_000, auto: true });
      log("info", `Zalo ${acc.label || acc.id}: app vừa tắt ~${mins} phút, đã tự xin điện thoại gửi bù tin chat riêng`);
    } catch (e) { log("error", `Zalo: tự đồng bộ chat riêng lỗi: ${e.message}`); }
  }, 8000);
}

export function startZaloSync(accId, days = 7, { from: fromAt, auto = false } = {}) {
  const z = zalo.get(accId);
  if (!z || z.status !== "trực tuyến") throw new Error("Zalo chưa trực tuyến. Bấm làm mới để kết nối rồi thử lại.");
  if (!z.api.syncMessages) throw new Error("bản zca-js này chưa hỗ trợ đồng bộ tin");
  const cur = syncs.get(accId);
  if (cur && ["waiting", "running"].includes(cur.status)) return cur;
  const acc = db().accounts.find((a) => a.id === accId);
  const st0 = { status: "waiting", text: "Đang gửi yêu cầu tới điện thoại…", added: 0, at: nowIso() };
  syncs.set(accId, st0);
  const from = Math.max(Number(fromAt) || 0, Date.now() - Math.min(14, Math.max(1, Number(days) || 7)) * 864e5);
  if (auto) st0.text = "App vừa mở lại: mở Zalo trên điện thoại và bấm đồng ý để lấy tin chat riêng lúc app tắt";
  (async () => {
    const r = await z.api.syncMessages({ from, deviceName: "SocialAI", onProgress: (p) => {
      if (p.type === "device_status") { st0.text = SYNC_TEXT[p.status] || `Trạng thái ${p.status}`; if (p.status >= 4 && p.status <= 5) st0.status = "running"; }
      if (p.type === "conversations") { st0.status = "running"; st0.text = `Đã nhận danh sách ${p.total} cuộc trò chuyện`; }
      if (p.type === "messages") { st0.status = "running"; st0.text = `Đang nhận tin: ${p.conversations}/${p.totalConversations} cuộc, ${p.messages} tin`; }
    } });
    const own = z.ownId, names = db().zaloNames || {};
    const t0 = nowIso();
    let convs = 0;
    for (const c of r.conversations || []) {
      if (Number(c.type) !== 0 || !c.threadId) continue; // nhóm đã có cách lấy bù riêng
      convs++;
      const who = names[`u:${c.threadId}`]?.name || db().inbox.find((x) => x.accountId === accId && String(x.threadId) === String(c.threadId) && !x.fromMe)?.author || "";
      for (const m of c.messages || []) {
        if (!m.ts || m.ts < from) continue;
        const content = syncedContent(m.content), mine = own && String(m.uidFrom) === String(own);
        const d = { content, msgType: typeof content === "object" && content?.thumb ? "chat.photo" : "", ts: m.ts };
        const key = `zl:${accId}:${m.msgId && m.msgId !== "0" ? m.msgId : "cli" + m.cliMsgId}`;
        // Tin đã có (nhận lúc đang trực tuyến) thì bỏ qua: cùng mã tin, hoặc cùng giờ + cùng nội dung.
        const text = zaloText(content).slice(0, 2000);
        if (db().inbox.some((x) => x.key === key || (x.accountId === accId && String(x.threadId) === String(c.threadId) && Math.abs(Date.parse(x.at) - m.ts) < 2000 && x.text === text))) continue;
        const old = Date.now() - m.ts > 864e5;
        addItem({ key, platform: "zalo", accountId: accId, kind: "message", threadId: String(c.threadId), threadType: 0, catchup: true,
          ...(mine ? { fromMe: true, status: "read", author: "Bạn" } : { author: who || String(m.uidFrom || ""), authorId: String(m.uidFrom || ""), ...(old || c.respondedByMe ? { status: "read" } : {}) }),
          text, ...zaloMedia(d), at: new Date(m.ts).toISOString() });
      }
    }
    st0.added = db().inbox.filter((x) => x.accountId === accId && x.createdAt >= t0).length;
    st0.status = "done";
    st0.text = `Xong: ${convs} cuộc chat riêng, thêm ${st0.added} tin còn thiếu${r.errors?.length ? ` (${r.errors.length} phần điện thoại không gửi được)` : ""}`;
    log("info", `Zalo: đồng bộ chat riêng ${acc?.label || accId}: thêm ${st0.added} tin`);
  })().catch((e) => { st0.status = "error"; st0.text = /reject|từ chối/i.test(e.message) ? "Bạn đã từ chối trên điện thoại" : /timeout|time out/i.test(e.message) ? "Hết 2 phút mà chưa bấm đồng ý trên điện thoại" : `Lỗi: ${e.message}`; log("error", `Zalo: đồng bộ chat riêng lỗi: ${e.message}`); })
    .finally(() => { st0.doneAt = nowIso(); });
  return st0;
}
