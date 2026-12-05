import { describe, it, expect } from "vitest";
import { Budget, pacificDate, estimateChatUsd, actualUsd, USD_PER_NEURON } from "../../src/budget.js";
import { memoryStorage } from "../helpers.js";

const make = (env = {}) => new Budget({ storage: memoryStorage() }, { DAILY_USD_CAP: "0.01", IMAGE_DAILY_USD_CAP: "0.004", VOICE_DAILY_CHARS: "100", ...env });

describe("budget", () => {
  it("keys by the Pacific date (resets at midnight Pacific)", () => {
    expect(pacificDate(new Date("2026-12-03T07:59:00Z"))).toBe("2026-12-02");
    expect(pacificDate(new Date("2026-12-03T08:00:00Z"))).toBe("2026-12-03");
  });
  it("reserves, settles, and refuses past the cap", async () => {
    const b = make();
    const r1 = await b.reserve({ usd: 0.006 });
    expect(r1.ok).toBe(true);
    const r2 = await b.reserve({ usd: 0.006 });
    expect(r2).toMatchObject({ ok: false, reason: "daily_cap" }); // 0.006 reserved + 0.006 > 0.01
    await b.settle({ id: r1.id, usd: 0.001 }); // real cost was lower
    const r3 = await b.reserve({ usd: 0.006 });
    expect(r3.ok).toBe(true);
    await b.settle({ id: r3.id, usd: 0.0085 });
    const s = await b.status();
    expect(s.spent).toBeCloseTo(0.0095);
    expect(s.left).toBeCloseTo(0.0005);
    expect((await b.reserve({ usd: 0.001 })).ok).toBe(false);
  });
  it("has an image sub-cap and a voice character cap", async () => {
    const b = make();
    expect((await b.reserve({ feature: "image", usd: 0.003 })).ok).toBe(true);
    expect(await b.reserve({ feature: "image", usd: 0.003 })).toMatchObject({ ok: false, reason: "image_cap" });
    expect((await b.reserve({ feature: "voice", usd: 0.0001, chars: 80 })).ok).toBe(true);
    expect(await b.reserve({ feature: "voice", usd: 0.0001, chars: 30 })).toMatchObject({ ok: false, reason: "voice_cap" });
  });
  it("settle without a real cost charges the estimate; unknown ids are ignored", async () => {
    const b = make();
    const r = await b.reserve({ usd: 0.002 });
    await b.settle({ id: r.id });
    expect((await b.status()).spent).toBeCloseTo(0.002);
    expect((await b.settle({ id: "nope", usd: 1 })).ok).toBe(false);
  });
  it("counts stale reservations as spent", async () => {
    const b = make();
    const r = await b.reserve({ usd: 0.004 });
    const st = await b.ctx.storage.get("state");
    st.res[r.id].t -= 10 * 60 * 1000;
    await b.ctx.storage.put("state", st);
    expect((await b.status()).spent).toBeCloseTo(0.004);
  });
  it("estimates and prices calls", () => {
    const est = estimateChatUsd("@cf/google/gemma-4-26b-a4b-it", { messages: [{ role: "user", content: "x".repeat(3200) }], max_tokens: 900 });
    expect(est).toBeGreaterThan(0.0002);
    expect(est).toBeLessThan(0.002);
    expect(actualUsd("m", { neurons: 7.5 }, 1)).toBeCloseTo(7.5 * USD_PER_NEURON);
    expect(actualUsd("@cf/google/gemma-4-26b-a4b-it", { prompt_tokens: 1e6, completion_tokens: 0 }, 1)).toBeCloseTo(0.10);
    expect(actualUsd("m", null, 0.5)).toBe(0.5);
  });
});
