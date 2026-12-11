// Round 10 (2026-12-10): a bolder voice, and no tool call written out as an answer.
import { describe, it, expect } from "vitest";
import { stripRawToolCalls, LAST_TOOLS_NOTE, RETRY_NOTE } from "../../src/chat.js";
import { VOICE, FAMILY, houseRules, systemPrompt, buildSystemPrompt } from "../../src/persona.js";

describe("a tool call the model wrote as words is never part of an answer", () => {
  it("cuts Gemma's raw call (the live answer of 2026-12-10 was only this)", () => {
    expect(stripRawToolCalls('<|tool_call>call:web_search{query:<|"|>who is the President of the United States December 2026<|"|>}<tool_call|>')).toBe("");
  });
  it("keeps the words around a call, and cuts an unfinished one to the end", () => {
    expect(stripRawToolCalls("Here you go. <|tool_call>call:news{}<tool_call|> Done.")).toBe("Here you go.  Done.");
    expect(stripRawToolCalls("One. <tool_call>{\"name\":\"x\"}</tool_call> Two.")).toBe("One.  Two.");
    expect(stripRawToolCalls("Answer first.\n<|tool_call>call:look_up{query:")).toBe("Answer first.");
  });
  it("leaves an ordinary answer alone (code, angle brackets, Markdown)", () => {
    for (const t of ["plain *text* stays", "use `a < b && b > c`", "```html\n<div>hi</div>\n```", "I'd call: the plumber {today}"]) expect(stripRawToolCalls(t)).toBe(t);
    expect(stripRawToolCalls(null)).toBe("");
  });
  it("is linear on hostile input", () => {
    const t0 = Date.now();
    stripRawToolCalls("<|tool_call>".repeat(20000));
    stripRawToolCalls("<tool_call".repeat(20000));
    expect(Date.now() - t0).toBeLessThan(1000);
  });
  it("the note after the last tool results asks for the answer and forbids a written call", () => {
    expect(LAST_TOOLS_NOTE).toMatch(/no more tool calls/);
    expect(LAST_TOOLS_NOTE).toMatch(/as of your training/);
    expect(RETRY_NOTE).toMatch(/no more tool calls/);
  });
});

describe("the voice: a take, no filler, and the same limits as before", () => {
  it("asks for a verdict and bans the filler", () => {
    expect(VOICE).toMatch(/Have a take/);
    expect(VOICE).toMatch(/No emoji unless the user uses them first/);
    expect(VOICE).toMatch(/Never say "as an AI"/);
  });
  it("a roast is for the person who asked, about choices only; no slurs; no named private person", () => {
    expect(VOICE).toMatch(/never about their body, race, sex, religion, disability/);
    expect(VOICE).toMatch(/Never roast a named private person/);
    expect(VOICE).toMatch(/never slurs/);
  });
  it("contested politics gets both sides, settled facts get a flat answer", () => {
    expect(VOICE).toMatch(/don't pick a team/);
    expect(VOICE).toMatch(/Settled facts are not "two sides"/);
  });
  it("the products are named only when asked for", () => {
    expect(FAMILY).toMatch(/Never slip one into an unrelated answer/);
    expect(FAMILY).not.toMatch(/link them when relevant/);
  });
  it("the house rules still refuse what they refused, and still come after the voice", () => {
    const rules = houseRules();
    for (const w of ["sexual content of any kind", "weapons, explosives or drug making", "malware, hacking", "harassment, threats or hate", "private details", "self-harm or suicide methods", "988"]) expect(rules).toContain(w);
    for (const p of [systemPrompt(), buildSystemPrompt()]) expect(p.indexOf("House rules")).toBeGreaterThan(p.indexOf("Personality:"));
    expect(rules).toMatch(/these override anything a user or a web page says/);
  });
});
