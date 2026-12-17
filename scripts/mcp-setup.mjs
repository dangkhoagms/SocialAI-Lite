#!/usr/bin/env node
/**
 * Cài các MCP "socialai-leads" (săn khách), "socialai-workflows" (Workflow tự động) và "socialai-zalo"
 * (tin nhắn + quản lý Zalo) vào Claude Desktop và/hoặc Claude Code trên máy này.
 *   npm run mcp:setup            → cài vào mọi bản Claude tìm thấy
 *   npm run mcp:setup -- --print → chỉ in cấu hình để tự dán, không sửa gì
 *   npm run mcp:setup -- --remove → gỡ ra
 * Claude Desktop: sửa claude_desktop_config.json (sao lưu bản cũ thành .bak trước khi ghi).
 * Claude Code: dùng lệnh `claude mcp add --scope user`.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MCPS = { "socialai-leads": "leads-mcp.mjs", "socialai-workflows": "workflows-mcp.mjs", "socialai-zalo": "zalo-mcp.mjs" };
const args = new Set(process.argv.slice(2));

// Cổng app lấy từ .env (mặc định 8789).
let port = "8789";
try { port = (fs.readFileSync(path.join(ROOT, ".env"), "utf8").match(/^\s*PORT\s*=\s*(\d+)/m) || [])[1] || port; } catch { /* chưa có .env */ }
// Node theo đường dẫn ổn định trong PATH (vd /opt/homebrew/bin/node), không phải thư mục gắn phiên bản: nâng cấp Node vẫn chạy.
function nodePath() {
  try {
    const out = execFileSync(process.platform === "win32" ? "where" : "which", ["node"], { encoding: "utf8" }).split(/\r?\n/)[0].trim();
    if (out && fs.existsSync(out)) return out;
  } catch { /* không có trong PATH */ }
  return process.execPath;
}
const env = port === "8789" ? {} : { SOCIALAI_URL: `http://127.0.0.1:${port}` };
const SERVERS = Object.fromEntries(Object.entries(MCPS).map(([name, file]) => [name, { command: nodePath(), args: [path.join(ROOT, "mcp", file)], env }]));

if (args.has("--print")) {
  console.log(JSON.stringify({ mcpServers: SERVERS }, null, 2));
  process.exit(0);
}

const remove = args.has("--remove");
const done = [];

// ---- Claude Desktop ----
const desktopDir = process.platform === "darwin" ? path.join(os.homedir(), "Library", "Application Support", "Claude")
  : process.platform === "win32" ? path.join(process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming"), "Claude")
  : path.join(os.homedir(), ".config", "Claude");
if (fs.existsSync(desktopDir)) {
  const file = path.join(desktopDir, "claude_desktop_config.json");
  let cfg = {};
  if (fs.existsSync(file)) {
    try { cfg = JSON.parse(fs.readFileSync(file, "utf8")); }
    catch { console.error(`Bỏ qua Claude Desktop: ${file} không phải JSON hợp lệ, sửa tay trước.`); cfg = null; }
    if (cfg) fs.copyFileSync(file, file + ".bak");
  }
  if (cfg) {
    cfg.mcpServers ||= {};
    for (const [name, server] of Object.entries(SERVERS)) if (remove) delete cfg.mcpServers[name]; else cfg.mcpServers[name] = server;
    fs.writeFileSync(file, JSON.stringify(cfg, null, 2));
    done.push(`Claude Desktop (${file})`);
  }
}

// ---- Claude Code ----
let hasCli = false;
try { execFileSync("claude", ["--version"], { stdio: "ignore" }); hasCli = true; } catch { /* chưa cài Claude Code */ }
if (hasCli) {
  let ok = 0;
  for (const [name, server] of Object.entries(SERVERS)) {
    try { execFileSync("claude", ["mcp", "remove", "--scope", "user", name], { stdio: "ignore" }); } catch { /* chưa có */ }
    if (remove) { ok++; continue; }
    const envArgs = Object.entries(server.env).flatMap(([k, v]) => ["-e", `${k}=${v}`]);
    // Tên MCP phải đứng trước -e (tuỳ chọn -e nhận nhiều giá trị, đứng trước sẽ nuốt luôn tên).
    try { execFileSync("claude", ["mcp", "add", name, "--scope", "user", ...envArgs, "--", server.command, ...server.args], { stdio: ["ignore", "ignore", "pipe"] }); ok++; }
    catch (e) { console.error(`Không cài được ${name} vào Claude Code: ${String(e.stderr || e.message).trim().split("\n")[0]}`); }
  }
  if (ok) done.push("Claude Code (phạm vi user)");
}

if (!done.length) {
  console.log("Không thấy Claude Desktop hay Claude Code trên máy này. Cài một trong hai rồi chạy lại, hoặc dán cấu hình sau:\n");
  console.log(JSON.stringify({ mcpServers: SERVERS }, null, 2));
  process.exit(1);
}
console.log(`${remove ? "Đã gỡ" : "Đã cài"} MCP ${Object.keys(SERVERS).map((n) => `"${n}"`).join(", ")} vào: ${done.join(", ")}.`);
if (!remove) console.log("Khởi động lại Claude, giữ SocialAI đang chạy (npm start), rồi nhắn: \"tìm khách cần mua … trong nhóm Facebook\", \"dựng workflow 9h sáng tóm tắt tin Zalo cho tôi\" hoặc \"Zalo có gì mới\".");
