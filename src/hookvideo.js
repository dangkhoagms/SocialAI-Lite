import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { DATA_DIR, log } from "./store.js";
import { id } from "./util.js";
import { MEDIA_DIR } from "./revid.js";
import { python } from "./storyvideo.js";

/**
 * Mẫu video "hook trên nền clip" (Reels dọc), dựng hoàn toàn trên máy:
 *  - Một cảnh (chỉ có câu hook): dài theo cài đặt (mặc định 10 giây).
 *  - Nhiều cảnh: hook (3 giây) → từng ý (3–5 giây/ý, có nhãn 1/3, 2/3…) → câu kết (3 giây); mỗi cảnh một clip nền.
 *  - Nền: lấy LẦN LƯỢT clip trong thư mục clip của bạn (không trùng tới khi dùng hết thì quay vòng).
 *  - Chữ: vẽ bằng Pillow (src/hook_overlay.py), tên Page nhỏ ở dưới.
 *  - Nhạc: lấy lần lượt trong thư mục nhạc (không có thì để tiếng gốc của clip bị tắt → im lặng).
 * Chỉ dùng clip/nhạc bạn tự quay hoặc có quyền dùng.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TMP = path.join(DATA_DIR, "hookvideo-tmp");
export const VIDEO_RE = /\.(mp4|mov|m4v)$/i;
export const AUDIO_RE = /\.(mp3|m4a|aac|wav)$/i;
export const SECONDS = { min: 5, max: 30, def: 10 };

function run(cmd, args, { input, timeout = 10 * 60_000 } = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: ["pipe", "pipe", "pipe"] });
    let out = "", err = "";
    const t = setTimeout(() => p.kill("SIGKILL"), timeout);
    p.stdout.on("data", (c) => { out += c; });
    p.stderr.on("data", (c) => { err = (err + c).slice(-4000); });
    p.on("error", (e) => { clearTimeout(t); reject(e); });
    p.on("close", (code) => { clearTimeout(t); code === 0 ? resolve(out) : reject(new Error(`${path.basename(cmd)} lỗi (${code}): ${err.trim().split("\n").slice(-3).join(" ")}`)); });
    if (input !== undefined) p.stdin.end(input); else p.stdin.end();
  });
}

/** "~/Desktop/clip" → đường dẫn tuyệt đối. */
export const expandDir = (d) => { const s = String(d || "").trim(); return s ? path.resolve(s.replace(/^~(?=$|\/)/, os.homedir())) : ""; };

/** Các file hợp lệ trong thư mục (không vào thư mục con, bỏ file ẩn), xếp theo tên. */
export function listFiles(dir, re) {
  const d = expandDir(dir);
  if (!d) return [];
  let names;
  try { names = fs.readdirSync(d, { withFileTypes: true }); } catch (e) { throw new Error(`không mở được thư mục ${d} (${e.code === "EPERM" || e.code === "EACCES" ? "macOS chưa cho app đọc thư mục này" : e.code || e.message})`); }
  return names.filter((x) => x.isFile() && !x.name.startsWith(".") && re.test(x.name)).map((x) => x.name)
    .sort((a, b) => a.localeCompare(b, "vi", { numeric: true }));
}

/**
 * Chọn file kế tiếp chưa dùng. used = danh sách tên đã dùng trong vòng hiện tại.
 * Dùng hết thì bắt đầu vòng mới. Trả { name, used, reset }.
 */
export function pickNext(files, used = []) {
  if (!files.length) return { name: "", used, reset: false };
  const seen = new Set(used.filter((x) => files.includes(x)));
  const left = files.filter((x) => !seen.has(x));
  if (!left.length) return { name: files[0], used: [files[0]], reset: true };
  return { name: left[0], used: [...seen, left[0]], reset: false };
}

/** Chọn n file liên tiếp chưa dùng (thư mục ít file hơn n thì cho lặp trong cùng video). */
export function pickMany(files, used = [], n = 1) {
  const names = [];
  let u = used, reset = false;
  for (let i = 0; i < n && files.length; i++) {
    const r = pickNext(files, u);
    names.push(r.name); u = r.used; reset ||= r.reset;
  }
  return { names, used: u, reset };
}

export const MAX_POINTS = 4;
/** Thời lượng từng cảnh (giây): hook 3, ý 3–5 tuỳ độ dài, kết 3. Chỉ có hook thì theo cài đặt. */
export function slideSeconds(slides, single = SECONDS.def) {
  if (slides.length === 1) return [Math.min(SECONDS.max, Math.max(SECONDS.min, Math.round(Number(single) || SECONDS.def)))];
  return slides.map((x) => x.kind === "point" ? Math.min(5, Math.max(3, 1.6 + x.text.split(/\s+/).length * 0.28)) : 3).map((x) => Math.round(x * 10) / 10);
}

const EMOJI = /[\u{1F000}-\u{1FFFF}\u{2600}-\u{27BF}\u{FE0F}\u{200D}]/gu;
const HOOK_LINE = /^\s*(?:hook(?:\s*video)?|câu\s*hook)\s*[:：]\s*(.+)$/im;
const IDEA_LINE = /^\s*ý\s*tưởng\s*quay\s*[:：].*$/gim;

/** Câu hook cho video: dòng "Hook video: …" nếu AI đã viết, không thì câu đầu của caption. */
export function hookFromText(text) {
  const t = String(text || "");
  const m = t.match(HOOK_LINE);
  let s = m ? m[1] : t.replace(IDEA_LINE, "").split(/\n+/).map((x) => x.trim()).find((x) => /[\p{L}\p{N}]/u.test(x.replace(/#\S+/g, ""))) || "";
  s = s.replace(EMOJI, "").replace(/#\S+/g, "").replace(/[*_`~>|]/g, "").replace(/^["“'\s]+|["”'\s]+$/g, "").replace(/\s+/g, " ").trim();
  if (!m) s = (s.match(/^.+?[.!?…](?=\s|$)/)?.[0] || s).trim();
  return s.length > 120 ? `${s.slice(0, 117).replace(/\s+\S*$/, "")}…` : s;
}

const SCENE_LINE = /^\s*(?:cảnh|ý)\s*(?:\d+)?\s*[:：]\s*(.+)$/gim;
const OUTRO_LINE = /^\s*(?:kết(?:\s*video)?)\s*[:：]\s*(.+)$/im;
const clean = (s) => String(s || "").replace(EMOJI, "").replace(/#\S+/g, "").replace(/[*_`~>|]/g, "").replace(/^["“'\s]+|["”'\s]+$/g, "").replace(/\s+/g, " ").trim().slice(0, 140);

/**
 * Kịch bản video từ caption AI viết: "Hook video: …", các dòng "Cảnh: …", "Kết video: …".
 * Hoặc từ chữ tự nhập: dòng đầu là hook, các dòng sau là từng ý, dòng bắt đầu "Kết:" là câu kết.
 * Trả mảng cảnh [{ text, kind: "hook"|"point"|"outro" }].
 */
export function parseScript(text, { typed = false } = {}) {
  const t = String(text || "");
  if (typed) {
    const lines = t.split(/\n+/).map((x) => x.trim()).filter(Boolean);
    if (!lines.length) return [];
    const outro = lines.slice(1).find((x) => OUTRO_LINE.test(x));
    const pts = lines.slice(1).filter((x) => x !== outro).map((x) => clean(x.replace(/^\s*(?:cảnh|ý)\s*(?:\d+)?\s*[:：]\s*/i, ""))).filter(Boolean).slice(0, MAX_POINTS);
    return [{ text: clean(lines[0]), kind: "hook" }, ...pts.map((x) => ({ text: x, kind: "point" })), ...(outro ? [{ text: clean(outro.match(OUTRO_LINE)[1]), kind: "outro" }] : [])].filter((x) => x.text);
  }
  const hook = hookFromText(t);
  const pts = [...t.matchAll(SCENE_LINE)].map((m) => clean(m[1])).filter(Boolean).slice(0, MAX_POINTS);
  const outro = pts.length ? clean(t.match(OUTRO_LINE)?.[1]) : "";
  return [{ text: hook, kind: "hook" }, ...pts.map((x) => ({ text: x, kind: "point" })), ...(outro ? [{ text: outro, kind: "outro" }] : [])].filter((x) => x.text);
}

/** Ghi chú nội bộ không bao giờ được lên Facebook: "Ý tưởng quay:" và "Hook video:" (giữ nguyên mọi dòng khác). */
export function stripNotes(text) {
  return String(text || "").replace(HOOK_LINE, "").replace(IDEA_LINE, "").replace(/[ \t]+$/gm, "").replace(/\n{3,}/g, "\n\n").trim();
}

/** Bỏ các dòng kịch bản video ("Hook video:", "Cảnh:", "Kết video:", "Ý tưởng quay:") khỏi caption trước khi đăng. */
export function stripHookLines(text) {
  return String(text || "").replace(HOOK_LINE, "").replace(SCENE_LINE, "").replace(OUTRO_LINE, "").replace(IDEA_LINE, "").replace(/\n{3,}/g, "\n\n").trim();
}

export async function check() {
  const miss = [];
  try { await run("ffmpeg", ["-hide_banner", "-version"], { timeout: 10_000 }); } catch { miss.push("ffmpeg"); }
  try { await python(); } catch { miss.push("Python + Pillow"); }
  return { ok: !miss.length, missing: miss };
}

let chain = Promise.resolve();
/** Xếp hàng: mỗi lần dựng một video. */
export function render(opts) { const p = chain.then(() => renderNow(opts)); chain = p.catch(() => {}); return p; }

/**
 * opts: { slides: [{text, kind}] (hoặc hook), clips: [đường dẫn] (hoặc clip), music, seconds (khi chỉ 1 cảnh), brand, name }
 * Trả { url: "/media/<name>.mp4", file, seconds }.
 */
async function renderNow({ slides, hook, clips, clip, music = "", seconds = SECONDS.def, brand = "", name = id("hook") }) {
  slides = (slides?.length ? slides : [{ text: String(hook || ""), kind: "hook" }]).map((x) => ({ text: String(x.text || "").trim(), kind: x.kind || "hook" })).filter((x) => x.text);
  if (!slides.length) throw new Error("chưa có câu hook để đưa lên video");
  clips = (clips?.length ? clips : [clip]).filter(Boolean);
  if (!clips.length || clips.some((c) => !fs.existsSync(c))) throw new Error("không thấy clip nền");
  const durs = slideSeconds(slides, seconds);
  const total = Math.round(durs.reduce((a, b) => a + b, 0) * 10) / 10;
  const [w, h] = [1080, 1920];
  const dir = path.join(TMP, id("hv"));
  fs.mkdirSync(dir, { recursive: true });
  const t0 = Date.now();
  try {
    await run(await python(), [path.join(HERE, "hook_overlay.py")], { input: JSON.stringify({ w, h, slides, brand, out_dir: dir }), timeout: 60_000 });
    fs.mkdirSync(MEDIA_DIR, { recursive: true });
    const file = path.join(MEDIA_DIR, `${name}.mp4`);
    const inputs = [], parts = [];
    slides.forEach((_, i) => {
      const d = String(durs[i]);
      inputs.push("-stream_loop", "-1", "-t", d, "-i", clips[i % clips.length], "-loop", "1", "-t", d, "-i", path.join(dir, `ov${i}.png`));
      parts.push(`[${2 * i}:v]scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h},setsar=1,fps=30,setpts=PTS-STARTPTS[b${i}];` +
        `[${2 * i + 1}:v]format=rgba,fade=t=in:st=0:d=0.3:alpha=1,setpts=PTS-STARTPTS[o${i}];` +
        `[b${i}][o${i}]overlay=0:0:format=auto,format=yuv420p[s${i}]`);
    });
    const a = 2 * slides.length;
    const audioIn = music && fs.existsSync(music) ? ["-stream_loop", "-1", "-i", music] : ["-f", "lavfi", "-i", "anullsrc=r=44100:cl=stereo"];
    const fadeOut = Math.max(0, total - 1);
    await run("ffmpeg", ["-y", "-v", "error", ...inputs, ...audioIn,
      "-filter_complex",
      `${parts.join(";")};${slides.map((_, i) => `[s${i}]`).join("")}concat=n=${slides.length}:v=1:a=0[v];` +
      `[${a}:a]aresample=44100,volume=0.85,afade=t=in:d=0.3,afade=t=out:st=${fadeOut}:d=1[aout]`,
      "-map", "[v]", "-map", "[aout]", "-t", String(total),
      "-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", file]);
    log("info", `Dựng video hook ${name}: ${slides.length} cảnh, ${total} giây, mất ${Math.round((Date.now() - t0) / 1000)} giây`);
    return { url: `/media/${name}.mp4`, file, seconds: total };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
