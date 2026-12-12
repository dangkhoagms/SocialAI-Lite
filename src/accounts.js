import { getDb, saveDb, log, healOrphans, accountUid } from "./store.js";
import { POOL_PLATFORMS, roleOf, restReason } from "./pool.js";
import { DEFAULT_DAILY, DEFAULT_HOURLY } from "./guard.js";
import { id, nowIso, parseCookies, maskSecret } from "./util.js";
import { getPacks, getOp } from "./ops.js";
import { executeOp, maskAccount, prepareRequest } from "./executor.js";
import { requestViaProxy } from "./proxy.js";

export function listAccounts({ platform } = {}) {
  const d = getDb();
  return d.accounts
    .filter((a) => !platform || a.platform === platform)
    .map((a) => ({
      id: a.id,
      platform: a.platform,
      label: a.label,
      note: a.note || "",
      proxy: a.proxy || "",
      userAgent: a.userAgent || "",
      status: a.status || "unknown",
      statusText: a.statusText || "",
      cookieNames: Object.keys(a.cookies || {}),
      createdAt: a.createdAt,
      lastUsedAt: a.lastUsedAt || null,
      lastCheckedAt: a.lastCheckedAt || null,
      sessionUpdatedAt: a.sessionUpdatedAt || null,
      sessionSource: a.sessionSource || null,
      hasProfile: Boolean(a.extra?.profileId),
      stats: a.stats || { runs: 0, ok: 0, fail: 0 },
      hasExtra: Boolean(a.extra && Object.keys(a.extra).length),
      extraKeys: a.extra ? Object.keys(a.extra) : [],
      picture: a.pagesCache?.profile?.picture || "",
      profileName: a.pagesCache?.profile?.name || "",
      pageCount: a.pagesCache?.pages?.length ?? null,
      pages: (a.pagesCache?.pages || []).map((p) => ({ id: p.id, name: p.name })),
      groupCount: a.groupsCache?.groups?.length ?? null,
      ...poolView(a, d),
    }));
}

/** Vai trò, hạn mức và tình trạng nghỉ — cho bảng sức khoẻ tài khoản. */
function poolView(a, d) {
  if (!POOL_PLATFORMS.includes(a.platform)) return { pool: null };
  const s = d.settings;
  const def = (v, x) => (Number(v) > 0 ? Math.floor(Number(v)) : x);
  const daily = a.dailyCap || def(s.accountDailyCap, DEFAULT_DAILY);
  const hourly = a.hourlyCap || def(s.accountHourlyCap, DEFAULT_HOURLY);
  const now = Date.now();
  const mine = (d.actionLog || []).filter((x) => x.accountId === a.id);
  return { pool: {
    role: roleOf(a), dailyCap: a.dailyCap || null, hourlyCap: a.hourlyCap || null, daily, hourly,
    usedDay: mine.filter((x) => now - Date.parse(x.at) < 86400_000).length,
    usedHour: mine.filter((x) => now - Date.parse(x.at) < 3600_000).length,
    lastReadAt: a.lastReadAt || null, rest: restReason(a, now), resting: Boolean(a.blockedUntil && Date.parse(a.blockedUntil) > now),
  } };
}

export function getAccount(id) {
  return getDb().accounts.find((a) => a.id === id) || null;
}

export function createAccount({ platform, label, cookies, proxy, userAgent, note, docIds, extra }) {
  const packs = getPacks({ customOps: getDb().customOps });
  const pack = packs[platform];
  if (!pack) throw new Error(`platform không hỗ trợ: ${platform}`);
  const jar = parseCookies(cookies);
  if (!Object.keys(jar).length) throw new Error("không có cookie nào được cung cấp");

  const d = getDb();
  const account = {
    id: id("acc"),
    platform,
    label: String(label || `${pack.label} ${d.accounts.filter((a) => a.platform === platform).length + 1}`),
    note: note || "",
    cookies: jar,
    proxy: proxy || "",
    userAgent: userAgent || "",
    docIds: docIds || {},
    extra: extra && typeof extra === "object" ? extra : {},
    status: "unknown",
    statusText: "",
    createdAt: nowIso(),
    lastUsedAt: null,
    lastCheckedAt: null,
    stats: { runs: 0, ok: 0, fail: 0 },
  };
  // Đăng nhập lại đúng người đã xoá trước đó → dùng lại mã cũ, mọi nguồn/chiến dịch giữ nguyên.
  const uid = accountUid(account);
  const old = uid && (d.removedAccounts || []).findLast((r) => r.platform === platform && r.uid === uid);
  if (old && !d.accounts.some((a) => a.id === old.id)) {
    account.id = old.id;
    d.removedAccounts = d.removedAccounts.filter((r) => r !== old);
  }
  d.accounts.push(account);
  healOrphans();
  saveDb();
  log("info", `Thêm account ${account.label} (${platform})`, { accountId: account.id, cookieNames: Object.keys(jar) });
  return maskAccount(account);
}

export function updateAccount(accountId, patch = {}) {
  const account = getAccount(accountId);
  if (!account) throw new Error("không tìm thấy account");
  if (patch.cookies !== undefined) {
    const jar = parseCookies(patch.cookies);
    account.cookies = { ...account.cookies, ...jar };
    delete account.cookies.i_user;
  }
  for (const key of ["label", "note", "proxy", "userAgent", "platform"]) {
    if (patch[key] !== undefined && patch[key] !== "") account[key] = patch[key];
  }
  if (patch.docIds && typeof patch.docIds === "object") account.docIds = { ...account.docIds, ...patch.docIds };
  if (patch.extra && typeof patch.extra === "object") account.extra = { ...(account.extra || {}), ...patch.extra };
  account.status = "unknown";
  saveDb();
  return maskAccount(account);
}

export async function deleteAccount(accountId) {
  const d = getDb();
  const idx = d.accounts.findIndex((a) => a.id === accountId);
  if (idx === -1) throw new Error("không tìm thấy account");
  const [removed] = d.accounts.splice(idx, 1);
  d.removedAccounts = [...(d.removedAccounts || []), { id: removed.id, platform: removed.platform, uid: accountUid(removed) }].slice(-100);
  saveDb();
  if (removed.platform === "telegram") (await import("./telegram.js")).disconnect(removed.id);
  // Drop the browser profile too — it holds this account's live session.
  const profileId = removed.extra?.profileId;
  if (profileId) {
    try {
      const { removeProfile } = await import("./profiles.js");
      removeProfile(profileId);
    } catch {}
  }
  log("info", `Xoá account ${removed.label} (${removed.platform})`);
  return { id: removed.id };
}

export function accountSecrets(account) {
  const cookies = account.cookies || {};
  const extra = Object.fromEntries(
    Object.entries(account.extra || {}).map(([k, v]) => [k, typeof v === "string" ? `${v.slice(0, 4)}…${v.slice(-2)}` : "[object]"]),
  );
  return {
    cookieNames: Object.keys(cookies),
    extra,
    cookiePreview: Object.entries(cookies).map(([k, v]) => `${k}=${maskSecret(v, 3)}`),
  };
}

/** Run the platform's account.check op and persist the result. */
export async function checkAccount(accountId) {
  const account = getAccount(accountId);
  if (!account) throw new Error("không tìm thấy account");
  if (account.platform === "zalo") return checkZalo(account);
  if (account.platform === "telegram") return (await import("./telegram.js")).check(account);
  if (account.platform === "threads" || account.platform === "instagram") return checkThreads(account);
  const op = getOp(account.platform, "account.check", { customOps: getDb().customOps }) || getOp(account.platform, "http.request", { customOps: getDb().customOps });
  if (!op) throw new Error(`platform ${account.platform} không có op kiểm tra`);

  const d = getDb();
  const result = await executeOp({ account, op, params: {}, settings: d.settings });
  account.cookies = { ...result.nextCookies }; delete account.cookies.i_user;
  account.lastCheckedAt = nowIso();
  // A blocked request says nothing about the session — don't flag it "bad".
  account.status = result.ok ? "ok" : result.verdict === "blocked" ? "blocked" : "bad";
  account.statusText = result.ok ? `HTTP ${result.status}` : result.error || `HTTP ${result.status}`;
  saveDb();
  log(result.ok ? "info" : "warn", `Check ${account.label}: ${account.statusText}`, { accountId });
  return { ok: result.ok, verdict: result.verdict || null, status: result.status, statusText: result.statusText, error: result.error || null, bodyPreview: String(result.body || "").slice(0, 500) };
}

/**
 * Zalo không có trang web nào trả trạng thái chỉ bằng cookie: phải đăng nhập như
 * app chat (cookie + imei = localStorage z_uuid của chat.zalo.me) rồi đọc hồ sơ.
 */
async function checkZalo(account) {
  const imei = account.extra?.imei || account.extra?.z_uuid;
  let ok = false, statusText, error = null, name = "";
  if (!account.cookies?.zpw_sek) {
    statusText = error = "Thiếu cookie zpw_sek — mở chat.zalo.me, đăng nhập rồi đồng bộ lại bằng extension";
  } else if (!imei) {
    statusText = error = "Thiếu mã thiết bị Zalo (z_uuid) — mở chat.zalo.me trong Chrome có extension rồi bấm Đồng bộ lại, hoặc Đăng nhập lại trong cửa sổ riêng";
  } else {
    try {
      const { Zalo } = await import("zca-js");
      const cookie = Object.entries(account.cookies).map(([n, value]) => ({ domain: ".zalo.me", path: "/", name: n, value: String(value), secure: true, httpOnly: false, hostOnly: false, session: true, sameSite: "no_restriction", storeId: "0", expirationDate: 0 }));
      const api = await new Zalo({ selfListen: false, logging: false }).login({ imei, cookie, userAgent: account.userAgent || "Mozilla/5.0" });
      const info = await api.fetchAccountInfo().catch(() => null);
      const p = info?.profile || info || {};
      name = p.displayName || p.zaloName || "";
      ok = true;
      statusText = name ? `Đăng nhập OK · ${name}` : "Đăng nhập OK";
    } catch (e) {
      error = String(e?.message || e).slice(0, 200);
      statusText = `Phiên Zalo không dùng được: ${error}`;
    }
  }
  account.lastCheckedAt = nowIso();
  account.status = ok ? "ok" : "bad";
  account.statusText = statusText;
  if (name) account.extra = { ...(account.extra || {}), displayName: name };
  saveDb();
  log(ok ? "info" : "warn", `Check ${account.label}: ${statusText}`, { accountId: account.id });
  return { ok, verdict: ok ? "ok" : "expired", status: ok ? 200 : 0, statusText, error, bodyPreview: "" };
}

/**
 * Threads: chưa có API kiểm tra phiên ổn định không cần trình duyệt, nên chỉ xét
 * cookie đăng nhập (sessionid + ds_user_id). Việc quét / đăng sẽ báo rõ nếu phiên hết hạn.
 */
function checkThreads(account) {
  const c = account.cookies || {};
  const ok = Boolean(c.sessionid && c.ds_user_id);
  account.lastCheckedAt = nowIso();
  account.status = ok ? "ok" : "bad";
  const nm = account.platform === "instagram" ? "Instagram" : "Threads";
  account.statusText = ok ? `Có phiên đăng nhập ${nm}` : `Thiếu cookie đăng nhập ${nm} — bấm Đăng nhập lại`;
  saveDb();
  log(ok ? "info" : "warn", `Check ${account.label}: ${account.statusText}`, { accountId: account.id });
  return { ok, verdict: ok ? "ok" : "expired", status: ok ? 200 : 0, statusText: account.statusText, error: ok ? null : account.statusText, bodyPreview: "" };
}

/* ---------------------------- cập nhật phiên ---------------------------- */

/** Cookie định danh người dùng — để chắc phiên mới là của ĐÚNG tài khoản này. */
const IDENTITY_COOKIE = { facebook: "c_user", tiktok: "uid_tt", zalo: "zpw_uid", threads: "ds_user_id", instagram: "ds_user_id" };

export function identityOf(platform, jar = {}) {
  const key = IDENTITY_COOKIE[platform];
  return key && jar[key] ? { key, value: String(jar[key]) } : null;
}

/**
 * Thay phiên đăng nhập của một kênh bằng bộ cookie mới (từ extension, cửa sổ
 * đăng nhập lại, hoặc dán tay) rồi kiểm tra ngay.
 *
 * - THAY HẲN bộ cookie (không trộn): trộn sẽ giữ lại cookie phụ của phiên chết.
 * - Từ chối nếu cookie định danh (c_user/uid_tt/zpw_uid) khác tài khoản cũ —
 *   tránh vô tình gắn phiên của người khác vào kênh này. `allowOtherUser` bỏ qua.
 * - Giữ nguyên proxy, extra, profile, lịch sử; chỉ đổi userAgent khi có.
 * - Nếu kiểm tra thất bại, vẫn giữ cookie mới (cũ đã chết) nhưng báo rõ.
 */
export async function refreshSession(accountId, { cookies, userAgent, extra, source = "manual", allowOtherUser = false } = {}) {
  const account = getAccount(accountId);
  if (!account) throw new Error("không tìm thấy account");
  const jar = parseCookies(cookies);
  delete jar.i_user;
  if (!Object.keys(jar).length) throw new Error("không có cookie nào");

  const pack = getPacks({ customOps: getDb().customOps })[account.platform];
  // Chỉ đòi cookie lõi chứng minh đã đăng nhập; requiredCookies của manifest có
  // thể kèm cookie phụ (datr, fr, presence…) mà Chrome không phải lúc nào cũng có.
  const core = { facebook: ["c_user", "xs"], tiktok: ["sessionid"], zalo: ["zpsid"] }[account.platform] || (pack?.requiredCookies || []).slice(0, 2);
  const missing = core.filter((k) => !jar[k]);
  if (missing.length) throw new Error(`Thiếu cookie đăng nhập: ${missing.join(", ")}. Hãy đăng nhập ${pack?.label || account.platform} trước.`);

  const oldId = identityOf(account.platform, account.cookies);
  const newId = identityOf(account.platform, jar);
  if (!allowOtherUser && oldId && newId && oldId.value !== newId.value) {
    const err = new Error(`Phiên mới là của tài khoản khác (${newId.key}=${newId.value}, kênh này là ${oldId.value}). Hãy đăng nhập đúng tài khoản.`);
    err.code = "OTHER_USER";
    throw err;
  }

  const before = account.cookies || {};
  account.cookies = jar;
  if (userAgent) account.userAgent = String(userAgent);
  if (extra && typeof extra === "object") account.extra = { ...(account.extra || {}), ...extra };
  account.status = "unknown";
  account.statusText = "";
  account.sessionUpdatedAt = nowIso();
  account.sessionSource = source;
  // Đổi người dùng → cache trang/nhóm cũ không còn đúng.
  if (oldId && newId && oldId.value !== newId.value) {
    delete account.pagesCache;
    delete account.groupsCache;
    delete account.pageGroupsCache;
  }
  saveDb();
  const unchanged = Object.keys(jar).length === Object.keys(before).length && Object.entries(jar).every(([k, v]) => before[k] === v);
  log("info", `Cập nhật phiên ${account.label} (${source}) — ${Object.keys(jar).length} cookie`, { accountId });

  let check;
  try {
    check = await checkAccount(accountId);
  } catch (err) {
    check = { ok: false, error: err.message };
  }
  return {
    ok: Boolean(check.ok),
    accountId,
    source,
    cookieCount: Object.keys(jar).length,
    unchanged,
    status: getAccount(accountId)?.status || "unknown",
    verdict: check.verdict || null,
    error: check.ok ? null : check.error || check.statusText || "kiểm tra thất bại",
  };
}

/** Bulk import: accept a JSON array or newline-separated cookie strings. */
export function bulkImport({ platform, labelPrefix, cookiesText, proxy }) {
  let entries = [];
  const text = String(cookiesText || "").trim();
  if (!text) throw new Error("không có dữ liệu");
  if (text.startsWith("[")) {
    const parsed = JSON.parse(text);
    entries = parsed.map((e) => (typeof e === "string" ? { cookies: e } : e));
  } else {
    entries = text.split(/\n+/).filter(Boolean).map((line) => ({ cookies: line.trim() }));
  }
  const created = [];
  entries.forEach((entry, idx) => {
    try {
      created.push(
        createAccount({
          platform,
          label: entry.label || `${labelPrefix || platform} ${idx + 1}`,
          cookies: entry.cookies || entry.cookie || entry,
          proxy: entry.proxy || proxy || "",
          userAgent: entry.userAgent || "",
        }),
      );
    } catch (err) {
      log("warn", `Bỏ qua dòng ${idx + 1}: ${err.message}`);
    }
  });
  return { created: created.length, skipped: entries.length - created.length, accounts: created };
}
/**
 * Facebook: joined groups from the server-rendered /groups/joins page.
 * Only the first page (~20) is embedded in the HTML; later pages need the
 * GraphQL doc_id, so hasMore tells the caller the list is partial.
 */
export async function listJoinedGroups(accountId, { actAs = "" } = {}) {
  const real = getAccount(accountId);
  const jar = real ? { ...real.cookies } : {};
  if (actAs) jar.i_user = String(actAs); else delete jar.i_user;
  const account = real ? { ...real, cookies: jar } : real;
  if (!account) throw new Error("không tìm thấy account");
  if (account.platform !== "facebook") throw new Error("chỉ hỗ trợ Facebook");
  const d = getDb();
  const base = getOp("facebook", "account.check", { customOps: d.customOps });
  const op = { ...base, url: "https://www.facebook.com/groups/joins/?nav_source=tab" };
  const { url, method, headers } = prepareRequest({ account, op, settings: d.settings });
  let status, html;
  if (account.proxy) {
    const r = await requestViaProxy(account.proxy, { url, method, headers, timeoutMs: 30000 });
    status = r.status;
    html = r.bodyBuffer.toString("utf8");
  } else {
    const r = await fetch(url, { method, headers, redirect: "manual", signal: AbortSignal.timeout(30000) });
    status = r.status;
    html = await r.text();
    if (actAs && /forced_account_switch/.test(r.headers.get("location") || "")) throw new Error("Page này đang bị vô hiệu hoá trên Facebook — vào trang của Page bấm \"Kích hoạt lại Trang\" rồi thử lại");
  }
  if (status >= 300 && status < 400) throw new Error("Facebook chuyển hướng — có thể đã hết phiên");
  if (status !== 200) throw new Error(`Facebook trả HTTP ${status}`);
  // Hết phiên mà Facebook vẫn trả 200 (trang khách): đừng báo nhầm là "chưa vào nhóm nào".
  if (/"USER_ID":"0"|"ACCOUNT_ID":"0"|id="login_form"|name="login_source"/.test(html)) throw new Error("Facebook chuyển hướng — có thể đã hết phiên");
  const re = /\{"node":\{"id":"(\d+)","viewer_last_visited_time":(\d+|null),"name":("(?:[^"\\]|\\.)*"),"url":("(?:[^"\\]|\\.)*")(?:,"profile_picture":\{"uri":("(?:[^"\\]|\\.)*"))?/g;
  const groups = new Map();
  for (const m of html.matchAll(re)) {
    groups.set(m[1], {
      id: m[1],
      name: JSON.parse(m[3]),
      url: JSON.parse(m[4]),
      picture: m[5] ? JSON.parse(m[5]) : "",
      lastVisitedAt: m[2] !== "null" ? new Date(Number(m[2]) * 1000).toISOString() : null,
    });
  }
  const tail = html.slice(html.indexOf("tab_groups_list"));
  const hasMore = /"has_next_page":true/.test(tail.slice(0, tail.indexOf("page_info") + 300));
  const out = { groups: [...groups.values()], hasMore, at: nowIso() };
  // Cache so the composer can list groups without hitting Facebook each time.
  if (actAs) { real.pageGroupsCache = { ...(real.pageGroupsCache || {}), [actAs]: out }; saveDb(); return out; }
  real.groupsCache = out;
  saveDb();
  return out;
}

async function fetchFbHtml(account, pageUrl) {
  const d = getDb();
  const base = getOp("facebook", "account.check", { customOps: d.customOps });
  const { url, method, headers } = prepareRequest({ account, op: { ...base, url: pageUrl }, settings: d.settings });
  let status, html;
  if (account.proxy) {
    const r = await requestViaProxy(account.proxy, { url, method, headers, timeoutMs: 30000 });
    status = r.status;
    html = r.bodyBuffer.toString("utf8");
  } else {
    const r = await fetch(url, { method, headers, redirect: "manual", signal: AbortSignal.timeout(30000) });
    status = r.status;
    html = await r.text();
  }
  if (status >= 300 && status < 400) throw new Error("Facebook chuyển hướng — có thể đã hết phiên");
  if (status !== 200) throw new Error(`Facebook trả HTTP ${status}`);
  return html;
}

const JSTR = '("(?:[^"\\\\]|\\\\.)*")';

/**
 * Đọc trang đang quản lý từ HTML của /pages/. Facebook có hai kiểu ghi:
 * cũ  {"profile":{"is_profile_plus":…,"id","name",…}}
 * mới (12/2026) {"profile":{…,"delegate_page_id":"…","id","name","profile_picture":{…}}}
 */
export function parseManagedPages(html) {
  const people = new Map();
  const re = new RegExp(`\\{"profile":\\{(?=[^{}]*"(?:is_profile_plus|delegate_page_id)":)[^{}]*?"id":"(\\d+)","name":${JSTR}(?:,"profile_picture":\\{"uri":${JSTR})?`, "g");
  for (const m of html.matchAll(re)) people.set(m[1], { id: m[1], name: JSON.parse(m[2]), picture: m[3] ? JSON.parse(m[3]) : "" });
  return people;
}

/**
 * Facebook: the personal profile and the Pages it manages, from the profile
 * switcher embedded in /pages/. The cookie session may currently be "acting as"
 * a Page (i_user cookie); that Page is included too.
 */
export async function listManagedPages(accountId) {
  const account = getAccount(accountId);
  if (!account) throw new Error("không tìm thấy account");
  if (account.platform !== "facebook") throw new Error("chỉ hỗ trợ Facebook");
  const html = await fetchFbHtml(account, "https://www.facebook.com/pages/?category=your_pages");
  const userId = String(account.cookies?.c_user || "");
  const people = parseManagedPages(html);
  // The profile the session is acting as right now (often a Page).
  const actingId = String(account.cookies?.i_user || "");
  const actingRe = /"profile_type_name_for_content":"PAGE","profile_picture":\{"uri":("(?:[^"\\]|\\.)*")/;
  const actingM = html.match(/"is_additional_profile_plus":true,"id":"(\d+)"/);
  const curId = actingId || actingM?.[1];
  if (curId && !people.has(curId)) {
    const nm = html.match(new RegExp(`"id":"${curId}","name":${JSTR}`));
    const pic = html.match(actingRe);
    if (nm) people.set(curId, { id: curId, name: JSON.parse(nm[1]), picture: pic ? JSON.parse(pic[1]) : "" });
  }
  const profile = people.get(userId) || { id: userId, name: ownName(html, userId) || account.label, picture: "" };
  people.delete(userId);
  const out = { profile, pages: [...people.values()].map((p) => ({ ...p, url: `https://www.facebook.com/profile.php?id=${p.id}` })), at: nowIso() };
  account.pagesCache = out;
  saveDb();
  return out;
}

function ownName(html, userId) {
  const m = html.match(new RegExp(`"USER_ID":"${userId}","NAME":${JSTR}`)) || html.match(new RegExp(`"NAME":${JSTR}[^{}]*"USER_ID":"${userId}"`));
  return m ? JSON.parse(m[1]) : "";
}

/** Everything a Facebook account can publish to: profile, pages, groups. */
export async function listDestinations(accountId, { cached = false } = {}) {
  const account = getAccount(accountId);
  if (!account) throw new Error("không tìm thấy account");
  if (account.platform !== "facebook") {
    return { profile: { id: account.id, name: account.label, picture: "" }, pages: [], groups: [], instagram: [], at: null };
  }
  let pages = account.pagesCache;
  let groups = account.groupsCache;
  if (!cached || !pages?.pages?.length) pages = await listManagedPages(accountId).catch((e) => ({ error: e.message, pages: [], profile: null }));
  if (!cached || !groups) groups = await listJoinedGroups(accountId).catch((e) => ({ error: e.message, groups: [] }));
  return {
    profile: pages.profile || { id: account.cookies?.c_user || "", name: account.label, picture: "" },
    pages: pages.pages || [],
    groups: groups.groups || [],
    groupsHasMore: Boolean(groups.hasMore),
    instagram: [],
    errors: [pages.error, groups.error].filter(Boolean),
    at: nowIso(),
  };
}
