import { isOnionV3 } from "../../src/onion.js";
// The public launch's daily limits (the owner's decision, 2026-12-03): $3.00 a day in all, pictures $1.00 of it,
// speech 30,000 characters. And each visitor's share of that day. The numbers are written in three places
// (wrangler.jsonc, the defaults in src/budget.js, the pages and README): this test holds them together.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { Budget, caps, budgetMeter, capMessage } from "../../src/budget.js";
import { fakeEnv, memoryStorage } from "../helpers.js";

const ROOT = new URL("../../", import.meta.url);
const text = (file) => readFileSync(new URL(file, ROOT), "utf8");

/** wrangler.jsonc as an object: comments taken out, strings (which hold "https://") left alone. */
function wranglerConfig() {
  const src = text("wrangler.jsonc");
  let out = "";
  for (let i = 0; i < src.length; i++) {
    if (src[i] === '"') {
      const end = src.indexOf('"', i + 1); // no string in this file has an escaped quote
      out += src.slice(i, end + 1);
      i = end;
    } else if (src[i] === "/" && src[i + 1] === "/") {
      i = src.indexOf("\n", i) - 1;
    } else out += src[i];
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, "$1"));
}

const config = wranglerConfig();
const production = config.vars;

describe("the daily limit: $3.00 a day, pictures $1.00, speech 30,000 characters", () => {
  it("production says so", () => {
    expect(production.DAILY_USD_CAP).toBe("3.00");
    expect(production.IMAGE_DAILY_USD_CAP).toBe("1.00");
    expect(production.VOICE_DAILY_CHARS).toBe("30000");
  });

  it("the shares: one person a sixtieth of the day, a home three shares, a /48 nine; a quarter kept for newcomers", () => {
    expect(production.IP_DAILY_USD_CAP).toBe("0.05");
    expect(production.IP_VOICE_DAILY_CHARS).toBe("1500");
    expect(production.NET56_DAILY_USD_CAP).toBe("0.15");
    expect(production.NET48_DAILY_USD_CAP).toBe("0.45");
    expect(production.NET56_VOICE_DAILY_CHARS).toBe("3000");
    expect(production.NET48_VOICE_DAILY_CHARS).toBe("6000");
    expect(production.NEWCOMER_SHARE).toBe("0.25");
    const c = caps(production);
    // Nobody takes more than a small part of the day: a person under 2% of the dollars and 5% of the speech,
    // one IPv6 network (however many /64s it rotates through) at most 15% and 20%.
    expect(c.personUsd / c.total).toBeLessThan(0.02);
    expect(c.personVoiceChars / c.voiceChars).toBeLessThanOrEqual(0.05);
    expect(c.net56Usd / c.total).toBeLessThanOrEqual(0.05);
    expect(c.net48Usd / c.total).toBeLessThanOrEqual(0.15);
    expect(c.net48VoiceChars / c.voiceChars).toBeLessThanOrEqual(0.2);
    expect(c.personUsd).toBeLessThan(c.net56Usd);
    expect(c.net56Usd).toBeLessThan(c.net48Usd);
    expect(c.newcomerUsd).toBeCloseTo(0.75);
    // The sub-limits are inside the day: all the pictures and all the speech together still leave room for chat.
    expect(c.image + (c.voiceChars / 1000) * 0.03).toBeLessThan(c.total);
  });

  it("the onion pool: its own $0.50 a day in production, a small part of the day; its key is a secret, never a setting", () => {
    expect(production.ONION_DAILY_USD).toBe("0.50");
    const c = caps(production);
    expect(c.onionUsd).toBe(0.5);
    expect(c.onionUsd / c.total).toBeLessThanOrEqual(0.2);
    expect(c.onionVoiceChars).toBe(c.net48VoiceChars);
    // production names the live mirror (2026-12-05) and it must be a valid v3 address; preview and mock name none;
    // ONION_KEY only ever as a Worker secret
    // (a copy someone else hosts has its own address, or none: the public example config says "")
    if (production.SITE_ORIGIN === "https://domi.dominares.org") expect(isOnionV3(production.ONION_ADDRESS)).toBe(true);
    else expect(production.ONION_ADDRESS === "" || isOnionV3(production.ONION_ADDRESS)).toBe(true);
    for (const vars of [config.env.preview.vars, config.env.mock.vars]) expect(vars.ONION_ADDRESS).toBe("");
    for (const vars of [production, config.env.preview.vars, config.env.mock.vars]) expect(vars.ONION_KEY).toBeUndefined();
  });

  it("the defaults in the code are production's numbers, so a missing variable changes nothing", () => {
    expect(caps({})).toEqual(caps(production));
    expect(caps({})).toMatchObject({ total: 3, image: 1, voiceChars: 30000, personUsd: 0.05, personVoiceChars: 1500, net56Usd: 0.15, net48Usd: 0.45, net56VoiceChars: 3000, net48VoiceChars: 6000 });
  });

  it("preview keeps its own small day; the mock server gives the one-address browser test the whole day", () => {
    const preview = caps(config.env.preview.vars);
    expect(preview.total).toBe(0.25);
    expect(preview.personUsd).toBe(0.05);
    const mock = config.env.mock.vars;
    expect(mock.MOCK_AI).toBe("1");
    expect(caps(mock)).toMatchObject({ total: 3, image: 1, voiceChars: 30000, personUsd: 3, personVoiceChars: 30000, net56Usd: 3, net48Usd: 3 });
    expect(production.MOCK_AI).toBeUndefined();
    expect(config.env.preview.vars.MOCK_AI).toBeUndefined();
  });
});

describe("the ledger with production's numbers", () => {
  const ledger = () => new Budget({ storage: memoryStorage() }, { ...production });

  it("the day stops at $3.00", async () => {
    const b = ledger();
    let spent = 0;
    for (let i = 0; i < 400; i++) {
      const r = await b.reserve({ usd: 0.01 }); // no person: only the day's own limits apply
      if (!r.ok) { expect(r.reason).toBe("daily_cap"); break; }
      await b.settle({ id: r.id, usd: 0.01 });
      spent += 0.01;
    }
    expect(spent).toBeGreaterThan(2.98);
    expect(spent).toBeLessThanOrEqual(3 + 1e-9);
    expect(capMessage("daily_cap")).toMatch(/tapped out/);
  });

  it("pictures stop at $1.00 and chat goes on", async () => {
    const b = ledger();
    let spent = 0;
    for (let i = 0; i < 200; i++) {
      const r = await b.reserve({ feature: "image", usd: 0.01 });
      if (!r.ok) { expect(r.reason).toBe("image_cap"); break; }
      await b.settle({ id: r.id, usd: 0.01 });
      spent += 0.01;
    }
    expect(spent).toBeGreaterThan(0.98);
    expect(spent).toBeLessThanOrEqual(1 + 1e-9);
    expect((await b.reserve({ feature: "chat", usd: 0.01 })).ok).toBe(true);
  });

  it("speech stops at 30,000 characters", async () => {
    const b = ledger();
    let chars = 0;
    for (let i = 0; i < 100; i++) {
      const r = await b.reserve({ feature: "voice", usd: 0.03, chars: 1000 });
      if (!r.ok) { expect(r.reason).toBe("voice_cap"); break; }
      await b.settle({ id: r.id, usd: 0.03 });
      chars += 1000;
    }
    expect(chars).toBe(30000);
  });

  it("one person stops at $0.05 and 1,500 spoken characters; the next person is served", async () => {
    const env = fakeEnv({ ...production });
    const now = new Date("2026-12-04T18:00:00Z");
    const one = budgetMeter(env, now, "203.0.113.5");
    let spent = 0;
    for (let i = 0; i < 100; i++) {
      const r = await one.reserve({ usd: 0.002 });
      if (!r.ok) { expect(r.reason).toBe("ip_cap"); break; }
      await one.settle({ id: r.id, usd: 0.002 });
      spent += 0.002;
    }
    expect(spent).toBeGreaterThan(0.047);
    expect(spent).toBeLessThanOrEqual(0.05 + 1e-9);
    expect((await one.reserve({ feature: "voice", usd: 0.03, chars: 1000 })).ok).toBe(true);
    expect(await one.reserve({ feature: "voice", usd: 0.03, chars: 1000 })).toMatchObject({ ok: false, reason: "ip_voice_cap" });
    expect((await budgetMeter(env, now, "203.0.113.6").reserve({ usd: 0.002 })).ok).toBe(true);
  });

  it("sixty people at their full share cannot take the newcomers' quarter: the last $0.75 waits for people who have not used Domi today", async () => {
    const env = fakeEnv({ ...production });
    const now = new Date("2026-12-04T18:00:00Z");
    let spent = 0;
    let saved = false;
    for (let p = 0; p < 60 && !saved; p++) {
      const m = budgetMeter(env, now, `198.51.100.${p + 1}`);
      for (let i = 0; i < 10; i++) {
        const r = await m.reserve({ usd: 0.005 });
        if (!r.ok) { saved = saved || r.reason === "saved_cap"; break; }
        await m.settle({ id: r.id, usd: 0.005 });
        spent += 0.005;
      }
    }
    expect(saved).toBe(true);
    expect(spent).toBeGreaterThan(2.2);
    expect(spent).toBeLessThanOrEqual(2.25 + 0.011); // a newcomer's first cent may come out of the saved part
    const late = budgetMeter(env, now, "192.0.2.77");
    expect((await late.reserve({ usd: 0.005 })).ok).toBe(true);
  });
});

describe("where the limit is written down", () => {
  it("README states the launch numbers", () => {
    const readme = text("README.md");
    expect(readme).toContain("`DAILY_USD_CAP`: $3.00 in production");
    expect(readme).toContain("`IMAGE_DAILY_USD_CAP` $1.00");
    expect(readme).toContain("`VOICE_DAILY_CHARS` 30,000");
    expect(readme).toContain("`IP_DAILY_USD_CAP` $0.05");
    expect(readme).toContain("`NET56_DAILY_USD_CAP` $0.15");
    expect(readme).toContain("`NET48_DAILY_USD_CAP` $0.45");
    expect(readme).toContain("`ONION_DAILY_USD` $0.50");
    expect(readme).not.toMatch(/\$1\.00 in production|inside the \$1\b|\$1\/day/);
  });
});
