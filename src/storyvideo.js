import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { DATA_DIR, log } from "./store.js";
import { id } from "./util.js";
import { MEDIA_DIR } from "./revid.js";

/**
 * Dựng video cho một tập truyện, hoàn toàn trên máy, không gửi dữ liệu ra ngoài:
 *  - Lời đọc: giọng tiếng Việt "Linh" có sẵn của macOS (`say`), đọc từng câu để biết chính xác thời lượng.
 *  - Phụ đề + nền tối: vẽ bằng Pillow (src/story_frames.py), vì ffmpeg trên máy không có drawtext/libass.
 *  - Hiệu ứng: ffmpeg phủ nhiễu hạt, chớp sáng nhẹ, viền tối; nền âm là tiếng ù tự tạo (không dùng nhạc của ai).
 * Mỗi lần chỉ dựng một video (máy yếu cũng không nghẽn).
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TMP = path.join(DATA_DIR, "storyvideo-tmp");
export const VOICE = process.env.SOCIALAI_STORY_VOICE || "Linh";

function run(cmd, args, { input, timeout = 30 * 60_000 } = {}) {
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

let py = null;
/** Tìm python3 có Pillow (launchd không đọc pyenv nên thử cả đường dẫn cụ thể). */
export async function python() {
  if (py) return py;
  const home = os.homedir();
  const cands = [process.env.SOCIALAI_PYTHON, `${home}/.pyenv/shims/python3`, "/opt/homebrew/bin/python3", "/usr/local/bin/python3", "python3"].filter(Boolean);
  for (const c of cands) { try { await run(c, ["-c", "import PIL"], { timeout: 20_000 }); return (py = c); } catch { /* thử cái khác */ } }
  throw new Error("chưa có Python kèm Pillow để vẽ phụ đề (chạy: pip3 install pillow)");
}

export async function check() {
  const miss = [];
  try { await run("ffmpeg", ["-hide_banner", "-version"], { timeout: 10_000 }); } catch { miss.push("ffmpeg"); }
  try { const v = await run("say", ["-v", "?"], { timeout: 10_000 }); if (!v.includes(VOICE)) miss.push(`giọng đọc ${VOICE}`); } catch { miss.push("say (macOS)"); }
  try { await python(); } catch { miss.push("Python + Pillow"); }
  return { ok: !miss.length, missing: miss, voice: VOICE };
}

/* ------------------------------ chữ → câu ------------------------------ */

const clean = (t) => String(t).replace(/[\u{1F000}-\u{1FFFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, "").replace(/[*_#>`~|]/g, "").replace(/\s+/g, " ").trim();

/** Tách câu để đọc (mỗi câu một tệp tiếng). Câu quá dài thì cắt ở dấu phẩy. */
export function sentences(text) {
  const out = [];
  for (const para of String(text).split(/\n+/)) {
    const parts = clean(para).match(/[^.!?…]+[.!?…]*["”»)]*/g) || [];
    for (let s of parts) {
      s = s.trim();
      if (!/[\p{L}\p{N}]/u.test(s)) continue;
      while (s.split(" ").length > 40) { const cut = s.slice(0, 200).lastIndexOf(","); const i = cut > 40 ? cut + 1 : s.indexOf(" ", 150); if (i < 0) break; out.push(s.slice(0, i).trim()); s = s.slice(i).trim(); }
      if (s) out.push(s);
    }
  }
  return out;
}

/** Cắt một câu thành các dòng phụ đề ngắn (tối đa maxWords từ). */
export function subChunks(sentence, maxWords) {
  const w = sentence.split(" ").filter(Boolean);
  if (w.length <= maxWords) return [sentence];
  const n = Math.ceil(w.length / maxWords), size = Math.ceil(w.length / n), out = [];
  for (let i = 0; i < w.length; i += size) out.push(w.slice(i, i + size).join(" "));
  return out;
}

const duration = async (f) => Number((await run("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", f], { timeout: 30_000 })).trim()) || 0;

/* ------------------------------ dựng video ------------------------------ */

let chain = Promise.resolve();
/** Xếp hàng: mỗi lần dựng một video. */
export function render(opts) { const p = chain.then(() => renderNow(opts)); chain = p.catch(() => {}); return p; }

/**
 * opts: { text, title, sub, vertical, rate, seed, name }
 * Trả { url: "/media/<name>.mp4", file, duration }.
 */
async function renderNow({ text, title = "", sub = "", vertical = false, rate = 165, seed = 1, name = id("story") }) {
  const lines = sentences(text);
  if (!lines.length) throw new Error("tập truyện trống, không có gì để đọc");
  const [w, h] = vertical ? [1080, 1920] : [1920, 1080];
  const dir = path.join(TMP, id("sv"));
  fs.mkdirSync(dir, { recursive: true });
  const t0 = Date.now();
  try {
    // 1) Đọc từng câu.
    const gap = 0.35;
    await run("ffmpeg", ["-y", "-v", "error", "-f", "lavfi", "-i", "anullsrc=r=22050:cl=mono", "-t", String(gap), "-c:a", "pcm_s16le", path.join(dir, "gap.wav")]);
    const audio = [], chunks = [], durs = [];
    for (let i = 0; i < lines.length; i++) {
      const f = path.join(dir, `s${String(i).padStart(4, "0")}.wav`);
      await run("say", ["-v", VOICE, "-r", String(rate), "--data-format=LEI16@22050", "-o", f, "--", lines[i]], { timeout: 120_000 });
      const d = await duration(f);
      audio.push(f, path.join(dir, "gap.wav"));
      // Chia thời lượng câu cho các dòng phụ đề theo độ dài chữ.
      const parts = subChunks(lines[i], vertical ? 7 : 12), total = parts.reduce((t, p) => t + p.length, 0);
      parts.forEach((p, k) => { chunks.push(p); durs.push(d * (p.length / total) + (k === parts.length - 1 ? gap : 0)); });
    }
    // 2) Vẽ khung hình.
    await run(await python(), [path.join(HERE, "story_frames.py")], { input: JSON.stringify({ w, h, title, sub, chunks, out: dir, seed }), timeout: 10 * 60_000 });
    const vlist = chunks.map((_, i) => `file '${path.join(dir, `f${String(i).padStart(5, "0")}.png`)}'\nduration ${durs[i].toFixed(3)}`).join("\n") + `\nfile '${path.join(dir, `f${String(chunks.length - 1).padStart(5, "0")}.png`)}'\n`;
    fs.writeFileSync(path.join(dir, "v.txt"), vlist);
    fs.writeFileSync(path.join(dir, "a.txt"), audio.map((f) => `file '${f}'`).join("\n") + "\n");
    // 3) Ghép + hiệu ứng.
    fs.mkdirSync(MEDIA_DIR, { recursive: true });
    const file = path.join(MEDIA_DIR, `${name}.mp4`);
    const vf = `fps=24,noise=alls=9:allf=t+u,eq=eval=frame:brightness='-0.02+0.02*sin(2*PI*t/7)+if(lt(mod(t\\,13)\\,0.07)\\,0.07\\,0)',vignette=PI/4.5,format=yuv420p`;
    await run("ffmpeg", ["-y", "-v", "error",
      "-f", "concat", "-safe", "0", "-i", path.join(dir, "v.txt"),
      "-f", "concat", "-safe", "0", "-i", path.join(dir, "a.txt"),
      "-f", "lavfi", "-i", "anoisesrc=color=brown:amplitude=0.05:r=44100",
      "-f", "lavfi", "-i", "sine=frequency=46:sample_rate=44100",
      "-filter_complex", `[0:v]${vf}[v];[1:a]aresample=44100,volume=1.5,afade=t=in:d=0.6[vo];[2:a]lowpass=f=240,volume=0.55[n];[3:a]volume=0.025[s];[vo][n][s]amix=inputs=3:duration=first:normalize=0[a]`,
      "-map", "[v]", "-map", "[a]", "-c:v", "libx264", "-preset", "veryfast", "-crf", "26", "-c:a", "aac", "-b:a", "128k", "-shortest", "-movflags", "+faststart", file]);
    const dur = await duration(file);
    log("info", `Dựng video truyện ${name}: ${Math.round(dur)} giây, mất ${Math.round((Date.now() - t0) / 1000)} giây`);
    return { url: `/media/${name}.mp4`, file, duration: Math.round(dur) };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
