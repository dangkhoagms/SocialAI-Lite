import "./src/network-policy.js";
import http from "node:http";
import net from "node:net";
import { handleRequest } from "./src/app.js";
import { getDb, flushDb, log, DATA_DIR } from "./src/store.js";
import { boot, shutdown, status } from "./src/boot.js";
import { apiKey } from "./src/claude-api.js";

const PORT = Number(process.env.PORT || 8789);
const HOST = "127.0.0.1";

// Cổng bận (thường do launchd KeepAlive bật lại trong khi một bản khác đang chạy):
// KHÔNG thoát — thoát là launchd bật lại ngay, sinh vòng lặp và 465 dòng rác trong loi.log.
// Cũng KHÔNG chạy tác vụ nền khi chưa giữ được cổng, kẻo hai tiến trình cùng ghi db.json.
function portFree() {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.once("error", () => resolve(false));
    s.once("listening", () => s.close(() => resolve(true)));
    s.listen(PORT, HOST);
  });
}
async function occupantIsUs() {
  try {
    const r = await fetch(`http://${HOST}:${PORT}/api/health`, { signal: AbortSignal.timeout(3000) });
    return r.ok && (await r.json()).ok === true;
  } catch { return false; }
}
let warned = false;
while (!(await portFree())) {
  if (!warned) {
    warned = true;
    const us = await occupantIsUs();
    console.error(us
      ? `SocialAI đã chạy ở cổng ${PORT} — bản này chờ, sẽ tự nhận việc khi bản kia tắt.`
      : `Cổng ${PORT} đang bị chương trình khác giữ. Đổi cổng: PORT=${PORT + 2} npm start`);
  }
  await new Promise((r) => setTimeout(r, 30_000));
}

// Touch the store so data files are created before the server accepts work.
getDb();

// Bật tác vụ nền TRƯỚC khi mở cổng: phục hồi bản ghi kẹt xong mới nhận request,
// nên không request nào đọc được trạng thái nửa vời. Không bao giờ để lỗi ở đây
// làm chết web server — bộ phận nào hỏng thì ghi log, phần còn lại vẫn chạy.
// Tạo sẵn khoá API cho MCP / Claude (data/claude-api.json) ngay lần chạy đầu, để MCP dùng được luôn.
try { apiKey(); } catch (err) { log("error", `Không tạo được khoá API cho Claude: ${err.message}`); }
const bootResult = boot();
if (!bootResult.ok) {
  const broken = Object.entries(bootResult.parts || {}).filter(([, v]) => v !== "ok");
  log("error", `Có ${broken.length} bộ tác vụ nền không bật được: ${broken.map(([k, v]) => `${k} (${v})`).join(", ")}`);
}

const server = http.createServer(handleRequest);
server.listen(PORT, HOST, () => {
  console.log(`SocialAI → http://${HOST}:${PORT}  (dữ liệu: ${DATA_DIR})`);
  const st = status();
  const on = Object.values(st.parts || {}).filter((v) => v === "ok").length;
  console.log(`Tác vụ nền: ${on}/${Object.values(st.parts || {}).filter((v) => v !== "tắt (bản sale)").length} bộ đang chạy`);
});

server.on("error", (err) => {
  if (err.code === "EADDRINUSE") {
    console.error(`Cổng ${PORT} đang bận. Chạy: PORT=${PORT + 2} npm start`);
    process.exit(1);
  }
  throw err;
});

// Tắt êm: ngừng nhận request mới, ghi sạch db.json rồi mới thoát.
let closing = false;
function graceful(sig) {
  if (closing) return;
  closing = true;
  console.log(`\nNhận ${sig} — đang tắt…`);
  shutdown();
  server.close(() => {
    try { flushDb(); } catch { /* đĩa lỗi thì thôi */ }
    process.exit(0);
  });
  // Nếu có request treo, đừng chờ mãi.
  setTimeout(() => {
    try { flushDb(); } catch { /* ignore */ }
    process.exit(0);
  }, 5000).unref();
}
process.on("SIGTERM", () => graceful("SIGTERM"));
process.on("SIGINT", () => graceful("SIGINT"));
