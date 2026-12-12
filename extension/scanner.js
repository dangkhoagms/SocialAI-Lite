import { localFetch } from "./privacy.js";
/**
 * SocialAI Local — scanner.js
 * Bộ điều phối "Săn khách" phía extension: chọn tab phù hợp, gọi scan.js trong tab,
 * áp hạn mức an toàn trong ngày (port từ FBAIMKT core/lead-radar-safety.js) và
 * đẩy lead về dashboard /api/extension/leads.
 */

/** Hạn mức an toàn mỗi ngày — giống thang của FBAIMKT để không bị FB gắn cờ. */
export const DAILY_CAPS = {
  readPosts: 1200,
  readComments: 600,
  bumps: 30,
  groupJoins: 10,
};

const CAP_LABELS = {
  readPosts: "Đọc bài",
  readComments: "Đọc bình luận",
  bumps: "Đẩy bài",
  groupJoins: "Vào nhóm",
};

export function todayKey(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export async function getCaps() {
  const stored = await chrome.storage.local.get("caps");
  const caps = stored.caps || {};
  if (caps.date !== todayKey()) {
    return { date: todayKey(), readPosts: 0, readComments: 0, bumps: 0, groupJoins: 0 };
  }
  return { date: caps.date, readPosts: 0, readComments: 0, bumps: 0, groupJoins: 0, ...caps };
}

export async function bumpUsage(field, amount = 1) {
  const caps = await getCaps();
  caps[field] = (caps[field] || 0) + amount;
  await chrome.storage.local.set({ caps });
  return caps;
}

export async function capStatus() {
  const caps = await getCaps();
  const out = { date: caps.date, fields: [] };
  for (const [field, limit] of Object.entries(DAILY_CAPS)) {
    const used = caps[field] || 0;
    out.fields.push({ field, label: CAP_LABELS[field], used, limit, left: Math.max(0, limit - used) });
  }
  return out;
}

async function assertCap(field, amount = 1) {
  const caps = await getCaps();
  const used = caps[field] || 0;
  const limit = DAILY_CAPS[field];
  if (used + amount > limit) {
    throw new Error(
      `Đã chạm hạn mức an toàn hôm nay: ${CAP_LABELS[field]} ${used}/${limit}. Mai làm tiếp để tránh bị Facebook gắn cờ.`
    );
  }
  return { used, limit };
}

/* ------------------------------ chọn tab -------------------------------- */

function isFacebookTab(tab) {
  try {
    return new URL(tab.url).hostname.endsWith("facebook.com");
  } catch {
    return false;
  }
}

/** Tab Facebook đang mở mà ta có thể chạy scan trong đó. */
export async function findScanTab({ preferActive = true } = {}) {
  const tabs = await chrome.tabs.query({ url: ["https://*.facebook.com/*"] });
  if (!tabs.length) return null;
  if (preferActive) {
    const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (active && isFacebookTab(active)) return active;
  }
  const groupTab = tabs.find((t) => /\/groups\/[^/]+/.test(t.url || ""));
  return groupTab || tabs.find((t) => /facebook\.com/.test(t.url || "")) || tabs[0];
}

/** Gửi message vào tab; nếu content script chưa nạp thì inject scan.js rồi thử lại. */
export async function callScan(tabId, type, options = {}) {
  try {
    return await chrome.tabs.sendMessage(tabId, { type, options });
  } catch {
    await chrome.scripting.executeScript({ target: { tabId }, files: ["scan.js"] });
    return chrome.tabs.sendMessage(tabId, { type, options });
  }
}

/* --------------------------- đẩy lead về server -------------------------- */

export async function pushLeads({ serverUrl, groupId, source, leads, stats }) {
  const res = await localFetch("/api/extension/leads", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ platform: "facebook", groupId, source, leads, stats }),
  });
  const text = await res.text();
  let data;
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { raw: text };
  }
  if (!res.ok) throw new Error(data.error || `dashboard HTTP ${res.status}`);
  return data;
}

/* ------------------------------- hành động ------------------------------ */

/**
 * Việc dashboard giao cho một tài khoản cụ thể (chiến dịch bình luận) phải chạy
 * bằng ĐÚNG tài khoản đó. Chrome đang đăng nhập người khác thì dừng hẳn.
 */
export async function assertFacebookUser(expectUser) {
  if (!expectUser) return null;
  const c = await chrome.cookies.get({ url: "https://www.facebook.com/", name: "c_user" }).catch(() => null);
  const now = c?.value || "";
  if (!now) throw new Error("Chrome chưa đăng nhập Facebook — đăng nhập đúng tài khoản của chiến dịch rồi thử lại");
  if (now !== String(expectUser)) {
    throw new Error(`Chrome đang đăng nhập Facebook khác (ID ${now}, chiến dịch cần ID ${expectUser}) — đã dừng để không bình luận nhầm tài khoản`);
  }
  return now;
}

/** Quét feed nhóm đang mở (hoặc groupId chỉ định) và đẩy lead về dashboard. */
export async function scanFeed(opts = {}) {
  return opts.campaign ? withCampaignTab(() => scanFeedInner(opts)) : scanFeedInner(opts);
}

async function scanFeedInner({ serverUrl, groupId, keywords = [], maxPosts = 30, scrollRounds = 3, requirePhone = false, tabId, campaign = false, expectUser = "" } = {}) {
  await assertCap("readPosts", 1);
  await assertFacebookUser(expectUser);

  let tab = campaign && groupId ? await campaignTab(`https://www.facebook.com/groups/${groupId}/`) : tabId ? await chrome.tabs.get(tabId) : await findScanTab();
  if (!tab) {
    throw new Error("Không có tab Facebook nào đang mở. Mở nhóm cần quét rồi thử lại.");
  }

  // Nếu chỉ định nhóm khác nhóm đang mở → điều hướng tab tới nhóm đó.
  if (groupId) {
    const want = `https://www.facebook.com/groups/${groupId}/`;
    const currentGroup = (tab.url || "").match(/facebook\.com\/groups\/(\d+)/)?.[1];
    if (currentGroup !== String(groupId)) {
      await chrome.tabs.update(tab.id, { url: want, active: false });
      await waitForTabComplete(tab.id, 25000);
      tab = await chrome.tabs.get(tab.id);
    }
  }

  const reply = await callScan(tab.id, "SCAN_HARVEST", { maxPosts, scrollRounds, keywords, requirePhone });
  if (!reply?.ok) throw new Error(reply?.error || "scan.js không phản hồi");
  const result = reply.result || {};

  // Lọc lead có SĐT, kèm ngữ cảnh nhóm.
  const gid = groupId || result.page?.groupId || (tab.url || "").match(/groups\/(\d+)/)?.[1] || null;
  const leads = (result.posts || []).map((p) => ({
    author: p.author,
    text: p.text,
    postUrl: p.postUrl,
    phones: p.phones || [],
    groupId: gid,
    intent: p.intent,
    source: "extension-feed",
  }));

  await bumpUsage("readPosts", Math.min(result.scanned || 0, DAILY_CAPS.readPosts));

  // Chiến dịch bình luận chỉ cần danh sách bài, không đẩy vào "Săn khách".
  if (campaign) {
    return { ok: true, tabId: tab.id, page: result.page, scanned: result.scanned, posts: leads.map(({ author, text, postUrl }) => ({ author, text, postUrl })), caps: await capStatus() };
  }

  let pushed = null;
  if (leads.length) {
    pushed = await pushLeads({
      serverUrl,
      groupId: gid,
      source: "extension-feed",
      leads,
      stats: { scanned: result.scanned, kept: result.kept, withPhone: result.withPhone },
    }).catch((err) => ({ error: err.message }));
  }

  return {
    ok: true,
    tabId: tab.id,
    page: result.page,
    scanned: result.scanned,
    kept: result.kept,
    withPhone: result.withPhone,
    leads,
    pushed,
    caps: await capStatus(),
  };
}

/** Quét bình luận của bài đang mở. */
export async function scanComments({ serverUrl, maxComments = 60, expand = 2, tabId, url } = {}) {
  await assertCap("readComments", 1);
  const tab = await openInScanTab(tabId, url);

  const reply = await callScan(tab.id, "SCAN_COMMENTS", { maxComments, expand });
  if (!reply?.ok) throw new Error(reply?.error || "scan.js không phản hồi");
  const result = reply.result || {};

  const leads = [];
  const postPhones = result.postPhones || [];
  if (postPhones.length) {
    leads.push({
      author: "",
      text: result.postText || "",
      postUrl: result.postUrl,
      phones: postPhones,
      source: "extension-comments",
      groupId: null,
      intent: "unknown",
    });
  }
  for (const c of result.comments || []) {
    if (!c.phones?.length) continue;
    leads.push({
      author: c.author,
      text: c.text,
      postUrl: result.postUrl,
      phones: c.phones,
      source: "extension-comments",
      groupId: null,
      intent: "unknown",
      inComments: true,
    });
  }

  await bumpUsage("readComments", Math.max(1, result.count || 0));

  let pushed = null;
  if (leads.length) {
    pushed = await pushLeads({
      serverUrl,
      groupId: null,
      source: "extension-comments",
      leads,
      stats: { comments: result.count, expandClicks: result.expandClicks },
    }).catch((err) => ({ error: err.message }));
  }

  return { ok: true, tabId: tab.id, postUrl: result.postUrl, count: result.count, leads, pushed, caps: await capStatus() };
}

/**
 * Tab nền riêng cho chiến dịch: không bao giờ điều hướng tab Facebook người dùng
 * đang xem. Nhớ id trong storage để dùng lại, mất thì mở tab mới (không focus).
 */
// Khoá tab chiến dịch: việc sau chờ việc trước dùng xong tab.
let campaignLock = Promise.resolve();
export function withCampaignTab(fn) {
  const run = campaignLock.then(fn, fn);
  campaignLock = run.catch(() => {});
  return run;
}

async function campaignTab(url) {
  const { campaignTabId } = await chrome.storage.local.get("campaignTabId");
  let tab = campaignTabId ? await chrome.tabs.get(campaignTabId).catch(() => null) : null;
  if (tab) await chrome.tabs.update(tab.id, { url, active: false });
  else {
    tab = await chrome.tabs.create({ url, active: false });
    await chrome.storage.local.set({ campaignTabId: tab.id });
  }
  await waitForUrlLoaded(tab.id, url, 30000);
  await new Promise((r) => setTimeout(r, 2500 + Math.random() * 1500));
  return chrome.tabs.get(tab.id);
}

/** Lấy tab quét; có url (việc dashboard giao) thì mở bài đó trước. */
async function openInScanTab(tabId, url) {
  let tab = tabId ? await chrome.tabs.get(tabId) : await findScanTab();
  if (!tab && url) tab = await chrome.tabs.create({ url, active: false });
  if (!tab) throw new Error("Không có tab Facebook nào đang mở.");
  if (url && tab.url !== url) {
    await chrome.tabs.update(tab.id, { url, active: false });
    await waitForTabComplete(tab.id, 25000);
    await new Promise((r) => setTimeout(r, 2500));
    tab = await chrome.tabs.get(tab.id);
  }
  return tab;
}

/** Lấy danh sách nhóm đã tham gia. */
export async function harvestGroups({ tabId, max = 300 } = {}) {
  let tab = tabId ? await chrome.tabs.get(tabId) : await findScanTab();
  if (!tab) throw new Error("Không có tab Facebook nào đang mở.");
  if (!/\/groups\/joins/.test(tab.url || "")) {
    await chrome.tabs.update(tab.id, { url: "https://www.facebook.com/groups/joins/?nav_source=navbar", active: false });
    await waitForTabComplete(tab.id, 25000);
    await new Promise((r) => setTimeout(r, 2500));
    tab = await chrome.tabs.get(tab.id);
  }
  const reply = await callScan(tab.id, "SCAN_GROUPS", { max });
  if (!reply?.ok) throw new Error(reply?.error || "scan.js không phản hồi");
  return reply.result;
}

/** Đẩy bài bằng bình luận. */
export async function bumpPost(opts = {}) {
  return opts.campaign ? withCampaignTab(() => bumpPostInner(opts)) : bumpPostInner(opts);
}

async function bumpPostInner({ message, dryRun = false, tabId, url, expectUser = "", raw = false, campaign = false } = {}) {
  if (!dryRun) await assertCap("bumps", 1);
  await assertFacebookUser(expectUser);
  const tab = campaign && url ? await campaignTab(url) : await openInScanTab(tabId, url);
  const reply = await callScan(tab.id, "SCAN_BUMP", { message, dryRun, raw });
  if (!reply?.ok) throw new Error(reply?.error || "scan.js không phản hồi");
  const result = reply.result || {};
  if (!dryRun && result.ok && result.sent) await bumpUsage("bumps", 1);
  return { ...result, tabId: tab.id, caps: await capStatus() };
}

/**
 * Học phong cách: đọc bình luận bạn đã viết (Nhật ký hoạt động) và bài trên
 * trang cá nhân của bạn, trong tab nền riêng. Chỉ đọc; gửi chữ về dashboard local.
 */
export function learnMyStyle(opts = {}) {
  return withCampaignTab(() => learnMyStyleInner(opts));
}

async function learnMyStyleInner({ expectUser = "", maxComments = 60, maxPosts = 20 } = {}) {
  const uid = await assertFacebookUser(expectUser);
  if (!uid) throw new Error("thiếu ID Facebook của kênh");
  let tab = await campaignTab(`https://www.facebook.com/${uid}/allactivity?category_key=COMMENTSCLUSTER`);
  const c = await callScan(tab.id, "SCAN_MY_COMMENTS", { max: maxComments, scrollRounds: 6 }).catch((err) => ({ ok: false, error: err.message }));
  const comments = c?.ok ? c.result?.comments || [] : [];

  tab = await campaignTab(`https://www.facebook.com/profile.php?id=${uid}`);
  const h = await callScan(tab.id, "SCAN_HARVEST", { maxPosts, scrollRounds: 3, engine: "dom" }).catch((err) => ({ ok: false, error: err.message }));
  let posts = h?.ok ? h.result?.posts || [] : [];
  // Trang cá nhân có thể lẫn bài người khác chia sẻ/đăng lên tường: giữ tác giả xuất hiện nhiều nhất (chính bạn).
  const freq = {};
  for (const p of posts) if (p.author) freq[p.author] = (freq[p.author] || 0) + 1;
  const me = Object.entries(freq).sort((a, b) => b[1] - a[1])[0]?.[0];
  if (me) posts = posts.filter((p) => p.author === me);
  const postTexts = posts.map((p) => p.text).filter(Boolean);

  if (!comments.length && !postTexts.length) {
    throw new Error(`Không đọc được bình luận hay bài nào của bạn${c?.error ? ` (${c.error})` : ""}. Mở thử Nhật ký hoạt động trên Facebook xem có hiện bình luận không.`);
  }
  return { ok: true, comments, posts: postTexts, author: me || "" };
}

/* ------------------------------- tiện ích ------------------------------- */

/**
 * Chờ tab đã sang ĐÚNG trang mới và tải xong. Không dựa vào "status complete" ngay sau
 * khi update: lúc đó trạng thái vẫn là của trang cũ, gửi lệnh vào sẽ bị ngắt khi trang đổi.
 */
export async function waitForUrlLoaded(tabId, url, timeoutMs = 30000) {
  const want = String(url).replace(/[?#].*$/, "").replace(/\/$/, "");
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const t = await chrome.tabs.get(tabId).catch(() => null);
    if (!t) throw new Error("tab chiến dịch đã bị đóng");
    const now = String(t.url || "").replace(/[?#].*$/, "").replace(/\/$/, "");
    // Facebook có thể đổi /posts/<id> sang link chuẩn khác: chấp nhận khi đã rời trang cũ và tải xong.
    if (t.status === "complete" && !t.pendingUrl && (now === want || now.includes(want.split("/").pop()))) return t;
    await new Promise((r) => setTimeout(r, 400));
  }
  return chrome.tabs.get(tabId);
}

export function waitForTabComplete(tabId, timeoutMs = 20000) {
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      chrome.tabs.onUpdated.removeListener(listener);
      clearTimeout(timer);
      resolve(true);
    };
    const listener = (id, info) => {
      if (id === tabId && info.status === "complete") finish();
    };
    chrome.tabs.onUpdated.addListener(listener);
    const timer = setTimeout(finish, timeoutMs);
    // Nếu tab đã complete sẵn thì thoát sớm.
    chrome.tabs.get(tabId).then((t) => {
      if (t?.status === "complete") setTimeout(finish, 800);
    }).catch(() => {});
  });
}
