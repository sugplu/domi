// The onion mirror's pieces on their own (src/onion.js, src/ip.js, src/budget.js, src/search-quota.js): the key check,
// the version 3 onion address with its checksum, and the onion pool in the day's ledger. The Worker end to end is
// test/integration/onion.test.js. Every key and onion address here is made up for the run.
import { describe, it, expect } from "vitest";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { sha3_256, isOnionV3, onionAddress, onionKey, sameKey, ONION_KEY_MIN, ONION_KEY_MAX, ONION_HEADER } from "../../src/onion.js";
import { ipKey, netKeys, wideKey, ONION_POOL } from "../../src/ip.js";
import { Budget, caps, capMessage, idsFor, personId } from "../../src/budget.js";
import { takeSearch, doneSearch, searchesOf, searchLimits } from "../../src/search-quota.js";
import { REPORT_LIMITS } from "../../src/report.js";
import { clientIp, isOnion, markOnion, personKey } from "../../src/http.js";
import { memoryStorage, madeUpOnion, nodeSaysOnionV3 } from "../helpers.js";

const newKey = () => randomBytes(32).toString("hex");

describe("SHA3-256, written out for the onion address's checksum", () => {
  it("gives Node's own answer for every length around the block size", () => {
    for (const len of [0, 1, 2, 31, 47, 48, 100, 134, 135, 136, 137, 200, 271, 272, 273, 500, 1000]) {
      for (let i = 0; i < 4; i++) {
        const bytes = randomBytes(len);
        expect(Buffer.from(sha3_256(new Uint8Array(bytes))).toString("hex"), `length ${len}`).toBe(createHash("sha3-256").update(bytes).digest("hex"));
      }
    }
  });
});

describe("a version 3 onion host", () => {
  it("is taken only with its checksum and version right", () => {
    for (let i = 0; i < 40; i++) {
      const host = madeUpOnion();
      expect(host).toMatch(/^[a-z2-7]{55}d\.onion$/); // version 3 always ends in "d"
      expect(isOnionV3(host), host).toBe(true);
      expect(isOnionV3(madeUpOnion({ breakSum: true }))).toBe(false);
    }
    expect(isOnionV3(madeUpOnion({ version: 2 }))).toBe(false);
    const good = madeUpOnion();
    // One letter changed: where it falls on the checksum or the version, always refused; on the key, refused unless
    // the new key's checksum happens to be the same two bytes (Node's SHA3-256 decides, as Tor would).
    for (let at = 0; at < 56; at++) {
      const ch = good[at] === "a" ? "b" : "a";
      const changed = good.slice(0, at) + ch + good.slice(at + 1);
      expect(isOnionV3(changed), `letter ${at}`).toBe(nodeSaysOnionV3(changed));
      if (at >= 52) expect(isOnionV3(changed), `letter ${at}`).toBe(false);
    }
    for (const bad of ["", "onion", good.slice(1), `a${good}`, good.toUpperCase(), good.replace(".onion", ".onion."), good.replace(".onion", ".com"), `${good.slice(0, 56)}`, `${good.slice(0, 55)}1.onion`, `www.${good}`, `http://${good}`]) {
      expect(isOnionV3(bad), bad).toBe(false);
    }
  });

  it("ONION_ADDRESS: unset, empty or not valid gives none; a valid one is taken, written loosely or not", () => {
    const good = madeUpOnion();
    expect(onionAddress({})).toBe("");
    expect(onionAddress({ ONION_ADDRESS: "" })).toBe("");
    expect(onionAddress({ ONION_ADDRESS: good })).toBe(good);
    for (const loose of [` ${good}\n`, good.toUpperCase(), `http://${good}`, `http://${good}/`, `HTTP://${good.toUpperCase()}/`]) expect(onionAddress({ ONION_ADDRESS: loose }), loose).toBe(good);
    for (const bad of [madeUpOnion({ breakSum: true }), madeUpOnion({ version: 2 }), `https://${good}`, `http://${good}/x`, `${good}:80`, "domi.dominares.org", "coming soon", 42]) {
      expect(onionAddress({ ONION_ADDRESS: bad }), String(bad)).toBe("");
    }
    // the answer follows the setting when it changes
    const other = madeUpOnion();
    expect(onionAddress({ ONION_ADDRESS: good })).toBe(good);
    expect(onionAddress({ ONION_ADDRESS: other })).toBe(other);
    expect(onionAddress({})).toBe("");
  });
});

describe("the mirror's key", () => {
  it("counts only when it is long enough; spaces and a new line around it are not part of it", () => {
    const k = newKey();
    expect(ONION_HEADER).toBe("x-domi-via-onion");
    expect(onionKey({})).toBe("");
    expect(onionKey({ ONION_KEY: "" })).toBe("");
    expect(onionKey({ ONION_KEY: k })).toBe(k);
    expect(onionKey({ ONION_KEY: `${k}\n` })).toBe(k);
    expect(onionKey({ ONION_KEY: "a".repeat(ONION_KEY_MIN - 1) })).toBe("");
    expect(onionKey({ ONION_KEY: "a".repeat(ONION_KEY_MIN) })).toBe("a".repeat(ONION_KEY_MIN));
    expect(onionKey({ ONION_KEY: "a".repeat(ONION_KEY_MAX + 1) })).toBe("");
    expect(onionKey({ ONION_KEY: 12345 })).toBe("");
  });

  it("is compared over both values' fingerprints: equal only when equal", async () => {
    const k = newKey();
    expect(await sameKey(k, k)).toBe(true);
    // (The first character always changed: a random key starts with "0" one time in 16.)
    for (const other of [k.slice(0, -1), `${k}0`, `${k[0] === "0" ? "1" : "0"}${k.slice(1)}`, "", k.toUpperCase() === k ? `${k}x` : k.toUpperCase(), newKey()]) expect(await sameKey(other, k), other).toBe(false);
  });
});

describe("the onion pool's key is no address's", () => {
  it("ipKey never makes it, whatever a header says, and it has no networks", () => {
    for (const s of [ONION_POOL, "ONION:POOL", ` ${ONION_POOL} `, `[${ONION_POOL}]`, `${ONION_POOL}/64`, `${ONION_POOL}%en0`, "onion", "pool", "onion:pool:1", "::ffff:onion:pool"]) {
      expect(ipKey(s), s).not.toBe(ONION_POOL);
    }
    expect(netKeys(ONION_POOL)).toEqual([]);
    expect(wideKey(ONION_POOL)).toBeNull();
  });

  it("idsFor gives the pool one id of its own, no networks, and pool \"onion\"; an address its own ids as before", async () => {
    const salt = "s".repeat(64);
    const pool = await idsFor(salt, ONION_POOL);
    expect(pool).toEqual({ who: await personId(salt, ONION_POOL), nets: [], pool: "onion" });
    const v4 = await idsFor(salt, "203.0.113.7");
    expect(v4).toEqual({ who: await personId(salt, "203.0.113.7"), nets: [], pool: "" });
    const v6 = await idsFor(salt, ipKey("2001:db8:1234:5678::9"));
    expect(v6.who).toBe(await personId(salt, "2001:db8:1234:5678::/64"));
    expect(v6.nets.map((n) => n.tier)).toEqual(["56", "48"]);
    expect([v4.who, v6.who, ...v6.nets.map((n) => n.id)]).not.toContain(pool.who);
  });
});

describe("an onion request's address is never read", () => {
  it("clientIp and personKey give the pool's key for a request the door marked, whatever its headers say; a header can't mark one", () => {
    const req = new Request("https://domi.dominares.org/api/seen", { headers: { "cf-connecting-ip": "198.51.100.23", "x-real-ip": "198.51.100.24", [ONION_HEADER]: "x".repeat(64) } });
    expect(isOnion(req)).toBe(false);
    expect(clientIp(req)).toBe("198.51.100.23");
    expect(personKey(req)).toBe("198.51.100.23");
    expect(markOnion(req)).toBe(req);
    expect(isOnion(req)).toBe(true);
    expect(clientIp(req)).toBe(ONION_POOL);
    expect(personKey(req)).toBe(ONION_POOL);
    expect(isOnion(new Request(req))).toBe(false); // a copy is not marked: only the door's own request is
    for (const x of [null, undefined, {}, "onion"]) expect(isOnion(x)).toBe(false);
  });

  it("clientIp is the only line in the Worker that reads the address header", () => {
    const root = new URL("../../src/", import.meta.url);
    const files = (dir = "") => readdirSync(new URL(dir, root), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(`${dir}${e.name}/`) : e.name.endsWith(".js") ? [`${dir}${e.name}`] : []));
    const readers = [];
    for (const name of files()) {
      const src = readFileSync(new URL(name, root), "utf8");
      for (const m of src.matchAll(/headers\.get\(\s*["'](cf-connecting-ip|x-real-ip|x-forwarded-for|true-client-ip)["']/gi)) readers.push(`${name}: ${m[1]}`);
    }
    expect(readers).toEqual(["http.js: cf-connecting-ip", "http.js: x-real-ip"]);
    const http = readFileSync(new URL("http.js", root), "utf8");
    const body = http.slice(http.indexOf("export function clientIp("), http.indexOf("}", http.indexOf("export function clientIp(")));
    expect(body.indexOf("if (isOnion(request)) return ONION_POOL;")).toBeGreaterThan(0);
    expect(body.indexOf("if (isOnion(request)) return ONION_POOL;")).toBeLessThan(body.indexOf("cf-connecting-ip"));
  });
});

describe("every per-address limit skips an onion request (the pool's own bucket was counted at the door)", () => {
  it("each RL_CHAT, RL_IMAGE and RL_VOICE check in src/ says so, and RL_WIDE is keyed by the pool for one", () => {
    const root = new URL("../../src/", import.meta.url);
    const checks = [];
    for (const name of readdirSync(root).filter((n) => n.endsWith(".js") && n !== "onion.js")) {
      const src = readFileSync(new URL(name, root), "utf8");
      for (const m of src.matchAll(/if \(([^\n{]*?\benv\.RL_(?:CHAT|IMAGE|VOICE)\b[^\n{]*?)\) \{/g)) checks.push([name, m[1]]);
    }
    expect(checks.length).toBe(14);
    for (const [name, cond] of checks) expect(cond, name).toMatch(/&& !(?:isOnion\(request\)|onion)$/);
    const index = readFileSync(new URL("index.js", root), "utf8");
    expect(index).toContain("const wide = !env.RL_WIDE ? null : onion ? ONION_POOL : wideKey(clientIp(request));");
  });
});

describe("the onion pool in the day's ledger", () => {
  const env = { DAILY_USD_CAP: "3.00", IP_DAILY_USD_CAP: "0.05", ONION_DAILY_USD: "0.50" };
  const ledger = (e = env) => new Budget({ storage: memoryStorage() }, e);

  it("its dollars are ONION_DAILY_USD ($0.50 unless set), its speech one /48's; a broken setting is never \"no limit\"", () => {
    expect(caps({}).onionUsd).toBe(0.5);
    expect(caps({ ONION_DAILY_USD: "1.25" }).onionUsd).toBe(1.25);
    expect(caps({ ONION_DAILY_USD: "0" }).onionUsd).toBe(0);
    for (const bad of ["", "lots", "-1", "NaN", "Infinity"]) expect(caps({ ONION_DAILY_USD: bad }).onionUsd, bad).toBe(0.5);
    expect(caps({}).onionVoiceChars).toBe(caps({}).net48VoiceChars);
    expect(caps({}).onionVoiceChars).toBe(6000);
  });

  it("the pool stops at its own share, and says so; nets sent with it are not counted", async () => {
    const b = ledger();
    const who = "a".repeat(32);
    const net = { id: "b".repeat(32), tier: "48" };
    const take = () => b.reserve({ usd: 0.1, who, nets: [net], pool: "onion" });
    for (let i = 0; i < 5; i++) {
      const r = await take();
      expect(r.ok, `reservation ${i}`).toBe(true);
      await b.settle({ id: r.id, usd: 0.1 });
    }
    const out = await take();
    expect(out).toEqual({ ok: false, reason: "onion_cap" });
    expect(capMessage("onion_cap")).toMatch(/onion address shares one daily share/);
    expect((await b.personStatus(who)).usd).toBeCloseTo(0.5);
    expect((await b.personStatus(net.id)).usd).toBe(0); // never charged to a network
    // the same id without the pool is an ordinary person: $0.05, which it has long passed
    expect(await b.reserve({ usd: 0.01, who })).toMatchObject({ ok: false, reason: "ip_cap" });
  });

  it("the pool's speech stops at one /48's, with its own words", async () => {
    const b = ledger();
    const who = "c".repeat(32);
    const r = await b.reserve({ feature: "voice", usd: 0.01, chars: 6000, who, pool: "onion" });
    expect(r.ok).toBe(true);
    await b.settle({ id: r.id, usd: 0.01 });
    expect(await b.reserve({ feature: "voice", usd: 0.001, chars: 10, who, pool: "onion" })).toEqual({ ok: false, reason: "onion_voice_cap" });
    expect(capMessage("onion_voice_cap")).toMatch(/onion address has used up today's voice share/);
  });

  it("an ordinary person beside the pool keeps their own share", async () => {
    const b = ledger();
    const pool = "d".repeat(32);
    const person = "e".repeat(32);
    const r = await b.reserve({ usd: 0.4, who: pool, pool: "onion" });
    await b.settle({ id: r.id, usd: 0.4 });
    expect(await b.reserve({ usd: 0.04, who: person })).toMatchObject({ ok: true });
    expect((await b.personStatus(person)).usd).toBe(0);
    expect((await b.personStatus(pool)).usd).toBeCloseTo(0.4);
  });

  it("reports: the pool takes one /48's (40) a day, then it is told it came from the onion address", async () => {
    const b = ledger();
    const who = "f".repeat(32);
    const id = (i) => i.toString(16).padStart(32, "0");
    for (let i = 0; i < REPORT_LIMITS.net48; i++) expect((await b.reportSlot({ id: id(i + 1), who, nets: [{ id: "9".repeat(32), tier: "48" }], pool: "onion" })).ok, `report ${i}`).toBe(true);
    expect(await b.reportSlot({ id: id(999), who, pool: "onion" })).toEqual({ ok: false, reason: "onion" });
    expect((await b.mine({ who })).reports).toBe(REPORT_LIMITS.net48);
    expect((await b.mine({ who: "9".repeat(32) })).reports).toBe(0);
    // an ordinary person stops at 10
    const person = "1".repeat(32);
    for (let i = 0; i < REPORT_LIMITS.person; i++) await b.reportSlot({ id: id(2000 + i), who: person });
    expect(await b.reportSlot({ id: id(3000), who: person })).toEqual({ ok: false, reason: "person" });
  });

  it("web searches: the pool makes one /48's (15) a day, counted under its own id; one not made is given back", async () => {
    const storage = memoryStorage();
    const lim = searchLimits({});
    const who = "2".repeat(32);
    const tickets = [];
    for (let i = 0; i < lim.net48; i++) {
      const r = await takeSearch(storage, {}, { who, nets: [{ id: "3".repeat(32), tier: "48" }], pool: "onion" });
      expect(r.ok, `search ${i}`).toBe(true);
      tickets.push(r.ticket);
    }
    expect(await takeSearch(storage, {}, { who, pool: "onion" })).toEqual({ ok: false, reason: "search_onion" });
    expect(await searchesOf(storage, { who })).toBe(lim.net48);
    expect(await searchesOf(storage, { who: "3".repeat(32) })).toBe(0);
    await doneSearch(storage, {}, { who, pool: "onion", ticket: tickets[0], counted: false });
    expect(await searchesOf(storage, { who })).toBe(lim.net48 - 1);
    // without the pool the same id is one person: 5
    expect(await takeSearch(memoryStorage(), {}, { who })).toMatchObject({ ok: true });
  });
});
