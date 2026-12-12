import { configuredModel, unsupported, provider } from "./revid.js";
import { CLAUDE_MODELS } from "./claude.js";
const VENDOR = { codex: "Codex (ChatGPT)", claude: "Claude", openai: "OpenAI" };
export async function catalog() {
 const model = configuredModel();
 const row = (id, name) => ({ id, name: name || id, vendor: VENDOR[provider()], available:true, free:false, turnCredits:null, inPerM:null, outPerM:null });
 // Claude: liệt kê các model để chọn riêng cho từng chiến dịch/trợ lý.
 const chat = provider() === "claude" ? [row(model, CLAUDE_MODELS.find((m) => m.id === model)?.name), ...CLAUDE_MODELS.filter((m) => m.id !== model).map((m) => row(m.id, m.name))] : model ? [row(model)] : [];
 return { chat,
   image:[], video:[], balance:null, balanceVnd:null, vndPerCredit:null, errors:[], limits:{}, fetchedAt:new Date().toISOString() };
}
export const status = () => ({ cached:false, stale:false, error:null, provider:provider() });
export const defaults = async () => ({ chat:configuredModel() || null, chatFree:false, image:null, video:null, videoDuration:null });
export async function resolveChat(preferred) {
 // Model của chiến dịch chỉ dùng được khi cùng nhà cung cấp; khác thì theo model đã cấu hình.
 const model = provider() === "codex" ? configuredModel() : provider() === "claude" ? (/^claude-/.test(String(preferred || "")) ? preferred : configuredModel()) : preferred || configuredModel();
 if (!model) throw new Error("Chưa chọn OpenAI model trong Thiết lập.");
 return model;
}
export const matchChat = resolveChat;
export const cheapestPaidChat = async () => configuredModel() || null;
export const matchImage = async () => unsupported();
export const matchVideo = async () => unsupported();
export const priceImage = async () => unsupported();
export const priceVideo = async () => unsupported();
export const estimateChat = async () => null;
export const assertAffordable = async () => ({ ok:true, unknown:true, balance:null });
export const priceTable = async (kind) => kind === "chat" ? (await catalog()).chat.map(m => ({...m,label:"Theo tài khoản OpenAI; chưa ước tính chi phí"})) : [];
export const suggest = async (kind = "chat") => priceTable(kind);
export const noteFreeTierExhausted = () => {};
export const freeTierExhausted = () => false;
export const clearFreeTierExhausted = () => {};
