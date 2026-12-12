import fs from "node:fs";
import path from "node:path";
import { DATA_DIR, getDb, saveDb, log } from "./store.js";
import { nowIso, id, truncate } from "./util.js";
import { getOp, validateParams } from "./ops.js";
import { getAccount } from "./accounts.js";
import { executeOp, prepareRequest } from "./executor.js";
import { enqueueBrowserTask, waitForTask, bridgeStats } from "./bridge.js";

const RUNS_FILE = path.join(DATA_DIR, "runs.jsonl");

function appendRun(record) {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
    fs.appendFileSync(RUNS_FILE, `${JSON.stringify(record)}\n`);
  } catch (err) {
    log("error", `Không ghi được lịch sử chạy (runs.jsonl): ${err.message}`);
  }
}

/** Execute one op for one account. Updates account health/stats/cookies. */
export async function runOp({ accountId, opId, params = {}, source = "ui", jobId = null, saveCookies = true, mode = "server" }) {
  const account = getAccount(accountId);
  if (!account) throw new Error("không tìm thấy account");
  const d = getDb();
  const op = getOp(account.platform, opId, { customOps: d.customOps });
  if (!op) throw new Error(`không có op "${opId}" cho ${account.platform}`);

  const errors = validateParams(op, params);
  if (errors.length) {
    const message = errors.join("; ");
    log("warn", `Chạy ${account.label}/${opId} bị chặn: ${message}`, { accountId });
    return { ok: false, error: message, validation: true };
  }

  if (op.referenceOnly) {
    const message = `op "${op.label || opId}" chỉ là bản ghi tham khảo: ${op.referenceReason || "cần ngữ cảnh trình duyệt"}`;
    log("warn", message, { accountId, opId });
    return { ok: false, error: message, referenceOnly: true };
  }

  if (op.captureNeeded) {
    const message = `op "${op.label || opId}" cần capture request từ extension trước (endpoint chưa xác định)`;
    log("warn", message, { accountId, opId });
    return { ok: false, error: message, captureNeeded: true };
  }

  const run = { id: id("run"), at: nowIso(), jobId, source, accountId, platform: account.platform, accountLabel: account.label, opId, opLabel: op.label || opId, params };
  let result;
  if (mode === "browser") {
    result = await executeInBrowser({ account, op, params, settings: d.settings });
  } else {
    result = await executeOp({ account, op, params, settings: d.settings });
  }
  account.lastUsedAt = nowIso();
  account.stats = account.stats || { runs: 0, ok: 0, fail: 0 };
  account.stats.runs += 1;
  if (result.ok) account.stats.ok += 1;
  else account.stats.fail += 1;
  if (saveCookies && result.nextCookies) { account.cookies = { ...result.nextCookies }; delete account.cookies.i_user; }
  saveDb();

  const record = {
    ...run,
    ok: result.ok,
    status: result.status,
    statusText: result.statusText || result.error || "",
    durationMs: result.durationMs,
    request: result.request,
    response: {
      headers: result.headers,
      body: truncate(String(result.body || ""), 50_000),
    },
    error: result.error || null,
  };
  appendRun(record);
  log(result.ok ? "info" : "warn", `${account.label} → ${op.label || opId}: ${result.ok ? "OK" : "FAIL"} (${result.status || result.error})`, {
    runId: record.id,
    accountId,
    opId,
  });
  return record;
}

export function tailRuns({ limit = 50, accountId, ok } = {}) {
  if (!fs.existsSync(RUNS_FILE)) return [];
  const lines = fs.readFileSync(RUNS_FILE, "utf8").trim().split("\n").filter(Boolean);
  const out = [];
  for (let i = lines.length - 1; i >= 0 && out.length < limit; i--) {
    try {
      const rec = JSON.parse(lines[i]);
      if (accountId && rec.accountId !== accountId) continue;
      if (ok !== undefined && rec.ok !== ok) continue;
      out.push(rec);
    } catch {
      /* skip corrupt line */
    }
  }
  return out;
}

export function runStats() {
  const runs = tailRuns({ limit: 500 });
  const total = runs.length;
  const ok = runs.filter((r) => r.ok).length;
  return { total, ok, fail: total - ok, recent: runs.slice(0, 10) };
}

/**
 * Run the op inside the user's own browser tab (via the extension bridge).
 * The request keeps the page cookies, TLS fingerprint and IP, which is what
 * Facebook/TikTok anti-automation checks look at.
 */
export async function executeInBrowser() {
  throw new Error("Gửi HTTP qua extension đã tắt trong SocialAI. Dùng tác vụ Chrome của ứng dụng.");
}

export { bridgeStats };
