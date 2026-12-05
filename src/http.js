// Small HTTP helpers shared by every route.

import { ipKey, ONION_POOL } from "./ip.js";

export const CSP = [
  "default-src 'self'",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "style-src 'self'",
  "script-src 'self'",
  "connect-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'self'",
].join("; ");

export const SECURITY_HEADERS = {
  "content-security-policy": CSP,
  "x-content-type-options": "nosniff",
  // No page Domi links to, our own sites included, is told where the visitor came from.
  "referrer-policy": "no-referrer",
  "cross-origin-opener-policy": "same-origin",
  "x-frame-options": "DENY",
  // The microphone is for the voice mode (later stage); everything else is off.
  "permissions-policy": "camera=(), geolocation=(), microphone=(self), payment=(), usb=(), interest-cohort=()",
  "strict-transport-security": "max-age=31536000; includeSubDomains",
};

/** True for an HTML response, whatever its status: a page, the not-found page, a 304 for either. */
export function isHtml(res) {
  return /^\s*text\/html\b/i.test(res.headers.get("content-type") || "");
}

/**
 * Cache-Control for an HTML response: what it had, plus no-transform, which tells every proxy on the way to send
 * the page on as we wrote it. Without it Cloudflare's edge adds its Web Analytics script tag to every HTML page
 * of the zone ("automatic setup"; its documentation says the tag is not added when Cache-Control has
 * no-transform). Our own policy blocked that script, so nothing was ever sent, but every page view logged a
 * console error, and /privacy says there are no analytics on the page.
 */
export function noTransform(cacheControl) {
  const parts = String(cacheControl || "public, max-age=0, must-revalidate").split(",").map((p) => p.trim()).filter(Boolean);
  if (!parts.some((p) => p.toLowerCase() === "no-transform")) parts.push("no-transform");
  return parts.join(", ");
}

/** Returns a copy of the response with the security headers set and, when it is HTML, no-transform. */
export function withSecurityHeaders(res) {
  const out = new Response(res.body, res);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) out.headers.set(k, v);
  if (isHtml(out)) out.headers.set("cache-control", noTransform(out.headers.get("cache-control")));
  return out;
}

export function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers },
  });
}

/** A JSON error the page can show as-is: { error: { code, message } }. */
export function jsonError(status, code, message, headers = {}) {
  return json({ error: { code, message } }, status, headers);
}

export class HttpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/**
 * Reads a JSON body with a hard byte cap. Throws HttpError(413) when too big and
 * HttpError(400) when it is not JSON. Reads the stream so a missing or lying
 * Content-Length cannot get past the cap.
 */
export async function readJsonCapped(request, maxBytes) {
  const declared = Number(request.headers.get("content-length") || 0);
  if (declared > maxBytes) throw new HttpError(413, "too_big", "That message is too long for me. Trim it down a bit?");
  if (!request.body) throw new HttpError(400, "bad_request", "Empty request.");
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      try { await reader.cancel(); } catch { /* ignore */ }
      throw new HttpError(413, "too_big", "That message is too long for me. Trim it down a bit?");
    }
    chunks.push(value);
  }
  const buf = new Uint8Array(size);
  let off = 0;
  for (const c of chunks) { buf.set(c, off); off += c.byteLength; }
  try {
    return JSON.parse(new TextDecoder().decode(buf));
  } catch {
    throw new HttpError(400, "bad_request", "That request didn't make sense to me (bad JSON).");
  }
}

/**
 * Browsers always send Origin on POST. Requests from other websites are refused so nobody can
 * use Domi as a free backend from their own page. Requests with no Origin (curl, tests) pass;
 * the rate limits and the daily budget still apply to them.
 */
export function sameOrigin(request) {
  const origin = request.headers.get("origin");
  if (!origin) return true;
  try {
    return new URL(origin).host === new URL(request.url).host;
  } catch {
    return false;
  }
}

/**
 * The requests that came through Domi's onion mirror: src/onion.js puts a request here only when it carried the
 * mirror's key (ONION_KEY), and only the request object it made itself. A header can't put a request here.
 */
const viaOnion = new WeakSet();

/** Marks a request as one that came through the onion mirror (src/onion.js only, after checking the key). */
export function markOnion(request) {
  viaOnion.add(request);
  return request;
}

/** True for a request that came through the onion mirror with its key. */
export function isOnion(request) {
  return !!request && typeof request === "object" && viaOnion.has(request);
}

/**
 * The caller's address as the network reports it. For a request through the onion mirror that would be the
 * mirror's own address, so it is never read: the onion pool's key stands in for it, which no address shares.
 */
export function clientIp(request) {
  if (isOnion(request)) return ONION_POOL;
  return request.headers.get("cf-connecting-ip") || request.headers.get("x-real-ip") || "anon";
}

/** The rate-limit and budget key for the caller: the IPv4 address, or the IPv6 /64; the onion pool through the onion mirror. */
export function personKey(request) {
  return isOnion(request) ? ONION_POOL : ipKey(clientIp(request));
}
