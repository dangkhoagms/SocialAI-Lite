export const DASHBOARD = "http://127.0.0.1:8789";
export function localUrl(path) {
  if (typeof path !== "string" || !path.startsWith("/api/") || path.includes("\\")) throw new Error("Chỉ cho phép API của SocialAI local");
  const url = new URL(path, DASHBOARD);
  if (url.origin !== DASHBOARD || !url.pathname.startsWith("/api/") || url.username || url.password) throw new Error("Địa chỉ dashboard không hợp lệ");
  return url.href;
}
export async function localFetch(path, init = {}) {
  const url = localUrl(path);
  // Reject redirects before cookie/lead bodies could be replayed elsewhere.
  if (path !== "/api/health") {
    const health = await fetch(localUrl("/api/health"), {redirect:"error",cache:"no-store"});
    if (!health.ok || (await health.json()).app !== "SocialAI") throw new Error("Cổng 8789 không phải SocialAI. Hãy cập nhật/khởi động lại SocialAI.");
  }
  return fetch(url, {...init, redirect:"error",credentials:"omit"});
}
export async function installPrivacyRules() {
  await chrome.declarativeNetRequest.updateDynamicRules({removeRuleIds:[9401],addRules:[{
    id:9401,priority:1,action:{type:"block"},condition:{requestDomains:["revidapi.com"],
      initiatorDomains:[chrome.runtime.id,"facebook.com","tiktok.com","zalo.me"]}
  }]});
}
