// A data file opened ON THIS DEVICE: CSV, TSV, JSON or plain text is read by the browser and turned into a
// table here. Nothing in this file talks to the network: there is no fetch in it. What Domi may be shown is
// only what summaryForDomi() writes (the column names and a few sample rows), and only after the person
// says so; the page shows that exact text first.

export const LOCAL_MAX_BYTES = 20 * 1024 * 1024;
export const LOCAL_MAX_ROWS = 100000;
export const LOCAL_MAX_COLS = 60;
export const SAMPLE_ROWS = 3;
/** File endings that are opened on the device (everything else is a document for the server to read). */
export const LOCAL_TYPES = [".csv", ".tsv", ".json", ".txt", ".md", ".log"];

export function isLocalFile(name) {
  const n = String(name || "").toLowerCase();
  return LOCAL_TYPES.some((t) => n.endsWith(t));
}

/** RFC 4180: fields split by `delim`, quoted fields may hold the delimiter, line breaks and "" for a quote. */
export function parseDelimited(src, delim = ",") {
  const s = String(src ?? "").replace(/^﻿/, "");
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;
  let i = 0;
  const endRow = () => { row.push(field); field = ""; rows.push(row); row = []; };
  while (i < s.length) {
    const c = s[i];
    if (quoted) {
      if (c === '"') {
        if (s[i + 1] === '"') { field += '"'; i += 2; continue; }
        quoted = false; i++; continue;
      }
      field += c; i++; continue;
    }
    if (c === '"' && field === "") { quoted = true; i++; continue; }
    if (c === delim) { row.push(field); field = ""; i++; continue; }
    if (c === "\r") { if (s[i + 1] === "\n") i++; endRow(); i++; continue; }
    if (c === "\n") { endRow(); i++; continue; }
    field += c; i++;
  }
  if (field !== "" || row.length) endRow();
  return rows.filter((r) => r.length > 1 || r[0] !== "");
}

/** The delimiter the first lines use most evenly: comma, tab, semicolon or pipe. */
export function sniffDelimiter(src) {
  const lines = String(src ?? "").split(/\r?\n/).filter((l) => l.trim()).slice(0, 8);
  let best = ",";
  let score = 0;
  for (const d of [",", "\t", ";", "|"]) {
    const counts = lines.map((l) => l.split(d).length - 1);
    if (!counts.length || counts[0] === 0) continue;
    const even = counts.filter((n) => n === counts[0]).length;
    const sc = even * 100 + counts[0];
    if (sc > score) { score = sc; best = d; }
  }
  return best;
}

/** "1,234.50", "$12", "45%", " -3 " as a number; anything else (and "") as null. */
export function toNumber(v) {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v !== "string") return null;
  const t = v.trim();
  if (!t || !/^[-+(]?[$€£¥]?\s?[\d,]*\.?\d+(?:e[-+]?\d+)?\s?%?\)?$/i.test(t)) return null;
  const neg = /^\(.*\)$/.test(t);
  const n = Number(t.replace(/[()$€£¥,%\s]/g, ""));
  return Number.isFinite(n) ? (neg ? -n : n) : null;
}

function uniqueNames(names) {
  const seen = new Map();
  return names.slice(0, LOCAL_MAX_COLS).map((raw, i) => {
    const base = String(raw ?? "").replace(/\s+/g, " ").trim().slice(0, 60) || `column ${i + 1}`;
    const n = (seen.get(base) || 0) + 1;
    seen.set(base, n);
    return n === 1 ? base : `${base} (${n})`;
  });
}

const cell = (v) => (v == null ? "" : typeof v === "object" ? JSON.stringify(v).slice(0, 2000) : v);

/**
 * A file's text as a table: { kind, columns: [name], rows: [{ name: value }], total, cut, note }.
 * kind is "csv", "json" or "text". Columns that hold numbers (at least 9 of 10 filled cells) get real
 * numbers. `total` is how many rows the file had; `cut` is true when only the first 100,000 are kept.
 */
export function readTable(name, src) {
  const lower = String(name || "").toLowerCase();
  const text = String(src ?? "");
  let kind = "text";
  let columns = [];
  let rows = [];
  let note = "";
  if (lower.endsWith(".json")) {
    let data;
    try { data = JSON.parse(text); } catch { throw new Error("That JSON file has a mistake in it, so I couldn't open it."); }
    kind = "json";
    if (!Array.isArray(data) && data && typeof data === "object") {
      const key = Object.keys(data).find((k) => Array.isArray(data[k]) && data[k].length && typeof data[k][0] === "object");
      if (key) { note = `Showing the list under "${key}".`; data = data[key]; } else data = Object.entries(data).map(([k, v]) => ({ key: k, value: v }));
    }
    if (!Array.isArray(data)) data = [{ value: data }];
    const objects = data.map((r) => (r && typeof r === "object" && !Array.isArray(r) ? r : { value: r }));
    const keys = [];
    for (const r of objects.slice(0, 500)) for (const k of Object.keys(r)) if (!keys.includes(k) && keys.length < LOCAL_MAX_COLS) keys.push(k);
    columns = uniqueNames(keys);
    rows = objects.map((r) => Object.fromEntries(columns.map((c, i) => [c, cell(r[keys[i]])])));
  } else if (lower.endsWith(".csv") || lower.endsWith(".tsv")) {
    kind = "csv";
    const grid = parseDelimited(text, lower.endsWith(".tsv") ? "\t" : sniffDelimiter(text));
    if (!grid.length) throw new Error("That file is empty.");
    columns = uniqueNames(grid[0]);
    rows = grid.slice(1).map((r) => Object.fromEntries(columns.map((c, i) => [c, r[i] ?? ""])));
  } else {
    const lines = text.replace(/\r\n?/g, "\n").split("\n");
    if (lines.length && lines[lines.length - 1] === "") lines.pop();
    columns = ["line", "text"];
    rows = lines.map((l, i) => ({ line: i + 1, text: l }));
  }
  const total = rows.length;
  const cut = total > LOCAL_MAX_ROWS;
  if (cut) rows = rows.slice(0, LOCAL_MAX_ROWS);
  // A column is numbers when at least 9 of 10 of its filled cells are.
  for (const c of columns) {
    let filled = 0;
    let nums = 0;
    for (const r of rows) {
      const v = r[c];
      if (v === "" || v == null) continue;
      filled++;
      if (toNumber(v) !== null) nums++;
    }
    if (filled && nums / filled >= 0.9) for (const r of rows) { const n = toNumber(r[c]); if (n !== null) r[c] = n; }
  }
  return { kind, columns, rows, total, cut, note };
}

/** Per column: { name, type: "number"|"text", filled, empty, min, max, sum, mean, top: [{ value, count }] }. */
export function profile(table) {
  return table.columns.map((name) => {
    let filled = 0;
    let nums = 0;
    let sum = 0;
    let min = Infinity;
    let max = -Infinity;
    const seen = new Map();
    for (const r of table.rows) {
      const v = r[name];
      if (v === "" || v == null) continue;
      filled++;
      if (typeof v === "number") { nums++; sum += v; if (v < min) min = v; if (v > max) max = v; }
      else if (seen.size < 5000 || seen.has(v)) seen.set(v, (seen.get(v) || 0) + 1);
    }
    const number = filled > 0 && nums / filled >= 0.9;
    const top = [...seen].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([value, count]) => ({ value: String(value).slice(0, 60), count }));
    return { name, type: number ? "number" : "text", filled, empty: table.rows.length - filled, ...(number ? { min, max, sum, mean: sum / nums } : { top }) };
  });
}

const KIND = { csv: "a table (CSV)", json: "JSON", text: "plain text" };

/**
 * The ONLY thing about a file opened on the device that can go to Domi, and only after the person says so:
 * its name, size, the column names with their kind, and the first few rows. No totals, no other rows.
 */
export function summaryForDomi(name, table, sample = SAMPLE_ROWS) {
  const prof = profile(table);
  const short = (v) => (typeof v === "string" && v.length > 120 ? `${v.slice(0, 119)}…` : v);
  const lines = [
    "SUMMARY of a file the person opened on their own device. The file was NOT uploaded: only this summary was sent.",
    `File: ${String(name || "file").slice(0, 80)} (${KIND[table.kind] || table.kind}, ${table.total.toLocaleString("en-US")} rows, ${table.columns.length} columns)`,
    "Columns:",
    ...prof.map((p) => `- ${JSON.stringify(p.name)} (${p.type === "number" ? "numbers" : "text"})`),
    `First ${Math.min(sample, table.rows.length)} rows, as JSON:`,
    ...table.rows.slice(0, sample).map((r) => JSON.stringify(Object.fromEntries(Object.entries(r).map(([k, v]) => [k, short(v)])))),
    "Every other row stays on the person's device. Code in this answer is shown to them as text and doesn't run: to work over every row, they can turn sharing off and ask with Build it, and Domi then writes code from their words alone that their browser runs over every row.",
  ];
  return lines.join("\n").slice(0, 12000);
}

/** Rows sorted by one column (numbers as numbers, text as text, empty cells last). Returns a new array. */
export function sortRows(rows, column, descending = false) {
  const dir = descending ? -1 : 1;
  return rows.slice().sort((a, b) => {
    const x = a[column];
    const y = b[column];
    const ex = x === "" || x == null;
    const ey = y === "" || y == null;
    if (ex || ey) return ex === ey ? 0 : ex ? 1 : -1;
    if (typeof x === "number" && typeof y === "number") return (x - y) * dir;
    return String(x).localeCompare(String(y), undefined, { numeric: true, sensitivity: "base" }) * dir;
  });
}

/** Reads a File as text on the device (never sent anywhere). Throws Error(message) when it is too big. */
export async function readLocalFile(file) {
  if (file.size > LOCAL_MAX_BYTES) throw new Error("That file is over 20 MB, which is more than a browser tab handles well.");
  const text = await file.text();
  return { name: file.name, table: readTable(file.name, text) };
}
