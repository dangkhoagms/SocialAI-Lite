/**
 * "Hôm nay nên làm gì" cho kênh YouTube: chỉ tính toán từ số liệu đã đồng bộ, không gọi mạng.
 */
const DAY = 86400_000;
export const GOAL = 1000;
const ANIMALS = ["hà mã", "đà điểu", "lạc đà", "gõ kiến", "cá voi", "cá heo", "cá mập", "cá sấu", "cá vàng", "cá hồi", "cá", "voi", "capybara", "rùa", "sứa", "mèo", "gấu", "chó", "nhện", "sói", "cú mèo", "bò tót", "bò", "komodo", "rồng komodo", "chim", "khỉ", "hổ", "sư tử", "báo", "rắn", "ếch", "muỗi", "gà", "vịt", "ong", "kiến", "bướm", "hươu", "nai", "ngựa", "lợn", "heo", "chuột", "thỏ", "dơi", "cánh cụt", "hải ly", "tê giác", "tê tê", "bạch tuộc", "mực", "cua", "tôm", "khủng long", "ngựa vằn", "linh dương", "chồn", "lửng", "cáo", "hải cẩu", "đại bàng", "tắc kè", "con vật", "loài vật", "động vật"].sort((a, b) => b.length - a.length);
// Từ dễ nhầm với nghĩa khác: "bò", "mực", "kiến" (kiến thức), "cá" (cá nhân), "báo", "voi" trong "cá voi" đã được khớp dài trước.
const NOT = /kiến thức|ý kiến|cá nhân|cá cược|báo cáo|thông báo|báo chí|cảnh báo|gà hay trứng|muỗi gấp|thế giới con người/g;
// Từ chung chung: chỉ dùng khi tiêu đề không nhắc loài cụ thể ("chim gõ kiến" → gõ kiến).
const WEAK = new Set(["chim", "cá", "con vật", "loài vật", "động vật"]);
/**
 * Con vật chính của tiêu đề: ưu tiên loài đứng sau "về"/"loài" ("Sự thật về gấu: bỏ lại cá hồi" → gấu),
 * rồi loài nhắc tới trước; cùng chỗ thì lấy cụm dài hơn ("cá voi" chứ không phải "cá").
 */
export function animalOf(title = "") {
  const t = ` ${String(title).toLowerCase().normalize("NFC").replace(/#\S+/g, " ").replace(NOT, " ").replace(/[^\p{L}\p{N}]+/gu, " ")} `;
  const hits = ANIMALS.map((a) => ({ a, i: t.indexOf(` ${a} `) })).filter((h) => h.i >= 0)
    .map((h) => ({ ...h, weak: WEAK.has(h.a), topic: / (về|về loài|loài)$/.test(t.slice(0, h.i)) }));
  hits.sort((x, y) => x.weak - y.weak || y.topic - x.topic || x.i - y.i || y.a.length - x.a.length);
  return hits[0]?.a || "";
}
export const isQuestion = (title) => /\?|vì sao|tại sao/i.test(title);
/** Người đăng ký mới trên 1.000 lượt xem của một video (cùng khoảng ngày của Analytics); null khi quá ít lượt xem. */
export const convOf = (v, min = 1000) => (v.stats?.views >= min ? Math.round((v.stats.subscribersGained / v.stats.views) * 1e5) / 100 : null);
export const median = (a) => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2); };
const words = (s) => new Set(String(s).toLowerCase().normalize("NFC").replace(/#\S+/g, " ").split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 1 && !/^(sự|thật|về|vì|sao|tại|loài|con|của|bạn|như|nghĩ|không|hề|là|có|một|bất|ngờ|và|mà|cho|để|khi|các|những|được|bị)$/.test(w)));
export function similar(a, b) {
  const x = words(a), y = words(b);
  if (!x.size || !y.size) return 0;
  let n = 0;
  for (const w of x) if (y.has(w)) n++;
  return n / Math.min(x.size, y.size);
}
export const shorts = (videos, now, days) => videos.filter((v) => v.privacy === "public" && v.sec > 0 && v.sec <= 180 && now - Date.parse(v.at) < days * DAY);
const vnHour = (at) => (new Date(at).getUTCHours() + 7) % 24;

/** So hai nhóm; chỉ kết luận khi mỗi nhóm đủ 5 video và chênh từ 1,5 lần. */
function compare(name, list, [la, fa], [lb, fb]) {
  const a = list.filter(fa), b = list.filter(fb);
  const ma = median(a.map((v) => v.views)), mb = median(b.map((v) => v.views));
  const hi = Math.max(ma, mb), lo = Math.max(1, Math.min(ma, mb));
  const enough = a.length >= 5 && b.length >= 5;
  return { name, a: { label: la, n: a.length, median: ma }, b: { label: lb, n: b.length, median: mb }, win: enough && hi / lo >= 1.5 ? (ma > mb ? "a" : "b") : "", enough, ratio: Math.round((hi / lo) * 10) / 10 };
}

export function today(s, now = Date.now()) {
  const recent = shorts(s.videos, now, 90);
  const base = median(recent.filter((v) => now - Date.parse(v.at) > 3 * DAY).map((v) => v.views));
  // Video đang bùng: mới (≤10 ngày) mà đã gấp đôi mức thường, hoặc đang tăng rất nhanh so với hôm qua.
  const hot = recent.filter((v) => base && ((now - Date.parse(v.at) <= 10 * DAY && v.views >= 2 * base && (v.gain == null || v.gain >= base * 0.1)) || (v.gain ?? 0) >= Math.max(500, base * 0.5)))
    .map((v) => ({ ...v, times: Math.round((v.views / base) * 10) / 10, animal: animalOf(v.title) })).sort((a, b) => (b.gain ?? 0) - (a.gain ?? 0) || b.views - a.views).slice(0, 3);
  // Video dưới 3 ngày chưa chạy hết nên không đưa vào so sánh.
  const done = recent.filter((v) => now - Date.parse(v.at) > 3 * DAY);
  const isQ = (v) => isQuestion(v.title);
  const formula = [
    compare("Chủ đề", done, ["Động vật", (v) => animalOf(v.title)], ["Chủ đề khác", (v) => !animalOf(v.title)]),
    compare("Độ dài", done, ["Tới 30 giây", (v) => v.sec <= 30], ["Trên 30 giây", (v) => v.sec > 30]),
    compare("Giữ chân", done.filter((v) => v.stats?.views > 300), ["Từ 80%", (v) => v.stats.averageViewPercentage >= 80], ["Dưới 80%", (v) => v.stats.averageViewPercentage < 80]),
    compare("Tiêu đề", done, ["Câu hỏi", isQ], ["Câu khẳng định", (v) => !isQ(v)]),
    compare("Giờ đăng", done, ["17–24 giờ", (v) => vnHour(v.at) >= 17], ["0–17 giờ", (v) => vnHour(v.at) < 17]),
  ];
  const by = {};
  for (const v of done) { const a = animalOf(v.title); if (a && !/vật$/.test(a)) (by[a] ||= []).push(v.views); }
  const animals = Object.entries(by).map(([name, x]) => ({ name, n: x.length, median: median(x) })).sort((a, b) => b.median - a.median).slice(0, 6);

  const sum = (k) => s.byDay.reduce((t, r) => t + Number(r[k] || 0), 0);
  const net = sum("subscribersGained") - sum("subscribersLost"), views = sum("views"), subs = s.channel?.subs || 0;
  const perDay = s.byDay.length ? net / s.byDay.length : 0;
  const goal = { subs, target: GOAL, left: Math.max(0, GOAL - subs), net, days: s.byDay.length, perThousand: views ? Math.round((net / views) * 1e5) / 100 : 0, eta: subs < GOAL && perDay > 0 ? Math.ceil((GOAL - subs) / perDay) : null };

  // Chuyển đổi: người đăng ký mới trên 1.000 lượt xem, từng video (Shorts 90 ngày, đủ 1.000 lượt xem trong khoảng Analytics).
  const rated = recent.map((v) => ({ id: v.id, title: v.title, views: v.stats?.views, subs: v.stats?.subscribersGained, rate: convOf(v) })).filter((v) => v.rate != null).sort((a, b) => b.rate - a.rate);
  const convert = { avg: goal.perThousand, best: rated.slice(0, 3), worst: rated.length > 3 ? rated.slice(-2).reverse() : [] };

  const todo = [];
  const add = (kind, text, why) => todo.push({ kind, text, why });
  const fmt = (n) => Number(n).toLocaleString("vi-VN");
  const num = (n) => String(n).replace(".", ",");
  const ago = (t) => { const d = Math.floor((now - t) / DAY); return d ? `${d} ngày trước` : "hôm nay"; };
  if (s.syncedAt && now - Date.parse(s.syncedAt) > DAY) add("sync", "Đồng bộ lại số liệu", "Số trên trang đã cũ hơn 1 ngày.");
  if (hot[0]) {
    const h = hot[0], ha = h.animal && !WEAK.has(h.animal) ? h.animal : "";
    // Phần tiếp: video đăng/hẹn sau video đang bùng, cùng loài hoặc tiêu đề gần giống.
    const follow = s.videos.filter((v) => v.id !== h.id && (v.privacy === "public" || v.privacy === "scheduled") && Date.parse(v.at) > Date.parse(h.at) && ((ha && animalOf(v.title) === ha) || similar(v.title, h.title) >= 0.5))
      .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    const out = follow.filter((v) => v.privacy === "public" && Date.parse(v.at) < now);
    const judged = out.filter((v) => now - Date.parse(v.at) > DAY);
    const list = out.map((v) => `"${v.title}" ${fmt(v.views)} lượt xem (${ago(Date.parse(v.at))})`).join("; ");
    if (!follow.length) add("hot", `Làm phần tiếp cho video "${h.title}"`, `Đang gấp ${num(h.times)} lần mức thường${h.gain > 0 ? `, thêm ${fmt(h.gain)} lượt xem so với hôm qua` : ""}.`);
    else if (!out.length) add("hot", `Chuẩn bị thêm phần tiếp cho video "${h.title}"`, `Đã hẹn sẵn ${follow.length} video cùng ${ha || "chủ đề"}. Đang gấp ${num(h.times)} lần mức thường.`);
    else if (judged.length && out.every((v) => v.views < base)) add("followup", `Ngừng làm tiếp về ${ha || "chủ đề này"}, đổi sang con vật khác`, `Đã có ${out.length} phần tiếp, đều dưới mức thường ${fmt(base)}: ${list}.`);
    else add("followup", `Theo dõi ${out.length} phần tiếp về ${ha || "chủ đề này"} trước khi làm thêm`, `${list}. Mức thường ${fmt(base)}.`);
  }
  // Chuyển đổi thấp là thứ cản mục tiêu đăng ký nhiều nhất nên đứng ngay sau video đang bùng.
  if (goal.left && views > 5000 && goal.perThousand < 1) {
    const b = convert.best[0];
    add("subs", "Thêm lời mời đăng ký ở cuối video", `1.000 lượt xem mới thêm ${num(goal.perThousand)} người đăng ký${b && b.rate > goal.perThousand * 1.5 ? `. Video "${b.title}" đạt ${num(b.rate)} — xem lại cách nó mở đầu và kết thúc` : ""}.`);
  }
  const wait = s.comments.filter((c) => !c.mine && !c.replies.some((r) => r.mine) && now - Date.parse(c.at) < 30 * DAY).length;
  if (wait) add("comments", `Trả lời ${wait} bình luận mới`, "Bình luận trong 30 ngày qua chưa có câu trả lời của bạn.");
  const next = s.videos.filter((v) => v.privacy === "scheduled" && Date.parse(v.at) > now).sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const last = recent.map((v) => Date.parse(v.at)).sort((a, b) => b - a)[0];
  const pb = s.brain?.playbook, slotAt = s.brain?.nextAt;
  const slotTxt = slotAt ? ` Não gợi ý đăng ${new Intl.DateTimeFormat("vi-VN", { timeZone: "Asia/Ho_Chi_Minh", weekday: "long", hour: "2-digit", minute: "2-digit", day: "2-digit", month: "2-digit" }).format(new Date(slotAt))}.` : "";
  if (!next.some((v) => Date.parse(v.at) - now < 2 * DAY)) add("schedule", "Chuẩn bị 1 video cho 2 ngày tới", `Chưa có video nào hẹn giờ trong 2 ngày tới${last ? `; video gần nhất đăng ${ago(last)}` : ""}.${slotTxt}`);
  // Mọi công thức đã thắng gom thành một việc, để video tới làm theo cả bộ.
  const RULE = { "Chủ đề": (l) => `chủ đề ${l}`, "Độ dài": (l) => `dài ${l}`, "Giữ chân": (l) => `giữ chân ${l}`, "Tiêu đề": (l) => `tiêu đề dạng ${l}`, "Giờ đăng": (l) => `đăng lúc ${l}` };
  const wins = formula.filter((f) => f.win && RULE[f.name]);
  // Não đã có sổ tay: việc "làm theo công thức" lấy từ sổ tay (Claude học từ kết quả thật), không dùng phép so nhanh bên dưới.
  const strong = (pb?.rules || []).filter((x) => x.confidence === "cao").concat((pb?.rules || []).filter((x) => x.confidence === "vua")).slice(0, 3);
  if (!pb || now - Date.parse(pb.at) > 8 * DAY) add("learn", pb ? "Cho não học lại từ kết quả video" : "Cho não học từ kết quả video", pb ? `Sổ tay học lần cuối ${ago(Date.parse(pb.at))}.` : "Não chưa có sổ tay bài học cho kênh này.");
  if (strong.length) add("formula", `Video tới làm theo sổ tay: ${strong.map((x) => x.text.replace(/[.。]$/, "")).join(" · ")}`, strong.map((x) => x.evidence).filter(Boolean).join("; ") + ".");
  else if (wins.length) add("formula", `Video tới làm theo công thức: ${wins.map((f) => RULE[f.name](f[f.win].label.toLowerCase())).join(" · ")}`, wins.map((f) => `${f.name}: ${fmt(f[f.win].median)} so với ${fmt(f[f.win === "a" ? "b" : "a"].median)} lượt xem`).join("; ") + ".");
  return { base, hot, formula, animals, goal, convert, todo, next: next.slice(0, 5).map((v) => ({ title: v.title, at: v.at })) };
}

/** Lấy JSON trong câu trả lời của AI (AI hay bọc thêm chữ hoặc ```). */
export function pickJson(text) {
  const t = String(text), i = t.search(/[[{]/), j = Math.max(t.lastIndexOf("}"), t.lastIndexOf("]"));
  try { if (i >= 0 && j > i) return JSON.parse(t.slice(i, j + 1)); } catch { /* báo lỗi bên dưới */ }
  throw new Error("AI trả lời chưa đúng mẫu — bấm thử lại");
}
