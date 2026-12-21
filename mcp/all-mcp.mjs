#!/usr/bin/env node
/**
 * MCP server "socialai": gộp cả 4 server (zalo, facebook, leads, workflows) vào một tiến trình,
 * cho các nơi chỉ chạy được một lệnh (Dockerfile của Glama, client chỉ cho thêm một server).
 * Liệt kê tool không cần app; gọi tool thì SocialAI phải đang chạy (npm start), xem mcp/lib.mjs.
 */
import { isMain, serve } from "./lib.mjs";
import { SERVER as zalo } from "./zalo-mcp.mjs";
import { SERVER as facebook } from "./facebook-mcp.mjs";
import { SERVER as leads } from "./leads-mcp.mjs";
import { SERVER as workflows } from "./workflows-mcp.mjs";

const PARTS = [zalo, facebook, leads, workflows];

export const SERVER = {
  name: "socialai",
  version: "1.0.0",
  instructions: PARTS.map((p) => p.instructions).join("\n\n"),
  tools: PARTS.flatMap((p) => p.tools),
};

if (isMain(import.meta.url)) serve(SERVER);
