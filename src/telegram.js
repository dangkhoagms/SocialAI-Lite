import { getDb, saveDb, log, healOrphans } from "./store.js";
import { id, nowIso } from "./util.js";

/**
 * Telegram cho Hộp thư, hai kiểu kết nối:
 *  - "bot":  Bot API chính thức (api.telegram.org), chỉ cần token từ @BotFather.
 *            Đọc tin người ta nhắn cho bot + tin trong nhóm có bot (tắt privacy mode
 *            ở @BotFather thì mới thấy hết tin nhóm). Nhận tin bằng long polling getUpdates.
 *  - "user": tài khoản cá nhân qua thư viện gramjs (gói npm `telegram`, MTProto).
 *            Cần api_id/api_hash từ my.telegram.org; đăng nhập bằng số điện thoại + mã
 *            Telegram gửi về (+ mật khẩu 2 lớp nếu có). Phiên lưu dạng StringSession
 *            trong data/db.json (0600) — ai có chuỗi này là vào được tài khoản.
 *
 * Module này không tự lưu tin vào hộp thư: inbox.js gọi connect(acc, onItem) và
 * nhận các item đã chuẩn hoá. App không gửi xác nhận "đã xem" về Telegram.
 */

const BOT_API = "https://api.telegram.org";
const live = new Map(); // accountId -> { mode, status, stop(), send(chatId, text), client? }
const logins = new Map(); // loginId -> { client, phone, phoneCodeHash, apiId, apiHash, label, at }

export const TG_GROUP_MODES = { doc: "Chỉ đọc", duyet: "AI soạn, tôi duyệt", "tu-dong": "AI tự trả lời" };
export const isTgGroup = (it) => it?.platform === "telegram" && Number(it.threadType) === 1;
export function tgGroupMode() { return getDb().settings?.tgGroupMode || "doc"; }
export function setTgGroupMode(mode) {
  if (!TG_GROUP_MODES[mode]) throw new Error("chế độ nhóm Telegram không hợp lệ");
  const d = getDb();
  d.settings ||= {};
  d.settings.tgGroupMode = mode;
  let cleared = 0;
  if (mode === "doc") for (const it of d.inbox || []) if (isTgGroup(it) && it.suggestion && it.status === "new") { it.suggestion = ""; cleared++; }
  saveDb();
  log("info", `AI trong nhóm Telegram: ${TG_GROUP_MODES[mode]}${cleared ? ` (dọn ${cleared} nháp tin nhóm)` : ""}`);
  return { ...telegramState(), cleared };
}

export const liveStatus = (accId) => live.get(accId)?.status || "";
export const isLive = (accId) => live.has(accId);

export function telegramState() {
  const d = getDb();
  const msgs = (d.inbox || []).filter((x) => x.platform === "telegram" && !x.fromMe);
  return {
    groupMode: tgGroupMode(),
    modes: Object.entries(TG_GROUP_MODES).map(([k, label]) => ({ id: k, label })),
    accounts: d.accounts.filter((a) => a.platform === "telegram").map((a) => ({
      id: a.id, label: a.label, mode: a.extra?.mode || "", username: a.extra?.username || "",
      live: liveStatus(a.id), error: d.inboxState?.[a.id]?.error || "",
    })),
    counts: { private: msgs.filter((x) => !isTgGroup(x)).length, group: msgs.filter(isTgGroup).length },
  };
}

/* ------------------------------ chuẩn hoá tin ------------------------------ */

const nameOf = (u) => [u?.first_name ?? u?.firstName, u?.last_name ?? u?.lastName].filter(Boolean).join(" ") || u?.title || (u?.username ? "@" + u.username : "");

function botMedia(m) {
  if (m.photo) return { media: { type: "photo" } };
  if (m.video || m.video_note || m.animation) return { media: { type: "video" } };
  if (m.sticker) return { media: { type: "sticker" } };
  if (m.voice || m.audio) return { media: { type: "file", name: "Ghi âm" } };
  if (m.document) return { media: { type: "file", name: m.document.file_name || "Tệp" } };
  return {};
}

/** Một update của Bot API → item hộp thư (null nếu không phải tin mới). */
export function botUpdateToItem(acc, u) {
  const m = u?.message || u?.channel_post;
  if (!m?.chat) return null;
  const group = m.chat.type !== "private";
  const text = m.text || m.caption || "";
  const med = botMedia(m);
  if (!text && !med.media) return null; // tin hệ thống (vào/rời nhóm, ghim…)
  return {
    key: `tg:${acc.id}:${m.chat.id}:${m.message_id}`, platform: "telegram", accountId: acc.id, kind: "message",
    threadId: String(m.chat.id), threadType: group ? 1 : 0, chatTitle: group ? m.chat.title || "" : nameOf(m.chat),
    author: nameOf(m.from) || m.chat.title || "Ẩn danh", authorId: String(m.from?.id || ""),
    text: (text || `[${{ photo: "ảnh", video: "video", sticker: "sticker", file: "tệp" }[med.media.type]}]`).slice(0, 2000), ...med,
    at: m.date ? new Date(m.date * 1000).toISOString() : nowIso(),
  };
}

/** Tin gramjs (Api.Message) → item hộp thư. sender/chat lấy sẵn bằng getSender()/getChat(). */
export function userMessageToItem(acc, msg, { sender, chat } = {}) {
  if (!msg || msg.className === "MessageService") return null;
  const chatId = String(msg.chatId ?? chat?.id ?? "");
  if (!chatId) return null;
  const group = msg.isGroup ?? msg.isChannel ?? Boolean(chat?.title);
  const media = msg.media ? { media: { type: msg.photo ? "photo" : msg.video ? "video" : msg.sticker ? "sticker" : "file", ...(msg.document && !msg.video && !msg.sticker ? { name: msg.file?.name || "Tệp" } : {}) } } : {};
  const text = msg.message || "";
  if (!text && !media.media) return null;
  const at = msg.date ? new Date(Number(msg.date) * 1000).toISOString() : nowIso();
  const base = {
    key: `tg:${acc.id}:${chatId}:${msg.id}`, platform: "telegram", accountId: acc.id, kind: "message",
    threadId: chatId, threadType: group ? 1 : 0, chatTitle: group ? chat?.title || "" : nameOf(chat) || nameOf(sender),
    text: (text || `[${{ photo: "ảnh", video: "video", sticker: "sticker", file: "tệp" }[media.media.type]}]`).slice(0, 2000), ...media, at,
  };
  if (msg.out) return { ...base, fromMe: true, status: "read", author: "Bạn" };
  return { ...base, author: nameOf(sender) || chat?.title || "Ẩn danh", authorId: String(msg.senderId ?? sender?.id ?? "") };
}

/* ---------------------------------- Bot ---------------------------------- */

async function botCall(token, method, body, signal) {
  if (!/^\d{5,}:[\w-]{30,}$/.test(String(token || ""))) throw new Error("token bot không đúng dạng (vd 123456789:AAE…) — lấy ở @BotFather");
  const r = await fetch(`${BOT_API}/bot${token}/${method}`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body || {}), signal, redirect: "error",
  });
  const j = await r.json().catch(() => ({}));
  if (!j.ok) throw Object.assign(new Error(`Telegram: ${j.description || `HTTP ${r.status}`}`), { code: j.error_code || r.status });
  return j.result;
}

function newAccount({ label, extra }) {
  const d = getDb();
  const acc = {
    id: id("acc"), platform: "telegram", label, note: "", cookies: {}, proxy: "", userAgent: "", docIds: {},
    extra, status: "ok", statusText: "Đã kết nối", createdAt: nowIso(), lastUsedAt: null, lastCheckedAt: nowIso(),
    stats: { runs: 0, ok: 0, fail: 0 },
  };
  d.accounts.push(acc);
  healOrphans();
  saveDb();
  log("info", `Thêm account ${acc.label} (telegram ${extra.mode})`, { accountId: acc.id });
  return { id: acc.id, platform: acc.platform, label: acc.label, mode: extra.mode, username: extra.username || "" };
}

export async function addBot({ token, label } = {}) {
  token = String(token || "").trim();
  const me = await botCall(token, "getMe");
  const d = getDb();
  const dup = d.accounts.find((a) => a.platform === "telegram" && a.extra?.mode === "bot" && String(a.extra.botId) === String(me.id));
  if (dup) throw new Error(`bot @${me.username} đã có trong app (${dup.label})`);
  return newAccount({ label: String(label || "").trim() || `Bot @${me.username}`, extra: { mode: "bot", botToken: token, botId: String(me.id), username: me.username || "" } });
}

function connectBot(acc, onItem, setStatus) {
  const ctl = new AbortController();
  const entry = { mode: "bot", status: "đang kết nối", stop: () => ctl.abort(), send: (chatId, text) => botCall(acc.extra.botToken, "sendMessage", { chat_id: chatId, text }) };
  live.set(acc.id, entry);
  (async () => {
    let offset = Number(acc.extra.offset || 0);
    let fails = 0;
    while (!ctl.signal.aborted) {
      try {
        const ups = await botCall(acc.extra.botToken, "getUpdates", { offset, timeout: 25, allowed_updates: ["message", "channel_post"] }, ctl.signal);
        entry.status = "trực tuyến"; fails = 0; setStatus("");
        for (const u of ups) {
          offset = u.update_id + 1;
          const it = botUpdateToItem(acc, u);
          if (it) onItem(it);
        }
        if (ups.length) { acc.extra.offset = offset; saveDb(); }
      } catch (e) {
        if (ctl.signal.aborted) break;
        fails++;
        entry.status = "lỗi";
        setStatus(e.message);
        // 401: token bị thu hồi; 409: bot đang dùng webhook hoặc chạy ở nơi khác → dừng, không thử dồn.
        if (e.code === 401 || e.code === 409 || fails >= 5) break;
        await new Promise((r) => setTimeout(r, Math.min(60_000, 5_000 * fails)));
      }
    }
    if (live.get(acc.id) === entry) live.delete(acc.id);
  })();
  return entry;
}

/* ----------------------------- Tài khoản cá nhân ----------------------------- */

async function gram() {
  const [{ TelegramClient, Logger }, { StringSession }, { NewMessage }] = await Promise.all([
    import("telegram"), import("telegram/sessions/index.js"), import("telegram/events/index.js"),
  ]);
  const { LogLevel } = await import("telegram/extensions/Logger.js");
  return { TelegramClient, StringSession, NewMessage, logger: new Logger(LogLevel.NONE) };
}

async function makeClient(apiId, apiHash, session = "") {
  const g = await gram();
  const client = new g.TelegramClient(new g.StringSession(session), Number(apiId), String(apiHash), { connectionRetries: 3, baseLogger: g.logger });
  await client.connect();
  return { client, g };
}

/** Bước 1: gửi mã đăng nhập về Telegram/SMS. */
export async function loginStart({ apiId, apiHash, phone, label } = {}) {
  apiId = String(apiId || "").trim(); apiHash = String(apiHash || "").trim(); phone = String(phone || "").replace(/[^\d+]/g, "");
  if (!/^\d{3,12}$/.test(apiId)) throw new Error("api_id là dãy số — lấy ở my.telegram.org → API development tools");
  if (!/^[0-9a-f]{32}$/i.test(apiHash)) throw new Error("api_hash gồm 32 ký tự — lấy ở my.telegram.org");
  if (!/^\+?\d{8,15}$/.test(phone)) throw new Error("số điện thoại chưa đúng (vd +84901234567)");
  for (const [k, v] of logins) if (Date.now() - v.at > 10 * 60_000) { v.client.disconnect().catch(() => {}); logins.delete(k); }
  const { client } = await makeClient(apiId, apiHash);
  try {
    const r = await client.sendCode({ apiId: Number(apiId), apiHash }, phone);
    const loginId = id("tgl");
    logins.set(loginId, { client, phone, phoneCodeHash: r.phoneCodeHash, apiId, apiHash, label: String(label || "").trim(), at: Date.now() });
    return { loginId, via: r.isCodeViaApp ? "app" : "sms" };
  } catch (e) { await client.disconnect().catch(() => {}); throw new Error(`Telegram: ${e.errorMessage || e.message}`); }
}

async function finishLogin(loginId, p) {
  const me = await p.client.getMe();
  const session = p.client.session.save();
  await p.client.disconnect().catch(() => {});
  logins.delete(loginId);
  const d = getDb();
  const dup = d.accounts.find((a) => a.platform === "telegram" && a.extra?.mode === "user" && String(a.extra.tgUserId) === String(me.id));
  if (dup) {
    Object.assign(dup.extra, { tgSession: session, apiId: p.apiId, apiHash: p.apiHash });
    live.get(dup.id)?.stop();
    saveDb();
    return { id: dup.id, platform: "telegram", label: dup.label, mode: "user", relogin: true };
  }
  return newAccount({
    label: p.label || nameOf(me) || p.phone,
    extra: { mode: "user", apiId: p.apiId, apiHash: p.apiHash, tgSession: session, tgUserId: String(me.id), username: me.username || "" },
  });
}

/** Bước 2: nhập mã. Trả { needPassword, hint } nếu tài khoản bật xác minh 2 bước. */
export async function loginCode({ loginId, code } = {}) {
  const p = logins.get(String(loginId || ""));
  if (!p) throw new Error("phiên đăng nhập đã hết hạn — bấm Gửi mã lại");
  const { Api } = await import("telegram");
  try {
    await p.client.invoke(new Api.auth.SignIn({ phoneNumber: p.phone, phoneCodeHash: p.phoneCodeHash, phoneCode: String(code || "").replace(/\D/g, "") }));
  } catch (e) {
    if (e.errorMessage === "SESSION_PASSWORD_NEEDED") {
      const pw = await p.client.invoke(new Api.account.GetPassword()).catch(() => null);
      return { needPassword: true, hint: pw?.hint || "" };
    }
    throw new Error({ PHONE_CODE_INVALID: "mã chưa đúng", PHONE_CODE_EXPIRED: "mã đã hết hạn — gửi mã lại" }[e.errorMessage] || `Telegram: ${e.errorMessage || e.message}`);
  }
  return { account: await finishLogin(loginId, p) };
}

/** Bước 3 (nếu có): mật khẩu xác minh 2 bước. App không lưu mật khẩu này. */
export async function loginPassword({ loginId, password } = {}) {
  const p = logins.get(String(loginId || ""));
  if (!p) throw new Error("phiên đăng nhập đã hết hạn — bấm Gửi mã lại");
  let err = null;
  await p.client.signInWithPassword({ apiId: Number(p.apiId), apiHash: p.apiHash }, {
    password: async () => String(password || ""),
    onError: async (e) => { err = e; return true; },
  }).catch((e) => { err ||= e; });
  if (err) throw new Error(err.errorMessage === "PASSWORD_HASH_INVALID" ? "mật khẩu 2 lớp chưa đúng" : `Telegram: ${err.errorMessage || err.message}`);
  return { account: await finishLogin(loginId, p) };
}

async function connectUser(acc, onItem, setStatus) {
  const entry = { mode: "user", status: "đang kết nối", stop: () => {}, send: null };
  live.set(acc.id, entry);
  try {
    const { client, g } = await makeClient(acc.extra.apiId, acc.extra.apiHash, acc.extra.tgSession);
    if (!(await client.checkAuthorization())) { await client.disconnect().catch(() => {}); throw new Error("phiên Telegram đã hết hạn — đăng nhập lại ở mục Telegram"); }
    entry.client = client;
    entry.stop = () => { client.disconnect().catch(() => {}); if (live.get(acc.id) === entry) live.delete(acc.id); };
    entry.send = (chatId, text) => client.sendMessage(chatId, { message: text });
    const handle = async (msg) => {
      try {
        const [sender, chat] = await Promise.all([msg.getSender().catch(() => null), msg.getChat().catch(() => null)]);
        if (chat?.broadcast) return; // kênh chỉ để đọc tin đăng, không phải hộp thư
        const it = userMessageToItem(acc, msg, { sender, chat });
        if (it) onItem(it);
      } catch (e) { log("error", `Telegram ${acc.label}: ${e.message}`); }
    };
    client.addEventHandler((ev) => handle(ev.message), new g.NewMessage({}));
    entry.status = "trực tuyến";
    setStatus("");
    // Lấy tin chưa đọc gần đây (24 giờ) của 30 cuộc trò chuyện mới nhất.
    const since = Date.now() / 1000 - 86400;
    const dialogs = await client.getDialogs({ limit: 30 }).catch(() => []);
    for (const dl of dialogs) {
      if (!dl.unreadCount || dl.isChannel && !dl.isGroup) continue;
      const msgs = await client.getMessages(dl.entity, { limit: Math.min(20, dl.unreadCount) }).catch(() => []);
      for (const m of [...msgs].reverse()) if (Number(m.date) >= since) await handle(m);
    }
  } catch (e) {
    if (live.get(acc.id) === entry) live.delete(acc.id);
    setStatus(e.message);
    throw e;
  }
  return entry;
}

/* ------------------------------- dùng chung ------------------------------- */

/** Mở kết nối nhận tin. onItem(item) được gọi cho mỗi tin; setStatus(error) cập nhật lỗi. */
export async function connect(acc, onItem, setStatus = () => {}) {
  if (live.has(acc.id)) return live.get(acc.id);
  if (acc.extra?.mode === "bot") return connectBot(acc, onItem, setStatus);
  if (acc.extra?.mode === "user") return connectUser(acc, onItem, setStatus);
  throw new Error("tài khoản Telegram thiếu cấu hình — xoá và thêm lại ở mục Telegram");
}

export async function send(acc, chatId, text) {
  const e = live.get(acc.id);
  if (e?.send) return e.send(chatId, text);
  if (acc.extra?.mode === "bot") return botCall(acc.extra.botToken, "sendMessage", { chat_id: chatId, text });
  throw new Error("Telegram chưa kết nối — bấm Làm mới trước");
}

export function disconnect(accId) { live.get(accId)?.stop(); live.delete(accId); }

export function check(acc) {
  const ok = live.has(acc.id) && live.get(acc.id).status === "trực tuyến";
  acc.status = ok ? "ok" : acc.extra?.mode ? "unknown" : "error";
  acc.statusText = ok ? "Đang nhận tin" : getDb().inboxState?.[acc.id]?.error || "Chưa kết nối";
  acc.lastCheckedAt = nowIso();
  saveDb();
  return { ok, status: acc.status, statusText: acc.statusText };
}
