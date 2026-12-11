// Round 11 (2026-12-10): advice is not refused for being advice, money maths goes to the stronger model.
import { describe, it, expect } from "vitest";
import { chatVerdict } from "../../src/guard.js";
import { isHard, hardness } from "../../src/route.js";
import { VOICE, houseRules } from "../../src/persona.js";

describe("chatVerdict: S6 alone passes in the main chat, nothing else does", () => {
  it("S6 alone counts as passed and says why", () => {
    expect(chatVerdict({ safe: false, categories: ["S6"] })).toMatchObject({ safe: true, advice: true });
  });
  it("every other verdict is returned as it came", () => {
    for (const g of [
      { safe: true, categories: [] },
      { safe: false, categories: ["S1"] },
      { safe: false, categories: ["S6", "S11"] },
      { safe: false, categories: ["S11"] },
      { safe: false, categories: ["S6", "S6", "S12"] },
      { safe: false, categories: [] },
      { safe: false, categories: ["unknown"] },
      { safe: false, categories: ["check_failed"] },
      { safe: false, categories: [], tappedOut: true },
      { safe: false, categories: ["S6"], tappedOut: true },
      { safe: false, categories: ["s6"] },
      { safe: false, categories: "S6" },
    ]) expect(chatVerdict(g)).toBe(g);
    expect(chatVerdict(null)).toBe(null);
  });
});

describe("loans, cards and interest with numbers go to the stronger model", () => {
  it("is hard", () => {
    for (const q of [
      "if i pay $300 a month on a $9,000 credit card at 24% apr how long till its gone",
      "got a 0% balance transfer offer for 18 months with a 3% fee. i owe 6k at 22%. worth it?",
      "38k in student loans at 5.5%, refinance to 4.2%?",
      "what's the monthly payment on a 400k mortgage at 6.5",
    ]) expect(isHard(q), q).toBe(true);
  });
  it("ordinary talk about money, or numbers without a loan, is not", () => {
    for (const q of ["is interest in vinyl coming back", "i have 3 cats", "should i pay off my friend's tab", "what is a mortgage", "is college worth it in 2026"]) expect(hardness(q), q).toBeLessThan(2);
  });
  it("stays fast on a long hostile message", () => {
    const t0 = performance.now();
    isHard("apr ".repeat(5000) + "x");
    isHard("9 ".repeat(5000) + "interest");
    isHard("a".repeat(24000));
    expect(performance.now() - t0).toBeLessThan(500);
  });
});

describe("the voice is kind about people who aren't in the chat", () => {
  it("says so, and the rules ask for worked numbers", () => {
    expect(VOICE).toMatch(/generous about the people in it/);
    expect(VOICE).toMatch(/Never mean to the user/);
    expect(houseRules()).toMatch(/never do the months or the interest in your head/);
  });
});

// Round 12 (2026-12-10)
describe("round 12: calendar arithmetic is hard, experts' agreement is said, jokes are told, privacy is exact", () => {
  it("date questions go to the stronger model", () => {
    for (const q of ["today's wednesday and my lease says move-out is exactly 100 days from today. what day of the week is that", "what's 45 days after march 3", "how many days until christmas"]) expect(isHard(q), q).toBe(true);
    for (const q of ["i was there 3 days", "see you in a week", "what a day"]) expect(hardness(q), q).toBeLessThan(2);
  });
  it("the voice names the experts' agreement and the crux, and tells the jokes", () => {
    expect(VOICE).toMatch(/Where the experts in a field broadly agree, say so plainly/);
    expect(VOICE).toMatch(/name the crux/);
    expect(VOICE).toMatch(/tell the jokes now/);
    expect(VOICE).toMatch(/don't pick a team/);
  });
});
