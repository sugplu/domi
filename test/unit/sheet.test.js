// A file opened on the device: the readers (CSV, JSON, text), what is worked out about its columns, and the
// one text that may ever go to Domi about it.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { parseDelimited, sniffDelimiter, toNumber, readTable, profile, summaryForDomi, sortRows, isLocalFile, SAMPLE_ROWS, LOCAL_MAX_ROWS, LOCAL_MAX_COLS } from "../../public/js/sheet.js";
import { csvRows } from "../../public/js/csv.js";

describe("the CSV reader (RFC 4180)", () => {
  it("reads quotes, doubled quotes, commas and line breaks inside a field, CRLF and a BOM", () => {
    expect(parseDelimited('﻿a,b,c\r\n1,"x, y","say ""hi"""\r\n2,"line\nbreak",\r\n')).toEqual([["a", "b", "c"], ["1", "x, y", 'say "hi"'], ["2", "line\nbreak", ""]]);
    expect(parseDelimited("a,b\n1,2")).toEqual([["a", "b"], ["1", "2"]]);
    expect(parseDelimited("a\tb\n1\t2", "\t")).toEqual([["a", "b"], ["1", "2"]]);
    expect(parseDelimited("\n\na,b\n\n")).toEqual([["a", "b"]]);
    expect(parseDelimited("")).toEqual([]);
  });
  it("what our own CSV writer writes, it reads back the same", () => {
    const rows = [["plain", 'q"uote', "com,ma", "new\nline", "=1+1", ""], ["1", "2", "3", "4", "5", "6"]];
    const back = parseDelimited(csvRows(["a", "b", "c", "d", "e", "f"], rows));
    expect(back[0]).toEqual(["a", "b", "c", "d", "e", "f"]);
    expect(back[1]).toEqual(["plain", 'q"uote', "com,ma", "new\nline", "'=1+1", ""]); // a formula is written as text
  });
  it("finds the delimiter", () => {
    expect(sniffDelimiter("a;b;c\n1;2;3")).toBe(";");
    expect(sniffDelimiter("a\tb\n1\t2")).toBe("\t");
    expect(sniffDelimiter("a,b\n1,2")).toBe(",");
    expect(sniffDelimiter("just words")).toBe(",");
  });
  it("numbers as people write them", () => {
    expect(["1,234.50", "$12", "45%", " -3 ", "(20)", "1e3", ".5", "€7"].map(toNumber)).toEqual([1234.5, 12, 45, -3, -20, 1000, 0.5, 7]);
    for (const no of ["", "abc", "12 apples", "2026-11-04", "1.2.3", "--4", null, undefined, {}, NaN, Infinity]) expect(toNumber(no), String(no)).toBeNull();
  });
});

describe("a file as a table", () => {
  const csv = "date,store,boxes,price\n2026-11-01,Mesa Market,12,$18.00\n2026-11-02,Bay Liquor,3,9.75\n2026-11-03,Mesa Market,,24\n2026-11-04,Sunset Deli,7,12.5\n";
  it("CSV: the first row names the columns, number columns become numbers, empty cells stay empty", () => {
    const t = readTable("orders.csv", csv);
    expect(t).toMatchObject({ kind: "csv", columns: ["date", "store", "boxes", "price"], total: 4, cut: false });
    expect(t.rows[0]).toEqual({ date: "2026-11-01", store: "Mesa Market", boxes: 12, price: 18 });
    expect(t.rows[2].boxes).toBe("");
    const p = profile(t);
    expect(p.find((c) => c.name === "boxes")).toMatchObject({ type: "number", filled: 3, empty: 1, min: 3, max: 12, sum: 22 });
    expect(p.find((c) => c.name === "store")).toMatchObject({ type: "text", top: [{ value: "Mesa Market", count: 2 }, { value: "Bay Liquor", count: 1 }, { value: "Sunset Deli", count: 1 }] });
    expect(p.find((c) => c.name === "date").type).toBe("text");
  });
  it("columns with the same or no name get names of their own; at most 60 columns", () => {
    expect(readTable("x.csv", "a,a,,a\n1,2,3,4").columns).toEqual(["a", "a (2)", "column 3", "a (3)"]);
    expect(readTable("w.csv", `${Array.from({ length: 80 }, (_, i) => `c${i}`).join(",")}\n${Array(80).fill(1).join(",")}`).columns).toHaveLength(LOCAL_MAX_COLS);
  });
  it("JSON: a list of objects, a list under a key, a plain object, a list of values", () => {
    expect(readTable("a.json", '[{"a":1,"b":"x"},{"a":2,"c":{"d":1}}]')).toMatchObject({ kind: "json", columns: ["a", "b", "c"], rows: [{ a: 1, b: "x", c: "" }, { a: 2, b: "", c: '{"d":1}' }] });
    const keyed = readTable("b.json", '{"meta":1,"items":[{"n":1},{"n":2}]}');
    expect(keyed.rows).toEqual([{ n: 1 }, { n: 2 }]);
    expect(keyed.note).toBe('Showing the list under "items".');
    expect(readTable("c.json", '{"x":1,"y":"two"}').rows).toEqual([{ key: "x", value: 1 }, { key: "y", value: "two" }]);
    expect(readTable("d.json", "[1,2,3]").rows).toEqual([{ value: 1 }, { value: 2 }, { value: 3 }]);
    expect(() => readTable("bad.json", "{nope")).toThrow(/mistake/);
  });
  it("text: one row a line", () => {
    const t = readTable("notes.txt", "first\r\nsecond\n\nfourth\n");
    expect(t.kind).toBe("text");
    expect(t.rows).toEqual([{ line: 1, text: "first" }, { line: 2, text: "second" }, { line: 3, text: "" }, { line: 4, text: "fourth" }]);
  });
  it("only the first 100,000 rows are kept, and the table says so", () => {
    const t = readTable("big.csv", `n\n${Array.from({ length: LOCAL_MAX_ROWS + 5 }, (_, i) => i).join("\n")}`);
    expect(t.rows).toHaveLength(LOCAL_MAX_ROWS);
    expect(t).toMatchObject({ total: LOCAL_MAX_ROWS + 5, cut: true });
  });
  it("sorting: numbers as numbers, text as text, empty cells last either way", () => {
    const t = readTable("orders.csv", csv);
    expect(sortRows(t.rows, "boxes").map((r) => r.boxes)).toEqual([3, 7, 12, ""]);
    expect(sortRows(t.rows, "boxes", true).map((r) => r.boxes)).toEqual([12, 7, 3, ""]);
    expect(sortRows(t.rows, "store").map((r) => r.store)).toEqual(["Bay Liquor", "Mesa Market", "Mesa Market", "Sunset Deli"]);
    expect(t.rows[0].boxes).toBe(12); // the table itself is not reordered
  });
  it("which files are opened on the device", () => {
    for (const yes of ["a.csv", "B.TSV", "c.json", "notes.txt", "read.md", "app.log"]) expect(isLocalFile(yes), yes).toBe(true);
    for (const no of ["a.pdf", "b.docx", "c.xlsx", "d.png", "csv", ""]) expect(isLocalFile(no), no).toBe(false);
  });
});

describe("the only thing Domi may be shown of a file opened on the device", () => {
  const rows = Array.from({ length: 500 }, (_, i) => `2026-11-${String(1 + (i % 28)).padStart(2, "0")},Store ${i},SECRET-${i},${i}`);
  const t = readTable("orders.csv", `date,store,code,boxes\n${rows.join("\n")}`);
  const s = summaryForDomi("orders.csv", t);
  it("is the name, the size, the column names with their kind, and the first 3 rows", () => {
    expect(SAMPLE_ROWS).toBe(3);
    expect(s).toContain("The file was NOT uploaded");
    expect(s).toContain("File: orders.csv (a table (CSV), 500 rows, 4 columns)");
    expect(s).toContain('- "boxes" (numbers)');
    expect(s).toContain('- "store" (text)');
    for (const i of [0, 1, 2]) expect(s).toContain(`SECRET-${i}"`);
  });
  it("carries no other row, no total, no average, no most-common value", () => {
    for (let i = 3; i < 500; i++) expect(s.includes(`SECRET-${i}"`), `row ${i}`).toBe(false);
    const sum = t.rows.reduce((n, r) => n + r.boxes, 0);
    expect(s).not.toContain(String(sum));
    expect(s).not.toContain(sum.toLocaleString("en-US"));
    expect(s).not.toMatch(/\b(sum|mean|average|min|max|total of)\b/i);
  });
  it("is small, and long cells in the sample are cut", () => {
    expect(s.length).toBeLessThan(1500);
    const long = summaryForDomi("x.csv", readTable("x.csv", `a,b\n${"z".repeat(5000)},1\n`));
    expect(long.length).toBeLessThan(900);
  });
  it("the file's own code never talks to the network", () => {
    const js = readFileSync(new URL("../../public/js/sheet.js", import.meta.url), "utf8").replace(/^\s*\/\/.*$/gm, "");
    expect(js).not.toMatch(/\bfetch\s*\(|XMLHttpRequest|sendBeacon|WebSocket|navigator\.|import\s*\(|\bimport\s/);
  });
  it("the chat page sends that summary, and nothing else of the file, only after the person turned sharing on", () => {
    const app = readFileSync(new URL("../../public/js/app.js", import.meta.url), "utf8");
    // (the request is made by public/js/cleanroom.js requestBody, from what bodyFor hands it)
    expect(app).toContain("doc: state.doc ? { name: state.doc.name, text: state.doc.text } : state.local?.shared ? { name: state.local.name, text: state.local.summary } : null,");
    expect(app.match(/state\.local\.(table|file)\b[^\n]*reqBody|reqBody[^\n]*state\.local\.(table|file)\b/g)).toBeNull();
    const bodyFor = app.slice(app.indexOf("function bodyFor(u, opts) {"), app.indexOf("async function answer("));
    expect(bodyFor).toContain("state.local.summary");
    expect(bodyFor).not.toMatch(/state\.local\.(table|file|item)\b|state\.local\?\.(table|file|item)\b/);
    expect(app).toContain("state.local = { name, table, shared: false,"); // off until the person says so
    // and the file is never written to the tab's storage
    expect(app.slice(app.indexOf("function save()"), app.indexOf("function setMode()"))).not.toContain("local");
  });
});
