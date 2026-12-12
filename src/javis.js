import { getDb, saveDb, log } from "./store.js";
import { id, nowIso } from "./util.js";
import * as revid from "./revid.js";
import { agentSettings, checkQuota, useQuota } from "./agent.js";
import { sendToItem } from "./inbox.js";

/**
 * Phần Javis gộp vào Social: Bộ não (ghi chú + kỹ năng), Viết content,
 * Chatbot thử, Remarketing. Mọi lượt AI đi qua revid.js → https://api.openai.com/v1.
 */
const SKILLS = [
  { id: "sk_fb_post", name: "Bài Facebook bán hàng", desc: "Hook → vấn đề → giải pháp → kêu gọi", prompt: "Viết một bài Facebook bán hàng 120–200 chữ: câu mở gây chú ý, nêu nỗi đau khách, giải pháp, 3 gạch đầu dòng lợi ích, lời kêu gọi nhắn tin. Thêm 3–5 hashtag." },
  { id: "sk_tiktok", name: "Kịch bản TikTok 30s", desc: "Hook 3 giây + 4 cảnh", prompt: "Viết kịch bản video TikTok 30 giây: hook 3 giây đầu, 4 cảnh (lời thoại + hình gợi ý), câu chốt. Trình bày dạng danh sách cảnh." },
  { id: "sk_zalo_msg", name: "Tin nhắn Zalo chăm khách", desc: "Ngắn, thân mật, 2–3 câu", prompt: "Viết tin nhắn Zalo 2–3 câu, thân mật, gọi tên khách, nhắc lại nhu cầu của họ và mời trao đổi tiếp. Không spam, không viết hoa toàn bộ." },
  { id: "sk_reply_cmt", name: "Trả lời bình luận", desc: "Lịch sự, mời inbox", prompt: "Viết câu trả lời bình luận 1–2 câu, cảm ơn, trả lời đúng câu hỏi nếu có thông tin, mời khách nhắn tin để được tư vấn." },
  { id: "sk_caption", name: "Caption ngắn + hashtag", desc: "1–2 câu kèm hashtag", prompt: "Viết caption 1–2 câu cuốn hút kèm 5 hashtag liên quan." },
];

function db() {
  const d = getDb();
  d.brain ||= {};
  d.brain.notes ||= [];
  d.brain.skills ||= [];
  d.brain.chatbot ||= { autoSuggest: false, persona: "" };
  d.brain.writes ||= [];
  d.remarketing ||= { runs: [], sentAt: {} };
  return d;
}

export function brain() {
  const b = db().brain;
  return { notes: b.notes, skills: [...SKILLS.map((s) => ({ ...s, builtin: true })), ...b.skills], chatbot: b.chatbot, brief: agentSettings().brief, model: agentSettings().model, writes: b.writes.slice(0, 30) };
}

export function context() {
  const b = db().brain;
  const parts = [];
  if (agentSettings().brief) parts.push(agentSettings().brief);
  const biz = b.business || {};
  const BIZ = [["name", "Doanh nghiệp"], ["industry", "Ngành"], ["products", "Sản phẩm/dịch vụ"], ["audience", "Khách hàng"], ["usp", "Điểm khác biệt"], ["tone", "Giọng thương hiệu"], ["avoid", "Tránh nói"]];
  const bl = BIZ.filter(([k]) => biz[k]).map(([k, t]) => `${t}: ${biz[k]}`);
  if (bl.length) parts.push("# Hồ sơ doanh nghiệp\n" + bl.join("\n"));
  if (b.chatbot.persona) parts.push("Cách xưng hô/giọng: " + b.chatbot.persona);
  for (const n of b.notes) parts.push(`# ${n.title}\n${n.content}`);
  return parts.join("\n\n").slice(0, 8000);
}

export function saveNote({ id: nid, title, content }) {
  const b = db().brain;
  title = String(title || "").trim().slice(0, 120);
  content = String(content || "").trim().slice(0, 6000);
  if (!title || !content) throw new Error("cần tiêu đề và nội dung");
  let n = nid && b.notes.find((x) => x.id === nid);
  if (n) Object.assign(n, { title, content, at: nowIso() });
  else b.notes.unshift((n = { id: id("note"), title, content, at: nowIso() }));
  saveDb();
  return n;
}
export function deleteNote(nid) { const b = db().brain; b.notes = b.notes.filter((x) => x.id !== nid); saveDb(); return { ok: true }; }

export function saveSkill({ id: sid, name, desc, prompt }) {
  const b = db().brain;
  name = String(name || "").trim().slice(0, 80);
  prompt = String(prompt || "").trim().slice(0, 3000);
  if (!name || !prompt) throw new Error("cần tên và hướng dẫn cho kỹ năng");
  if (SKILLS.some((x) => x.id === sid)) throw new Error("kỹ năng có sẵn không sửa được — hãy tạo bản mới");
  let s = sid && b.skills.find((x) => x.id === sid);
  if (s) Object.assign(s, { name, desc: String(desc || ""), prompt });
  else b.skills.push((s = { id: id("sk"), name, desc: String(desc || ""), prompt }));
  saveDb();
  return s;
}
export function deleteSkill(sid) { const b = db().brain; b.skills = b.skills.filter((x) => x.id !== sid); saveDb(); return { ok: true }; }

export function saveChatbot(patch) {
  const c = db().brain.chatbot;
  if (patch.autoSuggest !== undefined) c.autoSuggest = !!patch.autoSuggest;
  if (patch.persona !== undefined) c.persona = String(patch.persona).slice(0, 1000);
  saveDb();
  return c;
}

export async function ai(messages) {
  checkQuota(null, 0, 1);
  const M = await import("./models.js");
  const r = await revid.chat(messages, await M.resolveChat(agentSettings().model));
  useQuota(null, 0, r.credits);
  return r;
}

export async function write({ skillId, topic, extra }) {
  topic = String(topic || "").trim();
  if (!topic) throw new Error("nhập chủ đề cần viết");
  const sk = brain().skills.find((s) => s.id === skillId) || SKILLS[0];
  const ctx = context();
  const { text, credits } = await ai([
    { role: "system", content: `Bạn là người viết content tiếng Việt cho mạng xã hội. ${sk.prompt}\nKhông bịa giá, số liệu hay cam kết không có trong thông tin doanh nghiệp. Chỉ trả về nội dung.${ctx ? "\n\nThông tin doanh nghiệp:\n" + ctx : ""}` },
    { role: "user", content: topic + (extra ? `\nYêu cầu thêm: ${extra}` : "") },
  ]);
  const w = { id: id("w"), skill: sk.name, topic, text: String(text).trim(), credits, at: nowIso() };
  db().brain.writes.unshift(w);
  db().brain.writes.length = Math.min(db().brain.writes.length, 100);
  saveDb();
  return w;
}

export async function chatTest({ messages }) {
  const msgs = (Array.isArray(messages) ? messages : []).slice(-12).map((m) => ({ role: m.role === "assistant" ? "assistant" : "user", content: String(m.content || "").slice(0, 2000) }));
  if (!msgs.length) throw new Error("chưa có tin nhắn");
  const ctx = context();
  const { text, credits } = await ai([{ role: "system", content: `Bạn là chatbot chăm sóc khách hàng, trả lời tiếng Việt 1–3 câu, chỉ dựa vào thông tin doanh nghiệp; không biết thì mời khách để lại câu hỏi cho nhân viên.${ctx ? "\n\nThông tin doanh nghiệp:\n" + ctx : ""}` }, ...msgs]);
  return { text: String(text).trim(), credits };
}

/* ------------------------------ Remarketing ------------------------------ */

const custKey = (it) => `${it.accountId}:${it.threadId || it.author || it.key}`;

export function audience({ days = 0, platform = "" } = {}) {
  const d = db();
  const map = new Map();
  for (const it of d.inbox || []) {
    if (it.fromMe) continue;
    if (platform && it.platform !== platform) continue;
    const k = custKey(it);
    const at = it.at || it.createdAt;
    const c = map.get(k) || { key: k, name: it.author || "Khách", platform: it.platform, accountId: it.accountId, kind: it.kind, count: 0, lastAt: null, lastText: "", itemId: null, replied: false };
    c.count++;
    if (it.reply) c.replied = true;
    if (!c.lastAt || Date.parse(at) > Date.parse(c.lastAt)) Object.assign(c, { lastAt: at, lastText: it.text, itemId: it.id });
    map.set(k, c);
  }
  const now = Date.now();
  const acc = Object.fromEntries((d.accounts || []).map((a) => [a.id, a.label || a.id]));
  return [...map.values()]
    .map((c) => ({ ...c, account: acc[c.accountId] || c.accountId, idleDays: Math.floor((now - Date.parse(c.lastAt)) / 86400000), lastRemarketAt: d.remarketing.sentAt[c.key] || null }))
    .filter((c) => c.idleDays >= Number(days || 0))
    .sort((a, b) => Date.parse(b.lastAt) - Date.parse(a.lastAt));
}

const fill = (tpl, c) => tpl.replace(/\{ten\}/gi, c.name.split(" ").slice(-1)[0] || c.name).replace(/\{tin_cu\}/gi, c.lastText.slice(0, 80));

export async function preview({ keys, template, useAi }) {
  const list = audience().filter((c) => keys.includes(c.key)).slice(0, 3);
  const out = [];
  for (const c of list) out.push({ key: c.key, name: c.name, text: useAi ? await personalize(c, template) : fill(template, c) });
  return out;
}

async function personalize(c, template) {
  const { text } = await ai([
    { role: "system", content: `Viết lại tin nhắn chăm sóc lại khách cho tự nhiên, cá nhân hoá theo tin cũ của khách. Tiếng Việt, 2–3 câu, không spam, không bịa ưu đãi.${context() ? "\nThông tin doanh nghiệp:\n" + context() : ""}` },
    { role: "user", content: `Tên khách: ${c.name}\nTin cũ của khách: ${c.lastText}\nMẫu tin: ${fill(template, c)}` },
  ]);
  return String(text).trim();
}

export function runs() { return db().remarketing.runs.slice(0, 20); }

export function startRun({ keys, template, useAi, gapSec = 45 }) {
  template = String(template || "").trim();
  if (!template) throw new Error("nhập mẫu tin nhắn");
  const targets = audience().filter((c) => (keys || []).includes(c.key));
  if (!targets.length) throw new Error("chưa chọn khách nào");
  if (targets.length > 50) throw new Error("tối đa 50 khách mỗi lượt để tránh bị khoá tài khoản");
  const run = { id: id("rm"), status: "running", total: targets.length, sent: 0, failed: 0, template, useAi: !!useAi, at: nowIso(), log: [] };
  db().remarketing.runs.unshift(run);
  saveDb();
  (async () => {
    for (const c of targets) {
      if (run.status !== "running") break;
      try {
        const it = db().inbox.find((x) => x.id === c.itemId);
        if (!it) throw new Error("không còn tin gốc");
        const text = useAi ? await personalize(c, template) : fill(template, c);
        await sendToItem(it, text);
        db().remarketing.sentAt[c.key] = nowIso();
        run.sent++;
        run.log.push({ name: c.name, ok: true, text });
        import("./studio.js").then((m) => m.emit("remarketing.sent", { name: c.name, text })).catch(() => {});
      } catch (e) {
        run.failed++;
        run.log.push({ name: c.name, ok: false, error: e.message });
      }
      saveDb();
      await new Promise((s) => setTimeout(s, (Number(gapSec) || 45) * 1000 * (0.8 + Math.random() * 0.4)));
    }
    if (run.status === "running") run.status = "done";
    saveDb();
    log("info", `Remarketing ${run.id}: gửi ${run.sent}/${run.total}, lỗi ${run.failed}`);
  })();
  return run;
}
export function stopRun(rid) { const r = db().remarketing.runs.find((x) => x.id === rid); if (r && r.status === "running") r.status = "stopped"; saveDb(); return r; }
