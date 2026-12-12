import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { nowIso, id } from "./util.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(HERE, "..");
// Cho phép test chạy trên thư mục dữ liệu tạm (REVID_DATA_DIR) để không bao giờ
// ghi vào data/db.json thật. Không đặt biến này thì hành vi y như cũ.
export const DATA_DIR = process.env.REVID_DATA_DIR
  ? path.resolve(process.env.REVID_DATA_DIR)
  : path.join(ROOT, "data");
const DB_FILE = path.join(DATA_DIR, "db.json");

const EMPTY = () => ({
  version: 1,
  createdAt: nowIso(),
  settings: {
    runDelayMs: 1500,
    requestTimeoutMs: 30000,
    maxLogs: 500,
    bind: "127.0.0.1",
    port: 8789,
  },
  accounts: [],
  jobs: [],
  logs: [],
  customOps: [],
});

let db = null;
let writeTimer = null;

function ensureDir() {
  fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
}

export function loadDb() {
  if (db) return db;
  ensureDir();
  if (fs.existsSync(DB_FILE)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(DB_FILE, "utf8"));
      db = { ...EMPTY(), ...parsed, settings: { ...EMPTY().settings, ...(parsed.settings || {}) } };
    } catch (err) {
      const backup = `${DB_FILE}.corrupt-${Date.now()}`;
      fs.copyFileSync(DB_FILE, backup);
      db = EMPTY();
      db.logs.push({ id: id("log"), at: nowIso(), level: "error", message: `db.json corrupt, backed up to ${path.basename(backup)}: ${err.message}` });
    }
  } else {
    db = EMPTY();
  }
  healOrphans();
  dropDryRun();
  return db;
}

/** Bỏ chế độ "chạy thử": chủ app đã cài xong thì cứ thế chạy thật. Bản ghi cũ còn
 *  dryRun:true (chiến dịch, đăng xoay vòng, úp bài) thì gỡ khi nạp. */
function dropDryRun() {
  for (const k of ["campaigns", "rotations", "bumps"]) for (const x of db[k] || []) if (x && x.dryRun) x.dryRun = false;
}

/** Khách xoá rồi thêm lại tài khoản → id mới, chiến dịch/hộp thư còn trỏ id cũ và báo
 *  "tài khoản đã bị xoá" mãi. Nối id cũ sang tài khoản cùng nền tảng khi chỉ có đúng một. */
const LINKED = ["campaigns", "posts", "engagements", "inbox", "inboxState", "actionLog", "cover", "market", "radars", "leads", "groupScans", "joinQa", "jobs", "approvals"];
/** Mã người dùng thật của tài khoản — để nhận ra cùng một người khi đăng nhập lại. */
const UID_KEY = { facebook: "c_user", tiktok: "uid_tt", threads: "ds_user_id", instagram: "ds_user_id" };
export function accountUid(a) {
  if (a?.platform === "zalo") return String(a.extra?.imei || "");
  const k = UID_KEY[a?.platform];
  return k ? String(a.cookies?.[k] || "") : "";
}
export function healOrphans() {
  if (!db) return 0;
  const live = new Set((db.accounts || []).map((a) => a.id));
  const plat = {};
  for (const it of [...(db.inbox || []), ...(db.actionLog || [])]) if (it?.accountId && it.platform) plat[it.accountId] ||= it.platform;
  const fbOnly = [db.campaigns, db.cover?.sources, db.market?.topics, db.radars, db.leads, db.groupScans, db.joinQa];
  for (const x of fbOnly.flatMap((a) => a || [])) if (x?.accountId) plat[x.accountId] ||= "facebook";
  const gone = new Map((db.removedAccounts || []).map((r) => [r.id, r]));
  for (const r of gone.values()) plat[r.id] = r.platform;
  const orphans = new Set();
  for (const k of LINKED) for (const m of JSON.stringify(db[k] ?? null).matchAll(/acc_[0-9a-f]{16}/g)) if (!live.has(m[0])) orphans.add(m[0]);
  let fixed = 0;
  for (const old of orphans) {
    const p = plat[old];
    let cand = p ? db.accounts.filter((a) => a.platform === p) : [];
    // Biết tài khoản cũ là ai thì chỉ nối cho đúng người đó, không nối nhầm sang người khác.
    const uid = gone.get(old)?.uid;
    if (uid) cand = cand.filter((a) => accountUid(a) === uid).slice(0, 1);
    if (cand.length !== 1) continue;
    for (const k of LINKED) if (db[k] != null) db[k] = JSON.parse(JSON.stringify(db[k]).split(old).join(cand[0].id));
    (db.logs ||= []).push({ id: id("log"), at: nowIso(), level: "info", message: `Đã nối dữ liệu của tài khoản cũ sang ${cand[0].label || cand[0].id}` });
    fixed++;
  }
  if (fixed) saveDb();
  return fixed;
}

export function saveDb() {
  ensureDir();
  if (writeTimer) return;
  writeTimer = setTimeout(() => {
    writeTimer = null;
    try {
      const tmp = `${DB_FILE}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(db, null, 2), { mode: 0o600 });
      fs.renameSync(tmp, DB_FILE);
      fs.chmodSync(DB_FILE, 0o600);
    } catch (err) {
      console.error("[store] save failed:", err.message);
    }
  }, 120);
}

export function saveDbNow() {
  ensureDir();
  const tmp = `${DB_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, DB_FILE);
  fs.chmodSync(DB_FILE, 0o600);
}

/**
 * Ghi ngay và HUỶ lần ghi đang chờ. Dùng khi sắp đổi/xoá thư mục dữ liệu
 * (test) hoặc trước khi tắt tiến trình, để không còn timer ghi vào chỗ đã mất.
 */
export function flushDb() {
  if (writeTimer) {
    clearTimeout(writeTimer);
    writeTimer = null;
  }
  if (db) saveDbNow();
}

export function getDb() {
  return loadDb();
}

/* ------------------------------- logging -------------------------------- */

const SECRET_KEY = /cookie|token|secret|password|passwd|api_?key|apikey|authorization|^xs$|^c_user$|^fr$|^datr$/i;
function redact(v, depth = 0) {
  if (depth > 4 || v == null || typeof v !== "object") return v;
  if (Array.isArray(v)) return v.slice(0, 50).map((x) => redact(x, depth + 1));
  const out = {};
  for (const [k, x] of Object.entries(v)) out[k] = SECRET_KEY.test(k) ? "[ẩn]" : redact(x, depth + 1);
  return out;
}

function flushOnExit() {
  if (!writeTimer || !db) return;
  clearTimeout(writeTimer);
  writeTimer = null;
  try { saveDbNow(); } catch (err) { console.error("[store] save on exit failed:", err.message); }
}
process.once("exit", flushOnExit);
for (const sig of ["SIGINT", "SIGTERM"]) process.once(sig, () => { flushOnExit(); process.exit(0); });

export function log(level, message, meta = null) {
  const d = loadDb();
  const entry = { id: id("log"), at: nowIso(), level, message: String(message), meta: meta ? redact(meta) : undefined };
  d.logs.push(entry);
  if (d.logs.length > d.settings.maxLogs) d.logs.splice(0, d.logs.length - d.settings.maxLogs);
  saveDb();
  const tag = `[${level}]`;
  if (level === "error") console.error(tag, message, meta || "");
  else console.log(tag, message);
  return entry;
}

export function tailLogs(limit = 100) {
  const d = loadDb();
  return d.logs.slice(-limit).reverse();
}