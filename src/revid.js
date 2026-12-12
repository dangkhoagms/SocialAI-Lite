// Compatibility adapter: direct OpenAI API, local Codex CLI (ChatGPT login) or local Claude Code CLI (Claude login).
import "./network-policy.js";
import { codexChat, DEFAULT_MODEL } from "./codex.js";
import { claudeChat, DEFAULT_CLAUDE_MODEL } from "./claude.js";
import fs from "node:fs";
import path from "node:path";
import { DATA_DIR, getDb } from "./store.js";
export const MEDIA_DIR = path.join(DATA_DIR, "media");
export const BASE = "https://api.openai.com/v1";
export function creds() {
  const s = getDb().settings;
  return { key: (s.openaiApiKey || process.env.OPENAI_API_KEY || "").trim(), base: BASE,
    keySource: s.openaiApiKey ? "cài đặt local" : process.env.OPENAI_API_KEY ? "OPENAI_API_KEY" : "" };
}
export function provider() { const p = getDb().settings.aiProvider; return p === "codex" || p === "claude" ? p : "openai"; }
export function configuredModel() {
  const s = getDb().settings;
  if (provider() === "codex") return String(s.codexModel || DEFAULT_MODEL).trim();
  if (provider() === "claude") return String(s.claudeModel || DEFAULT_CLAUDE_MODEL).trim();
  return String(s.openaiModel || process.env.OPENAI_MODEL || "").trim();
}
/** Chỉ OpenAI cần API key; Codex và Claude dùng đăng nhập trên máy. */
export function needsKey() { return provider() === "openai" && !creds().key; }
export async function chat(messages, model) {
  if (provider() === "codex") return codexChat(messages, configuredModel());
  if (provider() === "claude") return claudeChat(messages, /^claude-/.test(String(model || "")) ? model : configuredModel());
  const {key} = creds();
  if (!key) throw new Error("Chưa có OpenAI API key. Nhập trong Thiết lập hoặc OPENAI_API_KEY.");
  model = model || configuredModel();
  if (!model) throw new Error("Chưa chọn OpenAI model. Nhập model trong Thiết lập hoặc OPENAI_MODEL.");
  const response = await fetch(BASE + "/chat/completions", {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(180000),
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ model, messages, store: false }),
  });
  const j = await response.json().catch(() => ({}));
  if (!response.ok) {
    const detail = String(j.error?.message || "Request failed").split(key).join("[redacted]");
    throw new Error(`OpenAI HTTP ${response.status}: ${detail}`);
  }
  const text = j.choices?.[0]?.message?.content;
  if (typeof text !== "string") throw new Error("OpenAI returned no text response");
  return { text, model, usage: j.usage || null, credits: null, balance: null };
}
export function unsupported() { throw new Error("Chức năng này phụ thuộc dịch vụ cũ và đã tắt trong SocialAI; không gửi dữ liệu ra ngoài."); }
export const api = async () => unsupported();
export const generateImage = async () => unsupported();
export const generateVideo = async () => unsupported();
export const upload = async () => unsupported();
export const balance = async () => null;
export const chatModels = async () => configuredModel() ? [{ id: configuredModel() }] : [];
export const models = chatModels;
export const gateways = async () => ({ provider: provider(), base: BASE, hasKey: !!creds().key, model: configuredModel(), vendorBlocked: true });
export function mediaToAttachment(mediaId) {
  if (!/^[\w.-]+$/.test(mediaId)) throw new Error("Invalid media ID");
  const f = path.join(MEDIA_DIR, mediaId);
  const ext = path.extname(f).slice(1);
  const type = ext === "mp4" ? "video/mp4" : `image/${ext === "jpg" ? "jpeg" : ext}`;
  return { name: mediaId, type, dataUrl: `data:${type};base64,${fs.readFileSync(f).toString("base64")}` };
}
