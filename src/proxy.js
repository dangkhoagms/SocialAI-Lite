import { assertAllowed } from "./network-policy.js";
import net from "node:net";
import tls from "node:tls";
import zlib from "node:zlib";

/**
 * Minimal HTTP(S)-proxy client so the app keeps zero npm dependencies.
 * Supports http:// and https:// proxies (CONNECT tunnelling for https targets,
 * absolute-URI for http targets). SOCKS is intentionally unsupported.
 */

function parseProxy(proxyUrl) {
  const u = assertAllowed(proxyUrl);
  const secure = u.protocol === "https:";
  return {
    host: u.hostname,
    port: Number(u.port || (secure ? 443 : 80)),
    secure,
    auth: u.username ? `Basic ${Buffer.from(`${decodeURIComponent(u.username)}:${decodeURIComponent(u.password)}`).toString("base64")}` : null,
  };
}

function connectProxy(proxy, timeoutMs) {
  return new Promise((resolve, reject) => {
    const socket = proxy.secure
      ? tls.connect({ host: proxy.host, port: proxy.port, servername: proxy.host })
      : net.connect({ host: proxy.host, port: proxy.port });
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error(`proxy connect timeout after ${timeoutMs}ms`));
    }, timeoutMs);
    socket.once(proxy.secure ? "secureConnect" : "connect", () => {
      clearTimeout(timer);
      resolve(socket);
    });
    socket.once("error", (err) => {
      clearTimeout(timer);
      reject(new Error(`proxy connect failed: ${err.message}`));
    });
  });
}

function decodeBody(buf, encoding) {
  const enc = String(encoding || "").toLowerCase().trim();
  try {
    if (enc === "gzip" || enc === "x-gzip") return zlib.gunzipSync(buf);
    if (enc === "br") return zlib.brotliDecompressSync(buf);
    if (enc === "deflate") return zlib.inflateSync(buf);
  } catch {
    // fall through with raw bytes
  }
  return buf;
}

/** Read only the response head (used for CONNECT: no body follows). */
function readHead(socket, timeoutMs) {
  return new Promise((resolve, reject) => {
    let buffer = Buffer.alloc(0);
    let settled = false;
    const timer = setTimeout(() => fail(new Error(`proxy head timeout after ${timeoutMs}ms`)), timeoutMs);
    function fail(err) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      reject(err);
    }
    function onData(chunk) {
      buffer = Buffer.concat([buffer, chunk]);
      const headEnd = buffer.indexOf("\r\n\r\n");
      if (headEnd === -1) return;
      settled = true;
      clearTimeout(timer);
      socket.removeListener("data", onData);
      const head = buffer.subarray(0, headEnd).toString("latin1");
      const lines = head.split("\r\n");
      const m = (lines[0] || "").match(/^HTTP\/\d(?:\.\d)?\s+(\d+)\s*(.*)$/);
      resolve({ status: m ? Number(m[1]) : 0, statusText: m ? m[2].trim() : "" });
    }
    socket.on("data", onData);
    socket.once("error", fail);
  });
}

/** Parse a raw HTTP/1.1 response from a socket. */
function readResponse(socket, timeoutMs) {
  return new Promise((resolve, reject) => {
    let buffer = Buffer.alloc(0);
    let settled = false;
    const timer = setTimeout(() => fail(new Error(`response timeout after ${timeoutMs}ms`)), timeoutMs);

    function fail(err) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      reject(err);
    }

    function finish() {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        resolve(parseRawResponse(buffer));
      } catch (err) {
        reject(err);
      }
    }

    function onData(chunk) {
      buffer = Buffer.concat([buffer, chunk]);
      const headEnd = buffer.indexOf("\r\n\r\n");
      if (headEnd === -1) return;
      const head = buffer.subarray(0, headEnd).toString("latin1");
      const lines = head.split("\r\n");
      const headers = {};
      let contentLength = null;
      let chunked = false;
      for (const line of lines.slice(1)) {
        const idx = line.indexOf(":");
        if (idx === -1) continue;
        const name = line.slice(0, idx).trim().toLowerCase();
        const value = line.slice(idx + 1).trim();
        if (name === "content-length") contentLength = Number(value);
        if (name === "transfer-encoding" && /chunked/i.test(value)) chunked = true;
        if (name === "set-cookie") (headers["set-cookie"] ||= []).push(value);
        else headers[name] = value;
      }
      const bodyStart = headEnd + 4;
      if (chunked) {
        if (!isCompleteChunked(buffer.subarray(bodyStart))) return;
      } else if (contentLength === null) {
        // No length: assume connection-close semantics; wait for stream end.
        return;
      } else if (buffer.length - bodyStart < contentLength) {
        return;
      }
      finish();
    }

    socket.on("data", onData);
    socket.once("error", (err) => fail(err));
    socket.once("end", finish);
    socket.once("close", finish);
  });
}

function isCompleteChunked(buf) {
  let i = 0;
  while (true) {
    const lineEnd = buf.indexOf("\r\n", i);
    if (lineEnd === -1) return false;
    const size = parseInt(buf.subarray(i, lineEnd).toString("latin1"), 16);
    if (Number.isNaN(size)) return false;
    if (size === 0) return buf.length >= lineEnd + 4;
    i = lineEnd + 2 + size + 2;
    if (i > buf.length) return false;
  }
}

function parseRawResponse(buffer) {
  const headEnd = buffer.indexOf("\r\n\r\n");
  const head = buffer.subarray(0, headEnd).toString("latin1");
  const lines = head.split("\r\n");
  const statusLine = lines[0] || "";
  const m = statusLine.match(/^HTTP\/\d(?:\.\d)?\s+(\d+)\s*(.*)$/);
  const status = m ? Number(m[1]) : 0;
  const statusText = m ? m[2].trim() : "";
  const headers = {};
  for (const line of lines.slice(1)) {
    const idx = line.indexOf(":");
    if (idx === -1) continue;
    const name = line.slice(0, idx).trim().toLowerCase();
    const value = line.slice(idx + 1).trim();
    if (name === "set-cookie") (headers["set-cookie"] ||= []).push(value);
    else headers[name] = value;
  }
  let bodyBuf = buffer.subarray(headEnd + 4);
  const chunked = /chunked/i.test(headers["transfer-encoding"] || "");
  if (chunked) bodyBuf = dechunk(bodyBuf);
  else if (headers["content-length"]) bodyBuf = bodyBuf.subarray(0, Number(headers["content-length"]));
  const decoded = decodeBody(bodyBuf, headers["content-encoding"]);
  return { status, statusText, headers, bodyBuffer: decoded };
}

function dechunk(buf) {
  const parts = [];
  let i = 0;
  while (i < buf.length) {
    const lineEnd = buf.indexOf("\r\n", i);
    if (lineEnd === -1) break;
    const size = parseInt(buf.subarray(i, lineEnd).toString("latin1"), 16);
    if (!size) break;
    parts.push(buf.subarray(lineEnd + 2, lineEnd + 2 + size));
    i = lineEnd + 2 + size + 2;
  }
  return Buffer.concat(parts);
}

export async function requestViaProxy(proxyUrl, { url, method = "GET", headers = {}, body = null, timeoutMs = 30000 }) {
  assertAllowed(url);
  const proxy = parseProxy(proxyUrl);
  const target = new URL(url);
  const isHttps = target.protocol === "https:";
  const port = Number(target.port || (isHttps ? 443 : 80));
  const host = target.hostname;

  let socket = await connectProxy(proxy, timeoutMs);

  if (isHttps) {
    const connectHeaders = [`CONNECT ${host}:${port} HTTP/1.1`, `Host: ${host}:${port}`];
    if (proxy.auth) connectHeaders.push(`Proxy-Authorization: ${proxy.auth}`);
    socket.write(`${connectHeaders.join("\r\n")}\r\n\r\n`);
    const connectResp = await readHead(socket, timeoutMs);
    if (connectResp.status !== 200) {
      socket.destroy();
      throw new Error(`proxy CONNECT failed: ${connectResp.status} ${connectResp.statusText}`);
    }
    socket = await new Promise((resolve, reject) => {
      // readResponse may have detached listeners; reuse the existing socket stream.
      const tlsSocket = tls.connect({ socket, servername: host });
      tlsSocket.once("secureConnect", () => resolve(tlsSocket));
      tlsSocket.once("error", (err) => reject(new Error(`tls via proxy failed: ${err.message}`)));
    });
  } else if (proxy.auth) {
    headers["proxy-authorization"] = proxy.auth;
  }

  if (proxy.auth && isHttps) headers["proxy-authorization"] = proxy.auth;

  const path = isHttps ? `${target.pathname}${target.search}` : target.href;
  const lines = [`${method} ${path} HTTP/1.1`, `Host: ${target.host}`];
  const finalHeaders = { ...headers };
  if (body != null && finalHeaders["content-length"] === undefined) {
    finalHeaders["content-length"] = Buffer.byteLength(body);
  }
  for (const [k, v] of Object.entries(finalHeaders)) {
    if (v === undefined || v === null) continue;
    lines.push(`${k}: ${v}`);
  }
  const payload = `${lines.join("\r\n")}\r\n\r\n`;
  socket.write(Buffer.concat([Buffer.from(payload, "latin1"), body != null ? Buffer.from(body) : Buffer.alloc(0)]));
  const resp = await readResponse(socket, timeoutMs);
  socket.destroy();
  return resp;
}