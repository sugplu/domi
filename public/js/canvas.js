// The Canvas: what Domi writes opens next to the chat (over it on a phone), and what Domi BUILT runs, on this device,
// when the person taps for it.
//
// WHAT RUNS is decided by the two rules in public/js/cleanroom.js, never by the hardening below:
// 1. Nothing runs or renders as a page without the person's tap, ever. enhance() makes a card for what Domi built (its
//    title, one line on what it does, a big Open, or Run for a run block, with NOTICE, and "Show the code" behind a
//    small link) and opens or runs nothing itself; the canvas opens only from a tap, and never by itself. Only the
//    person's own tap or click on a visible Open or Run runs code (tapped(): never a script's click; a key press
//    only on a button that is on screen and uncovered, seenToRun; the focus is never handed to one). Each Open and
//    each Run is its own: one tap runs one thing.
// 2. Run exists only on clean-room answers, enforced on the server. enhance() gets `mode`: "tap" only for an answer the
//    server marked `cleanRoom` (cleanroom.js runMode); any other answer ("off") has its code shown as text, never
//    run, drawn or parsed as a page, with "Build it" (the person's words back in the box, Build it on, nothing sent)
//    or, while CANVAS_RUN is off, the line that Canvas is resting.
//
// Hardening, best effort (it makes a running page weaker, it is not the promise):
// - A mini app, a page or a diagram (```html, ```svg) runs in a sealed frame: <iframe sandbox="allow-scripts"> on
//   /frame/canvas (src/canvas.js), which puts the page in a second sandboxed frame of its own. No
//   allow-same-origin: the page can't read this page, the chat, storage or cookies; the frames' policy refuses
//   loads and connections, and the page can't open any page (not even on Domi's own address). Before it goes in,
//   tamePage() takes out every <link>, nested frame and the rest, again and again until a parse of the text finds
//   nothing (public/js/tame.js), and puts a time check in every loop; the frame's prelude takes the WebRTC names
//   away before the page's own code runs.
// - Doors stay open to a script whatever the policy says: WebRTC (every browser) and, in WebKit (Safari, the iPhone
//   app), a <link rel=preconnect> a script makes, which opens a connection to the host it names. A mini app is web
//   code: like any web page it could reach the internet from the person's device. That is why the two rules decide
//   what runs, and why NOTICE says so next to every Open and Run.
// - Code (```run, or a ```js block of a clean-room build) runs in a Web Worker inside such a frame, stopped after 5
//   seconds, after a tap on its Run. It gets the rows of a file opened on this device when there is one (its notice
//   names the file), and hands back text, a table or a chart. A result reaches Domi only if the person sends it, and
//   then it is attached material (never built).
// - A chart (```chart) and a table are drawn by this page's own code from numbers; no AI-written code runs.
//
// Every string that comes out of a frame is treated as text: it is cut to size and shown with textContent.
import { el, ICON, toast, download } from "./ui.js";
import { renderMarkdown } from "./markdown.js";
import { chartSpec, drawChart, chartSvgText, chartPng } from "./chart.js";
import { profile, sortRows } from "./sheet.js";
import { csvRows } from "./csv.js";
import { tamePage } from "./tame.js";
import { NOTICE, RESTING } from "./cleanroom.js";

export const FRAME_SRC = "/frame/canvas";
export const CODE_MAX = 200000; // the most code that is handed to a frame
const RUN_WAIT_MS = 8000; // the frame stops a run after 5 s; this is the page's own last word
const OUT_MAX = 20000;
const TABLE_SHOWN = 200;
const ZW = String.fromCharCode(0x200b);

// ---------- sealed frames ----------

const boxes = new Set(); // { frame, payload, sent, mode, notes, onNote, onError, onResult }

// ---------- the person's own tap ----------

/** An Open or a Run: on a build card, in the canvas's bar, on a run block. The focus is never handed to one. */
const RUN_CONTROL = ".cv-run, .cv-go, [data-cv='run']";
export const isRunControl = (node) => !!node?.closest?.(RUN_CONTROL);

/**
 * Whether a press on an Open or a Run is the person's own tap on the button they can see (rule 1). Never a script's
 * click (`isTrusted` is false for one: a script, in this page or any other, can't run anything by clicking). A
 * pointer's click or tap lands on what is under it, so it counts. A press from the keyboard (a Space or an Enter on
 * the button with the focus: `detail` 0) counts only when the button is on the screen and nothing covers it
 * (seenToRun).
 */
export function tapped(btn, e) {
  if (!e || e.isTrusted !== true) return false;
  return seenToRun(btn, e);
}

/**
 * A pointer's click always counts (it lands on what is under it). A click from the keyboard (`detail` 0) counts only
 * when the button is on the screen and nothing covers it; otherwise nothing runs and the button is brought into view,
 * so the person sees what they would run.
 */
export function seenToRun(btn, e) {
  if (e && e.detail > 0) return true;
  const r = btn.getBoundingClientRect();
  const x = r.left + r.width / 2;
  const y = r.top + r.height / 2;
  const seen = r.width > 0 && r.height > 0 && x >= 0 && y >= 0 && x < window.innerWidth && y < window.innerHeight
    && (() => { const hit = document.elementFromPoint(x, y); return !!hit && (hit === btn || btn.contains(hit)); })();
  if (!seen) {
    btn.scrollIntoView({ block: "center" });
    toast("Nothing ran: that button was out of sight. It's on screen now.");
  }
  return seen;
}

if (typeof window !== "undefined") {
  window.addEventListener("message", (e) => {
    const d = e.data;
    if (!d || typeof d !== "object" || d.domi !== 1) return;
    let box = null;
    for (const b of boxes) if (b.frame.contentWindow === e.source) box = b;
    // A sealed frame has no origin: its messages say "null". Anything else is not one of ours.
    if (!box || e.origin !== "null") return;
    if (d.ready === true) {
      if (box.sent) return; // one payload per frame, to the shell it started with
      box.sent = true;
      e.source.postMessage({ domi: 1, ...box.payload }, "*");
      return;
    }
    if (box.mode === "run" && d.result && typeof d.result === "object") return void box.onResult?.(d.result);
    if (box.mode !== "page") return;
    if (typeof d.note === "string" && box.notes++ < 5) box.onNote?.(d.note.slice(0, 300));
    if (typeof d.error === "string") box.onError?.(d.error.slice(0, 300));
  });
}

function sealedFrame(payload, hooks = {}) {
  const frame = document.createElement("iframe");
  // allow-scripts and nothing else: no same-origin, forms, pop-ups, downloads, modals or top navigation.
  frame.setAttribute("sandbox", "allow-scripts");
  frame.setAttribute("referrerpolicy", "no-referrer");
  frame.src = FRAME_SRC;
  const box = { frame, payload, sent: false, mode: payload.kind, notes: 0, ...hooks };
  boxes.add(box);
  return { frame, destroy() { boxes.delete(box); frame.remove(); } };
}

/** The exact SVG and XHTML namespace addresses, put back where the link rules made them unclickable text. */
export function fixCode(code) {
  return String(code ?? "").slice(0, CODE_MAX).split(`h${ZW}ttp://www.w3.org/`).join("http://www.w3.org/");
}

const str = (v, max) => (typeof v === "string" ? v.slice(0, max) : "");

/** A table handed back by a run, as plain data: { title, columns, rows } or null. */
export function cleanTable(t) {
  if (!t || typeof t !== "object" || !Array.isArray(t.rows) || !t.rows.length) return null;
  const columns = [];
  const rows = [];
  for (const raw of t.rows.slice(0, 2000)) {
    const r = Array.isArray(raw) ? Object.fromEntries(raw.map((v, i) => [`column ${i + 1}`, v])) : raw && typeof raw === "object" ? raw : { value: raw };
    const row = {};
    for (const [k, v] of Object.entries(r)) {
      const name = String(k).slice(0, 60);
      if (!columns.includes(name)) { if (columns.length >= 30) continue; columns.push(name); }
      row[name] = typeof v === "number" ? (Number.isFinite(v) ? v : "") : v == null ? "" : typeof v === "object" ? JSON.stringify(v).slice(0, 500) : String(v).slice(0, 500);
    }
    rows.push(row);
  }
  return columns.length ? { title: str(t.title, 120), columns, rows } : null;
}

/** What a run handed back, checked: only text, numbers, a clean table and a checked chart get through. */
export function cleanResult(r) {
  const o = r && typeof r === "object" ? r : {};
  return {
    ok: o.ok === true,
    out: str(o.out, OUT_MAX),
    value: str(o.value, OUT_MAX),
    error: str(o.error, 500),
    ms: Number.isFinite(o.ms) ? Math.max(0, Math.round(o.ms)) : 0,
    timeout: o.timeout === true,
    unsupported: o.unsupported === true,
    table: cleanTable(o.table),
    chart: o.chart ? chartSpec(o.chart) : null,
  };
}

/**
 * Runs JavaScript in a Worker inside a sealed frame and resolves to cleanResult(...). `data` is handed to the
 * code as the variable `data` (the rows of a file opened on this device, or null). Never rejects.
 */
export function runCode(code, data = null) {
  return new Promise((resolve) => {
    let box = null;
    let timer = 0;
    const end = (r) => {
      clearTimeout(timer);
      box?.destroy();
      resolve(cleanResult(r));
    };
    try {
      box = sealedFrame({ kind: "run", code: fixCode(code), data }, { onResult: end });
      box.frame.className = "cv-runner";
      box.frame.setAttribute("aria-hidden", "true");
      box.frame.tabIndex = -1;
      box.frame.title = "Runs code on this device";
      document.body.append(box.frame);
      timer = setTimeout(() => end({ ok: false, error: "It took too long, so it was stopped.", timeout: true }), RUN_WAIT_MS);
    } catch {
      end({ ok: false, error: "This browser can't run code in a sealed box.", unsupported: true });
    }
  });
}

/** Code this page will not offer to run: it needs files, a page of its own or the network, which the box has not. */
export function selfContained(code) {
  return !/^\s*(?:import\s|export\s)|\brequire\s*\(|\bprocess\.(?:argv|env|stdout|stdin)|\bfetch\s*\(|\bXMLHttpRequest\b|\bdocument\.|\bwindow\.|\b(?:localStorage|sessionStorage)\b|\balert\s*\(|\bprompt\s*\(/m.test(String(code));
}

// ---------- the panel ----------

let panel = null;
let current = null; // the item on show
let liveBox = null; // the sealed frame on show, if any
let opener = null;
let tab = "preview";

const FOOT = {
  app: "Made by AI from your words alone, so it never saw your notes or this chat. It runs on this device as web code: like any web page it could reach the internet, which shows your network address to whatever it contacts. Check it before you rely on it.",
  appTap: "Made by AI from your words alone. Nothing in it runs until you tap Run.",
  svg: "Made by AI from your words alone, so it never saw your notes or this chat. Drawn on this device as web code: like any web page it could reach the internet.",
  svgTap: "Made by AI from your words alone. It isn't drawn until you tap Run.",
  // The same, for a build whose words weren't typed (a link's, a suggestion's, a paste's, Undo's, the browser's): the
  // card says so, and never calls those words the person's own.
  appLink: "Made by AI from this message's words alone (words you didn't type), so it never saw your notes or this chat. It runs on this device as web code: like any web page it could reach the internet, which shows your network address to whatever it contacts. Check it before you rely on it.",
  appLinkTap: "Made by AI from this message's words alone (words you didn't type). Nothing in it runs until you tap Run.",
  svgLink: "Made by AI from this message's words alone (words you didn't type), so it never saw your notes or this chat. Drawn on this device as web code: like any web page it could reach the internet.",
  svgLinkTap: "Made by AI from this message's words alone (words you didn't type). It isn't drawn until you tap Run.",
  cut: "Made by AI. Cut off before it was finished, so it is shown as code.",
  blocked: "Made by AI. Shown as code only: Domi couldn't make this page safe to run.",
  chart: "Drawn on this device by Domi's own code, from the numbers in the answer.",
  doc: "Written by AI. Copy or download it: it is kept nowhere else.",
  table: "Worked out on this device. Domi gets none of it unless you send it.",
  file: "Read by your browser on this device. Not uploaded.",
};
const SUB = { app: "Mini app", svg: "Diagram", chart: "Chart", doc: "Document", table: "Table", file: "On this device" };
const TAP_SUB = { app: "Mini app · waits for your tap", svg: "Diagram · waits for your tap" };
/** Where a build's words came from when they weren't typed (public/js/cleanroom.js VIA), as its card says it. */
const KICK_VIA = { suggestion: "a suggestion", link: "a link's words", paste: "pasted words", undo: "words Undo put back", restore: "words the browser put back" };
/** On a build card, over its title: what it is, and whose words it came from (never "your words" for words not typed). */
export function kickOf(item) {
  const what = item.kind === "svg" ? "Diagram" : "Mini app";
  return item.typed === false ? `${what} · from ${KICK_VIA[item.via] || "words you didn't type"}` : `${what} · from your words`;
}
/** The canvas foot for an item: its own kind, and whether its question was typed. */
const worded = (table, item, tap = "") => table[`${item.kind}${item.typed === false ? "Link" : ""}${tap}`] ?? table[`${item.kind}${tap}`];
/** Over code shown as text (any answer the server didn't mark as a clean-room build), with Build it. */
export const OFF_LINE = "Shown as code: only what Build it makes opens or runs.";
/** The button that puts the person's words back in the box with Build it on (nothing is sent). */
export const REBUILD = "Build it";
/** Over code shown as text while CANVAS_RUN is off. */
export const RESTING_LINE = `${RESTING}: nothing Domi builds opens or runs right now, so here is the code as text.`;
/** A page or a block that ends before Domi finished writing it. */
export const CUT = "This page was cut off before Domi finished writing it, so it can't run. Ask for a smaller version and it will.";
export const CUT_CODE = "This code was cut off before Domi finished writing it, so it doesn't run.";
const PLAY = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l10.5-6.5z" fill="currentColor"/></svg>';

function build() {
  if (panel) return panel;
  panel = el("aside", "canvas");
  panel.id = "canvas";
  panel.hidden = true;
  panel.tabIndex = -1;
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-label", "Canvas");
  panel.innerHTML = '<div class="cv-head"><div class="cv-title"><small></small><b></b></div><button type="button" class="icon-btn" data-cv="close" aria-label="Close the canvas"></button>'
    + '<div class="cv-bar"><div class="cv-tabs" role="tablist" aria-label="View"><button type="button" role="tab" data-tab="preview">Preview</button><button type="button" role="tab" data-tab="code">Code</button></div>'
    + '<div class="cv-tools"><button type="button" class="act" data-cv="rerun"></button><button type="button" class="act" data-cv="copy"></button><button type="button" class="act" data-cv="save"></button></div></div></div>'
    + '<div class="cv-tapbar" hidden><p class="cv-notice"></p><button type="button" class="btn btn-light cv-run" data-cv="run">Run</button></div>'
    + '<div class="cv-body"></div><p class="cv-note" hidden></p><p class="cv-foot"></p>';
  const q = (s) => panel.querySelector(s);
  q(".cv-notice").textContent = NOTICE;
  // What waits for a tap runs only after this one (or the Open on its card): the person's own, on the visible button.
  q('[data-cv="run"]').addEventListener("click", (e) => {
    if (!current || !itemWaits(current) || !tapped(e.currentTarget, e)) return;
    current.approve?.();
    tab = "preview";
    show();
    panel.focus({ preventScroll: true }); // the bar and its button are gone: the focus stays in the canvas
  });
  q('[data-cv="close"]').innerHTML = ICON.x;
  q('[data-cv="rerun"]').innerHTML = `${ICON.again}<span>Run again</span>`;
  q('[data-cv="copy"]').innerHTML = `${ICON.copy}<span>Copy</span>`;
  q('[data-cv="save"]').innerHTML = `${ICON.save}<span>Download</span>`;
  q('[data-cv="close"]').addEventListener("click", () => closeCanvas());
  // Run again: only on what is running already (the person tapped for it).
  q('[data-cv="rerun"]').addEventListener("click", () => { if (itemRuns(current)) show(); });
  q('[data-cv="copy"]').addEventListener("click", async (e) => {
    const label = e.currentTarget.querySelector("span");
    try {
      await navigator.clipboard.writeText(copyText(current));
      label.textContent = "Copied";
      setTimeout(() => { label.textContent = "Copy"; }, 1400);
    } catch { toast("Copying is blocked in this browser."); }
  });
  q('[data-cv="save"]').addEventListener("click", () => saveItem(current));
  for (const t of panel.querySelectorAll("[data-tab]")) t.addEventListener("click", () => { tab = t.dataset.tab; show(); });
  panel.addEventListener("keydown", (e) => { if (e.key === "Escape") { e.stopPropagation(); closeCanvas(); } });
  document.body.append(panel);
  return panel;
}

const slug = (s) => (String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "domi");

function copyText(item) {
  if (!item) return "";
  if (item.kind === "chart") return JSON.stringify({ type: item.spec.type, title: item.spec.title, labels: item.spec.labels, series: item.spec.series }, null, 2);
  if (item.kind === "table" || item.kind === "file") return csvRows(item.columns, item.rows.slice(0, 5000).map((r) => item.columns.map((c) => r[c])));
  return item.code || "";
}

async function saveItem(item) {
  if (!item) return;
  const name = slug(item.title);
  if (item.kind === "app") return download(`${name}.html`, item.code, "text/html");
  if (item.kind === "svg") return download(`${name}.svg`, item.code, "image/svg+xml");
  if (item.kind === "doc") return download(`${name}.md`, item.code, "text/markdown");
  if (item.kind === "table" || item.kind === "file") return download(`${name}.csv`, csvRows(item.columns, item.rows.map((r) => item.columns.map((c) => r[c]))), "text/csv");
  if (item.kind === "chart") {
    const svg = panel.querySelector(".cv-body svg") || drawChart(item.spec);
    const png = await chartPng(svg);
    if (!png) return download(`${name}.svg`, chartSvgText(svg), "image/svg+xml");
    const url = URL.createObjectURL(png);
    const a = el("a");
    a.href = url;
    a.download = `${name}.png`;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }
}

function pageFor(item) {
  if (item.kind === "svg") {
    return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>html,body{margin:0;height:100%;background:#0b1015}body{display:grid;place-items:center;padding:16px;box-sizing:border-box}svg{max-width:100%;max-height:100%;height:auto}</style></head><body>${fixCode(item.code)}</body></html>`;
  }
  return fixCode(item.code);
}

/**
 * Whether an item's code runs now: a clean-room build's page or diagram (public/js/cleanroom.js: "tap") that the
 * person tapped Open or Run for. Never one cut off before it was finished, never anything else, never by itself.
 */
export const itemRuns = (item) => !!item && !item.cut && item.mode === "tap" && item.approved === true;
/** Waits for the person's tap on Open or Run. */
export const itemWaits = (item) => !!item && !item.cut && item.mode === "tap" && item.approved !== true;

function show() {
  const p = build();
  const item = current;
  if (!item) return;
  liveBox?.destroy();
  liveBox = null;
  const body = p.querySelector(".cv-body");
  const note = p.querySelector(".cv-note");
  note.hidden = true;
  note.textContent = "";
  const framed = item.kind === "app" || item.kind === "svg";
  // Only a page or diagram the person tapped for runs (see the top of this file). Until then it is shown as its code,
  // never parsed as a page, under the notice and Run.
  const waits = framed && itemWaits(item);
  const codeOnly = framed && !itemRuns(item);
  if (!framed) tab = "preview";
  if (codeOnly) tab = "code";
  // The page as it will run, cleaned until a parse of it finds nothing more; null when it never settles.
  const page = framed && !codeOnly && tab === "preview" ? tamePage(pageFor(item), { scripts: true }) : null;
  const blocked = framed && !codeOnly && tab === "preview" && page === null;
  p.dataset.kind = item.kind;
  p.classList.toggle("cv-is-tap", waits);
  p.querySelector(".cv-title b").textContent = item.title || SUB[item.kind];
  p.querySelector(".cv-title small").textContent = item.cut ? `${SUB[item.kind]} · cut off` : waits ? TAP_SUB[item.kind] : SUB[item.kind];
  p.querySelector(".cv-foot").textContent = item.cut ? FOOT.cut : waits ? worded(FOOT, item, "Tap") : blocked ? FOOT.blocked : worded(FOOT, item);
  p.querySelector(".cv-tapbar").hidden = !waits;
  p.querySelector(".cv-tabs").hidden = !framed || codeOnly;
  p.querySelector('[data-cv="rerun"]').hidden = !(item.kind === "app" && !codeOnly && !blocked && tab === "preview");
  // Code that hasn't run here is not handed out as a file to open somewhere else (Copy shows what you take).
  // Everything else can be downloaded.
  p.querySelector('[data-cv="save"]').hidden = codeOnly;
  p.querySelector('[data-cv="save"] span').textContent = item.kind === "chart" ? "Save picture" : "Download";
  for (const t of p.querySelectorAll("[data-tab]")) t.setAttribute("aria-selected", String(t.dataset.tab === tab));
  body.replaceChildren();
  body.scrollTop = 0;
  if (framed && (tab === "code" || blocked)) {
    if (item.cut) {
      note.hidden = false;
      note.textContent = CUT;
    }
    if (blocked) {
      note.hidden = false;
      note.textContent = "Domi couldn't make this page safe to run (it doesn't come out the same when read twice), so here is its code.";
    }
    const pre = el("pre", "cv-code");
    pre.tabIndex = 0;
    pre.setAttribute("aria-label", `The code of ${item.title || SUB[item.kind]}`);
    pre.textContent = item.code;
    body.append(pre);
  } else if (framed) {
    liveBox = sealedFrame({ kind: "page", html: page, scripts: true, title: `${item.title || SUB[item.kind]}, made by AI` }, {
      onNote: (t) => toast(t),
      onError: (t) => { note.hidden = false; note.textContent = /^Domi stopped a loop/.test(t) ? t : `The page hit an error: ${t}`; },
    });
    liveBox.frame.className = "cv-frame";
    liveBox.frame.title = `${item.title || SUB[item.kind]} (made by AI, runs on this device)`;
    body.append(liveBox.frame);
  } else if (item.kind === "chart") {
    const fig = el("div", "cv-chartbig");
    fig.append(drawChart(item.spec));
    body.append(fig);
  } else if (item.kind === "doc") {
    const md = el("div", "md cv-doc");
    md.innerHTML = renderMarkdown(item.code);
    body.append(md);
  } else {
    body.append(tableView(item));
  }
}

/**
 * Opens (or swaps to) an item in the canvas: only ever from the person's tap (an Open, "Show the code", a file they
 * opened), never by itself. `from`: the element to give the focus back to on close (never a Run control). `view`:
 * "code" opens a page or diagram on its code.
 */
export function openCanvas(item, from = null, view = "preview") {
  build();
  current = item;
  tab = view === "code" ? "code" : "preview";
  opener = from || document.activeElement;
  panel.hidden = false;
  document.body.classList.add("canvas-open");
  show();
  panel.focus({ preventScroll: true });
}

/**
 * Closes the canvas. True when it was open. The focus goes back to what opened it, but never to a Run button (a
 * Space or an Enter typed next would run code the person never chose to run: public/js/cleanroom.js, rule 2), and
 * to the ask box when that is gone.
 */
export function closeCanvas() {
  if (!panel || panel.hidden) return false;
  liveBox?.destroy();
  liveBox = null;
  panel.hidden = true;
  current = null;
  document.body.classList.remove("canvas-open");
  panel.querySelector(".cv-body").replaceChildren();
  const back = opener?.isConnected && !isRunControl(opener) && !panel.contains(opener) ? opener : document.getElementById("q");
  opener = null;
  try { back?.focus({ preventScroll: true }); } catch { /* gone */ }
  return true;
}

export const canvasOpen = () => !!panel && !panel.hidden;
/** The item on show (so a caller can refresh it), or null. */
export const canvasItem = () => current;
/** Draws the item on show again (after a caller changed it). */
export const refreshCanvas = () => { if (canvasOpen()) show(); };

// ---------- tables ----------

const fmt = (v) => (typeof v === "number" ? v.toLocaleString(undefined, { maximumFractionDigits: 4 }) : String(v ?? ""));

function tableView(item) {
  const wrap = el("div", "cv-tablewrap");
  const prof = profile(item);
  const numeric = prof.filter((p) => p.type === "number").map((p) => p.name);
  const texty = prof.filter((p) => p.type !== "number").map((p) => p.name);
  const view = item.view ||= { sort: "", desc: false, chart: "", label: texty[0] || "" };
  if (item.kind === "file") wrap.append(localBar(item));
  const stats = el("p", "cv-stats");
  stats.textContent = `${(item.total ?? item.rows.length).toLocaleString()} rows · ${item.columns.length} columns${item.cut ? ` · first ${item.rows.length.toLocaleString()} rows kept` : ""}${item.note ? ` · ${item.note}` : ""}`;
  wrap.append(stats);
  const chartBox = el("div", "cv-chartbox");
  if (numeric.length && item.rows.length > 1) {
    const ctl = el("div", "cv-ctl");
    const pick = (labelText, options, value, onChange) => {
      const l = el("label");
      const s = el("span");
      s.textContent = labelText;
      const sel = el("select");
      for (const [v, t] of options) { const o = el("option"); o.value = v; o.textContent = t; sel.append(o); }
      sel.value = value;
      sel.addEventListener("change", () => onChange(sel.value));
      l.append(s, sel);
      return l;
    };
    ctl.append(
      pick("Chart", [["", "Pick a column"], ...numeric.map((n) => [n, n])], view.chart, (v) => { view.chart = v; draw(); }),
      pick("by", [["", "row number"], ...item.columns.filter((c) => c !== view.chart).map((n) => [n, n])], view.label, (v) => { view.label = v; draw(); }),
    );
    wrap.append(ctl);
  }
  wrap.append(chartBox);
  const scroller = el("div", "tbl cv-tbl");
  scroller.tabIndex = 0;
  scroller.setAttribute("role", "region");
  scroller.setAttribute("aria-label", `${item.title || "Table"}: the rows`);
  const table = el("table");
  const thead = el("thead");
  const hr = el("tr");
  for (const c of item.columns) {
    const th = el("th");
    th.scope = "col";
    const b = el("button", "cv-sort");
    b.type = "button";
    b.textContent = c;
    b.title = `Sort by ${c}`;
    b.addEventListener("click", () => {
      if (view.sort === c) view.desc = !view.desc; else { view.sort = c; view.desc = numeric.includes(c); }
      draw();
    });
    th.append(b);
    hr.append(th);
  }
  thead.append(hr);
  const tbody = el("tbody");
  const tfoot = el("tfoot");
  if (numeric.length) {
    for (const [label, key] of [["Sum", "sum"], ["Average", "mean"]]) {
      const tr = el("tr");
      item.columns.forEach((c, i) => {
        const td = el("td");
        const p = prof.find((x) => x.name === c);
        td.textContent = p.type === "number" ? fmt(Number(p[key].toFixed(4))) : i === 0 ? label : "";
        if (p.type === "number") { td.className = "num"; if (i === 0) td.textContent = `${label} ${td.textContent}`; }
        tr.append(td);
      });
      tfoot.append(tr);
    }
  }
  table.append(thead, tbody, tfoot);
  scroller.append(table);
  wrap.append(scroller);
  const more = el("p", "cv-fine");
  wrap.append(more);
  const draw = () => {
    const sorted = view.sort ? sortRows(item.rows, view.sort, view.desc) : item.rows;
    for (const b of thead.querySelectorAll(".cv-sort")) {
      const on = b.textContent === view.sort;
      b.parentNode.setAttribute("aria-sort", on ? (view.desc ? "descending" : "ascending") : "none");
      b.classList.toggle("on", on);
      b.classList.toggle("desc", on && view.desc);
    }
    tbody.replaceChildren();
    for (const r of sorted.slice(0, TABLE_SHOWN)) {
      const tr = el("tr");
      for (const c of item.columns) {
        const td = el("td");
        td.textContent = fmt(r[c]);
        if (typeof r[c] === "number") td.className = "num";
        tr.append(td);
      }
      tbody.append(tr);
    }
    more.textContent = sorted.length > TABLE_SHOWN ? `Showing the first ${TABLE_SHOWN} of ${sorted.length.toLocaleString()} rows. Sorting, the totals and Download use every row.` : "";
    more.hidden = !more.textContent;
    chartBox.replaceChildren();
    if (view.chart) {
      const top = sorted.slice(0, 20);
      const spec = chartSpec({ type: "bar", title: `${view.chart}${view.label ? ` by ${view.label}` : ""}${sorted.length > 20 ? " (first 20 rows as sorted)" : ""}`, labels: top.map((r, i) => (view.label ? String(r[view.label] ?? "") || "–" : String(i + 1))), series: [{ name: "", values: top.map((r) => (typeof r[view.chart] === "number" ? r[view.chart] : 0)) }] });
      if (spec) chartBox.append(drawChart(spec));
    }
  };
  draw();
  return wrap;
}

/** The bar above a file opened on this device: what Domi has seen of it (nothing, until the person says so). */
function localBar(item) {
  const bar = el("div", "cv-local");
  const badge = el("p", "cv-badge");
  badge.textContent = "On this device only";
  const line = el("p", "cv-localtxt");
  const acts = el("div", "cv-localacts");
  const share = el("button", "btn");
  share.type = "button";
  const peek = el("button", "act");
  peek.type = "button";
  peek.innerHTML = "<span>See exactly what Domi gets</span>";
  const seen = el("pre", "cv-code cv-peek");
  seen.hidden = true;
  seen.tabIndex = 0;
  const paint = () => {
    const on = !!item.shared;
    share.className = on ? "btn btn-ghost" : "btn btn-light";
    share.textContent = on ? "Stop sharing with Domi" : `Let Domi see the column names and first ${item.sample} rows`;
    share.setAttribute("aria-pressed", String(on));
    line.textContent = on
      ? `Your browser read ${item.title}. The file was not uploaded. With your next question Domi gets the column names and the first ${item.sample} rows, and nothing else.`
      : `Your browser read ${item.title}. It was not uploaded, and Domi has seen none of it. Sort it, total it and chart it right here.`;
  };
  share.addEventListener("click", () => { item.shared = !item.shared; item.onShare?.(item.shared); paint(); });
  peek.addEventListener("click", () => {
    seen.hidden = !seen.hidden;
    seen.textContent = item.summary;
    peek.querySelector("span").textContent = seen.hidden ? "See exactly what Domi gets" : "Hide it";
  });
  paint();
  acts.append(share, peek);
  bar.append(badge, line, acts, seen);
  return bar;
}

// ---------- in an answer ----------

const ran = new Map(); // code -> cleanResult, for this page's life: a re-render never runs anything twice

/** A card that opens something in the canvas that runs nothing: a document, a table worked out on the device. */
function card(kind, title, sub, item) {
  const c = el("div", "cv-card");
  c.dataset.kind = kind;
  const ico = el("span", "cv-ico");
  ico.setAttribute("aria-hidden", "true");
  ico.textContent = { doc: "▤", table: "▦", chart: "◔" }[kind] || "▤";
  const meta = el("span", "cv-meta");
  const b = el("b");
  b.textContent = title;
  const s = el("small");
  s.textContent = sub;
  meta.append(b, s);
  const open = el("button", "btn btn-light cv-open");
  open.type = "button";
  open.textContent = "Open";
  open.setAttribute("aria-label", `Open ${title} in the canvas`);
  open.addEventListener("click", () => openCanvas(item, open));
  c.append(ico, meta, open);
  return c;
}

/**
 * The card of what a clean-room build made (a mini app or a diagram): its title, one line on what it does, a big
 * Open with NOTICE under it, and "Show the code" behind a small link. Nothing runs until the person's own tap on Open
 * (tapped()); the canvas then opens on it, running. A page cut off before it was finished has no Open.
 */
function buildCard(item) {
  const c = el("div", "cv-card cv-build");
  c.dataset.kind = item.kind;
  const paint = () => {
    c.replaceChildren();
    c.classList.toggle("cv-ran", item.approved === true);
    const ico = el("span", "cv-ico");
    ico.setAttribute("aria-hidden", "true");
    ico.textContent = item.kind === "svg" ? "◇" : "▣";
    const meta = el("div", "cv-meta");
    const kick = el("small", "cv-kick");
    kick.textContent = item.cut ? `${SUB[item.kind]} · cut off before it was finished` : kickOf(item);
    const b = el("b");
    b.textContent = item.title;
    const about = el("p", "cv-about");
    about.textContent = item.cut ? "Domi didn't finish writing it, so it can't open. Ask for a smaller version." : item.about;
    const row = el("div", "cv-gorow");
    const peek = el("button", "cv-codelink");
    peek.type = "button";
    peek.textContent = "Show the code";
    peek.setAttribute("aria-label", `Show the code of ${item.title}`);
    peek.addEventListener("click", () => openCanvas(item, peek, "code"));
    if (!item.cut) {
      const open = el("button", "btn btn-light cv-run cv-big", `${PLAY}<span>Open</span>`);
      open.type = "button";
      open.setAttribute("aria-label", `Open ${item.title}. ${NOTICE}`);
      open.addEventListener("click", (e) => {
        if (!tapped(open, e)) return;
        item.approve();
        // (The card is painted again: the focus comes back to its "Show the code", never to Open.)
        openCanvas(item, c.querySelector(".cv-codelink"));
      });
      row.append(open);
    }
    row.append(peek);
    meta.append(kick, b, about, row);
    if (!item.cut) {
      const notice = el("p", "cv-notice");
      notice.textContent = NOTICE;
      meta.append(notice);
    }
    c.append(ico, meta);
  };
  item.repaint = paint;
  paint();
  return c;
}

const ENTITY = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'", "&apos;": "'", "&nbsp;": " " };
const plainLine = (t) => String(t || "").replace(/&(?:amp|lt|gt|quot|#39|apos|nbsp);/g, (m) => ENTITY[m]).replace(/\s+/g, " ").trim();

/** One line on what a build does, from its own text (read as text, never parsed as a page), or a plain default. */
export function aboutOf(kind, code) {
  const s = String(code).slice(0, CODE_MAX);
  const meta = s.match(/<meta\b[^>]*\bname\s*=\s*["']?description["']?[^>]*\bcontent\s*=\s*"([^"<>]{1,240})"/i)
    || s.match(/<meta\b[^>]*\bname\s*=\s*["']?description["']?[^>]*\bcontent\s*=\s*'([^'<>]{1,240})'/i)
    || s.match(/<meta\b[^>]*\bcontent\s*=\s*"([^"<>]{1,240})"[^>]*\bname\s*=\s*["']?description["']?/i);
  const own = kind === "svg" ? s.match(/<desc\b[^>]*>([^<]{3,240})<\/desc>/i) : s.match(/<p\b[^>]*>([^<]{3,240})<\/p>/i);
  const line = plainLine(meta?.[1] || own?.[1] || "");
  if (line) return line.length > 140 ? `${line.slice(0, 139).trimEnd()}…` : line;
  return kind === "svg" ? "A diagram Domi drew from this message's words." : "A mini app Domi built from this message's words.";
}

function titleOf(code, fallback) {
  const m = String(code).match(/<title[^>]*>([^<]{1,80})<\/title>/i) || String(code).match(/<h1[^>]*>([^<]{1,80})<\/h1>/i);
  return (m ? m[1].replace(/\s+/g, " ").trim() : "") || fallback;
}

function chartFigure(spec) {
  const fig = el("figure", "cv-chart");
  const svg = drawChart(spec);
  const cap = el("figcaption");
  const t = el("span");
  t.textContent = "Drawn on your device from the numbers above.";
  const item = { kind: "chart", title: spec.title || "Chart", spec };
  const open = el("button", "act", "<span>Open</span>");
  open.type = "button";
  open.setAttribute("aria-label", "Open the chart in the canvas");
  open.addEventListener("click", () => openCanvas(item, open));
  const save = el("button", "act", `${ICON.save}<span>Save</span>`);
  save.type = "button";
  save.setAttribute("aria-label", "Save the chart as a picture");
  save.addEventListener("click", async () => {
    const png = await chartPng(svg);
    if (!png) return download(`${slug(item.title)}.svg`, chartSvgText(svg), "image/svg+xml");
    const url = URL.createObjectURL(png);
    const a = el("a");
    a.href = url;
    a.download = `${slug(item.title)}.png`;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  });
  cap.append(t, open, save);
  fig.append(svg, cap);
  fig.cvItem = item;
  return fig;
}

/** What a run printed and made, as page elements. Text only; a table is a card, a chart is drawn by our code. */
function resultView(r, opts) {
  const box = el("div", "cv-result");
  const head = el("p", "cv-ranline");
  head.textContent = r.ok ? `Worked out on your device${r.ms ? ` in ${r.ms < 1000 ? `${r.ms} ms` : `${(r.ms / 1000).toFixed(1)} s`}` : ""}. Domi gets it only if you send it.` : "It ran on your device and stopped:";
  box.append(head);
  const textOut = [r.out, r.value && r.value !== r.out ? r.value : ""].filter(Boolean).join("\n");
  if (textOut) {
    const pre = el("pre", "cv-out");
    pre.tabIndex = 0;
    pre.textContent = textOut;
    box.append(pre);
  }
  if (!r.ok) {
    const err = el("p", "cv-err");
    err.textContent = r.error || "Something went wrong in the code.";
    box.append(err);
  }
  if (r.chart) box.append(chartFigure(r.chart));
  if (r.table) {
    const item = { kind: "table", title: r.table.title || "Result", columns: r.table.columns, rows: r.table.rows };
    const c = card("table", item.title, `${item.rows.length.toLocaleString()} rows · worked out on your device`, item);
    c.cvItem = item;
    box.append(c);
  }
  if (r.ok && textOut && opts.onUse) {
    const use = el("button", "act", "<span>Put the result in my next message</span>");
    use.type = "button";
    // (A result put in the next message is outside text: that message is never built. public/js/app.js useResult)
    use.addEventListener("click", () => opts.onUse(textOut.slice(0, 4000)));
    box.append(use);
  }
  if (r.ok && !textOut && !r.chart && !r.table) head.textContent = "It ran on your device and printed nothing.";
  return box;
}

/** True when a block ends before Domi finished writing it: its fence never closed, and a page has no end tag. */
function cutOff(pre, lang, code) {
  if (pre.querySelector("code")?.dataset.cut !== "1") return false;
  const t = String(code).trim();
  if (lang === "html" || lang === "htm") return !/<\/html\s*>$/i.test(t);
  if (lang === "svg") return !/<\/svg\s*>$/i.test(t);
  return true;
}

/**
 * Over code shown as text: the line that says so, with "Build it" (the person's words back in the ask box with Build it
 * on; nothing is sent), or while Canvas is resting, the line that says that.
 */
function codeBar(opts) {
  const bar = el("div", opts.resting ? "cv-codebar cv-resting" : "cv-codebar");
  const line = el("p", "cv-codeline");
  line.textContent = opts.resting ? RESTING_LINE : OFF_LINE;
  bar.append(line);
  if (!opts.resting && typeof opts.rebuild === "function") {
    const again = el("button", "btn btn-light cv-again");
    again.type = "button";
    again.textContent = REBUILD;
    again.title = "Puts your words in the box with Build it on. Nothing is sent until you send it.";
    again.addEventListener("click", () => opts.rebuild());
    bar.append(again);
  }
  return bar;
}

/**
 * A ```run block (or a self-contained ```js block) of a clean-room build: its Run, NOTICE (and the name of a file
 * open on this device, whose rows it gets), the code behind "Show the code", and what it hands back. It runs only on
 * the person's own tap on its Run; later taps run it again.
 */
function runBlock(pre, code, key, approvals, opts) {
  const wrap = el("div", "cv-runwrap cv-build");
  pre.replaceWith(wrap);
  const row = el("div", "cv-gorow");
  const go = el("button", "btn btn-light cv-go cv-big", `${PLAY}<span>Run</span>`);
  go.type = "button";
  go.setAttribute("aria-label", `Run it on this device. ${NOTICE}`);
  const peek = el("button", "cv-codelink");
  peek.type = "button";
  peek.textContent = "Show the code";
  peek.addEventListener("click", () => { pre.hidden = !pre.hidden; peek.textContent = pre.hidden ? "Show the code" : "Hide the code"; });
  row.append(go, peek);
  const kick = el("small", "cv-kick");
  kick.textContent = "Works it out on your device";
  const notice = el("p", "cv-notice");
  // The file this notice names, if one is open now. The rows go only to a block whose notice named that file (a file
  // opened after the block was drawn gets the block drawn again by the page, with its name: public/js/app.js).
  const file = opts.dataName?.() || "";
  notice.textContent = file ? `${NOTICE} It gets the rows of ${file}, on this device.` : NOTICE;
  pre.hidden = true;
  const out = el("div", "cv-outbox");
  out.setAttribute("aria-live", "polite");
  wrap.append(kick, row, notice, pre, out);
  const showResult = (r) => {
    const v = resultView(r, opts);
    out.replaceChildren(v);
    return v;
  };
  const run = async () => {
    go.disabled = true;
    out.replaceChildren(el("p", "cv-ranline", "Running on your device…"));
    const rows = file && opts.dataName?.() === file ? opts.data?.() ?? null : null;
    const r = await runCode(code, rows);
    ran.set(code, r);
    go.disabled = false;
    go.querySelector("span").textContent = "Run again";
    return showResult(r);
  };
  go.addEventListener("click", (e) => {
    if (!tapped(go, e)) return;
    approvals.add(key);
    opts.onApprove?.(key);
    run();
  });
  // Tapped before (this page's life only): what it handed back is shown again, and nothing runs.
  if (approvals.has(key) && ran.has(code)) {
    showResult(ran.get(code));
    go.querySelector("span").textContent = "Run again";
  }
}

/**
 * Turns the code blocks of a rendered answer into what they are: the card of a mini app or a diagram, a run block, a
 * chart, a document card. It opens nothing and runs nothing itself (rule 1). `opts`:
 *   mode       "tap" only for an answer the server marked `cleanRoom` (public/js/cleanroom.js runMode): a page or a
 *              diagram becomes its build card (Open), a ```run or self-contained ```js block gets its Run, each
 *              waiting for the person's own tap; anything else ("off", the default): code shown as text, never run,
 *              drawn or parsed as a page
 *   approvals  a Set of what the person already tapped for in this answer (kept by the caller for the page's life)
 *   onApprove  (key) => the person tapped Open or Run
 *   rebuild    () => puts the person's words back in the ask box with Build it on ("off" answers only)
 *   resting    Canvas is resting (CANVAS_RUN off): code shown as text says so, and nothing offers to build
 *   data       () => the rows of the file open on this device, or null; dataName () => its name, or ""
 *   typed      false when the question's words weren't typed (a link's, a suggestion's, a paste's...): the card says so;
 *   via        where they came from then ("link", "suggestion", "paste", "undo", "restore")
 *   onUse      (text) => puts a result into the ask box
 * Returns the first thing that can open in the canvas (with the element to give the focus back to), or null.
 */
export function enhance(root, opts = {}) {
  const mode = opts.mode === "tap" ? "tap" : "off";
  const approvals = opts.approvals && typeof opts.approvals.has === "function" && typeof opts.approvals.add === "function" ? opts.approvals : new Set();
  let first = null;
  let barred = false; // one line (with Build it) over the first code shown as text
  [...root.querySelectorAll("pre[data-lang]")].forEach((pre, n) => {
    const lang = pre.dataset.lang.toLowerCase();
    const code = pre.textContent || "";
    if (!code.trim() || code.length > CODE_MAX) return;
    const key = `${lang}:${n}`;
    const framed = lang === "html" || lang === "htm" || lang === "svg";
    if (mode === "off" && (framed || lang === "run")) {
      // Not a clean-room build (or Canvas is resting): its code is text, never run, drawn or parsed as a page.
      if (!barred) pre.before(codeBar(opts));
      barred = true;
      return;
    }
    if (framed) {
      if (lang === "svg" && !/<svg[\s>]/i.test(code)) return;
      const kind = lang === "svg" ? "svg" : "app";
      const item = { kind, title: titleOf(code, kind === "svg" ? "Diagram" : "Mini app"), about: aboutOf(kind, code), code, mode, approved: approvals.has(key), cut: cutOff(pre, lang, code), typed: opts.typed !== false, via: opts.via || "" };
      // This item only: one tap runs one thing.
      item.approve = () => {
        if (item.approved) return;
        approvals.add(key);
        item.approved = true;
        opts.onApprove?.(key);
        item.repaint?.();
      };
      const c = buildCard(item);
      pre.replaceWith(c);
      first ||= { item, from: c.querySelector(".cv-codelink") };
    } else if (lang === "chart") {
      const spec = chartSpec(code);
      if (!spec) return; // not a chart we can draw: it stays as the text it is
      const fig = chartFigure(spec);
      pre.replaceWith(fig);
      first ||= { item: fig.cvItem, from: fig.querySelector(".act") };
    } else if (lang === "markdown" || lang === "md" || lang === "document") {
      if (code.length < 400) return;
      const item = { kind: "doc", title: (code.match(/^#{1,3}\s+(.{1,80})$/m)?.[1] || "Document").trim(), code };
      const c = card("doc", item.title, `Document · ${code.split(/\s+/).length.toLocaleString()} words`, item);
      pre.replaceWith(c);
      first ||= { item, from: c.querySelector(".cv-open") };
    } else if (mode === "tap" && (lang === "run" || lang === "js" || lang === "javascript")) {
      if (lang !== "run" && !selfContained(code)) return;
      if (cutOff(pre, lang, code)) {
        pre.after(el("p", "cv-fine cv-runoff", CUT_CODE));
        return;
      }
      runBlock(pre, code, key, approvals, opts);
    }
  });
  return first;
}
