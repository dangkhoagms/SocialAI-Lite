import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { DATA_DIR } from "./store.js";

/**
 * Browser profiles: one persistent Chrome profile directory per channel.
 *
 * Why: a real Chrome profile keeps cookies, localStorage, IndexedDB, GPU/WebGL
 * cache, fonts, extensions and history across sessions, so the device
 * fingerprint stays the same on every run instead of looking like a brand-new
 * clean browser each time (which is itself a signal). This is the "mini
 * anti-detect browser" behaviour of AdsPower/Genlogin without extra software.
 */

const PROFILE_ROOT = path.join(DATA_DIR, "profiles");

/** Absolute profile directory for a profile id. Sanitised — never escapes PROFILE_ROOT. */
export function profileDir(profileId) {
  const safe = String(profileId || "").replace(/[^\w.-]/g, "_");
  if (!safe) throw new Error("profileId không hợp lệ");
  return path.join(PROFILE_ROOT, safe);
}

export function ensureProfile(profileId) {
  const dir = profileDir(profileId);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

export function hasProfile(profileId) {
  try {
    return fs.existsSync(profileDir(profileId));
  } catch {
    return false;
  }
}

export function removeProfile(profileId) {
  try {
    fs.rmSync(profileDir(profileId), { recursive: true, force: true });
    return true;
  } catch {
    return false;
  }
}

/** Profile directories currently open in a browser. One process per profile at a time. */
const inUse = new Set();
export const lockProfile = (profileId) => (inUse.has(profileId) ? false : (inUse.add(profileId), true));
export const unlockProfile = (profileId) => inUse.delete(profileId);
export const profileInUse = (profileId) => inUse.has(profileId);

/* ------------------------------------------------------------------ */
/* Browser binaries                                                    */
/* ------------------------------------------------------------------ */

/** Real Google Chrome — preferred, because its UA/CH headers are ordinary. */
export function realChromePath() {
  if (process.env.CHROME_PATH && fs.existsSync(process.env.CHROME_PATH)) return process.env.CHROME_PATH;
  const cands = [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  ];
  for (const p of cands) if (fs.existsSync(p)) return p;
  return undefined;
}

/** Playwright's downloaded Chromium — fallback when Chrome isn't installed. */
export function bundledChromiumPath() {
  const roots = [path.join(os.homedir(), "Library/Caches/ms-playwright"), path.join(os.homedir(), ".cache/ms-playwright")];
  for (const root of roots) {
    if (!fs.existsSync(root)) continue;
    for (const dir of fs.readdirSync(root).filter((d) => /^chromium-\d+$/.test(d)).sort().reverse()) {
      for (const rel of [
        "chrome-mac/Chromium.app/Contents/MacOS/Chromium",
        "chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
        "chrome-mac-x64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
        "chrome-linux/chrome",
        "chrome-win/chrome.exe",
      ]) {
        const p = path.join(root, dir, rel);
        if (fs.existsSync(p)) return p;
      }
    }
  }
  return undefined;
}

export function browserExecutable() {
  return realChromePath() || bundledChromiumPath();
}

let _version;
/** Installed Chrome major version, used to build a matching UA when headless. */
export function chromeVersion() {
  if (_version !== undefined) return _version;
  const bin = browserExecutable();
  if (!bin) return (_version = "131.0.0.0");
  try {
    const out = execFileSync(bin, ["--version"], { encoding: "utf8", timeout: 10000 }).trim();
    const m = out.match(/(\d+\.\d+\.\d+\.\d+)/);
    _version = m ? m[1] : "131.0.0.0";
  } catch {
    _version = "131.0.0.0";
  }
  return _version;
}

/**
 * A normal desktop Chrome UA string. Headless Chrome reports
 * "HeadlessChrome/…" which is an immediate tell, so automation runs use this
 * instead. Headed runs keep the browser's own UA untouched.
 */
export function realUserAgent() {
  const v = chromeVersion();
  return `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${v} Safari/537.36`;
}

/* ------------------------------------------------------------------ */
/* Fingerprint hygiene                                                 */
/* ------------------------------------------------------------------ */

export const STEALTH_ARGS = [
  "--host-resolver-rules=MAP revidapi.com ~NOTFOUND, MAP *.revidapi.com ~NOTFOUND",
  "--disable-blink-features=AutomationControlled",
  "--no-first-run",
  "--no-default-browser-check",
  "--lang=vi-VN",
  // Keep the profile looking like a daily-driven browser, not a fresh container.
  "--disable-features=Translate,OptimizationHints,MediaRouter",
];

/**
 * Runs in every document before page scripts. Removes the cheap automation
 * tells; it does not fake GPU/Canvas values (that's what the persistent
 * profile is for — it keeps the real ones stable).
 */
export function stealthScript() {
  try {
    Object.defineProperty(navigator, "webdriver", { get: () => undefined, configurable: true });
  } catch {}
  if (!window.chrome) window.chrome = {};
  if (!window.chrome.runtime) window.chrome.runtime = {};
  try {
    const q = navigator.permissions && navigator.permissions.query;
    if (q) {
      navigator.permissions.query = (p) =>
        p && p.name === "notifications" ? Promise.resolve({ state: Notification.permission }) : q.call(navigator.permissions, p);
    }
  } catch {}
  try {
    Object.defineProperty(navigator, "languages", { get: () => ["vi-VN", "vi", "en-US", "en"], configurable: true });
    Object.defineProperty(navigator, "language", { get: () => "vi-VN", configurable: true });
  } catch {}
  try {
    if (!navigator.plugins || navigator.plugins.length === 0) {
      Object.defineProperty(navigator, "plugins", { get: () => [1, 2, 3, 4, 5].map(() => ({ name: "PDF Viewer" })), configurable: true });
    }
  } catch {}
}

/** Install the stealth script on a context. Safe to call once per context. */
export async function applyStealth(context) {
  await context.addInitScript(stealthScript).catch(() => {});
}

/** Options shared by headed and headless launches. */
export function launchOptions({ headless = true, proxy, userAgent } = {}) {
  const executablePath = browserExecutable();
  return {
    headless,
    executablePath,
    args: STEALTH_ARGS,
    locale: "vi-VN",
    timezoneId: "Asia/Saigon",
    // Headless leaks "HeadlessChrome" in the UA; headed keeps the real one.
    userAgent: userAgent || (headless ? realUserAgent() : undefined),
    proxy,
    ignoreDefaultArgs: ["--enable-automation"],
  };
}

/** Describe a profile for the UI. */
export function profileInfo(profileId) {
  const dir = profileDir(profileId);
  let bytes = 0;
  try {
    for (const name of fs.readdirSync(dir)) {
      const st = fs.statSync(path.join(dir, name));
      bytes += st.isDirectory() ? 0 : st.size;
    }
  } catch {
    return { profileId, exists: false, bytes: 0, inUse: false };
  }
  return { profileId, exists: true, bytes, inUse: profileInUse(profileId), path: dir };
}
