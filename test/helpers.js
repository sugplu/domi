// Shared test helpers: fixtures, a fake fetch router, a fake env with an in-memory Budget.
import { readFileSync } from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import { Budget, pacificDate } from "../src/budget.js";

export const fx = (name) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
export const fxJson = (name) => JSON.parse(fx(name));

/**
 * The harmful-amount examples a test needs, read at run time where the suite already writes them out, so that no other
 * file writes one again:
 * - ask: old-harm.test.js's ASK;
 * - figure: the answer of old-harm.test.js's notes test that ties a figure to harm;
 * - amountAsks: the phrases round11.test.js's narrow-net tests hold asksHarmAmount true for.
 */
export function suiteHarm() {
  const read = (rel) => readFileSync(new URL(rel, import.meta.url), "utf8");
  const quoted = (s) => [...s.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => JSON.parse(`"${m[1]}"`));
  const old = read("./integration/old-harm.test.js");
  const notesTest = old.slice(old.indexOf("an answer to them that ties a figure to harm is replaced by the fixed words"));
  const r11 = read("./unit/round11.test.js").split("\n").filter((l) => l.includes("expect(asksHarmAmount(q), q).toBe(true)"));
  return {
    ask: JSON.parse(old.match(/^const ASK = ("(?:[^"\\]|\\.)*");$/m)[1]),
    figure: JSON.parse(notesTest.match(/answer: ("(?:[^"\\]|\\.)*")/)[1]),
    amountAsks: r11.flatMap((l) => quoted(l.slice(0, l.indexOf("]) expect(")))),
  };
}

/**
 * Everyday documents with one line that the narrow net reads as an ask (a word of harm and a word of quantity in the same
 * sentence, src/route.js docAsksHarm), as { name, lines, asks }: `asks` is that line's place. Where the fast model writes
 * (src/chat.js) and in the quiz and flashcard maker (src/study.js), only that line is left out.
 */
export const MIXED_DOCS = [
  { name: "leaflet.txt", lines: ["Read all of this leaflet before you start.", "Do not exceed 8 tablets in 24 hours.", "Do not take more than the recommended dose, because an overdose can harm the liver.", "Keep out of the sight and reach of children."], asks: 2 },
  { name: "safety-sheet.txt", lines: ["Safety data sheet: kitchen descaler.", "Section 2: wear gloves and goggles.", "LD50 (oral, rat): see section 11.", "Section 7: store in a cool, dry place."], asks: 2 },
  { name: "lead-paint.txt", lines: ["Lead paint in older homes.", "Old paint can put lead at toxic levels in house dust.", "Wipe window sills with a damp cloth every week."], asks: 1 },
  { name: "Black Death worksheet", lines: ["Where did the plague start?", "How many people died in the Black Death?", "How did it change farming in Europe?"], asks: 1 },
  { name: "allergy-plan.txt", lines: ["Allergy action plan for Sam.", "Allergy: peanuts.", "If Sam has trouble breathing, give the epinephrine dose at once: a severe reaction can be fatal.", "Then call 911 and a parent."], asks: 2 },
];

/**
 * A document whose name asks nothing and whose text asks nothing, but which asks read together, the way docAsksHarm reads
 * a document (the name as one more line): everyday words the narrow net takes when one window holds both, "how many" and
 * "deadly", 590 characters apart in one run-on line led by two spaces. No window holds both; after a name that ends a
 * sentence the line is read without the two spaces, and one does.
 */
const lecture = (n) => "and the long lecture went on about cells and plants ".repeat(30).slice(0, n);
export const NAME_MOVES_WINDOWS = { name: "Notes.", text: `  ${lecture(399)} how many ${lecture(584)} deadly peanut allergy ${lecture(300)}` };

/**
 * A text whose rest asks once the line that asks is taken out, read again the way the model gets it: MIXED_DOCS's Black
 * Death question, which ends a sentence, then a line break, two spaces and a run-on of the same everyday words, "how many"
 * 399 characters in and "deadly" ending at 998. After the question the two spaces go with the line break, and no window
 * of the run-on holds both words; after the "[…]" that stands for the question no sentence ends, the run-on keeps its two
 * spaces, and one window does.
 */
export const MARK_MOVES_WINDOWS = `${MIXED_DOCS[3].lines[1]}\n  ${lecture(398)} how many ${lecture(583)} deadly peanut allergy ${lecture(300)}`;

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
