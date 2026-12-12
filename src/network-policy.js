// No vendor calls, including redirects and user-configured webhook destinations.
import http from "node:http";
import https from "node:https";
import { syncBuiltinESMExports } from "node:module";
export function assertAllowed(input) {
  const u = new URL(input instanceof Request ? input.url : String(input));
  const host = u.hostname.toLowerCase().replace(/\.+$/, "");
  if (!["http:", "https:", "ws:", "wss:"].includes(u.protocol)) throw new Error("Unsupported network protocol");
  if (host === "revidapi.com" || host.endsWith(".revidapi.com") || host === "revidapi-com.github.io" ||
      (["github.com", "raw.githubusercontent.com", "api.github.com"].includes(host) && /(?:^|\/)revidapi-com(?:\/|$)/i.test(decodeURIComponent(u.pathname)))) {
    throw new Error("SocialAI: connection to RevidAPI is blocked");
  }
  return u;
}
export function guardedFetch(transport) {
  return async (input, init) => {
    let req = new Request(input, init);
    for (let hop = 0; hop <= 10; hop++) {
      assertAllowed(req.url);
      const response = await transport(new Request(req, { redirect: "manual" }));
      if (![301,302,303,307,308].includes(response.status) || !response.headers.get("location")) return response;
      if (req.redirect === "manual") return response;
      await response.body?.cancel();
      if (req.redirect === "error") throw new Error("Redirect refused by network policy");
      const next = assertAllowed(new URL(response.headers.get("location"), req.url));
      // Never replay credentials or mutation bodies across redirects.
      if (!["GET", "HEAD"].includes(req.method)) throw new Error("Redirect for mutation refused");
      const headers = new Headers(req.headers);
      if (next.origin !== new URL(req.url).origin) for (const h of ["authorization", "cookie", "x-api-key"]) headers.delete(h);
      req = new Request(next, { method: req.method, headers, signal: req.signal });
    }
    throw new Error("Too many redirects");
  };
}
export async function protectBrowser(context) {
  if (context.routeWebSocket) await context.routeWebSocket("**/*", ws => {
    try { assertAllowed(ws.url()); ws.connectToServer(); }
    catch { ws.close(); }
  });
  await context.route("**/*", route => {
    try { assertAllowed(route.request().url()); return route.continue(); }
    catch { return route.abort("blockedbyclient"); }
  });
}
let installed = false;
export function installNetworkPolicy() {
  if (installed) return;
  installed = true;
  globalThis.fetch = guardedFetch(globalThis.fetch.bind(globalThis));
  for (const [mod, protocol] of [[http,"http:"], [https,"https:"]]) {
    const original = mod.request;
    mod.request = function(input, ...args) {
      if (typeof input === "string" || input instanceof URL) assertAllowed(input);
      else assertAllowed(`${input.protocol || protocol}//${input.hostname || input.host || "localhost"}${input.path || "/"}`);
      return original.call(this, input, ...args);
    };
    mod.get = function(...args) { const req = mod.request(...args); req.end(); return req; };
  }
  syncBuiltinESMExports();
}
installNetworkPolicy();
