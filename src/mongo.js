import fs from "node:fs";
import path from "node:path";
import { spawn, execFileSync } from "node:child_process";
import { DATA_DIR, getDb, log } from "./store.js";

/**
 * MongoDB cục bộ cho dữ liệu nghiên cứu thị trường (Radar nhóm).
 *
 * Mặc định: một mongod RIÊNG của app — dữ liệu ở data/mongo, cổng 27018, chỉ nghe
 * 127.0.0.1. App tự bật nó khi cần, không đụng tới MongoDB khác trên máy.
 * Muốn dùng MongoDB khác: Cài đặt → settings.mongoUrl (vd mongodb://127.0.0.1:27017).
 */
const DEFAULT_PORT = 27018;
const DB_NAME = "socialai";
let clientP = null;

const customUrl = () => String(getDb().settings?.mongoUrl || process.env.SOCIALAI_MONGO_URL || "").trim();
export const mongoUrl = () => customUrl() || `mongodb://127.0.0.1:${DEFAULT_PORT}`;

function findMongod() {
  for (const p of ["/opt/homebrew/bin/mongod", "/usr/local/bin/mongod", "/opt/homebrew/opt/mongodb-community/bin/mongod"]) if (fs.existsSync(p)) return p;
  try { return execFileSync("which", ["mongod"], { encoding: "utf8" }).trim(); } catch { return ""; }
}

/** Bật mongod riêng của app (chạy nền, sống tiếp kể cả khi app khởi động lại). */
function startLocalMongod() {
  const bin = findMongod();
  if (!bin) throw new Error("chưa cài MongoDB trên máy (brew install mongodb-community) — hoặc điền mongoUrl trong Cài đặt");
  const dir = path.join(DATA_DIR, "mongo");
  fs.mkdirSync(dir, { recursive: true });
  const child = spawn(bin, ["--dbpath", dir, "--port", String(DEFAULT_PORT), "--bind_ip", "127.0.0.1", "--logpath", path.join(dir, "mongod.log"), "--logappend"], { detached: true, stdio: "ignore" });
  child.unref();
  log("info", `MongoDB: bật mongod riêng (cổng ${DEFAULT_PORT}, dữ liệu ${dir})`);
}

async function connect(url) {
  const { MongoClient } = await import("mongodb");
  const c = new MongoClient(url, { serverSelectionTimeoutMS: 2500 });
  await c.connect();
  return c;
}

async function open() {
  const url = mongoUrl();
  try {
    return await connect(url);
  } catch (err) {
    if (customUrl()) throw new Error(`không kết nối được MongoDB (${url}): ${err.message}`);
    startLocalMongod();
    for (let i = 0; i < 12; i++) {
      await new Promise((r) => setTimeout(r, 1000));
      try { return await connect(url); } catch { /* đang khởi động */ }
    }
    throw new Error(`đã bật MongoDB nhưng chưa kết nối được — xem ${path.join(DATA_DIR, "mongo", "mongod.log")}`);
  }
}

/** Database "socialai" (tự tạo chỉ mục lần đầu). */
export async function mongo() {
  if (!clientP) {
    clientP = open().then(async (c) => {
      const db = c.db(DB_NAME);
      await db.collection("market_posts").createIndexes([
        { key: { key: 1 }, unique: true },
        { key: { day: -1 } },
        { key: { topicIds: 1, firstSeen: -1 } },
        { key: { text: "text" }, default_language: "none" },
      ]);
      await db.collection("market_reports").createIndex({ topicId: 1, date: -1 });
      c.on("close", () => { clientP = null; });
      return c;
    }).catch((e) => { clientP = null; throw e; });
  }
  return (await clientP).db(DB_NAME);
}

export async function mongoStatus() {
  try {
    const db = await mongo();
    const posts = await db.collection("market_posts").estimatedDocumentCount();
    return { ok: true, url: mongoUrl(), db: DB_NAME, posts };
  } catch (e) {
    return { ok: false, url: mongoUrl(), error: e.message };
  }
}
