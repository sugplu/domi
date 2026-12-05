import { describe, it, expect } from "vitest";
import { evaluate, convertUnits, calculate, convert, CalcError } from "../../src/tools/calc.js";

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
