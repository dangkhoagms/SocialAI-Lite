/**
 * Khung dùng chung cho các MCP server của SocialAI (stdio, JSON-RPC 2.0 mỗi dòng một thông điệp, không thư viện ngoài).
 * Gọi API có khoá của app: http://127.0.0.1:8789/api/claude/* với X-API-KEY lấy từ data/claude-api.json.
 * Cổng lấy theo PORT trong .env. Đổi địa chỉ app bằng SOCIALAI_URL, đổi tệp khoá bằng SOCIALAI_KEY_FILE.
 */
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// Cổng: SOCIALAI_URL → dòng PORT trong .env của chính thư mục này → 8789 (chỉ đọc đúng dòng PORT).
const envPort = () => { try { return fs.readFileSync(path.join(ROOT, ".env"), "utf8").match(/^\s*PORT\s*=\s*(\d+)/m)?.[1]; } catch { return ""; } };
const APP = (process.env.SOCIALAI_URL || `http://127.0.0.1:${envPort() || 8789}`).replace(/\/$/, "");
const KEY_FILE = process.env.SOCIALAI_KEY_FILE || path.join(ROOT, "data", "claude-api.json");
const key = () => {
  try { return JSON.parse(fs.readFileSync(KEY_FILE, "utf8")).key; }
  catch { throw new Error(`chưa có khoá API (${KEY_FILE}). Chạy SocialAI một lần (npm start) để app tự tạo khoá.`); }
};

/** Gọi một đường /api/claude/<prefix>…; lỗi của app thành Error có chữ dễ hiểu. */
export function client(prefix) {
  const base = `${APP}/api/claude/${prefix}`;
  return async function api(method, p = "", body) {
    let r;
    try {
      r = await fetch(base + p, { method, headers: { "X-API-KEY": key(), ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(300_000) });
    } catch (e) {
      throw new Error(`không gọi được SocialAI (${e.cause?.code || e.message}). App có đang chạy ở ${APP}? Mở thư mục SocialAI và chạy: npm start`);
    }
    const t = await r.text();
    let j; try { j = JSON.parse(t); } catch { j = { raw: t.slice(0, 500) }; }
    if (!r.ok || (j && !Array.isArray(j) && j.error)) throw new Error(j?.error || `HTTP ${r.status}`);
    return j;
  };
}
export const qs = (o = {}) => { const s = new URLSearchParams(Object.entries(o).filter(([, v]) => v != null && v !== "").map(([k, v]) => [k, String(v)])).toString(); return s ? `?${s}` : ""; };
export const schema = (props, required = []) => ({ type: "object", properties: props, required, additionalProperties: false });

/** Gợi ý MCP cho từng loại tool, luôn đủ 4 cờ (readOnly, destructive, idempotent, openWorld). */
const H = (readOnlyHint, destructiveHint, idempotentHint, openWorldHint) => Object.freeze({ readOnlyHint, destructiveHint, idempotentHint, openWorldHint });
export const HINT = Object.freeze({
  read: H(true, false, true, false), // chỉ đọc dữ liệu đã có trong app
  readWeb: H(true, false, true, true), // chỉ đọc, lấy trực tiếp từ Facebook / Zalo / Google Maps
  write: H(false, false, false, false), // tạo mới hoặc thay đổi trong app
  update: H(false, false, true, false), // đặt trạng thái / sửa trong app; gọi lại cho cùng kết quả
  external: H(false, false, false, true), // gọi AI, quét hoặc đồng bộ với bên ngoài; khách không thấy gì
  public: H(false, true, false, true), // khách / công chúng thấy, không rút lại được
  remove: H(false, true, true, false), // xoá / gộp trong app, không khôi phục được
  removeWeb: H(false, true, true, true), // xoá cả bên Facebook / Zalo
});
const HINT_KEYS = ["readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint"];
/** Gắn gợi ý theo tên tool: hints = { tên: HINT.x }. */
export function withHints(tools, hints) {
  const unknown = Object.keys(hints).filter((n) => !tools.some((t) => t.name === n));
  if (unknown.length) throw new Error(`gợi ý cho tool không tồn tại: ${unknown.join(", ")}`);
  return tools.map((t) => ({ ...t, annotations: t.annotations || hints[t.name] }));
}

/** Kết quả tool → nội dung MCP: chuỗi giữ nguyên, { image: { data, mime } } thành ảnh, còn lại thành JSON. */
const content = (r) => (typeof r === "string" ? [{ type: "text", text: r }]
  : r?.image ? [{ type: "image", data: r.image.data, mimeType: r.image.mime }]
  : [{ type: "text", text: JSON.stringify(r ?? { ok: true }, null, 1) }]);

/** true khi tệp có import.meta.url này được chạy thẳng (node mcp/x-mcp.mjs), false khi chỉ được import. */
export function isMain(url) {
  if (!process.argv[1]) return false;
  try { return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(url)); } catch { return false; }
}

/** Chạy server: tools = [{ name, description, inputSchema, annotations?, run(args) }]. */
export function serve({ name, version = "1.0.0", instructions = "", tools }) {
  const missing = tools.filter((t) => !HINT_KEYS.every((k) => typeof t.annotations?.[k] === "boolean")).map((t) => t.name);
  if (missing.length) throw new Error(`${name}: thiếu gợi ý (annotations) cho tool ${missing.join(", ")}`);
  const dup = tools.map((t) => t.name).filter((n, i, a) => a.indexOf(n) !== i);
  if (dup.length) throw new Error(`${name}: trùng tên tool ${[...new Set(dup)].join(", ")}`);
  const send = (m) => process.stdout.write(JSON.stringify(m) + "\n");
  async function handle({ id, method, params = {} }) {
    if (method === "initialize") return { protocolVersion: params.protocolVersion || "2025-06-18", capabilities: { tools: {} }, serverInfo: { name, version }, instructions };
    if (method === "ping") return {};
    if (method === "tools/list") return { tools: tools.map(({ run, ...t }) => t) };
    if (method === "tools/call") {
      const t = tools.find((x) => x.name === params.name);
      if (!t) throw Object.assign(new Error(`không có tool ${params.name}`), { code: -32602 });
      try { return { content: content(await t.run(params.arguments || {})) }; }
      catch (e) { return { content: [{ type: "text", text: `Lỗi: ${e.message}` }], isError: true }; }
    }
    if (id === undefined) return undefined; // notification
    throw Object.assign(new Error(`không hỗ trợ ${method}`), { code: -32601 });
  }
  readline.createInterface({ input: process.stdin }).on("line", async (line) => {
    if (!line.trim()) return;
    let m; try { m = JSON.parse(line); } catch { return send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } }); }
    try { const result = await handle(m); if (m.id !== undefined && result !== undefined) send({ jsonrpc: "2.0", id: m.id, result }); }
    catch (e) { if (m.id !== undefined) send({ jsonrpc: "2.0", id: m.id, error: { code: e.code || -32603, message: e.message } }); }
  });
}
