// Domi's own chart drawer: bar, line and pie as plain SVG, made by this page's code from numbers.
// No library and nothing the AI wrote is run here: a ```chart block is JSON, checked field by field
// (chartSpec), and anything that doesn't fit is shown as the text it was. Colours and sizes are SVG
// attributes, never style="" (the page's policy forbids inline styles).

export const CHART_MAX_POINTS = 50;
export const CHART_MAX_SERIES = 4;
const TYPES = new Set(["bar", "line", "pie"]);
const COLORS = ["#2FD394", "#5fe3df", "#ffd27a", "#b69cff", "#ff8fa3", "#7aa8ff", "#c6f36b", "#f59e5b"];
const INK = "#f2f5f7";
const INK2 = "#b4bec8";
const GRID = "rgba(255,255,255,0.10)";
const FONT = "Inter, ui-sans-serif, system-ui, sans-serif";
const W = 640;
const H = 380;

const text = (v, max) => String(v ?? "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, max);
const num = (v) => {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v !== "string" || !v.trim()) return null;
  const n = Number(v.replace(/[$€£,%\s]/g, ""));
  return Number.isFinite(n) ? n : null;
};

/**
 * A chart request, checked: { type, title, labels: [text], series: [{ name, values: [number] }] }, or null.
 * Accepts an object or JSON text. `values` at the top level is one unnamed series. Every series must have one
 * finite number per label; at most 50 labels and 4 series; a pie takes the first series and no negative slice.
 */
export function chartSpec(raw) {
  let o = raw;
  if (typeof raw === "string") {
    if (raw.length > 60000) return null;
    try { o = JSON.parse(raw); } catch { return null; }
  }
  if (!o || typeof o !== "object" || Array.isArray(o)) return null;
  const type = TYPES.has(o.type) ? o.type : "bar";
  if (!Array.isArray(o.labels) || !o.labels.length || o.labels.length > CHART_MAX_POINTS) return null;
  const labels = o.labels.map((l) => text(l, 40) || "–");
  let list = Array.isArray(o.series) ? o.series : Array.isArray(o.values) ? [{ name: o.name || "", values: o.values }] : null;
  if (!list || !list.length || list.length > CHART_MAX_SERIES) return null;
  if (type === "pie") list = list.slice(0, 1);
  const series = [];
  for (const s of list) {
    const vals = Array.isArray(s) ? s : s?.values;
    if (!Array.isArray(vals) || vals.length !== labels.length) return null;
    const values = vals.map(num);
    if (values.some((v) => v === null)) return null;
    if (type === "pie" && (values.some((v) => v < 0) || !values.some((v) => v > 0))) return null;
    series.push({ name: text(Array.isArray(s) ? "" : s?.name, 40), values });
  }
  return { type, title: text(o.title, 120), labels, series, unit: text(o.unit, 12) };
}

/** 1234567 -> "1.2M", 1234 -> "1.2k", 12.345 -> "12.35", 12 -> "12". */
export function shortNumber(v) {
  const a = Math.abs(v);
  const trim = (n, d) => String(Number(n.toFixed(d)));
  if (a >= 1e9) return `${trim(v / 1e9, 1)}B`;
  if (a >= 1e6) return `${trim(v / 1e6, 1)}M`;
  if (a >= 1e4) return `${trim(v / 1e3, 1)}k`;
  if (a >= 100) return trim(v, 0);
  return trim(v, 2);
}

/** A round step for an axis that should have about `count` lines between lo and hi. */
export function niceStep(span, count = 4) {
  if (!(span > 0)) return 1;
  const rough = span / count;
  const pow = 10 ** Math.floor(Math.log10(rough));
  const f = rough / pow;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * pow;
}

const NS = "http://www.w3.org/2000/svg";
function node(doc, tag, attrs = {}, body) {
  const n = doc.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
  if (body != null) n.textContent = body;
  return n;
}
const r2 = (n) => Math.round(n * 100) / 100;

/** The chart as an <svg> element (640x380 units, scales to its box). `spec` must come from chartSpec. */
export function drawChart(spec, doc = document) {
  const svg = node(doc, "svg", { xmlns: NS, viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: "img", "font-family": FONT });
  const said = `${spec.title || "Chart"}: ${spec.series.map((s) => `${s.name ? `${s.name}: ` : ""}${spec.labels.map((l, i) => `${l} ${shortNumber(s.values[i])}${spec.unit}`).join(", ")}`).join("; ")}`;
  svg.setAttribute("aria-label", said.slice(0, 900));
  svg.append(node(doc, "rect", { x: 0, y: 0, width: W, height: H, rx: 18, fill: "#0b1015" }));
  let top = 20;
  if (spec.title) {
    svg.append(node(doc, "text", { x: 24, y: 34, fill: INK, "font-size": 17, "font-weight": 600 }, spec.title.length > 62 ? `${spec.title.slice(0, 61)}…` : spec.title));
    top = 54;
  }
  const named = spec.series.filter((s) => s.name);
  if (spec.type !== "pie" && named.length) {
    let x = 24;
    spec.series.forEach((s, i) => {
      if (!s.name) return;
      svg.append(node(doc, "rect", { x, y: top - 2, width: 11, height: 11, rx: 3, fill: COLORS[i] }));
      svg.append(node(doc, "text", { x: x + 17, y: top + 8, fill: INK2, "font-size": 12.5 }, s.name));
      x += 17 + s.name.length * 7.2 + 18;
    });
    top += 24;
  }
  if (spec.type === "pie") drawPie(doc, svg, spec, top);
  else drawAxes(doc, svg, spec, top);
  return svg;
}

function drawAxes(doc, svg, spec, top) {
  const all = spec.series.flatMap((s) => s.values);
  let lo = Math.min(0, ...all);
  let hi = Math.max(0, ...all);
  if (lo === hi) hi = lo + 1;
  const step = niceStep(hi - lo);
  lo = Math.floor(lo / step) * step;
  hi = Math.ceil(hi / step) * step;
  const left = 58;
  const right = W - 20;
  const bottom = H - 52;
  const y = (v) => bottom - ((v - lo) / (hi - lo)) * (bottom - top - 8);
  for (let v = lo; v <= hi + step / 2; v += step) {
    const yy = r2(y(v));
    svg.append(node(doc, "line", { x1: left, x2: right, y1: yy, y2: yy, stroke: Math.abs(v) < step / 1e6 ? "rgba(255,255,255,0.28)" : GRID, "stroke-width": 1 }));
    svg.append(node(doc, "text", { x: left - 8, y: yy + 4, fill: INK2, "font-size": 11.5, "text-anchor": "end" }, `${shortNumber(Math.abs(v) < step / 1e6 ? 0 : v)}${spec.unit}`));
  }
  const n = spec.labels.length;
  const band = (right - left) / n;
  // Every label where there is room, else every 2nd, 3rd...; long labels are cut.
  const room = Math.max(1, Math.floor(band / 7));
  const every = Math.ceil(n / Math.max(1, Math.floor((right - left) / 54)));
  spec.labels.forEach((l, i) => {
    if (i % every) return;
    const max = Math.max(4, room * every);
    svg.append(node(doc, "text", { x: r2(left + band * (i + 0.5)), y: bottom + 20, fill: INK2, "font-size": 11.5, "text-anchor": "middle" }, l.length > max ? `${l.slice(0, max - 1)}…` : l));
  });
  if (spec.type === "line") {
    spec.series.forEach((s, k) => {
      const pts = s.values.map((v, i) => `${r2(left + band * (i + 0.5))},${r2(y(v))}`);
      svg.append(node(doc, "polyline", { points: pts.join(" "), fill: "none", stroke: COLORS[k], "stroke-width": 2.5, "stroke-linejoin": "round", "stroke-linecap": "round" }));
      if (n <= 30) s.values.forEach((v, i) => svg.append(node(doc, "circle", { cx: r2(left + band * (i + 0.5)), cy: r2(y(v)), r: 3.5, fill: "#0b1015", stroke: COLORS[k], "stroke-width": 2 })));
    });
    return;
  }
  const m = spec.series.length;
  const group = Math.min(band * 0.72, 64 * m);
  const bw = group / m;
  spec.series.forEach((s, k) => {
    s.values.forEach((v, i) => {
      const x = left + band * (i + 0.5) - group / 2 + bw * k;
      const y0 = y(0);
      const y1 = y(v);
      svg.append(node(doc, "rect", { x: r2(x + 1), y: r2(Math.min(y0, y1)), width: r2(Math.max(1, bw - 2)), height: r2(Math.max(1, Math.abs(y1 - y0))), rx: Math.min(5, bw / 3), fill: COLORS[k] }));
      if (m === 1 && n <= 12) svg.append(node(doc, "text", { x: r2(x + bw / 2), y: r2(Math.min(y0, y1) - 6), fill: INK, "font-size": 11.5, "text-anchor": "middle" }, `${shortNumber(v)}${spec.unit}`));
    });
  });
}

function drawPie(doc, svg, spec, top) {
  let parts = spec.labels.map((label, i) => ({ label, value: spec.series[0].values[i] })).filter((p) => p.value > 0).sort((a, b) => b.value - a.value);
  if (parts.length > COLORS.length) {
    const rest = parts.slice(COLORS.length - 1).reduce((n, p) => n + p.value, 0);
    parts = [...parts.slice(0, COLORS.length - 1), { label: "Other", value: rest }];
  }
  const sum = parts.reduce((n, p) => n + p.value, 0);
  const cx = 190;
  const cy = top + (H - top - 20) / 2;
  const R = Math.min(150, (H - top - 28) / 2);
  let a = -Math.PI / 2;
  parts.forEach((p, i) => {
    const sweep = (p.value / sum) * Math.PI * 2;
    const b = a + sweep;
    if (parts.length === 1) svg.append(node(doc, "circle", { cx, cy: r2(cy), r: R, fill: COLORS[i] }));
    else svg.append(node(doc, "path", { d: `M${cx} ${r2(cy)} L${r2(cx + R * Math.cos(a))} ${r2(cy + R * Math.sin(a))} A${R} ${R} 0 ${sweep > Math.PI ? 1 : 0} 1 ${r2(cx + R * Math.cos(b))} ${r2(cy + R * Math.sin(b))} Z`, fill: COLORS[i], stroke: "#0b1015", "stroke-width": 2 }));
    a = b;
    const ly = cy - (parts.length * 26) / 2 + i * 26 + 10;
    svg.append(node(doc, "rect", { x: 380, y: r2(ly - 10), width: 12, height: 12, rx: 3, fill: COLORS[i] }));
    const pct = Math.round((p.value / sum) * 1000) / 10;
    svg.append(node(doc, "text", { x: 400, y: r2(ly + 1), fill: INK, "font-size": 13 }, `${p.label.length > 20 ? `${p.label.slice(0, 19)}…` : p.label}  ${pct}%`));
  });
  svg.append(node(doc, "circle", { cx, cy: r2(cy), r: R * 0.52, fill: "#0b1015" }));
  svg.append(node(doc, "text", { x: cx, y: r2(cy + 6), fill: INK, "font-size": 18, "font-weight": 600, "text-anchor": "middle" }, `${shortNumber(sum)}${spec.unit}`));
}

/** The chart's SVG as text (for Download, and for drawing it into a PNG). */
export function chartSvgText(svg) {
  return new XMLSerializer().serializeToString(svg);
}

/** The chart as a PNG blob, drawn on this device (twice the size, for sharp screens). Null if it can't be drawn. */
export async function chartPng(svg, scale = 2) {
  const url = URL.createObjectURL(new Blob([chartSvgText(svg)], { type: "image/svg+xml" }));
  try {
    const img = await new Promise((ok, bad) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => bad(new Error("draw")); i.src = url; });
    const c = document.createElement("canvas");
    c.width = W * scale;
    c.height = H * scale;
    c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
    return await new Promise((r) => c.toBlob(r, "image/png"));
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}
