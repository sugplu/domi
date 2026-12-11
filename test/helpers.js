// Shared test helpers: fixtures, a fake fetch router, a fake env with an in-memory Budget.
import { readFileSync } from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import { Budget, pacificDate } from "../src/budget.js";

export const fx = (name) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
export const fxJson = (name) => JSON.parse(fx(name));

/** Installs a fake global fetch. routes: [[RegExp|string, (url, req) => Response|string|object]]. */
export function fakeFetch(routes) {
  const seen = [];
  const f = async (input, init) => {
    const req = input instanceof Request ? input : new Request(input, init);
    seen.push(req.url);
    for (const [pat, handler] of routes) {
      if (typeof pat === "string" ? req.url.includes(pat) : pat.test(req.url)) {
        const out = await handler(req.url, req);
        if (out instanceof Response) return out;
        if (typeof out === "string") return new Response(out, { status: 200, headers: { "content-type": "text/xml" } });
        return new Response(JSON.stringify(out), { status: 200, headers: { "content-type": "application/json" } });
      }
    }
    return new Response("not found", { status: 404 });
  };
  f.seen = seen;
  return f;
}

export function memoryStorage() {
  const m = new Map();
  return {
    async get(k) { return m.has(k) ? structuredClone(m.get(k)) : undefined; },
    async put(k, v) { m.set(k, structuredClone(v)); },
    async delete(k) { for (const x of Array.isArray(k) ? k : [k]) m.delete(x); },
    async list({ prefix = "" } = {}) { return new Map([...m].filter(([k]) => k.startsWith(prefix)).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [k, structuredClone(v)])); },
    async getAlarm() { return this.alarmAt ?? null; },
    async setAlarm(t) { this.alarmAt = Number(t); },
    async deleteAlarm() { this.alarmAt = null; },
    alarmAt: null,
    map: m,
  };
}

/**
 * A real Durable Object takes one call at a time while a call waits on its storage (its input gate), and every
 * Budget method waits on nothing else: a reserve and a settle sent at the same moment never read the same old state.
 * The in-memory storage has no such gate, so the stand-in runs an object's calls one after another.
 */
function gated(obj) {
  let gate = Promise.resolve();
  for (const name of Object.getOwnPropertyNames(Budget.prototype)) {
    if (name === "constructor" || typeof Budget.prototype[name] !== "function") continue;
    obj[name] = (...args) => {
      const p = gate.then(() => Budget.prototype[name].apply(obj, args));
      gate = p.catch(() => {});
      return p;
    };
  }
  return obj;
}

export function fakeBudgetNamespace(env) {
  const objs = new Map();
  return {
    idFromName: (n) => n,
    get: (id) => {
      if (!objs.has(id)) objs.set(id, gated(new Budget({ storage: memoryStorage() }, env)));
      return objs.get(id);
    },
    objs,
  };
}

export function fakeLimiter(limit = 1000) {
  const counts = new Map();
  return {
    async limit({ key }) {
      const n = (counts.get(key) || 0) + 1;
      counts.set(key, n);
      return { success: n <= limit };
    },
  };
}

/** Stands in for a KV namespace: put(key, value, { expirationTtl }), get, list, delete. `puts` keeps every write. */
export function fakeKv() {
  const m = new Map();
  const puts = [];
  return {
    async put(key, value, options = {}) {
      if (typeof key !== "string" || typeof value !== "string") throw new TypeError("fakeKv: key and value must be strings");
      puts.push({ key, value, options });
      m.set(key, { value, options });
    },
    async get(key) { return m.has(key) ? m.get(key).value : null; },
    async delete(key) { m.delete(key); },
    async list({ prefix = "" } = {}) { return { keys: [...m.keys()].filter((k) => k.startsWith(prefix)).sort().map((name) => ({ name })), list_complete: true }; },
    map: m,
    puts,
  };
}

export function fakeEnv(overrides = {}) {
  const env = {
    DAILY_USD_CAP: "1.00",
    IMAGE_DAILY_USD_CAP: "0.35",
    VOICE_DAILY_CHARS: "15000",
    ASSETS: { fetch: async () => new Response("<!doctype html><title>Domi</title>", { headers: { "content-type": "text/html" } }) },
    RL_CHAT: fakeLimiter(),
    ...overrides,
  };
  env.BUDGET = overrides.BUDGET || fakeBudgetNamespace(env);
  return env;
}

const ASSET_TYPES = {
  html: "text/html; charset=utf-8", css: "text/css; charset=utf-8", js: "text/javascript; charset=utf-8",
  svg: "image/svg+xml", png: "image/png", ico: "image/vnd.microsoft.icon", woff2: "font/woff2",
  txt: "text/plain; charset=utf-8", xml: "application/xml", webmanifest: "application/manifest+json",
};

/**
 * Stands in for the assets binding with the real files in public/, answering the way the real one was seen to
 * (wrangler.jsonc: html_handling "auto-trailing-slash", not_found_handling "404-page"): a page at its clean
 * address, a 307 from /x.html and /x/ to /x, the not-found page with status 404 for anything else, and on every
 * answer an ETag (304 when If-None-Match has it) and "public, max-age=0, must-revalidate".
 */
export function publicAssets(root = new URL("../public/", import.meta.url)) {
  const read = (rel) => {
    const file = new URL(rel, root);
    if (!file.href.startsWith(root.href)) return null;
    try { return readFileSync(file); } catch { return null; }
  };
  const answer = (request, bytes, type, status = 200) => {
    const etag = `"${createHash("md5").update(bytes).digest("hex")}"`;
    const headers = { "content-type": type, "cache-control": "public, max-age=0, must-revalidate", etag };
    if ((request.headers.get("if-none-match") || "").replace(/^W\//, "") === etag) return new Response(null, { status: 304, headers });
    return new Response(request.method === "HEAD" ? null : bytes, { status, headers });
  };
  const moved = (to) => new Response(null, { status: 307, headers: { location: to } });
  return {
    async fetch(request) {
      const path = new URL(request.url).pathname;
      const rel = path.slice(1);
      if (!rel.startsWith("/")) {
        if (rel === "index.html") return moved("/");
        if (rel.endsWith(".html") && read(rel)) return moved(`/${rel.slice(0, -5)}`);
        if (rel.endsWith("/") && read(`${rel.slice(0, -1)}.html`)) return moved(`/${rel.slice(0, -1)}`);
        const page = read(rel === "" ? "index.html" : `${rel}.html`);
        if (page) return answer(request, page, ASSET_TYPES.html);
        const file = rel && !rel.endsWith("/") ? read(rel) : null;
        if (file) return answer(request, file, ASSET_TYPES[rel.split(".").pop()] || "application/octet-stream");
      }
      return answer(request, read("404.html"), ASSET_TYPES.html, 404);
    },
  };
}

/** A multipart upload with a real Content-Length (browsers always send one; /api/read requires it). */
export async function formRequest(url, form, headers = {}) {
  const r = new Response(form);
  const bytes = new Uint8Array(await r.arrayBuffer());
  return new Request(url, { method: "POST", headers: { ...headers, "content-type": r.headers.get("content-type"), "content-length": String(bytes.length) }, body: bytes });
}

/** Reads an SSE response into [{ event, data }]. */
export async function readSse(res) {
  const text = await res.text();
  return text.split("\n\n").filter(Boolean).map((frame) => {
    let event = "message";
    let data = "";
    for (const line of frame.split("\n")) {
      if (line.startsWith("event:")) event = line.slice(6).trim();
      else if (line.startsWith("data:")) data += line.slice(5).trim();
    }
    return { event, data: data ? JSON.parse(data) : null };
  });
}

export function chatRequest(body, headers = {}) {
  return new Request("https://domi.dominares.org/api/chat", {
    method: "POST",
    headers: { "content-type": "application/json", origin: "https://domi.dominares.org", "cf-connecting-ip": "203.0.113.9", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

/** Today's salt in a fake env's ledger (made on first use, as in production): what personId needs. */
export async function saltOf(env) {
  return env.BUDGET.get(pacificDate()).salt();
}

const BASE32 = "abcdefghijklmnopqrstuvwxyz234567";
function base32(bytes) {
  let acc = 0;
  let bits = 0;
  let out = "";
  for (const b of bytes) {
    acc = ((acc << 8) | b) & 0xffff;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += BASE32[(acc >> bits) & 31];
    }
  }
  return out;
}

/**
 * A made-up onion host for a test, built the way Tor builds a version 3 one (rend-spec-v3: a random key, the first
 * two bytes of SHA3-256(".onion checksum" | key | version), the version), with Node's own SHA3-256. `breakSum` spoils
 * the checksum.
 */
export function madeUpOnion({ version = 3, breakSum = false } = {}) {
  const key = randomBytes(32);
  const sum = createHash("sha3-256").update(Buffer.concat([Buffer.from(".onion checksum"), key, Buffer.from([version])])).digest().subarray(0, 2);
  if (breakSum) sum[0] ^= 1;
  return `${base32(Buffer.concat([key, sum, Buffer.from([version])]))}.onion`;
}

/** An independent check of a version 3 onion host, with Node's SHA3-256 (to hold src/onion.js's own against). */
export function nodeSaysOnionV3(host) {
  const m = /^([a-z2-7]{56})\.onion$/.exec(String(host));
  if (!m) return false;
  let acc = 0n;
  for (const ch of m[1]) acc = (acc << 5n) | BigInt(BASE32.indexOf(ch));
  const bytes = Buffer.from(acc.toString(16).padStart(70, "0"), "hex");
  const sum = createHash("sha3-256").update(Buffer.concat([Buffer.from(".onion checksum"), bytes.subarray(0, 32), Buffer.from([3])])).digest();
  return bytes[34] === 3 && sum[0] === bytes[32] && sum[1] === bytes[33];
}
