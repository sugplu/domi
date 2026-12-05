// The canvas's own code that runs without a browser: the chart checker and drawer, tables in Markdown, and the
// checks on what comes back out of a sealed frame.
import { describe, it, expect } from "vitest";
import { renderMarkdown } from "../../public/js/markdown.js";
import { chartSpec, drawChart, niceStep, shortNumber, CHART_MAX_POINTS, CHART_MAX_SERIES } from "../../public/js/chart.js";
import { fixCode, cleanResult, cleanTable, selfContained, CODE_MAX } from "../../public/js/canvas.js";
import { mockCanvasAnswer, MOCK_TIP_APP } from "../../src/mock-canvas.js";
import { plainLinks } from "../../src/links.js";

/** Just enough of a document for drawChart: elements that remember their tag, attributes, children and text. */
function fakeDoc() {
  const make = (tag) => ({ tag, attrs: {}, children: [], text: "", setAttribute(k, v) { this.attrs[k] = v; }, append(...c) { this.children.push(...c); }, set textContent(v) { this.text = String(v); } });
  return { createElementNS: (ns, tag) => make(tag) };
}
const all = (n, tag) => [...(n.tag === tag ? [n] : []), ...n.children.flatMap((c) => all(c, tag))];

describe("tables in an answer", () => {
  it("a Markdown table becomes a real table, cells escaped, inline Markdown kept", () => {
    const html = renderMarkdown("| Model | Price |\n|---|---:|\n| **Gemma** | $0.10 |\n| <b>x</b> | `a|b` |");
    expect(html).toBe('<div class="tbl" tabindex="0" role="region" aria-label="Table"><table><thead><tr><th>Model</th><th>Price</th></tr></thead><tbody><tr><td><strong>Gemma</strong></td><td>$0.10</td></tr><tr><td>&lt;b&gt;x&lt;/b&gt;</td><td>`a</td></tr></tbody></table></div>');
  });
  it("no leading pipes, ragged rows and too many columns are all drawn safely", () => {
    expect(renderMarkdown("a | b\n--- | ---\n1 | 2\n3 |")).toContain("<tr><td>3</td><td></td></tr>");
    const wide = renderMarkdown(`|${"x|".repeat(12)}\n|${"--|".repeat(12)}\n|${"1|".repeat(12)}`);
    expect(wide.match(/<th>/g)).toHaveLength(8);
    expect(wide.match(/<td>/g)).toHaveLength(8);
  });
  it("a line with a pipe that is not a table stays a paragraph, and a rule stays a rule", () => {
    expect(renderMarkdown("yes | no")).toBe("<p>yes | no</p>");
    expect(renderMarkdown("a | b\nplain")).toBe("<p>a | b<br>plain</p>");
    expect(renderMarkdown("text\n\n---\n\nmore")).toBe("<p>text</p><hr><p>more</p>");
    expect(renderMarkdown("| only |\n|---|")).not.toContain("<table>");
  });
  it("markup in a table can't get out of it", () => {
    const html = renderMarkdown('| a | b |\n|---|---|\n| <script>alert(1)</script> | [x](javascript:alert(1)) |\n| <img src=x onerror=alert(1)> | "><svg onload=alert(1)> |');
    expect(html).not.toMatch(/<script|<img|<svg|javascript:/i);
  });
});

describe("a chart is numbers, checked, then drawn by our own code", () => {
  const ok = { type: "bar", title: "Spending", labels: ["rent", "food"], series: [{ name: "June", values: [1200, 450] }] };
  it("accepts JSON text or an object, and fills in what is missing", () => {
    expect(chartSpec(JSON.stringify(ok))).toEqual({ type: "bar", title: "Spending", labels: ["rent", "food"], series: [{ name: "June", values: [1200, 450] }], unit: "" });
    expect(chartSpec({ labels: ["a", "b"], values: ["1,200", "45%"] })).toMatchObject({ type: "bar", series: [{ name: "", values: [1200, 45] }] });
    expect(chartSpec({ type: "bogus", labels: ["a"], values: [1] }).type).toBe("bar");
  });
  it("refuses what it can't draw honestly", () => {
    for (const bad of ["", "not json", "[1,2]", "{}", JSON.stringify({ labels: [], values: [] }), JSON.stringify({ labels: ["a", "b"], values: [1] }), JSON.stringify({ labels: ["a"], values: ["many"] }),
      JSON.stringify({ labels: ["a"], values: [null] }), JSON.stringify({ labels: ["a"], values: [1e999] }), JSON.stringify({ labels: Array(CHART_MAX_POINTS + 1).fill("x"), values: Array(CHART_MAX_POINTS + 1).fill(1) }),
      JSON.stringify({ labels: ["a"], series: Array(CHART_MAX_SERIES + 1).fill({ values: [1] }) }), JSON.stringify({ type: "pie", labels: ["a", "b"], values: [1, -1] }), JSON.stringify({ type: "pie", labels: ["a"], values: [0] }), "x".repeat(70000)]) {
      expect(chartSpec(bad), bad.slice(0, 40)).toBeNull();
    }
  });
  it("labels and titles are cut and cleaned; nothing in them is markup to the drawer", () => {
    const s = chartSpec({ title: "<script>alert(1)</script>".repeat(20), labels: ["<img onerror=x>", "b\u0000c"], values: [1, 2] });
    expect(s.title.length).toBe(120);
    expect(s.labels[1]).toBe("b c");
    const svg = drawChart(s, fakeDoc());
    // every label is set as text (textContent) or as an attribute, never parsed
    expect(all(svg, "text").some((t) => t.text.includes("<img"))).toBe(true);
    expect(all(svg, "script")).toHaveLength(0);
  });
  it("draws a bar for every number, a line per series, and a slice per part", () => {
    const bars = drawChart(chartSpec({ labels: ["a", "b", "c"], series: [{ name: "x", values: [1, 2, 3] }, { name: "y", values: [3, 2, 1] }] }), fakeDoc());
    expect(all(bars, "rect").filter((r) => r.attrs.fill !== "#0b1015" && Number(r.attrs.width) !== 11)).toHaveLength(6);
    expect(bars.attrs["aria-label"]).toMatch(/x: a 1, b 2, c 3; y: a 3, b 2, c 1/);
    const lines = drawChart(chartSpec({ type: "line", labels: ["a", "b"], series: [{ values: [1, 2] }, { values: [2, 1] }] }), fakeDoc());
    expect(all(lines, "polyline")).toHaveLength(2);
    const pie = drawChart(chartSpec({ type: "pie", labels: ["a", "b", "c"], values: [50, 30, 20] }), fakeDoc());
    expect(all(pie, "path")).toHaveLength(3);
    expect(all(pie, "text").map((t) => t.text).join("|")).toMatch(/a {2}50%\|b {2}30%\|c {2}20%/);
    // negative numbers and one flat value still draw (no NaN anywhere)
    for (const values of [[-5, 10, -2], [7, 7, 7], [0, 0, 0], [0.001, 0.002, 0.003], [1e9, 2e9, 3e9]]) {
      const svg = drawChart(chartSpec({ labels: ["a", "b", "c"], values }), fakeDoc());
      expect(JSON.stringify(all(svg, "rect").map((r) => r.attrs)), String(values)).not.toMatch(/NaN|Infinity/);
    }
    // no style="" anywhere: the page's policy forbids inline styles
    expect(JSON.stringify(all(bars, "rect").map((r) => Object.keys(r.attrs)))).not.toContain("style");
  });
  it("axis steps are round and numbers are short", () => {
    expect([niceStep(100), niceStep(7), niceStep(0.9), niceStep(1234), niceStep(0)]).toEqual([25, 2, 0.25, 500, 1]);
    expect([shortNumber(1234567), shortNumber(12500), shortNumber(1234), shortNumber(12.345), shortNumber(-3)]).toEqual(["1.2M", "12.5k", "1234", "12.35", "-3"]);
  });
});

describe("what goes into a sealed frame and what comes out", () => {
  it("only the exact SVG and XHTML namespace addresses are made whole again", () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><a href="https://evil.example/x">x</a></svg>';
    const sent = plainLinks(svg, () => false); // what the link rules do to code in an answer after untrusted text
    expect(sent).not.toBe(svg);
    const fixed = fixCode(sent);
    expect(fixed).toContain('xmlns="http://www.w3.org/2000/svg"');
    expect(fixed).not.toContain("https://evil.example"); // that link stays broken
    expect(fixCode("x".repeat(CODE_MAX + 50)).length).toBe(CODE_MAX);
  });
  it("a result is cut to size and only text, numbers, a clean table and a checked chart get through", () => {
    const r = cleanResult({ ok: true, out: "x".repeat(50000), value: 42, error: { toString() { return "boom"; } }, ms: 3.7, table: { rows: [{ a: 1, b: "<b>", c: { deep: true } }, [9, 8]], title: "T" }, chart: { labels: ["a"], values: [1] }, extra: "<script>" });
    expect(r.out.length).toBe(20000);
    expect(r.value).toBe(""); // not text: dropped
    expect(r.error).toBe("");
    expect(r.ms).toBe(4);
    expect(r.table).toEqual({ title: "T", columns: ["a", "b", "c", "column 1", "column 2"], rows: [{ a: 1, b: "<b>", c: '{"deep":true}' }, { "column 1": 9, "column 2": 8 }] });
    expect(r.chart.series[0].values).toEqual([1]);
    expect(Object.keys(r).sort()).toEqual(["chart", "error", "ms", "ok", "out", "table", "timeout", "unsupported", "value"]);
    expect(cleanResult(null)).toMatchObject({ ok: false, out: "", table: null, chart: null });
    expect(cleanResult({ ok: "yes", chart: { labels: ["a"], values: ["x"] } })).toMatchObject({ ok: false, chart: null });
    expect(cleanTable({ rows: Array(5000).fill({ a: 1 }) }).rows).toHaveLength(2000);
    expect(cleanTable({ rows: [Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`c${i}`, i]))] }).columns).toHaveLength(30);
    expect(cleanTable({ rows: [] })).toBeNull();
  });
  it("Run is offered only for code that needs nothing the box doesn't have", () => {
    for (const yes of ["console.log(1 + 1)", "const a = [1, 2].map((n) => n * 2);\nreturn a", "function f(x) { return x * 2 }\nconsole.log(f(21))"]) expect(selfContained(yes), yes).toBe(true);
    for (const no of ['import fs from "fs"', 'const fs = require("fs")', 'fetch("/api")', 'document.getElementById("x")', "window.open()", "process.argv[2]", "localStorage.getItem('a')", "export const a = 1", "alert(1)"]) expect(selfContained(no), no).toBe(false);
  });
});

describe("the fake AI's canvas answers have the shapes the persona asks for", () => {
  it("a mini app is one whole page with no outside file in it", () => {
    expect(MOCK_TIP_APP).toMatch(/^<!doctype html>/);
    expect(MOCK_TIP_APP).not.toMatch(/https?:\/\/|\ssrc=|<link/);
    expect(mockCanvasAnswer("Build a 7-day meal planner")).toMatch(/```html\n<!doctype html>/);
  });
  it("a chart answer charts the numbers it was given, and only those", () => {
    const a = mockCanvasAnswer("Chart this: rent 1200, food 450, gas 160, fun 220");
    const spec = chartSpec(a.match(/```chart\n([\s\S]+?)\n```/)[1]);
    expect(spec.labels).toEqual(["rent", "food", "gas", "fun"]);
    expect(spec.series[0].values).toEqual([1200, 450, 160, 220]);
    expect(mockCanvasAnswer("Chart nothing")).toBeNull();
  });
  it("other questions get no canvas answer", () => {
    for (const q of ["hello", "What's 2+2?", "How's I-5 right now?", "who is Ada Lovelace"]) expect(mockCanvasAnswer(q), q).toBeNull();
  });
});
