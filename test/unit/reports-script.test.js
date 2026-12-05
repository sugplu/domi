// scripts/reports.mjs, the owner's reader for reports: what it asks wrangler, and what it prints.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { formatReport, safe, expired, parseArgs, targets } from "../../scripts/reports.mjs";

const ESC = String.fromCharCode(27);
const RECORD = { v: 1, id: "ab".repeat(16), at: "2026-12-04T03:28:55.042Z", page: "chat", kind: "answer", reason: "wrong", note: "It is blue.", question: "Is the sky green?", answer: "Yes.\nGreen.", picture: null, proven: true, cut: false };

describe("the report reader", () => {
  it("prints a report as plain lines: when, where, the reason, whether Domi's fingerprints confirm it, the turn, its key", () => {
    const out = formatReport(RECORD, "r:2026-12-04T03:28:55.042Z:" + RECORD.id);
    expect(out.split("\n")).toEqual([
      "2026-12-04T03:28:55.042Z  Domi  ANSWER  Wrong or misleading  proven: yes",
      "  Note from the person:", "    It is blue.",
      "  The question:", "    Is the sky green?",
      "  Domi's answer:", "    Yes.", "    Green.",
      "  key: r:2026-12-04T03:28:55.042Z:" + RECORD.id,
    ]);
  });

  it("a picture's report shows its words and fingerprint", () => {
    const out = formatReport({ ...RECORD, page: "study", kind: "picture", reason: "sexual", proven: false, cut: true, note: "", answer: "", picture: { hash: "cd".repeat(32), prompt: "a lighthouse" } });
    expect(out).toContain("Domi Study  PICTURE  Sexual content  proven: no  (cut to fit)");
    expect(out).toContain("    a lighthouse");
    expect(out).toContain(`Picture SHA-256: ${"cd".repeat(32)}`);
  });

  it("a picture's report has no line of Domi's: none is kept, and one in a record is not printed", () => {
    const out = formatReport({ ...RECORD, kind: "picture", question: "", answer: "Fresh off the easel.", picture: { hash: "cd".repeat(32), prompt: "a lighthouse" } });
    expect(out).not.toContain("Fresh off the easel");
    expect(out).not.toContain("Domi's");
  });

  it("nothing in a report can drive the terminal: escape sequences and control characters are not printed", () => {
    const nasty = `${ESC}[2J${ESC}]0;owned${String.fromCharCode(7)}${String.fromCharCode(0x9b)}31m${String.fromCharCode(0x202e)}evil\rback`;
    const out = formatReport({ ...RECORD, at: nasty, note: nasty, question: nasty, answer: nasty, reason: nasty, picture: null }, nasty);
    expect(out).not.toMatch(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202e]/);
    expect(out).toContain("(unknown reason)");
    expect(safe("<b>markup</b> stays text")).toBe("<b>markup</b> stays text");
    expect(safe(null)).toBe("");
  });

  it("garbage in place of a report prints without throwing", () => {
    for (const bad of [null, undefined, "x", 5, [], { picture: "no" }]) expect(typeof formatReport(bad)).toBe("string");
  });

  it("a report older than 30 days is never shown, even if it were still stored", () => {
    const now = Date.parse("2026-12-31T00:00:00Z");
    expect(expired({ at: "2026-12-02T00:00:00Z" }, now)).toBe(false);
    expect(expired({ at: "2026-11-30T23:59:59Z" }, now)).toBe(true);
    expect(expired({ at: "not a date" }, now)).toBe(true);
    expect(expired({}, now)).toBe(true);
  });

  it("asks wrangler by the binding, then by the name the first deploy gives the namespace; local state only when told", () => {
    expect(targets(parseArgs([]))).toEqual([["--remote", "--binding", "REPORTS", "--env", ""], ["--remote", "--namespace", "domi-reports", "--env", ""]]);
    expect(targets(parseArgs(["--env", "preview"]))[1]).toEqual(["--remote", "--namespace", "domi-preview-reports", "--env", "preview"]);
    expect(targets(parseArgs(["--env", "mock", "--local", "--persist-to", "/x"]))).toEqual([["--local", "--binding", "REPORTS", "--env", "mock", "--persist-to", "/x"]]);
    expect(() => parseArgs(["--env", "mock"])).toThrow(/never deployed/);
    expect(() => parseArgs(["--env", "elsewhere"])).toThrow();
    expect(() => parseArgs(["--secret"])).toThrow(/Unknown option/);
    expect(parseArgs(["--days", "400"]).days).toBe(30);
    expect(parseArgs(["--days", "2", "--json"])).toMatchObject({ days: 2, json: true });
  });

  it("only reads, unless --delete names one key; it never deploys, writes a secret, or puts a value", () => {
    const src = readFileSync(new URL("../../scripts/reports.mjs", import.meta.url), "utf8");
    const calls = [...src.matchAll(/wrangler\(\[([^\]]*)\]/g)].map((m) => m[1].replace(/\s+/g, " "));
    expect(calls.map((c) => c.split(",").slice(0, 3).join(",").replace(/"/g, ""))).toEqual(["kv, key, list", "kv, key, delete", "kv, key, get"]);
    expect(src).not.toMatch(/"deploy"|"secret"|"put"|"bulk"/);
  });
});
