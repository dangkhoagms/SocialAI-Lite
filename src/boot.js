import { getDb, saveDb, log } from "./store.js";
import { startPublisher, tick as publishTick, queueState } from "./publisher.js";
import { startCampaigns } from "./campaigns.js";
import { startInbox } from "./inbox.js";
import { startYoutube } from "./youtube.js";
import { startBackup } from "./backup.js";
import { startCover } from "./cover.js";
import { migratePool } from "./pool.js";
import { startThreads } from "./threads.js";
import { startInstagram } from "./instagram.js";
import { startRivals } from "./rivals.js";
import { startMarket } from "./market.js";
import { startCare } from "./cham-soc.js";
import { jobAllowed } from "./edition.js";
import { releaseStale } from "./outreach.js";
import * as tasks from "./tasks.js";
import { backfillOnce } from "./activity.js";

/**
 * Bộ khởi động tác vụ nền.
 *
 * Trước bản này, 6 hàm `start*` đã được viết nhưng KHÔNG nơi nào gọi, nên app chỉ
 * phản ứng khi có request HTTP: bài hẹn giờ không tự đăng, chiến dịch không tự
 * bình luận, hộp thư không tự quét, agent không chạy việc định kỳ, job interval
 * không tới hạn. Tệp này là chỗ DUY NHẤT bật chúng, theo đúng thứ tự:
 *
 *  1. Phục hồi trạng thái kẹt (đồng bộ, xong trước khi mở cổng).
 *  2. Bật các vòng lặp định kỳ.
 *
 * Mọi hàm start đều idempotent (tự kiểm `timer`), gọi 2 lần không sinh 2 interval.
 */

const state = {
  startedAt: null,
  booted: false,
  parts: {},
  lastTickAt: null,
};

/** Các khoá trạng thái sẽ được đưa vào /api/health để nhìn thấy scheduler còn sống. */
function snapshotParts() {
  const db = getDb();
  const posts = db.posts || [];
  return {
    publisher: {
      pending: posts.filter((p) => p.status === "scheduled").length,
      publishing: posts.filter((p) => p.status === "publishing").length,
      queue: queueState(),
    },
    campaigns: { active: (db.campaigns || []).filter((c) => c.status === "active").length },
    inbox: { items: (db.inbox || []).length },
    // Sức khoẻ vòng lặp nền + hàng đợi: nếu loop chết thì mọi thứ ở trên đứng im.
    tasks: (() => {
      const st = tasks.stats();
      const tk = tasks.tickerStats();
      return {
        loopRunning: tk.loop.running,
        ticks: tk.loop.ticks,
        tickers: tk.count,
        tickersFailing: tk.failing,
        queued: st.byStatus.queued,
        running: st.byStatus.running,
        blocked: st.byStatus.blocked,
        dead: st.byStatus.dead,
        live: st.live,
      };
    })(),
  };
}

/**
 * Phục hồi trạng thái sau khi tiến trình chết giữa chừng.
 * Chạy ĐỒNG BỘ và xong trước `listen()` để không có request nào thấy dữ liệu nửa vời.
 */
function recover() {
  const db = getDb();
  let restored = 0;

  // Bài đang đăng dở → trả về hàng đợi kèm cờ chỉ-thử-lại (tránh đăng trùng).
  for (const p of db.posts || []) {
    if (p.status === "publishing") {
      p.status = "scheduled";
      p.retryOnly = true;
      p.lastError = p.lastError || "máy chủ khởi động lại giữa lúc đăng";
      restored++;
    }
  }

  // Lượt chạy AI đang chạy dở → đánh dấu dừng, không để treo mãi ở "running".
  for (const r of db.agentRuns || []) {
    if (r.status === "running") {
      r.status = "stopped";
      r.error = "máy chủ khởi động lại";
      r.endedAt = r.endedAt || new Date().toISOString();
      restored++;
    }
  }

  // Engagement / campaign dở dang → giữ nguyên, resumeEngagements() sẽ đẩy lại.
  if (restored) {
    saveDb();
    log("warn", `Khôi phục ${restored} bản ghi kẹt sau khởi động lại`);
  }

  // Tin nhắn đang gửi dở → trả về "approved" để lần gửi sau nhặt lại.
  // Không có bước này thì một tin kẹt ở "sending" sẽ nằm đó MÃI MÃI vì chỉ
  // releaseStale() mới gỡ được mà không ai gọi nó.
  let released = 0;
  try {
    released = releaseStale({ olderThanMs: 0 });
  } catch (err) {
    log("error", `Không gỡ được tin nhắn kẹt: ${err.message}`);
  }

  return { restored, released };
}

/**
 * Bật toàn bộ tác vụ nền. Gọi đúng một lần từ server.js, sau getDb().
 * @param {{quiet?: boolean}} opts
 */
export function boot({ quiet = false } = {}) {
  if (state.booted) return { ok: true, already: true, ...status() };

  const startedAt = new Date().toISOString();
  const rec = recover();

  // 1) Đăng bài theo lịch — cần chạy sớm nhất vì đây là cam kết với người dùng.
  const parts = {};
  const guard = (name, fn) => {
    if (!jobAllowed(name)) { parts[name] = "tắt (bản sale)"; return; }
    try {
      fn();
      parts[name] = "ok";
    } catch (err) {
      parts[name] = `lỗi: ${err.message}`;
      log("error", `Bật ${name} thất bại: ${err.message}`);
    }
  };

  guard("activity", () => { const n = backfillOnce(); if (n) log("info", `Lịch sử hoạt động: nạp lại ${n} việc đã làm trước đây`); });
  guard("publisher", () => startPublisher());
  guard("cham-soc", () => startCare());
  guard("campaigns", () => startCampaigns());
  guard("inbox", () => startInbox());
  guard("pool", () => migratePool());
  guard("cover", () => startCover());
  guard("threads-radar", () => startThreads());
  guard("ig-radar", () => startInstagram());
  guard("rivals", () => startRivals());
  guard("market", () => startMarket());
  guard("youtube", () => startYoutube());
  guard("backup", () => startBackup());
  guard("storybank", () => { import("./storybank.js").then((m) => m.start()).catch((e) => log("error", `Kho truyện: ${e.message}`)); });
  guard("workflows", () => { import("./workflows.js").then((m) => m.start()).catch((e) => log("error", `Workflow: ${e.message}`)); });
  guard("fbgraph", () => { import("./fbgraph.js").then((m) => m.start()).catch((e) => log("error", `Fanpage API: ${e.message}`)); });

  // Hàng đợi công việc: bộ thực thi chạy trên CÙNG vòng lặp nền ở trên, mỗi nhịp
  // nhặt tối đa vài việc. Đây là "worker" thật — không phải một interval riêng.
  guard("queue", () => {
    tasks.registerTicker("queue", tasks.TICK_MS, () => tasks.drain({ max: 3 }));
    tasks.start();
  });

  state.startedAt = startedAt;
  state.booted = true;
  state.parts = parts;
  state.lastTickAt = new Date().toISOString();

  const failed = Object.entries(parts).filter(([, v]) => v !== "ok" && v !== "tắt (bản sale)");
  const off = Object.values(parts).filter((v) => v === "tắt (bản sale)").length;
  if (!quiet) {
    log(
      "info",
      `Tác vụ nền: ${Object.keys(parts).length - off - failed.length}/${Object.keys(parts).length - off} bộ chạy` + (off ? ` (bản sale: tắt ${off} bộ không dùng)` : "") +
        (rec.restored ? `, phục hồi ${rec.restored} bản ghi kẹt` : "") +
        (rec.released ? `, mở khoá ${rec.released} tin nhắn` : ""),
    );
  }

  return { ok: failed.length === 0, recovered: rec.restored, released: rec.released, parts, ...status() };
}

/** Tắt êm: dừng vòng lặp, ghi sạch đĩa. Dùng trong SIGTERM/SIGINT. */
export function shutdown() {
  try { tasks.stop(); } catch {  }
  state.booted = false;
  return { ok: true };
}

/** Ảnh chụp trạng thái để nhét vào GET /api/health. */
export function status() {
  return {
    booted: state.booted,
    startedAt: state.startedAt,
    uptimeSec: state.startedAt ? Math.round((Date.now() - Date.parse(state.startedAt)) / 1000) : 0,
    parts: state.parts,
    ...snapshotParts(),
  };
}
