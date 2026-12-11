// Better brain, same budget: which questions go to the stronger model, what that costs, and that no cap moved.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import worker from "../../src/index.js";
import { createMockAI } from "../../src/mockai.js";
import { BRAIN, THINKER } from "../../src/ai.js";
import { PRICES, caps, estimateChatUsd } from "../../src/budget.js";
import { hardness, isHard, mayGoStrong, answerUsd, answersPerDay, HARD_SCORE, STRONG_DAY_MAX, STRONG_SHARE_MAX, STRONG_MAX_TOKENS, STRONG_EFFORT } from "../../src/route.js";
import { systemPrompt } from "../../src/persona.js";
import { TOOL_DEFS } from "../../src/tools/index.js";
import { DEEP_MAX_TOKENS } from "../../src/chat.js";
import { fakeEnv, fakeFetch, readSse, chatRequest, saltOf } from "../helpers.js";
import { personId, pacificDate } from "../../src/budget.js";

const ctx = () => ({ waitUntil() {}, passThroughOnException() {} });
const HARD = "Explain why the sky is blue, step by step, and compare it with why sunsets are red?";
const EASY = "hey there";

async function chat(body, env = fakeEnv({ AI: createMockAI() })) {
  const events = await readSse(await worker.fetch(chatRequest(body), env, ctx()));
  return { env, events, by: events.find((e) => e.event === "by")?.data, done: events.find((e) => e.event === "done")?.data, text: events.filter((e) => e.event === "delta").map((e) => e.data.text).join(""), models: env.AI.calls.map((c) => c.model).filter((m) => m === BRAIN || m === THINKER) };
}

describe("which questions are hard (worked out from the words, no model call)", () => {
  it("everyday questions stay on the fast model", () => {
    for (const q of ["hi", "What's the weather in Barstow?", "How's I-5 right now?", "What time is it in Tokyo?", "Who is Ada Lovelace?", "What's 15% of 80?", "Translate good morning to Spanish", "q".repeat(5990), "Summarise this: " + "plain words ".repeat(200)]) {
      expect(isHard(q), q.slice(0, 40)).toBe(false);
    }
  });
  it("code, maths, comparisons, plans and why-questions go to the stronger model", () => {
    for (const q of [HARD, "Why is my code failing? TypeError: undefined is not a function", "```js\nfor (const x of y) {}\n```\nwhat does this do", "Solve 3x + 5 = 20 for x", "Compare a Roth IRA and a 401k: what are the pros and cons?",
      "Design a database schema for a candy route, and explain why you chose it", "What's the probability of two sixes in three rolls?", "Should I lease or buy? Give me the trade-offs and analyze both.", "How should I plan a move to Denver? What would you do first?"]) {
      expect(hardness(q), q.slice(0, 40)).toBeGreaterThanOrEqual(HARD_SCORE);
    }
  });
  it("a long attached document adds one point, never enough alone", () => {
    expect(hardness("What does it say?", { docChars: 30000 })).toBe(1);
    expect(isHard("Explain why clause 4 matters", { docChars: 30000 })).toBe(true);
  });
  it("the stronger model is used only while the day and the person's share have room", () => {
    expect(mayGoStrong("hard", { day: 0.1, mine: 0.1 })).toBe(true);
    expect(mayGoStrong("hard", { day: STRONG_DAY_MAX, mine: 0 })).toBe(false);
    expect(mayGoStrong("hard", { day: 0, mine: STRONG_SHARE_MAX })).toBe(false);
    expect(mayGoStrong("forced", { day: 0.5, mine: 0.9 })).toBe(true); // a tap spends the person's own share
    expect(mayGoStrong("forced", { day: 0.8, mine: 0 })).toBe(false); // but never the last of the day
    expect(mayGoStrong("hard", null)).toBe(false); // the ledger didn't answer: stay cheap
    expect(mayGoStrong("", { day: 0, mine: 0 })).toBe(false);
    expect([STRONG_DAY_MAX, STRONG_SHARE_MAX]).toEqual([0.7, 0.5]);
  });
});

describe("POST /api/chat routes by itself", () => {
  it("an easy question: the fast model writes it, and the page is told so", async () => {
    const r = await chat({ messages: [{ role: "user", content: EASY }] });
    expect(r.models).toEqual([BRAIN]);
    expect(r.by).toEqual({ model: "gemma" });
    expect(r.done).toEqual({ memory: true }); // the done event is what it always was
  });
  it("a hard question: the stronger model writes it, with light reasoning, the same tools and its own ceiling", async () => {
    const r = await chat({ messages: [{ role: "user", content: HARD }] });
    expect(r.models).toEqual([THINKER]);
    expect(r.by).toEqual({ model: "deepseek", strong: true });
    const call = r.env.AI.calls.find((c) => c.model === THINKER);
    expect(call.input.reasoning_effort).toBe(STRONG_EFFORT);
    expect(call.input.max_tokens).toBe(STRONG_MAX_TOKENS);
    expect(call.input.tools.map((t) => t.function.name)).toEqual(TOOL_DEFS.map((t) => t.function.name));
    expect(r.text).not.toMatch(/^I thought it through/); // not Think mode: no scratch-work show
    expect(r.done.think).toBeUndefined();
  });
  it("the stronger model can call a tool, and the answer still says what was checked", async () => {
    const real = globalThis.fetch;
    globalThis.fetch = fakeFetch([["en.wikipedia.org", () => JSON.parse(readFileSync(new URL("../fixtures/wiki-summary.json", import.meta.url), "utf8"))]]);
    try {
      const r = await chat({ messages: [{ role: "user", content: "Who is Ada Lovelace?" }], brain: "strong" });
      expect(r.models).toEqual([THINKER, THINKER]);
      expect(r.by).toEqual({ model: "deepseek", strong: true });
      expect(r.events.some((e) => e.event === "status" && e.data.tool === "wikipedia")).toBe(true);
    } finally { globalThis.fetch = real; }
  });
  it("the button (brain: strong) sends an easy question to the stronger model too", async () => {
    const r = await chat({ messages: [{ role: "user", content: EASY }], brain: "strong" });
    expect(r.models).toEqual([THINKER]);
    expect(r.by).toEqual({ model: "deepseek", strong: true });
  });
  it("when the stronger model fails, the fast one answers instead, under a reservation of its own", async () => {
    const r = await chat({ messages: [{ role: "user", content: `${HARD} STRONG_FAIL_TEST` }] });
    expect(r.models).toEqual([THINKER, BRAIN]);
    expect(r.by).toEqual({ model: "gemma" });
    expect(r.text).toMatch(/In test mode I just echo it back/);
    const forced = await chat({ messages: [{ role: "user", content: "hello STRONG_FAIL_TEST" }], brain: "strong" });
    expect(forced.by).toEqual({ model: "gemma", strongOff: true });
    // the failed call was settled at its estimate (never at nothing), and the fast call on top of it
    const st = await r.env.BUDGET.get(pacificDate()).status();
    expect(st.reserved).toBe(0);
    expect(st.spent).toBeGreaterThan(0.0015);
  });
  it("no room, no stronger model: the day past 70% spent, or the person past half their share", async () => {
    const env = fakeEnv({ AI: createMockAI(), DAILY_USD_CAP: "1.00" });
    const day = env.BUDGET.get(pacificDate());
    const r0 = await day.reserve({ feature: "chat", usd: 0.71, who: "" });
    await day.settle({ id: r0.id, usd: 0.71 });
    const r = await chat({ messages: [{ role: "user", content: HARD }] }, env);
    expect(r.models).toEqual([BRAIN]);
    expect((await chat({ messages: [{ role: "user", content: EASY }], brain: "strong" }, env)).by).toEqual({ model: "gemma", strongOff: true });

    const env2 = fakeEnv({ AI: createMockAI(), IP_DAILY_USD_CAP: "0.05" });
    const who = await personId(await saltOf(env2), "203.0.113.9");
    const d2 = env2.BUDGET.get(pacificDate());
    const r1 = await d2.reserve({ feature: "chat", usd: 0.026, who, nets: [] });
    await d2.settle({ id: r1.id, usd: 0.026 });
    expect((await chat({ messages: [{ role: "user", content: HARD }] }, env2)).models).toEqual([BRAIN]);
    // a tap is the person's own choice: it still works past half their share
    expect((await chat({ messages: [{ role: "user", content: EASY }], brain: "strong" }, env2)).models).toEqual([BRAIN, THINKER]); // the earlier call, then this one
  });
  it("Study, a photo and Think keep the paths they had", async () => {
    expect((await chat({ messages: [{ role: "user", content: HARD }], mode: "study", brain: "strong" })).models).toEqual([BRAIN]);
    const think = await chat({ messages: [{ role: "user", content: HARD }], think: true, brain: "strong" });
    expect(think.done.think).toBe(true);
    expect(think.by).toEqual({ model: "deepseek" });
    expect(think.env.AI.calls.find((c) => c.model === THINKER).input.reasoning_effort).toBeUndefined();
    expect(think.env.AI.calls.find((c) => c.model === THINKER).input.max_tokens).toBe(3000);
  });
  it("a stronger answer is settled at no less than what it read and wrote, though the model reports almost nothing", async () => {
    const r = await chat({ messages: [{ role: "user", content: HARD }] });
    const st = await r.env.BUDGET.get(pacificDate()).status();
    const sys = systemPrompt();
    const floorIn = (Math.ceil(Buffer.byteLength(sys) / 2) * PRICES[THINKER].in) / 1e6;
    expect(st.spent).toBeGreaterThan(floorIn);
    expect(st.reserved).toBe(0);
  });
});

describe("the cost maths, from the ledger's own price table", () => {
  // One ordinary answer: the system prompt and the tool list as the code sends them (4 characters a token),
  // 400 tokens of conversation, 250 tokens of answer; the stronger path adds 350 tokens of light reasoning.
  const sizes = { inTokens: Math.ceil((systemPrompt().length + JSON.stringify(TOOL_DEFS).length) / 4) + 400, outTokens: 250, reasoningTokens: 350 };
  const fast = answerUsd({ ...sizes, strong: false });
  const strong = answerUsd({ ...sizes, strong: true });

  it("prices are the ones on Cloudflare's page (read 2026-12-04), and no cap moved", () => {
    expect(PRICES[BRAIN]).toEqual({ in: 0.10, out: 0.30 });
    expect(PRICES[THINKER]).toEqual({ in: 0.30, out: 1.20 });
    expect(PRICES["@cf/meta/llama-guard-3-8b"]).toEqual({ in: 0.484, out: 0.03 });
    expect(caps({})).toMatchObject({ total: 3, image: 1, voiceChars: 30000, personUsd: 0.05, personVoiceChars: 1500 });
    const cfg = readFileSync(new URL("../../wrangler.jsonc", import.meta.url), "utf8");
    expect(cfg).toContain('"DAILY_USD_CAP": "3.00"');
    expect(cfg).toContain('"IP_DAILY_USD_CAP": "0.05"');
    expect(STRONG_MAX_TOKENS).toBe(1600); // 1200 until 2026-12-10: two expert questions came back blank, the scratch work had used the room
    expect(STRONG_MAX_TOKENS).toBeLessThan(3000); // under Think's ceiling
    expect(DEEP_MAX_TOKENS).toBe(1600);
  });
  it("an answer costs under a tenth of a cent on the fast model and about a fifth of a cent on the stronger one", () => {
    expect(sizes.inTokens).toBeGreaterThan(2800);
    expect(sizes.inTokens).toBeLessThan(4700);
    expect(fast).toBeGreaterThan(0.0006);
    expect(fast).toBeLessThan(0.0009);
    expect(strong).toBeGreaterThan(0.0017);
    expect(strong).toBeLessThan(0.0024);
    expect(strong / fast).toBeGreaterThan(2.3);
    expect(strong / fast).toBeLessThan(3.2);
  });
  it("a reservation covers the worst case of the stronger path, and a person's share still buys dozens of them", () => {
    const input = { messages: [{ role: "system", content: systemPrompt() }, { role: "user", content: "x".repeat(1600) }], tools: TOOL_DEFS, max_tokens: STRONG_MAX_TOKENS };
    const worst = estimateChatUsd(THINKER, input);
    expect(worst).toBeGreaterThan(strong);
    expect(worst).toBeLessThan(0.006);
    expect(Math.floor(caps({}).personUsd / strong)).toBeGreaterThanOrEqual(20);
  });
  it("what $3, $10 and $30 a day buy: the table in README.md is this arithmetic", () => {
    const row = (usd) => ({ usd, fastOnly: answersPerDay(usd, sizes, 0), routed: answersPerDay(usd, sizes, 0.25), allStrong: answersPerDay(usd, sizes, 1), people: Math.round(usd / caps({}).personUsd) });
    const rows = [3, 10, 30].map(row);
    expect(rows[0].fastOnly).toBeGreaterThan(3300);
    expect(rows[0].routed).toBeGreaterThan(2400);
    expect(rows[0].routed).toBeLessThan(rows[0].fastOnly);
    expect(rows[0].people).toBe(60);
    const readme = readFileSync(new URL("../../README.md", import.meta.url), "utf8");
    if (process.env.PRINT_TABLE) console.log("TABLE", JSON.stringify(rows), fast.toFixed(4), strong.toFixed(4), sizes.inTokens);
    const round = (n) => (Math.round(n / 100) * 100).toLocaleString("en-US");
    for (const r of rows) {
      const line = `| $${r.usd} | $${r.usd * 30} | about ${round(r.fastOnly)} | about ${round(r.routed)} | about ${round(r.allStrong)} | ${r.people.toLocaleString("en-US")} |`;
      expect(readme, line).toContain(line);
    }
    expect(readme).toContain(`about $${fast.toFixed(4)}`);
    expect(readme).toContain(`about $${strong.toFixed(4)}`);
  });
});
