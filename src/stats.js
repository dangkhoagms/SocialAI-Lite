import { getDb } from "./store.js";
import { mongo } from "./mongo.js";

/** Thống kê radar: số bài đã thu, nguồn, báo cáo AI, xu hướng 14 ngày. Chỉ đọc. */

const RADARS = [
  { key: "market", label: "Radar nhóm (Facebook)", posts: "market_posts", reports: "market_reports" },
  { key: "threads", label: "Radar Threads", posts: "threads_posts", reports: "threads_reports" },
  { key: "cover", label: "Radar bài viết (Facebook)" },
  { key: "ig", label: "Radar Instagram", posts: "instagram_posts", reports: "instagram_reports" },
  { key: "rivals", label: "Đối thủ & KOL", posts: "rival_posts", reports: "rival_reports" },
];
const DAYS = 14;

const dayOf = (iso) => (iso ? String(iso).slice(0, 10) : "");

export async function radarStats() {
  const db = getDb();
  const coverItems = db.cover?.items || [];
  // Hàng chờ viết lại = bài Radar bài viết chưa đăng, chưa có bản AI.
  const waiting = coverItems.filter((x) => x.status === "new" && !x.cover).length;
  const sources =
    (db.cover?.sources?.length || 0) + (db.threadsRadar?.sources?.length || 0) + (db.igRadar?.sources?.length || 0) +
    (db.market?.topics?.length || 0) + (db.rivals?.length || 0);

  const days = [];
  const now = new Date();
  for (let i = DAYS - 1; i >= 0; i--) days.push(new Date(now.getTime() - i * 86400000).toISOString().slice(0, 10));
  const from = days[0];

  let m = null, mongoError = "";
  try { m = await mongo(); } catch (e) { mongoError = e.message; }

  const radars = [];
  let reports = 0;
  for (const r of RADARS) {
    const trend = Object.fromEntries(days.map((d) => [d, 0]));
    let count = 0;
    if (r.key === "cover") {
      count = coverItems.length;
      for (const it of coverItems) { const d = dayOf(it.foundAt); if (d in trend) trend[d]++; }
    } else if (m) {
      const col = m.collection(r.posts);
      count = await col.countDocuments();
      reports += await m.collection(r.reports).countDocuments();
      const rows = await col.aggregate([
        { $match: { firstSeen: { $gte: new Date(`${from}T00:00:00Z`) } } },
        { $group: { _id: { $dateToString: { format: "%Y-%m-%d", date: "$firstSeen" } }, n: { $sum: 1 } } },
      ]).toArray();
      for (const x of rows) if (x._id in trend) trend[x._id] = x.n;
    }
    radars.push({ key: r.key, label: r.label, count, trend: days.map((d) => trend[d]) });
  }

  let topics = [], topGroups = [];
  if (m) {
    const names = Object.fromEntries((db.market?.topics || []).map((t) => [t.id, t.name]));
    const rows = await m.collection("market_posts").aggregate([
      { $unwind: "$topicIds" }, { $group: { _id: "$topicIds", n: { $sum: 1 } } }, { $sort: { n: -1 } },
    ]).toArray();
    topics = rows.filter((x) => names[x._id]).map((x) => ({ id: x._id, name: names[x._id], count: x.n }));
    topGroups = (await m.collection("market_posts").aggregate([
      { $match: { groupName: { $nin: [null, ""] } } },
      { $group: { _id: "$groupName", n: { $sum: 1 } } }, { $sort: { n: -1 } }, { $limit: 8 },
    ]).toArray()).map((x) => ({ name: x._id, count: x.n }));
  }

  return {
    at: new Date().toISOString(),
    mongoError,
    totals: { posts: radars.reduce((s, r) => s + r.count, 0), sources, reports, waiting },
    radars,
    days,
    topics,
    topGroups,
  };
}
