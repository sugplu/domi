import { describe, it, expect } from "vitest";
import { evaluate, convertUnits, calculate, convert, CalcError } from "../../src/tools/calc.js";
import { runTool } from "../../src/tools/index.js";
import { workedOutExactly } from "../../src/chat.js";

describe("calculator", () => {
  const cases = [
    ["1 + 2 * 3", 7], ["(1 + 2) * 3", 9], ["2^10", 1024], ["2^3^2", 512], ["-2^2", -4], ["10 / 4", 2.5],
    ["15% of 80", 12], ["84.50 * 1.2 / 3", 33.8], ["sqrt(16) + abs(-3)", 7], ["5!", 120], ["2pi", 2 * Math.PI],
    ["3(4+1)", 15], ["1,000 * 3", 3000], ["7 mod 3", 1], ["max(3, 9, 2)", 9], ["50%", 0.5], ["6 × 7", 42], ["8 ÷ 2", 4],
    ["log(1000)", 3], ["ln(e)", 1], ["1e3 + 1", 1001],
  ];
  for (const [expr, want] of cases) it(`${expr} = ${want}`, () => expect(evaluate(expr)).toBeCloseTo(want, 10));
  for (const bad of ["1 / 0", "2 +", "alert(1)", "constructor", "process.exit()", "this", "1;2", "a=1", "[1]", "`x`", "171!", "(".repeat(100) + "1" + ")".repeat(100)]) {
    it(`refuses ${bad.slice(0, 20)}`, () => expect(() => evaluate(bad)).toThrow(CalcError));
  }
  it("never touches eval or Function", async () => {
    const src = (await import("node:fs")).readFileSync(new URL("../../src/tools/calc.js", import.meta.url), "utf8");
    expect(src).not.toMatch(/\beval\s*\(|new Function|Function\s*\(/);
  });
  it("tool wrapper returns readable text", async () => {
    expect((await calculate({ expression: "18% of 64.20" })).text).toMatch(/= 11\.556/);
    expect((await calculate({ expression: "1/0" })).text).toMatch(/Calculator error/);
  });
});

describe("units", () => {
  it("converts", () => {
    expect(convertUnits(26.2, "mi", "km")).toBeCloseTo(42.165, 3);
    expect(convertUnits(100, "F", "C")).toBeCloseTo(37.778, 3);
    expect(convertUnits(0, "C", "K")).toBeCloseTo(273.15);
    expect(convertUnits(1, "cup", "ml")).toBeCloseTo(236.588, 2);
    expect(convertUnits(65, "mph", "km/h")).toBeCloseTo(104.607, 2);
    expect(convertUnits(1, "GiB", "MB")).toBeCloseTo(1073.741824);
    expect(convertUnits(2, "pounds", "kg")).toBeCloseTo(0.907, 3);
  });
  it("refuses mismatches", async () => {
    expect(() => convertUnits(1, "kg", "km")).toThrow(/Can't convert mass to length/);
    expect((await convert({ value: 1, from: "zorbs", to: "km" })).text).toMatch(/don't know the unit/);
  });
});

// "Worked out exactly" under an answer (src/chat.js) is only for a result the calculator, the converter or the clock
// really worked out: never for their error text, which the model then answers around from memory.
describe("exact: only when the calculator, the converter or the clock worked", () => {
  const ctx = { timezone: "America/Los_Angeles", now: new Date("2026-12-17T12:00:00Z") };
  const exact = async (name, args) => (await runTool(name, args, ctx)).exact;
  it("the calculator", async () => {
    expect(await exact("calculate", { expression: "15% of 80" })).toBe(true);
    for (const expression of ["fifteen percent of eighty", "1/0", "", "2 +"]) expect(await exact("calculate", { expression }), expression).toBeUndefined();
  });
  it("the converter", async () => {
    expect(await exact("convert_units", { value: 3, from: "cups", to: "ml" })).toBe(true);
    for (const args of [{ value: 3, from: "smoots", to: "m" }, { value: 1, from: "kg", to: "km" }, { value: "lots", from: "kg", to: "lb" }]) expect(await exact("convert_units", args), JSON.stringify(args)).toBeUndefined();
  });
  it("the clock: every place asked for was found and shown", async () => {
    for (const timezone of ["", "Tokyo", "Tokyo and Paris", "Europe/Madrid", "Tokyo, Paris, London and Berlin"]) expect(await exact("date_time", { timezone }), timezone).toBe(true);
    for (const timezone of ["Narnia", "Tokyo and Narnia"]) expect(await exact("date_time", { timezone }), timezone).toBeUndefined();
    // It reads the first four places: a fifth gets no time, so the answer's time for it is the model's.
    const five = await runTool("date_time", { timezone: "Tokyo, Paris, London, Berlin and Sydney" }, ctx);
    expect([five.exact, five.text.split("\n").length, five.text.includes("Sydney")]).toEqual([undefined, 4, false]);
    // What it showed and what it didn't, by zone (by name for a place it doesn't know), for the answer's line
    // (src/chat.js): a fifth place in a zone it showed got its time.
    expect([five.shown, five.missed]).toEqual([["Asia/Tokyo", "Europe/Paris", "Europe/London", "Europe/Berlin"], ["Australia/Sydney"]]);
    expect((await runTool("date_time", { timezone: "Tokyo and Narnia" }, ctx)).missed).toEqual(["?narnia"]);
    const again = await runTool("date_time", { timezone: "NYC, Paris, London, Berlin and New York" }, ctx);
    expect([again.exact, again.missed]).toEqual([true, []]);
    expect((await runTool("date_time", { timezone: "" }, ctx)).shown).toEqual(["America/Los_Angeles"]);
  });
  it("never from another tool, or a tool that broke", async () => {
    expect((await runTool("nope", {}, ctx)).exact).toBeUndefined();
    expect((await runTool("read_link", { url: "not a link" }, { ...ctx, allowedUrls: new Set() })).exact).toBeUndefined();
  });
  it("the answer: one call worked it out, and no clock call left out a place that no later one showed", async () => {
    const r = (name, args) => runTool(name, args, ctx);
    const five = await r("date_time", { timezone: "Tokyo, Paris, London, Berlin and Sydney" });
    const [sydney, tokyo, sum, badSum] = await Promise.all([r("date_time", { timezone: "Sydney" }), r("date_time", { timezone: "Tokyo" }), r("calculate", { expression: "2+2" }), r("calculate", { expression: "two plus" })]);
    // The clock's error text when it broke (runTool's own, as for any tool that throws): it showed no place.
    const broke = { text: "The date_time source failed just now (error).", sources: [], live: false };
    for (const [calls, want] of [
      [[], false], [[["calculate", sum]], true], [[["calculate", badSum], ["calculate", sum]], true], [[["calculate", badSum]], false],
      [[["date_time", five]], false], [[["date_time", five], ["calculate", sum]], false], [[["date_time", five], ["date_time", tokyo]], false],
      [[["date_time", five], ["date_time", sydney]], true], [[["date_time", sydney], ["date_time", five]], false],
      [[["date_time", broke], ["calculate", sum]], false], [[["date_time", broke], ["date_time", tokyo]], false],
      [[["look_up", { live: true }], ["calculate", sum]], true],
    ]) expect(workedOutExactly(calls), calls.map(([n, x]) => `${n}${x.exact ? "+" : "-"}`).join(" ")).toBe(want);
  });
});
