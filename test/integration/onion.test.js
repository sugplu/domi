// Domi over Tor, end to end through the Worker (src/onion.js): a request is an onion request only with the mirror's
// key; the key header never gets past the door; onion requests are counted in the onion pool, never under the
// mirror's address or its networks; /private shows the pool; and Onion-Location on every HTML page over HTTPS.
// Every key and onion address is made up for the run. Fake AI and fake search: nothing leaves this machine.
import { describe, it, expect, afterEach } from "vitest";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import worker from "../../src/index.js";
import { createMockAI } from "../../src/mockai.js";
import { ONION_HEADER, WRONG_KEY_BUCKET } from "../../src/onion.js";
import { ONION_POOL, ipKey } from "../../src/ip.js";
import { markOnion } from "../../src/http.js";
import { capMessage, caps, idsFor, pacificDate, personId } from "../../src/budget.js";
import { handleBrief, resetBriefCache } from "../../src/brief.js";
import { handleChat } from "../../src/chat.js";
import { searchStub } from "../stubs/search-stub.js";
import { chatRequest, fakeEnv, fakeFetch, fakeKv, fakeLimiter, fx, fxJson, madeUpOnion, publicAssets, readSse, saltOf } from "../helpers.js";

const ORIGIN = "https://domi.dominares.org";
/** The mirror's own connection, as the network reports it (documentation addresses). */
const MIRROR = "198.51.100.23";
const MIRROR6 = "2001:db8:77:1::23";
const ctx = () => ({ waitUntil() {}, passThroughOnException() {} });
const newKey = () => randomBytes(32).toString("hex");
const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

/** A request as the mirror passes it on: from the mirror's address, with `key` in the header (no header when undefined). */
function viaMirror(path, { key, ip = MIRROR, method = "GET", body, headers = {} } = {}) {
  return new Request(ORIGIN + path, {
    method,
    headers: {
      "cf-connecting-ip": ip,
      ...(key !== undefined ? { [ONION_HEADER]: key } : {}),
      ...(body !== undefined ? { "content-type": "application/json", origin: ORIGIN } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}
const ask = (env, path, opts) => worker.fetch(viaMirror(path, opts), env, ctx());
const seen = async (env, opts) => (await ask(env, "/api/seen", opts)).json();
/** One chat question through the Worker: { status, events } for an answer, { status, json } for a refusal before it. */
async function chat(env, text, opts = {}) {
  const res = await ask(env, "/api/chat", { ...opts, method: "POST", body: { messages: [{ role: "user", content: text }] } });
  const sse = (res.headers.get("content-type") || "").includes("text/event-stream");
  return sse ? { status: res.status, events: await readSse(res) } : { status: res.status, json: await res.json() };
}
/** The day's ledger's per-person entries ("who:<id>"), as text, to see which ones a request changed. */
const shares = (env) => new Map([...env.BUDGET.get(pacificDate()).ctx.storage.map].filter(([k]) => k.startsWith("who:")).map(([k, v]) => [k, JSON.stringify(v)]));
const changedSince = (before, env) => [...shares(env)].filter(([k, v]) => before.get(k) !== v).map(([k]) => k);

describe("the mirror's key decides, and only the key", () => {
  it("with the key, a request is counted in the onion pool, and /api/seen shows the pool, never the mirror's address", async () => {
    const KEY = newKey();
    const env = fakeEnv({ ONION_KEY: KEY, AI: createMockAI() });
    const j = await seen(env, { key: KEY });
    const salt = await saltOf(env);
    expect(j.you).toEqual({
      address: "",
      via: "onion",
      countedAs: "the onion pool",
      countedHow: expect.stringMatching(/everyone who comes through Domi's onion address/),
      idToday: await personId(salt, ONION_POOL),
      networks: 0,
      today: { usd: 0, voiceChars: 0, reports: 0, searches: 0 },
      limits: { usd: 0.5, voiceChars: 6000, reports: 40, searches: 15 },
    });
    expect(j.request.read[0].name).toBe(ONION_HEADER);
    expect(j.request.read.map((r) => r.name)).not.toContain("cf-connecting-ip");
    expect(j.place).toMatchObject({ attached: false, used: false, mirror: true });
    expect(j.network).toMatch(/onion mirror/);
    const all = JSON.stringify(j);
    for (const never of [MIRROR, await personId(salt, MIRROR), KEY]) expect(all).not.toContain(never);
    // The mirror's own address, asked without the key, is an ordinary visitor with its own receipt.
    const home = await seen(env);
    expect(home.you).toMatchObject({ address: MIRROR, countedAs: MIRROR, idToday: await personId(salt, MIRROR), limits: { usd: 0.05 } });
    expect(home.you.via).toBeUndefined();
    expect(home.request.read[0].name).toBe("cf-connecting-ip");
  });

  it("a wrong, guessed, empty or partial key makes an ordinary visitor, counted by their own address", async () => {
    const KEY = newKey();
    const env = fakeEnv({ ONION_KEY: KEY, RL_IMAGE: fakeLimiter(1000) });
    const flip = (s, i) => s.slice(0, i) + (s[i] === "0" ? "1" : "0") + s.slice(i + 1);
    for (const wrong of [flip(KEY, 0), flip(KEY, 63), KEY.slice(0, -1), `${KEY}0`, `0${KEY}`, "", "x".repeat(64), `${KEY}, ${KEY}`, newKey(), ONION_POOL]) {
      const j = await seen(env, { key: wrong });
      expect(j.you.via, JSON.stringify(wrong)).toBeUndefined();
      expect(j.you.address, JSON.stringify(wrong)).toBe(MIRROR);
    }
    // the key itself, with the spaces HTTP takes off anyway, still counts
    expect((await seen(env, { key: ` ${KEY} ` })).you.via).toBe("onion");
  });

  it("without ONION_KEY, or with one too short to count, nothing is onion, and the header costs nothing", async () => {
    const KEY = newKey();
    for (const ONION_KEY of [undefined, "", " ", KEY.slice(0, 31)]) {
      // RL_IMAGE says no to everything: it is never asked, because there is no key to guess.
      const env = fakeEnv({ RL_IMAGE: fakeLimiter(0), ...(ONION_KEY === undefined ? {} : { ONION_KEY }) });
      for (const sent of [KEY, KEY.slice(0, 31), "anything", ""]) {
        const res = await ask(env, "/api/seen", { key: sent });
        expect(res.status, `${ONION_KEY} / ${sent}`).toBe(200);
        const j = await res.json();
        expect(j.you.via).toBeUndefined();
        expect(j.you.address).toBe(MIRROR);
      }
    }
  });

  it("an address that sends wrong keys is held to a few a minute; the right key and ordinary requests from it are not", async () => {
    const KEY = newKey();
    const wrongTries = fakeLimiter(3);
    const env = fakeEnv({ ONION_KEY: KEY, RL_IMAGE: wrongTries });
    const wrong = newKey();
    for (let i = 0; i < 3; i++) expect((await ask(env, "/api/seen", { key: wrong })).status, `try ${i + 1}`).toBe(200);
    const fourth = await ask(env, "/", { key: wrong }); // a page as much as the API
    expect(fourth.status).toBe(429);
    expect((await fourth.json()).error.code).toBe("slow_down");
    expect(fourth.headers.get("retry-after")).toBe("60");
    expect(fourth.headers.get("referrer-policy")).toBe("no-referrer"); // the door's own answer has the site's headers
    // the same address without the header, and with the right key, go on as before
    expect((await ask(env, "/api/seen")).status).toBe(200);
    expect((await seen(env, { key: KEY })).you.via).toBe("onion");
    // another address has its own count
    expect((await ask(env, "/api/seen", { key: wrong, ip: "203.0.113.40" })).status).toBe(200);
    // the tries were counted under the address's scrambled id, in a bucket of their own, never under the address
    const id = await personId(await saltOf(env), MIRROR);
    expect((await wrongTries.limit({ key: `${WRONG_KEY_BUCKET}${id}` })).success).toBe(false); // its fifth
    expect((await wrongTries.limit({ key: `${WRONG_KEY_BUCKET}${MIRROR}` })).success).toBe(true); // never used: its first
    expect((await wrongTries.limit({ key: id })).success).toBe(true); // nor the address's picture bucket
  });

  it("the header never reaches anything after the door, whatever it held", async () => {
    const KEY = newKey();
    const got = [];
    const ASSETS = { fetch: async (req) => { got.push([...req.headers.keys()]); return new Response("<!doctype html><p>hi</p>", { headers: { "content-type": "text/html" } }); } };
    const env = fakeEnv({ ONION_KEY: KEY, RL_IMAGE: fakeLimiter(1000), ASSETS });
    for (const key of [KEY, newKey(), "", undefined]) expect((await ask(env, "/", { key })).status).toBe(200);
    expect(got).toHaveLength(4);
    for (const names of got) expect(names).not.toContain(ONION_HEADER);
    for (const names of got) expect(names).toContain("cf-connecting-ip"); // everything else still arrives
  });
});

describe("the onion pool", () => {
  it("the pool and the mirror's home connection never share a count, over IPv4 or IPv6", async () => {
    for (const ip of [MIRROR, MIRROR6]) {
      const KEY = newKey();
      const env = fakeEnv({ ONION_KEY: KEY, AI: createMockAI() });
      // someone at home uses Domi the ordinary way
      expect((await chat(env, "hey there", { ip })).status).toBe(200);
      const home = (await seen(env, { ip })).you.today.usd;
      expect(home).toBeGreaterThan(0);
      expect((await seen(env, { ip, key: KEY })).you.today.usd).toBe(0); // the pool can't see it
      // two onion visitors: only the pool's own entry in the ledger changes, never the address's, its /64, /56 or /48
      const before = shares(env);
      expect((await chat(env, "hello", { ip, key: KEY })).status).toBe(200);
      expect((await chat(env, "what's new", { ip, key: KEY })).status).toBe(200);
      const salt = await saltOf(env);
      expect(changedSince(before, env)).toEqual([`who:${await personId(salt, ONION_POOL)}`]);
      const mine = await idsFor(salt, ipKey(ip));
      expect(mine.nets).toHaveLength(ip === MIRROR6 ? 2 : 0);
      expect((await seen(env, { ip, key: KEY })).you.today.usd).toBeGreaterThan(0);
      expect((await seen(env, { ip })).you.today.usd).toBe(home); // home's own count, as it was
    }
  });

  it("the pool's own day: ONION_DAILY_USD, then it says so, while the mirror's own address is still served", async () => {
    const KEY = newKey();
    const env = fakeEnv({ ONION_KEY: KEY, ONION_DAILY_USD: "0.002", AI: createMockAI() });
    let refused = null;
    for (let i = 0; i < 40 && !refused; i++) {
      const r = await chat(env, `hello ${i}`, { key: KEY });
      const err = r.json?.error || r.events?.find((e) => e.event === "error")?.data;
      if (err) refused = err;
    }
    expect(refused).toMatchObject({ code: "tapped_out", message: capMessage("onion_cap") });
    const home = await chat(env, "hello from home");
    expect(home.status).toBe(200);
    expect(home.events.some((e) => e.event === "delta")).toBe(true);
    expect(home.events.find((e) => e.event === "error")).toBeUndefined();
  });

  it("through the mirror the per-address limits don't apply: the pool has one bucket of its own across every API route", async () => {
    const KEY = newKey();
    const env = fakeEnv({ ONION_KEY: KEY, AI: createMockAI(), RL_CHAT: fakeLimiter(0), RL_IMAGE: fakeLimiter(0), RL_VOICE: fakeLimiter(0), RL_WIDE: fakeLimiter(3) });
    // an ordinary visitor meets the per-address limit (everything says no here)
    expect((await ask(env, "/api/seen")).status).toBe(429);
    // the pool doesn't: three API requests of any kind, then its own bucket says slow down
    expect((await ask(env, "/api/seen", { key: KEY })).status).toBe(200);
    expect((await ask(env, "/api/budget", { key: KEY })).status).toBe(200);
    const answered = await chat(env, "hey there", { key: KEY });
    expect(answered.status).toBe(200);
    expect(answered.events.some((e) => e.event === "delta")).toBe(true);
    const fourth = await ask(env, "/api/seen", { key: KEY });
    expect(fourth.status).toBe(429);
    expect((await fourth.json()).error.message).toMatch(/through the onion address/);
    // pages are never rate limited
    expect((await ask(env, "/", { key: KEY })).status).toBe(200);
  });

  it("a report through the mirror is counted in the pool; the report holds nothing of the mirror", async () => {
    const KEY = newKey();
    const env = fakeEnv({ ONION_KEY: KEY, REPORTS: fakeKv(), AI: createMockAI() });
    const res = await ask(env, "/api/report", { key: KEY, method: "POST", body: { kind: "answer", reason: "wrong", question: "What is 2 + 2?", answer: "Five." } });
    expect(res.status).toBe(200);
    expect((await seen(env, { key: KEY })).you.today.reports).toBe(1);
    expect((await seen(env)).you.today.reports).toBe(0);
    const stored = JSON.stringify([...env.REPORTS.map.values()]);
    expect(stored).toContain("Five.");
    for (const never of [MIRROR, ONION_POOL, KEY, await personId(await saltOf(env), ONION_POOL)]) expect(stored).not.toContain(never);
  });

  it("a web search through the mirror is counted in the pool, never under the mirror's address", async () => {
    const KEY = newKey();
    const env = fakeEnv({ ONION_KEY: KEY, AI: createMockAI(), SEARCH: searchStub() });
    const res = await ask(env, "/api/search", { key: KEY, method: "POST", body: { q: "fish tacos north park" } });
    expect(res.status).toBe(200);
    await res.text();
    expect(env.SEARCH.calls).toHaveLength(1);
    expect((await seen(env, { key: KEY })).you.today.searches).toBe(1);
    expect((await seen(env)).you.today.searches).toBe(0);
  });

  it("the rough area is never used through the mirror: a brief asked with ?area=1 is San Diego's, a chat with area: true has it off", async () => {
    const fresno = { latitude: "36.7378", longitude: "-119.7871", city: "Fresno", regionCode: "CA", country: "US", timezone: "America/Denver" };
    globalThis.fetch = fakeFetch([
      ["api.weather.gov/points/", () => fxJson("nws-points.json")],
      [/forecast\/hourly/, () => fxJson("nws-hourly.json")],
      [/forecast$/, () => fxJson("nws-forecast.json")],
      ["alerts/active", () => fxJson("nws-alerts.json")],
      ["npr.org", () => fx("npr-top.xml")],
      ["bbci.co.uk", () => fx("bbc-top.xml")],
      [/(i5|vegas)\.dominares\.org\/api\/traffic/, () => fxJson("i5-traffic.json")],
      [/(i5|vegas)\.dominares\.org\/api\/chains/, () => fxJson("i5-chains.json")],
    ]);
    resetBriefCache();
    // The handlers are asked directly with a request the door marked, still carrying a place, to see that they ignore it.
    const brief = new Request(`${ORIGIN}/api/brief?area=1`);
    Object.defineProperty(brief, "cf", { value: fresno });
    const j = await (await handleBrief(markOnion(brief), fakeEnv(), {})).json();
    expect(j.weather.home).toBe(true);
    expect(j.weather.place).toBe("San Diego, CA");
    expect(JSON.stringify(j) + globalThis.fetch.seen.join(" ")).not.toMatch(/Fresno|36\.7378|119\.7871/);
    resetBriefCache();

    globalThis.fetch = fakeFetch([["api.weather.gov", () => fxJson("nws-points.json")]]);
    const question = chatRequest({ messages: [{ role: "user", content: "What's the weather here?" }], area: true, tz: "America/Chicago" });
    Object.defineProperty(question, "cf", { value: fresno });
    const AI = createMockAI();
    const events = await readSse(await handleChat(markOnion(question), fakeEnv({ AI }), ctx()));
    expect(globalThis.fetch.seen).toEqual([]);
    expect(events.filter((e) => e.event === "delta").map((e) => e.data.text).join("")).toMatch(/Location is off/);
    expect(JSON.stringify(AI.calls)).not.toMatch(/Fresno|36\.7|119\.7|Denver/);
  });
});

describe("Onion-Location", () => {
  const get = (env, path, init) => worker.fetch(new Request(ORIGIN + path, init), env, ctx());

  it("every HTML page over HTTPS points Tor Browser at the same page on the onion address, once ONION_ADDRESS holds a valid one", async () => {
    const host = madeUpOnion();
    const env = fakeEnv({ ASSETS: publicAssets(), ONION_ADDRESS: host });
    for (const path of ["/", "/study", "/privacy", "/anonymous", "/private", "/code", "/terms", "/no-such-page", "/privacy?x=1", "/frame/canvas"]) {
      const res = await get(env, path, { headers: { accept: "text/html" } });
      expect(res.headers.get("content-type"), path).toMatch(/^text\/html/);
      expect(res.headers.get("onion-location"), path).toBe(`http://${host}${path}`);
    }
    // a page asked for again (304) says the same
    const etag = (await get(env, "/privacy")).headers.get("etag");
    const again = await get(env, "/privacy", { headers: { "if-none-match": etag } });
    expect(again.status).toBe(304);
    expect(again.headers.get("onion-location")).toBe(`http://${host}/privacy`);
    // nothing that isn't a page
    for (const path of ["/js/app.js", "/css/domi.css", "/favicon.svg", "/manifest.webmanifest", "/health", "/api/budget", "/api/nope", "/.well-known/security.txt"]) {
      expect((await get(env, path)).headers.get("onion-location"), path).toBeNull();
    }
    // never over plain http
    expect((await worker.fetch(new Request("http://domi.dominares.org/privacy"), env, ctx())).headers.get("onion-location")).toBeNull();
    // and never to the mirror itself: an onion site must not send it
    const KEY = newKey();
    const mirrorEnv = fakeEnv({ ASSETS: publicAssets(), ONION_ADDRESS: host, ONION_KEY: KEY });
    expect((await ask(mirrorEnv, "/privacy", { key: KEY })).headers.get("onion-location")).toBeNull();
    expect((await ask(mirrorEnv, "/privacy")).headers.get("onion-location")).toBe(`http://${host}/privacy`);
  });

  it("none without a valid ONION_ADDRESS: unset, empty, a wrong checksum, the wrong version, not an onion host", async () => {
    for (const ONION_ADDRESS of [undefined, "", "   ", madeUpOnion({ breakSum: true }), madeUpOnion({ version: 2 }), "domi.dominares.org", `https://${madeUpOnion()}`, `${madeUpOnion()}/x`]) {
      const env = fakeEnv({ ASSETS: publicAssets(), ...(ONION_ADDRESS === undefined ? {} : { ONION_ADDRESS }) });
      for (const path of ["/", "/anonymous"]) expect((await get(env, path)).headers.get("onion-location"), `${ONION_ADDRESS} ${path}`).toBeNull();
      expect((await (await get(env, "/health")).json()).onion).toBeUndefined();
    }
  });

  it("/health names the onion address when it is valid (the pages show it from there)", async () => {
    const host = madeUpOnion();
    const j = await (await get(fakeEnv({ ONION_ADDRESS: `http://${host.toUpperCase()}/` }), "/health")).json();
    expect(j).toMatchObject({ ok: true, onion: host });
  });
});

describe("the pages say it as it is built", () => {
  const PUBLIC = new URL("../../public/", import.meta.url);
  const read = (f) => readFileSync(new URL(f, PUBLIC), "utf8");
  const words = (html) => html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/g, " ").replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ");
  const section = (html) => words(html.slice(html.indexOf('<h2 id="tor">'), html.indexOf("<h2", html.indexOf('<h2 id="tor">') + 4)));

  it("/anonymous and /privacy: \"Use Domi over Tor\", with the address's place (\"coming soon\" until the server names one) and what each side gets", () => {
    const pool = `$${caps({}).onionUsd.toFixed(2)} a day`;
    for (const page of ["anonymous.html", "privacy.html"]) {
      const html = read(page);
      expect(html, page).toContain('<h2 id="tor">Use Domi over Tor</h2>');
      expect(html, page).toContain('<strong class="onion-addr" data-onion>coming soon</strong>');
      expect(html, page).toMatch(/<script type="module" src="\/js\/onion\.js\?v=1" integrity="sha384-[A-Za-z0-9+/=]{64}"><\/script>/);
      expect(html, page).toContain('href="#tor"');
      const t = section(html);
      for (const said of [
        "Trust only the address shown here, on https://domi.dominares.org",
        "Your address stays inside the Tor network",
        "The mirror gets your request from Tor, and Cloudflare and Domi's server get it from the mirror: none of them gets your address",
        "Domi's code doesn't read or keep even the mirror's address",
        "Tor's encryption ends at the mirror, so the mirror's computer has your request in plain form while it passes it on",
        "that can't be proven from outside",
        "Cloudflare opens it like any request",
        "can say who you are",
        `shares one daily pool (${pool}`,
        "the only place the network could guess is the mirror's",
        "can sometimes match them by timing",
        "while the mirror's computer is on and online",
      ]) expect(t.toLowerCase(), `${page}: ${said}`).toContain(said.toLowerCase());
      // never more than that: not "fully anonymous", not that anyone "can't see" you
      expect(t, page).not.toMatch(/fully anonymous|untraceable|completely|can(?:'|no)t see|never sees|guarantee|100%/i);
    }
    // /private says what its first box shows through the onion address, and points to it
    const priv = words(read("private.html"));
    expect(priv).toContain("Through Domi's onion address (Tor), the server reads no address at all: you are counted in the onion pool");
    expect(read("private.html")).toContain('href="/privacy#tor"');
  });

  it("js/onion.js takes only an onion host from /health, and writes it as text and one link that tells nobody where it came from", async () => {
    const { onionFrom, showOnion } = await import("../../public/js/onion.js");
    const host = madeUpOnion();
    expect(onionFrom({ ok: true, onion: host })).toBe(host);
    for (const bad of [null, {}, { onion: "" }, { onion: `${host}/` }, { onion: `http://${host}` }, { onion: "<b>x</b>.onion" }, { onion: host.toUpperCase() }, { onion: 7 }]) expect(onionFrom(bad), JSON.stringify(bad)).toBe("");
    const made = [];
    const doc = { createElement: (tag) => { const el = { tag }; made.push(el); return el; } };
    const slots = [1, 2].map(() => ({ replaceChildren(...kids) { this.kids = kids; } }));
    showOnion(slots, host, doc);
    for (const s of slots) expect(s.kids).toHaveLength(1);
    expect(made).toEqual([1, 2].map(() => ({ tag: "a", href: `http://${host}/`, rel: "noopener noreferrer", textContent: `http://${host}/` })));
    const js = read("js/onion.js");
    expect(js).not.toMatch(/innerHTML|insertAdjacentHTML|document\.write|localStorage|sessionStorage/);
    expect(js).toContain('fetch("/health", { cache: "no-store" })');
  });

  it("/private's rows: the onion pool through the onion address, an address otherwise, and no numbers when a receipt holds none", async () => {
    const { youRows, placeRows, NOT_SHOWN } = await import("../../public/js/private.js");
    const KEY = newKey();
    const env = fakeEnv({ ONION_KEY: KEY });
    const onion = await seen(env, { key: KEY });
    const rows = Object.fromEntries(youRows(onion.you).map(([k, v]) => [k, v]));
    expect(rows["Your address, as the network reported it"]).toMatch(/^None: you came through Domi's onion mirror/);
    expect(rows["What Domi counts you under"]).toMatch(/^the onion pool \(one daily share for everyone who comes through Domi's onion address/);
    expect(rows["The onion pool's scrambled id today (the same for everyone on the onion address)"]).toBe(onion.you.idToday);
    expect(rows["AI time used today"]).toBe("$0.0000 of the onion pool's $0.50 daily share (everyone on the onion address together)");
    expect(rows["Web searches today"]).toBe("0 of 15");
    expect(JSON.stringify(rows)).not.toContain(MIRROR);
    expect(placeRows(onion.place)[0][1]).toMatch(/^None about you/);
    // the ordinary receipt reads as it always did
    const home = await seen(env);
    const mine = Object.fromEntries(youRows(home.you).map(([k, v]) => [k, v]));
    expect(mine["Your address, as the network reported it"]).toBe(MIRROR);
    expect(mine["Your scrambled id today (this is what is kept, never the address)"]).toBe(home.you.idToday);
    expect(mine["AI time used today"]).toBe("$0.0000 of your $0.05 daily share");
    expect(mine["Voice used today"]).toBe("0 of 1500 characters");
    expect(mine["Web searches today"]).toBe("0 of 5");
    expect(placeRows(home.place)[0][1]).toBe("No");
    // a receipt the mirror held the counts back from (the server didn't know its key): it says so, never "0"
    const held = youRows({ address: "Hidden by the onion mirror.", countedAs: "the onion mirror", countedHow: "x", limits: home.you.limits });
    for (const [label, value] of held.slice(2)) expect(value, label).toBe(NOT_SHOWN);
  });
});

