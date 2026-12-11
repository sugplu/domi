// Fair shares of web search (src/search-quota.js, src/tools/websearch.js): each address makes a few searches a day,
// an IPv6 network counts together, the day's last searches are kept for people who haven't searched yet, and the
// preview Worker has its own small daily most. With the real Budget object (in memory) and production's numbers, and a
// stand-in search server that keeps the real one's daily cap of 100 and answers as it does (counted, used, limit,
// left). No network, no AI.
//
// SEARCHES IN FLIGHT (the fifth review's major): the reserve was decided from the search server's last REPORTED count,
// so a burst of searches that all arrived before any was answered drained all 100. Here the day's ledger runs one
// call at a time (as a Durable Object does), the search server counts a search when it arrives and answers after a
// delay of its own (so answers come back out of order), and bursts of every shape are held to the stated numbers.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { webSearch, SEARCH_SAYS, SEARCH_SHARE_SAYS, chargeSearch, settleSearch } from "../../src/tools/websearch.js";
import { searchLimits, takeSearch, doneSearch, searchesOf, searchRoom, SEARCH_PREFIX, SEARCH_FLY_MS } from "../../src/search-quota.js";
import { Budget, budgetMeter, pacificDate, personId, capMessage } from "../../src/budget.js";
import { searchStub, stubResults } from "../stubs/search-stub.js";
import { fakeEnv, memoryStorage } from "../helpers.js";

const NOW = new Date("2026-12-04T20:00:00Z");
// Production's dollar numbers (wrangler.jsonc "vars"); the search numbers are the code's defaults, which are production's.
const PROD = { DAILY_USD_CAP: "3.00", IMAGE_DAILY_USD_CAP: "1.00", IP_DAILY_USD_CAP: "0.05", NET56_DAILY_USD_CAP: "0.15", NET48_DAILY_USD_CAP: "0.45", NEWCOMER_SHARE: "0.25" };

/** A small, repeatable random number source (so a burst's order is the same on every run, and different per seed). */
function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * The search server's own daily cap, the way private-search keeps it: a search is counted when it arrives (before
 * Brave is asked), and the answer says counted, used, limit and left; "budget" (counted: false, with its numbers) once
 * it is out. `delay` (ms, or a function of the call's number): how long it takes to answer, so searches overlap and
 * answer out of order.
 */
function poolServer(limit = 100, { delay = 0 } = {}) {
  const pool = { used: 0, limit };
  let n = 0;
  const server = searchStub({
    search: async ({ query, kind = "web", count = 5 }) => {
      const wait = typeof delay === "function" ? delay(n++) : delay;
      if (pool.used + 1 > pool.limit) return { ok: false, reason: "budget", counted: false, used: pool.used, limit: pool.limit, left: 0 };
      pool.used++;
      const at = { used: pool.used, limit: pool.limit, left: pool.limit - pool.used };
      if (wait) await new Promise((done) => setTimeout(done, wait));
      return { ok: true, kind, query, counted: true, ...at, results: stubResults(query, kind, count) };
    },
  });
  return Object.assign(server, { pool });
}
const v4 = (i) => `198.51.${100 + Math.floor(i / 250)}.${(i % 250) + 1}`;
/** An address in one IPv6 /48 (number `w`): /56 number `k`, /64 number `j` inside it. */
const v6 = (k, j = 0, host = 1, w = 0) => `2001:db8:${(0xabcd + w).toString(16)}:${((k << 8) | j).toString(16)}::${host.toString(16)}`;

/**
 * A Budget namespace whose objects run one call at a time, as a Durable Object does (its input gate). `busy`: each call
 * waits a turn of the event loop first, as on a busy ledger, so answers come back while other searches are still being
 * counted.
 */
function serialBudgets(env, { busy = false } = {}) {
  const objs = new Map();
  return {
    idFromName: (n) => n,
    get: (id) => {
      if (!objs.has(id)) {
        const target = new Budget({ storage: memoryStorage() }, env);
        let queue = Promise.resolve();
        objs.set(id, new Proxy(target, {
          get(t, prop) {
            const v = t[prop];
            if (typeof v !== "function") return v;
            return (...args) => {
              const run = queue.then(async () => {
                if (busy) await new Promise((done) => setTimeout(done, 0));
                return v.apply(t, args);
              });
              queue = run.catch(() => {});
              return run;
            };
          },
        }));
      }
      return objs.get(id);
    },
  };
}

function setup(more = {}, server = poolServer(), { serial = false, busy = false } = {}) {
  const env = fakeEnv({ ...PROD, SEARCH: server, ...more });
  if (serial) env.BUDGET = serialBudgets(env, { busy });
  const search = (ip, query = "tide times la jolla") => webSearch({ query }, { env, meter: budgetMeter(env, NOW, ip) });
  return { env, server, search };
}
/** How many searches `ip` made on the test's day, as the ledger counts them (under that day's id). */
async function countOf(env, ip) {
  const day = env.BUDGET.get(pacificDate(NOW));
  return searchesOf(day.ctx.storage, { who: await personId(await day.salt(), ip) });
}
async function tally(search, ip, tries) {
  let ok = 0;
  let last = null;
  for (let i = 0; i < tries; i++) {
    last = await search(ip);
    if (last.live) ok++;
  }
  return { ok, last };
}
/**
 * Every search of `asks` ([ip, ...]) at once, in a shuffled order: how many were made, and each answer. `stagger` (ms):
 * each starts up to that much later, so some are answered while others are still being counted.
 */
async function burst(search, asks, seed = 1, { stagger = 0 } = {}) {
  const r = rng(seed);
  const order = asks.map((ip, i) => ({ ip, i, k: r(), wait: Math.floor(r() * stagger) })).sort((a, b) => a.k - b.k);
  const answers = await Promise.all(order.map(async ({ ip, wait }) => {
    if (wait) await new Promise((done) => setTimeout(done, wait));
    return search(ip);
  }));
  return { made: answers.filter((a) => a.live).length, answers, order };
}
const times = (ips, n) => ips.flatMap((ip) => Array.from({ length: n }, () => ip));

describe("the numbers", () => {
  it("production: 5 an address, 10 an IPv6 /56, 15 a /48, the last 40 kept; no Worker-wide most (the search server's cap holds, 100 until it says)", () => {
    expect(searchLimits({})).toEqual({ person: 5, net56: 10, net48: 15, reserve: 40, dayMax: Infinity, pool: 100 });
    expect(searchLimits({ SEARCH_PERSON_DAILY: "0" }).person).toBe(0); // "0" switches a share off
    expect(searchLimits({ SEARCH_PERSON_DAILY: "x", SEARCH_DAY_MAX: "-3" })).toMatchObject({ person: 5, dayMax: Infinity }); // broken numbers fall back
  });

  it("wrangler.jsonc says the same: production's are the raised ones of 2026-12-10, preview has its own 10 a day, the one-address browser test is roomy", () => {
    const cfg = JSON.parse(readFileSync(new URL("../../wrangler.jsonc", import.meta.url), "utf8").split("\n").filter((l) => !l.trim().startsWith("//")).join("\n"));
    // production since 2026-12-10 (the owner raised web search): three times the shares, four times the day and the reserve
    expect(searchLimits(cfg.vars)).toEqual({ ...searchLimits({}), person: 15, net56: 30, net48: 45, reserve: 160, pool: 400 });
    expect(searchLimits(cfg.env.preview.vars)).toEqual({ ...searchLimits({}), dayMax: 10 });
    expect(searchLimits(cfg.env.mock.vars).person).toBeGreaterThanOrEqual(500);
    expect(cfg.env.mock.vars.SEARCH_DAY_MAX).toBeUndefined();
  });
});

describe("one person, one network (the third review's measurements, with production's numbers)", () => {
  it("one IPv4 address: 5 searches, then its own plain refusal, and the search server isn't asked again", async () => {
    const { server, search } = setup();
    const { ok, last } = await tally(search, "203.0.113.9", 12);
    expect(ok).toBe(5);
    expect(last.text).toContain(SEARCH_SHARE_SAYS.search_person);
    expect(server.calls).toHaveLength(5);
    expect((await search("203.0.113.10")).live).toBe(true); // somebody else is not held up
  });

  it("an IPv6 /48 rotating across its /56s and /64s: 15 in all (it was 88)", async () => {
    const { server, search } = setup();
    let ok = 0;
    for (let k = 0; k < 40; k++) for (let j = 0; j < 3; j++) if ((await search(v6(k, j))).live) ok++;
    expect(ok).toBe(15);
    expect(server.calls).toHaveLength(15);
    // one home (/56) alone: 10, across its /64s
    const home = setup();
    let mine = 0;
    for (let j = 0; j < 30; j++) if ((await home.search(v6(7, j))).live) mine++;
    expect(mine).toBe(10);
    expect((await home.search(v6(7, 99))).text).toContain(SEARCH_SHARE_SAYS.search_net);
  });

  it("twelve IPv4 addresses: 60, then the last 40 are kept for people who haven't searched (it was 108)", async () => {
    const { server, search } = setup();
    let ok = 0;
    for (let i = 0; i < 12; i++) ok += (await tally(search, v4(i), 8)).ok;
    expect(ok).toBe(60);
    expect(server.pool.used).toBe(60);
    // the same twelve can't search any more today, and 40 are left for everybody else
    for (let i = 0; i < 12; i++) expect((await search(v4(i))).text).toContain(SEARCH_SHARE_SAYS.search_person);
    expect(server.pool.used).toBe(60);
    // a newcomer can: one search each
    const { ok: fresh, last } = await tally(search, "203.0.113.200", 3);
    expect(fresh).toBe(1);
    expect(last.text).toContain(SEARCH_SHARE_SAYS.search_saved);
  });

  it("using the day up takes 52 addresses (12 x 5, then 40 newcomers once each); 30 leave searches for everybody else", async () => {
    const thirty = setup();
    for (let i = 0; i < 30; i++) await tally(thirty.search, v4(i), 6);
    expect(thirty.server.pool.used).toBe(60 + 18);
    expect((await thirty.search("203.0.113.77")).live).toBe(true); // a visitor who comes later still gets one
    const { server, search } = setup();
    for (let i = 0; i < 52; i++) await tally(search, v4(i), 6);
    expect(server.pool.used).toBe(100);
    const late = await search("203.0.113.78");
    expect(late.live).toBe(false);
    expect(late.text).toContain(SEARCH_SAYS.budget); // the search server's own "out for today"
  });

  it("the preview Worker makes at most 10 a day of the search server's 100, whoever asks", async () => {
    const { server, search } = setup({ SEARCH_DAY_MAX: "10" });
    let ok = 0;
    for (let i = 0; i < 20; i++) if ((await search(v4(i))).live) ok++;
    expect(ok).toBe(10);
    expect(server.pool.used).toBe(10);
    expect((await search(v4(99))).text).toContain(SEARCH_SAYS.budget);
  });
});

describe("searches in flight count: bursts are held to the same numbers (the fifth review's major)", () => {
  // The search server answers in 1 to 25 ms, in no particular order; the ledger runs one call at a time.
  const jitter = (seed) => {
    const r = rng(seed);
    return () => 1 + Math.floor(r() * 25);
  };
  const burstSetup = (seed, more = {}) => setup(more, poolServer(100, { delay: jitter(seed) }), { serial: true });

  it("one IPv4 address firing 12 at once: 5 made, 7 refused in its own words, and the search server asked 5 times", async () => {
    for (const seed of [1, 2, 3]) {
      const { server, search } = burstSetup(seed);
      const { made, answers } = await burst(search, times(["203.0.113.9"], 12), seed);
      expect(made, `seed ${seed}`).toBe(5);
      expect(answers.filter((a) => a.text.includes(SEARCH_SHARE_SAYS.search_person))).toHaveLength(7);
      expect(server.calls).toHaveLength(5);
    }
  });

  it("an IPv6 /48 firing across 40 /56s x 3 /64s at once: 15 made", async () => {
    for (const seed of [4, 5]) {
      const { server, search } = burstSetup(seed);
      const asks = [];
      for (let k = 0; k < 40; k++) for (let j = 0; j < 3; j++) asks.push(v6(k, j));
      const { made } = await burst(search, asks, seed);
      expect(made, `seed ${seed}`).toBe(15);
      expect(server.pool.used).toBe(15);
    }
  });

  it("20 IPv4 addresses x 5 at once at the start of the day: 60, plus at most one each for addresses that hadn't searched yet; 32 or more stay for others, and the same 20 get nothing more", async () => {
    for (const seed of [6, 7, 8, 9]) {
      const { env, server, search } = burstSetup(seed);
      const ips = Array.from({ length: 20 }, (_, i) => v4(i));
      const { made } = await burst(search, times(ips, 5), seed);
      expect(made, `seed ${seed}`).toBe(server.pool.used);
      expect(made).toBeGreaterThanOrEqual(60);
      expect(made).toBeLessThanOrEqual(68); // was 100: twelve addresses or more hold the first 60, the rest can only be newcomers
      const counts = await Promise.all(ips.map((ip) => countOf(env, ip)));
      expect(counts.every((c) => c >= 1 && c <= 5)).toBe(true);
      expect(counts.reduce((a, b) => a + b, 0)).toBe(made);
      expect(100 - server.pool.used).toBeGreaterThanOrEqual(32);
      // the same twenty, all at once again: nothing (each has searched, and what is left is kept)
      const again = await burst(search, times(ips, 5), seed + 100);
      expect(again.made).toBe(0);
      expect(server.pool.used).toBe(made);
      // what Domi thinks is left is exactly what the server has, once nothing is in flight
      const day = env.BUDGET.get(pacificDate(NOW));
      expect(await searchRoom(day.ctx.storage, env)).toBe(100 - server.pool.used);
    }
  });

  it("on a busy ledger, where answers come back while other searches are still being counted: the same numbers, never fewer", async () => {
    // (an earlier version of the count took a search the server had already counted off twice while it was in flight:
    // here that held a burst to 32 searches where the stated numbers give 60 or more)
    for (const seed of [20, 21, 22]) {
      const { env, server, search } = setup({}, poolServer(100, { delay: (n) => 2 + (n % 5) * 6 }), { serial: true, busy: true });
      const ips = Array.from({ length: 20 }, (_, i) => v4(i));
      const { made } = await burst(search, times(ips, 5), seed, { stagger: 60 });
      expect(made, `seed ${seed}`).toBeGreaterThanOrEqual(60);
      expect(made).toBeLessThanOrEqual(68);
      expect(server.pool.used).toBe(made);
      const day = env.BUDGET.get(pacificDate(NOW));
      expect(await searchRoom(day.ctx.storage, env)).toBe(100 - made);
      const asks = [];
      for (let w = 0; w < 7; w++) for (let k = 0; k < 15; k++) asks.push(v6(k, 0, 1, w));
      const six = setup({}, poolServer(100, { delay: (n) => 2 + (n % 4) * 8 }), { serial: true, busy: true });
      const r = await burst(six.search, asks, seed, { stagger: 60 });
      expect(r.made, `seed ${seed}`).toBeGreaterThanOrEqual(60);
      expect(r.made).toBeLessThanOrEqual(63);
    }
  });

  it("an answer that comes back while searches the server counted before it are still out doesn't count them twice", async () => {
    // The server counts 40 searches and holds their answers; the last one it counted answers first (its count, 40,
    // includes the 39 still out). Counting both the server's 40 and the 39 in flight would leave 21 and hold back the
    // next people at once; each search counts once here, so 20 more go through before the last 40 are kept.
    const gates = [];
    const pool = { used: 0, limit: 100 };
    const server = searchStub({
      search: async ({ query, kind = "web", count = 5 }) => {
        pool.used++;
        const at = { used: pool.used, limit: pool.limit, left: pool.limit - pool.used };
        await new Promise((open) => gates.push({ open, at }));
        return { ok: true, kind, query, counted: true, ...at, results: stubResults(query, kind, count) };
      },
    });
    const { search } = setup({}, server, { serial: true });
    const first = Array.from({ length: 8 }, (_, i) => v4(i));
    const firstBurst = burst(search, times(first, 5), 23);
    while (server.calls.length < 40) await new Promise((done) => setTimeout(done, 2));
    gates.sort((a, b) => b.at.used - a.at.used)[0].open(); // the 40th answers first
    await new Promise((done) => setTimeout(done, 20));
    const second = Array.from({ length: 8 }, (_, i) => v4(100 + i));
    const secondBurst = burst(search, times(second, 5), 24);
    // (wait until the second burst has been counted: the calls stop growing)
    for (let seen = -1; seen !== server.calls.length;) {
      seen = server.calls.length;
      await new Promise((done) => setTimeout(done, 40));
    }
    for (const g of gates) g.open();
    const [a, b] = await Promise.all([firstBurst, secondBurst]);
    expect(a.made).toBe(40);
    // 20 more before the line at 60 (from four or more of the eight), then one each for the others: never just the 8
    // newcomers that counting the 39 twice left room for
    expect(b.made).toBeGreaterThanOrEqual(20);
    expect(b.made).toBeLessThanOrEqual(24);
    expect(server.calls).toHaveLength(a.made + b.made);
  });

  it("7 IPv6 /48s x 15 at once, rotating their /56s: 60, plus at most one each for /48s that hadn't searched", async () => {
    for (const seed of [10, 11]) {
      const { server, search } = burstSetup(seed);
      const asks = [];
      for (let w = 0; w < 7; w++) for (let k = 0; k < 15; k++) asks.push(v6(k, 0, 1, w));
      const { made } = await burst(search, asks, seed);
      expect(made, `seed ${seed}`).toBeGreaterThanOrEqual(60);
      expect(made).toBeLessThanOrEqual(63); // four /48s or more hold the first 60 (15 each); three can still be newcomers. Was 100.
      expect(server.pool.used).toBe(made);
    }
  });

  it("mid-day, after 30 ordinary searches: 14 IPv4 addresses x 5 at once take at most 30 + one each for newcomers (was all 70)", async () => {
    for (const seed of [12, 13]) {
      const { server, search } = burstSetup(seed);
      for (let i = 0; i < 30; i++) await search(v4(200 + i)); // thirty people, one search each
      expect(server.pool.used).toBe(30);
      const ips = Array.from({ length: 14 }, (_, i) => v4(i));
      const { made } = await burst(search, times(ips, 5), seed);
      expect(made, `seed ${seed}`).toBeGreaterThanOrEqual(30);
      expect(made).toBeLessThanOrEqual(30 + 14 - 6); // the 30 before the line come from 6 or more of them
      expect(100 - server.pool.used).toBeGreaterThanOrEqual(40 - 8);
    }
  });

  it("using the day up takes 52 addresses at once too: 51 addresses x 6 at once never do, in any order", async () => {
    for (const seed of [14, 15, 16, 17, 18]) {
      const { server, search } = burstSetup(seed);
      const ips = Array.from({ length: 51 }, (_, i) => v4(i));
      await burst(search, times(ips, 6), seed);
      const before = server.pool.used;
      expect(before, `seed ${seed}`).toBeLessThan(100);
      // the last searches go one each to people who come later, at once or not
      const late = Array.from({ length: 60 }, (_, i) => v4(300 + i));
      const { made } = await burst(search, late, seed + 1);
      expect(made).toBe(100 - before);
      expect(server.pool.used).toBe(100);
    }
  });

  it("a newcomer arriving during a burst still gets one: the reserve holds while searches are in flight", async () => {
    const { server, search } = setup({}, poolServer(100, { delay: 30 }), { serial: true });
    const ips = Array.from({ length: 13 }, (_, i) => v4(i));
    const flood = burst(search, times(ips, 5), 19);
    await new Promise((done) => setTimeout(done, 5)); // the burst is counted and in flight, not yet answered
    const newcomer = await search("203.0.113.250");
    await flood;
    expect(newcomer.live).toBe(true);
    expect(server.pool.used).toBeLessThanOrEqual(60 + 1 + 1);
  });

  it("what Domi thinks is left never runs ahead of the search server, while searches are in flight and answer out of order", async () => {
    const env = fakeEnv({ ...PROD });
    const st = memoryStorage();
    const server = { used: 0, limit: 100 };
    const r = rng(21);
    const flying = [];
    for (let step = 0; step < 400; step++) {
      // take one (anyone may: a new id each time), or settle one in flight, in a random order
      if (flying.length < 30 && (r() < 0.55 || !flying.length)) {
        const t = await takeSearch(st, env, { who: `w${step}` });
        if (!t.ok) continue;
        const counted = r() < 0.9 ? (server.used < server.limit ? (server.used++, true) : false) : false;
        flying.push({ ticket: t.ticket, who: `w${step}`, counted, at: counted ? { used: server.used, limit: server.limit } : {} });
      } else {
        const [f] = flying.splice(Math.floor(r() * flying.length), 1);
        await doneSearch(st, env, { who: f.who, ticket: f.ticket, counted: f.counted, ...f.at });
      }
      // (here the server counts a search the moment it is taken, so what is left in truth is limit - used)
      expect(await searchRoom(st, env)).toBeLessThanOrEqual(server.limit - server.used);
    }
    for (const f of flying.splice(0)) await doneSearch(st, env, { who: f.who, ticket: f.ticket, counted: f.counted, ...f.at });
    expect(await searchRoom(st, env)).toBe(server.limit - server.used);
  });
});

describe("counting fairly", () => {
  it("a search the search server says it didn't make doesn't count; one it made, or may have paid for, does", async () => {
    let answer = { ok: false, reason: "personal", counted: false };
    const server = searchStub({ search: ({ query }) => answer ?? { ok: true, kind: "web", query, counted: true, used: 10, limit: 100, left: 90, results: stubResults(query) } });
    const { env, search } = setup({}, server);
    const ip = "203.0.113.9";
    const count = () => countOf(env, ip);
    for (const a of [{ ok: false, reason: "personal", counted: false }, { ok: false, reason: "bad-query", counted: false }, { ok: false, reason: "upstream", status: 503, counted: false }, { ok: false, reason: "budget", counted: false }]) {
      answer = a;
      await search(ip);
      expect(await count(), a.reason).toBe(0);
    }
    answer = { ok: false, reason: "upstream", status: 0, counted: true, used: 9, limit: 100, left: 91 }; // it stopped waiting: it may have been paid for
    await search(ip);
    expect(await count()).toBe(1);
    answer = null;
    await search(ip);
    expect(await count()).toBe(2);
  });

  it("refund only when the server says the search was not made: a call that broke keeps the count", async () => {
    const broke = setup({}, searchStub({ search: () => { throw new Error("the entrypoint isn't there"); } }));
    await broke.search("203.0.113.9");
    expect(await countOf(broke.env, "203.0.113.9")).toBe(1);
    // a server that doesn't say (an older one): its contract decides, and a Brave refusal is given back
    const older = setup({}, searchStub({ search: () => ({ ok: false, reason: "upstream", status: 429 }) }));
    await older.search("203.0.113.9");
    expect(await countOf(older.env, "203.0.113.9")).toBe(0);
  });

  it("a dollar share that is used up gives the count back too", async () => {
    const { env, search } = setup({ IP_DAILY_USD_CAP: "0.001" });
    const r = await search("203.0.113.9");
    expect(r.text).toContain(capMessage("ip_cap"));
    expect(await countOf(env, "203.0.113.9")).toBe(0);
    const ok = setup();
    await ok.search("203.0.113.9");
    expect(await countOf(ok.env, "203.0.113.9")).toBe(1); // (the same check, where it does count)
  });

  it("the search server's count decides when the last searches are kept, and a newcomer's search brings it up to date", async () => {
    const server = poolServer(100);
    server.pool.used = 70; // 30 left: inside the 40 kept for newcomers
    const { search } = setup({}, server);
    expect((await search("203.0.113.1")).live).toBe(true); // a newcomer; Domi learns 29 are left
    expect((await search("203.0.113.1")).text).toContain(SEARCH_SHARE_SAYS.search_saved);
    // the owner raises the cap during the day: the next newcomer's search brings the new count, and the line lifts
    server.pool.limit = 300;
    expect((await search("203.0.113.2")).live).toBe(true);
    expect((await search("203.0.113.1")).live).toBe(true);
  });

  it("once the search server's last search said none are left, people who searched aren't sent to it again; a newcomer still asks (so a raised cap is found)", async () => {
    const server = poolServer(100);
    server.pool.used = 97;
    const { search } = setup({}, server);
    for (const ip of ["203.0.113.1", "203.0.113.2", "203.0.113.3"]) expect((await search(ip)).live).toBe(true);
    expect(server.pool.used).toBe(100);
    const before = server.calls.length;
    expect((await search("203.0.113.1")).text).toContain(SEARCH_SHARE_SAYS.search_day); // "had its fill for today"
    expect(SEARCH_SHARE_SAYS.search_day).toBe(SEARCH_SAYS.budget);
    expect(server.calls.length).toBe(before);
    expect((await search("203.0.113.4")).text).toContain(SEARCH_SAYS.budget);
    expect(server.calls.length).toBe(before + 1);
    // the cap raised: the next newcomer's search brings the new count, and everybody may search again
    server.pool.limit = 200;
    expect((await search("203.0.113.5")).live).toBe(true);
    expect((await search("203.0.113.1")).live).toBe(true);
  });

  it("a refusal without numbers (the mock's marker for one) says nothing about what is left; one with numbers holds back those who searched, and a newcomer still asks", async () => {
    let out = true;
    const server = searchStub({ search: ({ query }) => (out ? { ok: false, reason: "budget", counted: false } : { ok: true, kind: "web", query, counted: true, used: 1, limit: 100, left: 99, results: stubResults(query) }) });
    const { search } = setup({}, server);
    expect((await search("203.0.113.1")).text).toContain(SEARCH_SAYS.budget);
    out = false;
    expect((await search("203.0.113.1")).live).toBe(true);
    out = true;
    await search("203.0.113.1");
    out = false;
    expect((await search("203.0.113.1")).live).toBe(true);
    // the real server's "out for today" comes with its numbers, and Domi learns from them
    const real = poolServer(100);
    real.pool.used = 50;
    const day = setup({}, real);
    expect((await day.search("203.0.113.1")).live).toBe(true); // Domi learns 49 are left
    real.pool.used = 100; // the preview Worker (or anyone else on that server's day) used the rest
    expect((await day.search("203.0.113.1")).text).toContain(SEARCH_SAYS.budget); // asked, and told so with its numbers
    expect((await day.search("203.0.113.1")).text).toContain(SEARCH_SHARE_SAYS.search_day); // now known: not asked again
    expect(real.calls).toHaveLength(2);
    expect((await day.search("203.0.113.2")).text).toContain(SEARCH_SAYS.budget); // a newcomer always asks
    expect((await day.search("203.0.113.2")).text).toContain(SEARCH_SAYS.budget); // and stays one: a refused search doesn't count
    expect(real.calls).toHaveLength(4);
  });

  it("a ledger that can't count means no search (fails closed), and a count is given back when the dollars can't be taken", async () => {
    const server = searchStub();
    const broken = { searchSlot: async () => { throw new Error("down"); }, reserve: async () => ({ ok: true, id: "r" }), settle: async () => {} };
    expect((await webSearch({ query: "q" }, { env: { SEARCH: server }, meter: broken })).text).toMatch(/couldn't check today's share/);
    expect(server.calls).toEqual([]);
    const log = [];
    const meter = { searchSlot: async () => ({ ok: true, ticket: "t1" }), searchDone: async (o) => log.push(o), reserve: async () => ({ ok: false, reason: "daily_cap" }), settle: async () => {} };
    expect(await chargeSearch(meter)).toMatchObject({ ok: false, reason: "daily_cap" });
    expect(log).toEqual([{ ticket: "t1", counted: false }]);
    // an unknown refusal from the count is the person's own (never a search)
    expect(await chargeSearch({ searchSlot: async () => ({ ok: false, reason: "weird" }) })).toMatchObject({ ok: false, say: SEARCH_SHARE_SAYS.search_person });
    // settle: the ticket goes back with the server's word and numbers; the dollars stay unless it says "not made"
    const seen = [];
    const m2 = { searchDone: async (o) => seen.push(["done", o]), settle: async (o) => seen.push(["settle", o]) };
    await settleSearch(m2, { ok: true, id: "x", ticket: "a" }, { ok: true, counted: true, used: 59, limit: 100, left: 41, results: [] });
    await settleSearch(m2, { ok: true, id: "y", ticket: "b" }, { ok: false, reason: "budget", counted: false, used: 100, limit: 100, left: 0 });
    await settleSearch(m2, { ok: true, id: "z", ticket: "c" }, { ok: false, reason: "upstream", status: 0, broke: true, counted: null, used: null, limit: null, left: null });
    await settleSearch(m2, { ok: true, id: "w", ticket: "d" }, null); // never asked
    expect(seen).toEqual([
      ["done", { ticket: "a", counted: true, used: 59, limit: 100, left: 41 }], ["settle", { id: "x", usd: 0.005 }],
      ["done", { ticket: "b", counted: false, used: 100, limit: 100, left: 0 }], ["settle", { id: "y", usd: 0 }],
      ["done", { ticket: "c", counted: null, used: null, limit: null, left: null }], ["settle", { id: "z", usd: 0.005 }],
      ["done", { ticket: "d", counted: false, used: null, limit: null, left: null }], ["settle", { id: "w", usd: 0 }],
    ]);
  });
});

describe("what is kept", () => {
  it("only counts, under the day's scrambled ids (never an address), deleted with the day's other counts", async () => {
    const { env, search } = setup();
    await search("203.0.113.9");
    await search(v6(3, 4));
    const obj = env.BUDGET.get(pacificDate(NOW));
    const keys = [...obj.ctx.storage.map.keys()].filter((k) => k.startsWith(SEARCH_PREFIX)).sort();
    expect(keys.filter((k) => k.startsWith("srch:n:"))).toHaveLength(4); // the IPv4 address; the /64, its /56 and its /48
    expect(keys).toContain("srch:day");
    expect(keys).toContain("srch:used");
    expect(keys).toContain("srch:limit");
    expect(keys).toContain("srch:usedAt");
    expect(keys.filter((k) => k.startsWith("srch:fly:"))).toEqual([]); // nothing in flight once both are answered
    const stored = JSON.stringify([...obj.ctx.storage.map.entries()]);
    for (const secret of ["203.0.113.9", "2001:db8", "tide", "la jolla"]) expect(stored, secret).not.toContain(secret);
    expect(keys.every((k) => /^srch:(?:day|used|usedAt|limit|n:[0-9a-f]{32})$/.test(k))).toBe(true);
    await obj.ctx.storage.put("whoUntil", Date.now() - 1);
    await obj.alarm();
    expect([...obj.ctx.storage.map.keys()].filter((k) => k.startsWith(SEARCH_PREFIX))).toEqual([]);
  });

  it("the counting itself, on its own storage: tickets in flight, given back once, each search counted once", async () => {
    const st = memoryStorage();
    const nets = [{ id: "n56", tier: "56" }, { id: "n48", tier: "48" }];
    const t0 = Date.now();
    const tickets = [];
    for (let i = 0; i < 5; i++) {
      const t = await takeSearch(st, {}, { who: "a", nets }, t0);
      expect(t.ok).toBe(true);
      expect(t.ticket).toMatch(/^[0-9a-f-]{36}$/);
      tickets.push(t.ticket);
    }
    expect(await takeSearch(st, {}, { who: "a", nets }, t0)).toEqual({ ok: false, reason: "search_person" });
    expect(await searchRoom(st, {}, t0)).toBe(95); // five in flight, nothing said yet
    // one wasn't made: given back, once
    expect(await doneSearch(st, {}, { who: "a", nets, ticket: tickets[0], counted: false })).toEqual({ ok: true });
    expect(await doneSearch(st, {}, { who: "a", nets, ticket: tickets[0], counted: false })).toEqual({ ok: false });
    expect(st.map.get("srch:n:a")).toBe(4);
    expect(st.map.get("srch:n:n56")).toBe(4);
    expect(st.map.get("srch:day")).toBe(4);
    // the others were made: the server's numbers come with them, out of order; the highest count wins
    await doneSearch(st, {}, { who: "a", nets, ticket: tickets[2], counted: true, used: 3, limit: 100 });
    await doneSearch(st, {}, { who: "a", nets, ticket: tickets[1], counted: true, used: 2, limit: 100 });
    expect(st.map.get("srch:used")).toBe(3);
    // four counted here (two answered, two in flight); the server's 3 can't say more: each search counts once
    expect(await searchRoom(st, {}, t0)).toBe(100 - 4);
    await doneSearch(st, {}, { who: "a", nets, ticket: tickets[3], counted: true, used: 4, limit: 100 });
    // a server that says only what is left: read against the limit Domi knows
    await doneSearch(st, {}, { who: "a", nets, ticket: tickets[4], counted: true, left: 95 });
    expect(st.map.get("srch:used")).toBe(5);
    expect(await searchRoom(st, {}, t0)).toBe(95);
    // with 12 left, people who searched are held back; with none, they're told the day is used up
    await doneSearch(st, {}, { ticket: (await takeSearch(st, {}, { who: "x" }, t0)).ticket, used: 88, limit: 100 });
    expect(await takeSearch(st, {}, { who: "a", nets: [] }, t0)).toEqual({ ok: false, reason: "search_saved" });
    await doneSearch(st, {}, { ticket: (await takeSearch(st, {}, { who: "y" }, t0)).ticket, used: 100, limit: 100 });
    expect(await takeSearch(st, {}, { who: "x" }, t0)).toEqual({ ok: false, reason: "search_day" });
    expect((await takeSearch(st, {}, { who: "b", nets: [{ id: "other56", tier: "56" }] }, t0)).ok).toBe(true); // a newcomer still asks
    expect(await searchesOf(st, { who: "a" })).toBe(0); // not a day's id: nothing to show
    expect(await takeSearch(st, { SEARCH_DAY_MAX: "5" }, { who: "c" }, t0)).toEqual({ ok: false, reason: "search_day" });
    // a ticket nobody settled (the Worker died mid-search) stops counting as in flight after a while; its search stays
    // in this Worker's count, and in the person's
    const fresh = memoryStorage();
    await takeSearch(fresh, {}, { who: "z" }, t0);
    expect(await searchRoom(fresh, {}, t0)).toBe(99);
    expect(await searchRoom(fresh, {}, t0 + SEARCH_FLY_MS + 1)).toBe(99);
    expect(fresh.map.get("srch:n:z")).toBe(1);
    // another Worker on the same search server (the preview one) shows in the server's count: what is left follows
    // the larger number, with the searches counted here after the one that brought it
    const shared = memoryStorage();
    const a = await takeSearch(shared, {}, { who: "p" }, t0);
    await doneSearch(shared, {}, { ticket: a.ticket, counted: true, used: 11, limit: 100 }); // ten were the other Worker's
    expect(await searchRoom(shared, {}, t0)).toBe(89);
    await takeSearch(shared, {}, { who: "q" }, t0 + 5); // counted here after it: not in the server's 11
    expect(await searchRoom(shared, {}, t0 + 5)).toBe(88);
  });
});
