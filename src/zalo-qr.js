/**
 * Thêm tài khoản Zalo bằng quét mã QR ngay trong app (không mở cửa sổ trình duyệt).
 *
 * zca-js tạo mã QR như Zalo Web; người dùng quét bằng app Zalo trên điện thoại rồi bấm Đăng nhập.
 * Xong thì lưu cookie + imei + userAgent thành một tài khoản Zalo. Nhiều phiên QR có thể chạy cùng
 * lúc để thêm nhiều nick. Quét lại đúng nick đã có (cùng Zalo ID) thì chỉ thay phiên đăng nhập,
 * không tạo tài khoản trùng.
 */
import { getDb, saveDb, log } from "./store.js";
import { id, nowIso } from "./util.js";
import { createAccount, checkAccount } from "./accounts.js";

const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const MAX_ACTIVE = 5;
const KEEP_MS = 15 * 60_000;
const sessions = new Map();

const ACTIVE = new Set(["starting", "qr", "scanned", "saving"]);
function prune() {
  const cut = Date.now() - KEEP_MS;
  for (const [k, s] of sessions) if (s.t < cut) { try { s.abort?.(); } catch {} sessions.delete(k); }
}

/** Phần trả về cho giao diện (không lộ cookie). */
function view(s) {
  return {
    id: s.id, status: s.status, message: s.message,
    qr: s.status === "qr" && s.qr ? `data:image/png;base64,${s.qr}` : "",
    name: s.name, avatar: s.avatar, accountId: s.accountId, updated: s.updated,
  };
}

export function startZaloQr({ label = "", proxy = "" } = {}) {
  prune();
  const active = [...sessions.values()].filter((s) => ACTIVE.has(s.status)).length;
  if (active >= MAX_ACTIVE) throw new Error(`đang có ${active} mã QR chờ quét, quét xong hoặc huỷ bớt rồi thử lại`);
  const s = { id: id("zqr"), status: "starting", message: "Đang tạo mã QR…", qr: "", name: "", avatar: "", accountId: "", updated: false, t: Date.now(), abort: null };
  sessions.set(s.id, s);
  run(s, { label: String(label || "").trim().slice(0, 80), proxy: String(proxy || "").trim() }).catch((err) => {
    if (s.status === "cancelled" || s.status === "expired" || s.status === "declined") return;
    s.status = "error";
    s.message = String(err?.message || err).slice(0, 200);
    log("warn", `Đăng nhập Zalo bằng QR lỗi: ${s.message}`);
  });
  return view(s);
}

async function run(s, { label, proxy }) {
  const { Zalo, LoginQRCallbackEventType: E } = await import("zca-js");
  let info = null;
  const api = await new Zalo({ selfListen: false, logging: false }).loginQR({ userAgent: UA }, (ev) => {
    s.t = Date.now();
    if (ev.actions?.abort) s.abort = ev.actions.abort;
    switch (ev.type) {
      case E.QRCodeGenerated:
        s.status = "qr"; s.qr = ev.data.image; s.message = "Quét mã bằng app Zalo trên điện thoại";
        break;
      case E.QRCodeExpired:
        s.status = "expired"; s.qr = ""; s.message = "Mã QR đã hết hạn";
        try { ev.actions.abort(); } catch {}
        break;
      case E.QRCodeScanned:
        s.status = "scanned"; s.qr = ""; s.name = ev.data?.display_name || ""; s.avatar = ev.data?.avatar || "";
        s.message = "Đã quét, bấm Đăng nhập trên điện thoại";
        break;
      case E.QRCodeDeclined:
        s.status = "declined"; s.message = "Bạn đã từ chối đăng nhập trên điện thoại";
        break;
      case E.GotLoginInfo:
        info = ev.data;
        s.status = "saving"; s.message = "Đang lưu tài khoản…";
        break;
    }
  });
  if (["cancelled", "expired", "declined"].includes(s.status)) return;
  if (!info) throw new Error("Zalo không trả về thông tin đăng nhập");

  let uid = "";
  try { uid = String(api.getOwnId() || ""); } catch {}
  try {
    const acc = await api.fetchAccountInfo();
    const p = acc?.profile || acc || {};
    s.name = p.displayName || p.zaloName || s.name;
  } catch {}

  const jar = {};
  for (const c of info.cookie || []) { const k = c.key || c.name; if (k && c.value != null) jar[k] = String(c.value); }
  if (!jar.zpw_sek) throw new Error("đăng nhập xong nhưng thiếu cookie zpw_sek");
  const extra = { imei: info.imei, loginMode: "qr", ...(uid ? { zaloUid: uid } : {}), ...(s.name ? { displayName: s.name } : {}) };

  // Cùng nick đã có trong app → thay phiên đăng nhập, giữ nguyên tên, proxy, lịch sử.
  const d = getDb();
  const same = uid && d.accounts.find((a) => a.platform === "zalo" && a.extra?.zaloUid === uid);
  let accountId;
  if (same) {
    same.cookies = jar;
    same.userAgent = info.userAgent || UA;
    same.extra = { ...(same.extra || {}), ...extra };
    if (proxy) same.proxy = proxy;
    same.status = "unknown";
    saveDb();
    accountId = same.id;
    s.updated = true;
    log("info", `Zalo QR: cập nhật phiên cho ${same.label}`, { accountId });
  } else {
    const acc = createAccount({
      platform: "zalo",
      label: label || s.name || "",
      cookies: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join("; "),
      proxy,
      userAgent: info.userAgent || UA,
      note: `Đăng nhập bằng mã QR · ${nowIso().slice(0, 10)}`,
      extra,
    });
    accountId = acc.id;
    log("info", `Zalo QR: thêm tài khoản ${acc.label}`, { accountId });
  }
  s.accountId = accountId;
  s.status = "done";
  s.message = s.updated ? "Đã cập nhật phiên cho tài khoản có sẵn" : "Đã thêm tài khoản";

  // Phiên QR chỉ dùng để lấy cookie; hộp thư tự mở kết nối riêng.
  try { api.listener?.stop?.(); } catch {}
  checkAccount(accountId).catch(() => {});
  import("./inbox.js").then((m) => m.refreshAccount(accountId)).catch(() => {});
}

export function getZaloQr(sid) {
  const s = sessions.get(sid);
  if (!s) throw new Error("phiên QR không còn, bấm lấy mã mới");
  return view(s);
}

export function cancelZaloQr(sid) {
  const s = sessions.get(sid);
  if (!s) return { ok: true };
  if (ACTIVE.has(s.status)) { s.status = "cancelled"; s.message = "Đã huỷ"; try { s.abort?.(); } catch {} }
  return view(s);
}
