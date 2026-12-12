import { getDb, saveDb, log } from "./store.js";
import { id, nowIso } from "./util.js";
import * as revid from "./revid.js";

/** Studio (ảnh/video AI) + Tích hợp (webhook). Mọi lượt tạo đi qua revid.js → api.openai.com/v1. */
function db() {
  const d = getDb();
  d.studio ||= [];
  d.hooks ||= [];
  return d;
}

/**
 * Danh mục model cho Studio — dùng chung src/models.js (một nguồn duy nhất,
 * đọc live + có snapshot dự phòng), không tự fetch riêng nữa.
 */
export async function catalog() {
  const M = await import("./models.js");
  const c = await M.catalog();
  return {
    image: c.image.filter((m) => m.available).map((m) => ({ id: m.id, name: m.name, credits: m.credits, creditsMax: m.creditsMax, vnd: m.vnd, refs: m.refs, sizes: m.sizes })),
    video: c.video.map((m) => ({ id: m.id, name: m.name, options: m.options, durations: m.durations, resolutions: m.resolutions, minCredits: m.minCredits })),
    vndPerCredit: c.vndPerCredit,
    balance: c.balance,
    stale: c.errors.length > 0,
  };
}

export const list = () => db().studio.slice(0, 40);

export function create({ kind = "image", prompt, model, aspect_ratio, duration, img_url }) {
  prompt = String(prompt || "").trim();
  if (!prompt) throw new Error("hãy nhập mô tả");
  const d = db();
  const j = { id: id("st"), kind, prompt, model, aspect_ratio, duration, status: "queued", createdAt: nowIso() };
  d.studio.unshift(j); d.studio.length = Math.min(d.studio.length, 100); saveDb();
  (async () => {
    try {
      const fn = kind === "video" ? revid.generateVideo : revid.generateImage;
      j.status = "running";
      const r = await fn({ prompt, model, aspect_ratio, duration, img_url });
      Object.assign(j, { status: "done", url: r.url, mediaId: r.mediaId, jobId: r.jobId, model: r.model, credits: r.credits ?? null, duration: r.duration ?? duration, doneAt: nowIso() });
      emit("studio.done", { kind, prompt, url: r.url }).catch(() => {});
    } catch (e) { Object.assign(j, { status: "error", error: e.message }); log("error", `Studio: ${e.message}`); }
    saveDb();
  })();
  return j;
}
export function remove(sid) { const d = db(); d.studio = d.studio.filter((x) => x.id !== sid || x.status === "running"); saveDb(); return { ok: true }; }

/* ------------------------------- webhook ------------------------------- */
export const EVENTS = ["inbox.new", "remarketing.sent", "studio.done"];
export const hooks = () => db().hooks;
export function saveHook({ id: hid, url, events, active = true }) {
  if (!/^https?:\/\//.test(url || "")) throw new Error("URL phải bắt đầu bằng http:// hoặc https://");
  const d = db();
  let h = hid && d.hooks.find((x) => x.id === hid);
  if (!h) { h = { id: id("hk"), createdAt: nowIso() }; d.hooks.push(h); }
  Object.assign(h, { url, events: (events || EVENTS).filter((e) => EVENTS.includes(e)), active });
  saveDb(); return h;
}
export function deleteHook(hid) { const d = db(); d.hooks = d.hooks.filter((x) => x.id !== hid); saveDb(); return { ok: true }; }
export async function emit(event, data) {
  for (const h of db().hooks.filter((h) => h.active && h.events.includes(event))) {
    try {
      const r = await fetch(h.url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ event, at: nowIso(), data }), signal: AbortSignal.timeout(10_000) });
      Object.assign(h, { lastAt: nowIso(), lastStatus: r.status });
    } catch (e) { Object.assign(h, { lastAt: nowIso(), lastStatus: e.message.slice(0, 80) }); }
    saveDb();
  }
}
export const testHook = async (hid) => { const h = db().hooks.find((x) => x.id === hid); if (!h) throw new Error("không thấy webhook");   const r = await fetch(h.url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ event: "test", at: nowIso() }), signal: AbortSignal.timeout(10_000) }).then((r) => r.status, (e) => e.message);
  Object.assign(h, { lastAt: nowIso(), lastStatus: r }); saveDb(); return h; };

/** Nhận ảnh từ máy (dataUrl) hoặc media đã tạo (mediaId), đẩy lên revidapi, trả URL. */
export async function uploadRef({ dataUrl, mediaId }) {
  const fs = await import("node:fs"), path = await import("node:path");
  if (mediaId) {
    if (!/^[\w.-]+$/.test(mediaId)) throw new Error("media không hợp lệ");
    const f = path.join(process.cwd(), "data", "media", mediaId);
    const ext = path.extname(f).slice(1);
    return { url: await revid.upload(fs.readFileSync(f), ext === "mp4" ? "video/mp4" : `image/${ext === "jpg" ? "jpeg" : ext}`) };
  }
  const m = /^data:([\w/+.-]+);base64,(.+)$/.exec(dataUrl || "");
  if (!m) throw new Error("file không hợp lệ");
  return { url: await revid.upload(Buffer.from(m[2], "base64"), m[1]) };
}
