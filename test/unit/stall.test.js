// Round 13 (2026-12-10): a model call that never answers ends in an error, not in a person waiting for ever.
import { describe, it, expect } from "vitest";
import { withTimeout, stallGuard, foldChatStream, FIRST_BYTE_MS, STALL_MS, GUARD_MS } from "../../src/sse.js";

const enc = new TextEncoder();
const frame = (text) => enc.encode(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: text } }] })}\n\n`);

describe("withTimeout", () => {
  it("gives the value when it comes in time, and the error when the promise fails", async () => {
    expect(await withTimeout(Promise.resolve(7), 50)).toBe(7);
    expect(await withTimeout(8, 50)).toBe(8);
    await expect(withTimeout(Promise.reject(new Error("boom")), 50)).rejects.toThrow("boom");
  });
  it("rejects when nothing comes", async () => {
    const t0 = Date.now();
    await expect(withTimeout(new Promise(() => {}), 40, "the answer check")).rejects.toThrow(/the answer check did not answer/);
    expect(Date.now() - t0).toBeLessThan(1000);
  });
});

describe("stallGuard", () => {
  it("passes a healthy stream through unchanged", async () => {
    const src = new ReadableStream({ start(c) { c.enqueue(frame("Hello ")); c.enqueue(frame("there.")); c.enqueue(enc.encode("data: [DONE]\n\n")); c.close(); } });
    const folded = await foldChatStream(stallGuard(src, 200));
    expect(folded.text).toBe("Hello there.");
  });
  it("a stream that stops mid-answer errors after the wait, and its source is cancelled", async () => {
    let cancelled = false;
    const src = new ReadableStream({ start(c) { c.enqueue(frame("Half an ans")); }, cancel() { cancelled = true; } });
    const t0 = Date.now();
    await expect(foldChatStream(stallGuard(src, 60))).rejects.toThrow(/stream did not answer/);
    expect(Date.now() - t0).toBeLessThan(1500);
    expect(cancelled).toBe(true);
  });
  it("slow but steady chunks never trip it", async () => {
    let n = 0;
    const src = new ReadableStream({ async pull(c) { await new Promise((r) => setTimeout(r, 30)); if (n++ < 4) c.enqueue(frame("x")); else { c.enqueue(enc.encode("data: [DONE]\n\n")); c.close(); } } });
    expect((await foldChatStream(stallGuard(src, 80))).text).toBe("xxxx");
  });
  it("something that isn't a stream is handed back as it is", () => {
    expect(stallGuard(null)).toBe(null);
    const o = { response: "hi" };
    expect(stallGuard(o)).toBe(o);
  });
  it("the waits are long enough for a reasoning model and short enough for a person", () => {
    expect(FIRST_BYTE_MS).toBeGreaterThanOrEqual(30000);
    expect(STALL_MS).toBeGreaterThanOrEqual(20000);
    expect(STALL_MS).toBeLessThanOrEqual(60000);
    expect(GUARD_MS).toBeLessThanOrEqual(30000);
  });
});
