// Outbound fetch for live sources: our User-Agent, a hard timeout, and a short edge cache.

export const UA = "Domi/1.0 (+https://domi.dominares.org; support@dominares.org)";

function edgeCache() {
  try {
    return typeof caches !== "undefined" && caches.default ? caches.default : null;
  } catch {
    return null;
  }
}

export class SourceError extends Error {
  constructor(message, status = 0) {
    super(message);
    this.status = status;
  }
}

/** The most any source may send unless a caller sets its own cap: no feed Domi reads comes near it. */
export const MAX_SOURCE_BYTES = 4 * 1024 * 1024;

/**
 * The response with its body read to the end, at most `maxBytes` of it: a bigger body (whatever its
 * Content-Length says, or doesn't) is cut off and refused with SourceError("too big").
 */
async function capped(res, maxBytes) {
  if (Number(res.headers.get("content-length") || 0) > maxBytes) {
    try { await res.body?.cancel(); } catch { /* ignore */ }
    throw new SourceError("too big");
  }
  const chunks = [];
  let size = 0;
  if (res.body) {
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        try { await reader.cancel(); } catch { /* ignore */ }
        throw new SourceError("too big");
      }
      chunks.push(value);
    }
  }
  const bytes = new Uint8Array(size);
  let off = 0;
  for (const c of chunks) { bytes.set(c, off); off += c.byteLength; }
  const headers = new Headers(res.headers);
  // The bytes are as read (already decoded): the headers must not say otherwise.
  headers.delete("content-encoding");
  headers.delete("content-length");
  return new Response(bytes, { status: res.status, headers });
}

/**
 * GET a public source. Cached at the edge for `ttl` seconds (only 200s). Throws SourceError on timeout, on
 * a non-2xx status (the status is kept so callers can map 404 to plain words), and on a body over
 * `maxBytes` ("too big"; nothing of it is kept or passed on).
 */
export async function getSource(url, { ttl = 300, timeout = 6000, accept = "application/json", fetcher, maxBytes = MAX_SOURCE_BYTES } = {}) {
  const cache = ttl > 0 ? edgeCache() : null;
  const key = new Request(url, { method: "GET" });
  if (cache) {
    try {
      const hit = await cache.match(key);
      if (hit) return hit;
    } catch { /* cache is best effort */ }
  }
  let res;
  try {
    const req = new Request(url, { headers: { "user-agent": UA, accept }, redirect: "follow" });
    res = await (fetcher ? fetcher(req) : fetch(req, { signal: AbortSignal.timeout(timeout) }));
  } catch (e) {
    throw new SourceError(e?.name === "TimeoutError" ? "timed out" : "unreachable");
  }
  if (!res.ok) throw new SourceError(`HTTP ${res.status}`, res.status);
  try {
    res = await capped(res, maxBytes);
  } catch (e) {
    throw e instanceof SourceError ? e : new SourceError(e?.name === "TimeoutError" ? "timed out" : "unreachable");
  }
  if (cache) {
    try {
      const copy = new Response(res.clone().body, res);
      copy.headers.set("cache-control", `public, max-age=${ttl}`);
      copy.headers.delete("set-cookie");
      await cache.put(key, copy);
    } catch { /* best effort */ }
  }
  return res;
}

/**
 * A big public file, fetched and PARSED once and then kept at the edge as the small parsed result for `ttl`
 * seconds (under a made-up address that names only the feed, never anything about a person). `make` fetches
 * and parses; what it returns must be plain JSON.
 */
export async function cachedParsed(name, ttl, make) {
  const cache = ttl > 0 ? edgeCache() : null;
  const key = new Request(`https://parsed.domi.invalid/${encodeURIComponent(name)}`, { method: "GET" });
  if (cache) {
    try {
      const hit = await cache.match(key);
      if (hit) return await hit.json();
    } catch { /* cache is best effort */ }
  }
  const value = await make();
  if (cache) {
    try {
      await cache.put(key, new Response(JSON.stringify(value), { headers: { "content-type": "application/json", "cache-control": `public, max-age=${ttl}` } }));
    } catch { /* best effort */ }
  }
  return value;
}

/** A wall-clock time in California (Pacific time) as a Date. */
export function pacificToDate(year, month, day, hour = 0, minute = 0) {
  const guess = new Date(Date.UTC(year, month - 1, day, hour + 8, minute));
  if (!Number.isFinite(guess.getTime())) return null;
  const h = Number(new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", hour: "numeric", hourCycle: "h23" }).format(guess));
  return h === hour % 24 ? guess : new Date(guess.getTime() - 3600000);
}

/** "4:06 PM" in California, for "as of" lines. */
export function pacificClock(date) {
  const t = date instanceof Date ? date : new Date(date);
  if (!Number.isFinite(t.getTime())) return "";
  return new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", hour: "numeric", minute: "2-digit" }).format(t) + " Pacific";
}

export async function getJson(url, opts) {
  const res = await getSource(url, opts);
  try {
    return await res.json();
  } catch {
    throw new SourceError("bad JSON");
  }
}

export async function getText(url, opts) {
  const res = await getSource(url, opts);
  return res.text();
}

/** "3 h ago" style ages for headlines and incidents. */
export function ago(date, now = new Date()) {
  const t = date instanceof Date ? date.getTime() : Date.parse(date);
  if (!Number.isFinite(t)) return "";
  const min = Math.round((now.getTime() - t) / 60000);
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  const h = Math.round(min / 60);
  if (h < 48) return `${h} h ago`;
  return `${Math.round(h / 24)} days ago`;
}

/** Decodes the XML/HTML entities that show up in feeds and wikitext. */
export function decodeEntities(s) {
  return String(s)
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => safeCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => safeCodePoint(parseInt(d, 10)))
    .replace(/&(amp|lt|gt|quot|apos|nbsp|rsquo|lsquo|rdquo|ldquo|ndash|mdash|hellip);/g, (_, n) => ({
      amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", rsquo: "’", lsquo: "‘",
      rdquo: "”", ldquo: "“", ndash: "–", mdash: "—", hellip: "…",
    })[n]);
}

function safeCodePoint(n) {
  try {
    return String.fromCodePoint(n);
  } catch {
    return "";
  }
}

export function stripTags(s) {
  return String(s).replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
}

/** A source chip for the page: only http(s) links are kept. */
export function chip(title, url, source) {
  try {
    const u = new URL(url);
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    return { title: String(title).slice(0, 160), url: u.href, source: String(source || u.hostname).slice(0, 40) };
  } catch {
    return null;
  }
}
