import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { DATA_DIR, flushDb, log } from "./store.js";
import * as tasks from "./tasks.js";

/**
 * Sao lưu mỗi ngày vào data/backups/YYYY-MM-DD: db.json, sổ hoạt động và các bài radar (MongoDB).
 * Giữ 7 bản mới nhất. Thư mục chứa cookie nên chỉ chủ máy đọc được (0700/0600).
 */
export const KEEP = 7;
const DIR = path.join(DATA_DIR, "backups");
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

export function backupDays() {
  return fs.existsSync(DIR) ? fs.readdirSync(DIR).filter((n) => DAY_RE.test(n)).sort() : [];
}

function put(dir, name, buf) {
  fs.writeFileSync(path.join(dir, `${name}.gz`), zlib.gzipSync(buf), { mode: 0o600 });
}

export async function runBackup({ withMongo = true, day = new Date().toLocaleDateString("sv-SE") } = {}) {
  if (backupDays().includes(day)) return { skipped: true, day };
  fs.mkdirSync(DIR, { recursive: true, mode: 0o700 });
  // Ghi vào thư mục tạm rồi mới đổi tên: không bao giờ để lại bản sao dở dang.
  const tmp = path.join(DIR, `.tmp-${day}`);
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.mkdirSync(tmp, { mode: 0o700 });
  flushDb();
  for (const f of ["db.json", "activity.jsonl", "youtube.json"]) {
    const p = path.join(DATA_DIR, f);
    if (fs.existsSync(p)) put(tmp, f, fs.readFileSync(p));
  }
  let mongoError = "";
  if (withMongo) {
    try {
      const { mongo } = await import("./mongo.js");
      const { BSON } = await import("mongodb");
      const db = await mongo();
      for (const c of await db.listCollections().toArray()) {
        const docs = await db.collection(c.name).find().toArray();
        put(tmp, `mongo-${c.name}.jsonl`, docs.map((x) => BSON.EJSON.stringify(x)).join("\n"));
      }
    } catch (err) {
      mongoError = err.message;
      log("error", `Sao lưu: chưa lưu được bài radar — ${err.message}`);
    }
  }
  fs.renameSync(tmp, path.join(DIR, day));
  for (const old of backupDays().slice(0, -KEEP)) fs.rmSync(path.join(DIR, old), { recursive: true, force: true });
  log("info", `Đã sao lưu dữ liệu ngày ${day}`);
  return { ok: true, day, mongoError };
}

export function startBackup() {
  tasks.registerTicker("backup", 30 * 60_000, () => runBackup().catch((e) => log("error", `Sao lưu thất bại: ${e.message}`)));
}
