// What the fake AI (src/mockai.js, MOCK_AI=1) answers when asked to build, chart, diagram or work something
// out: the same shapes the persona asks the real models for, so the canvas can be tried with no AI call.

const PAGE_HEAD = `<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<style>
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;padding:20px;background:#0b1015;color:#f2f5f7;font:16px/1.45 system-ui,sans-serif}
.card{width:min(440px,100%);padding:24px;border-radius:22px;border:1px solid rgba(255,255,255,.14);background:linear-gradient(180deg,rgba(255,255,255,.06),rgba(255,255,255,.02))}
h1{margin:0 0 4px;font-size:24px;letter-spacing:-.02em}p.sub{margin:0 0 18px;color:#b4bec8;font-size:14px}
label{display:block;margin:14px 0 6px;font-size:13px;color:#b4bec8}
input,select{width:100%;padding:13px 14px;border-radius:14px;border:1px solid rgba(255,255,255,.18);background:rgba(0,0,0,.35);color:#f2f5f7;font:600 18px system-ui,sans-serif}
input:focus,select:focus,button:focus-visible{outline:2px solid #2FD394;outline-offset:2px}
.row{display:flex;gap:8px;flex-wrap:wrap}.row button{flex:1;min-width:64px;padding:11px 0;border-radius:999px;border:1px solid rgba(255,255,255,.18);background:none;color:#f2f5f7;font:600 15px system-ui,sans-serif;cursor:pointer}
.row button.on{background:#2FD394;color:#04140d;border-color:#2FD394}
.out{margin-top:20px;padding:16px;border-radius:16px;background:rgba(47,211,148,.09);border:1px solid rgba(47,211,148,.3)}
.out div{display:flex;justify-content:space-between;padding:4px 0;color:#b4bec8}.out b{color:#f2f5f7;font-size:20px}
</style>`;

export const MOCK_TIP_APP = `<!doctype html>
<html lang="en"><head><title>Tip calculator</title>
<meta name="description" content="Type the bill, pick a tip and split it between friends.">
${PAGE_HEAD}</head>
<body><main class="card">
<h1>Tip calculator</h1><p class="sub">Type the bill, pick a tip, split it.</p>
<label for="bill">Bill</label><input id="bill" inputmode="decimal" value="84.50">
<label>Tip</label><div class="row" id="tips"><button data-t="15">15%</button><button data-t="18" class="on">18%</button><button data-t="20">20%</button><button data-t="25">25%</button></div>
<label for="people">People</label><input id="people" inputmode="numeric" value="2">
<div class="out"><div>Tip <b id="tip">$0.00</b></div><div>Total <b id="total">$0.00</b></div><div>Each pays <b id="each">$0.00</b></div></div>
</main>
<script>
var pct = 18;
var $ = function (id) { return document.getElementById(id); };
function money(n) { return "$" + (Math.round(n * 100) / 100).toFixed(2); }
function work() {
  var bill = parseFloat($("bill").value) || 0;
  var people = Math.max(1, parseInt($("people").value, 10) || 1);
  var tip = bill * pct / 100;
  $("tip").textContent = money(tip);
  $("total").textContent = money(bill + tip);
  $("each").textContent = money((bill + tip) / people);
}
$("tips").addEventListener("click", function (e) {
  if (!e.target.dataset.t) return;
  pct = Number(e.target.dataset.t);
  [].forEach.call($("tips").children, function (b) { b.className = b === e.target ? "on" : ""; });
  work();
});
$("bill").addEventListener("input", work);
$("people").addEventListener("input", work);
work();
</script></body></html>`;

export const MOCK_PLANNER_APP = `<!doctype html>
<html lang="en"><head><title>7-day meal planner</title>
<meta name="description" content="A dinner for every day of the week, or let it fill the week for you.">
${PAGE_HEAD}
<style>.card{width:min(560px,100%)}.day{display:grid;grid-template-columns:54px 1fr;gap:10px;align-items:center;margin-top:10px}.day span{font-weight:700;color:#2FD394}.day input{font:500 15px system-ui,sans-serif;padding:11px 12px}.bar{display:flex;gap:8px;margin-top:18px}.bar button{flex:1;padding:12px 0;border-radius:999px;border:0;background:#f2f5f7;color:#05070a;font:600 15px system-ui,sans-serif;cursor:pointer}.bar button+button{background:none;color:#f2f5f7;border:1px solid rgba(255,255,255,.18)}#count{margin-top:14px;color:#b4bec8;font-size:14px}</style></head>
<body><main class="card">
<h1>7-day meal planner</h1><p class="sub">Type a dinner for each day, or let me fill the week.</p>
<div id="days"></div>
<div class="bar"><button id="fill">Fill my week</button><button id="clear">Clear</button></div>
<p id="count"></p>
</main>
<script>
var DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
var IDEAS = ["Fish tacos", "Veggie stir-fry", "Pasta al limone", "Chicken burrito bowls", "Sheet-pan salmon", "Carne asada", "Lentil soup", "Pizza night", "Poke bowls", "Chili and cornbread"];
var box = document.getElementById("days");
DAYS.forEach(function (d) {
  var row = document.createElement("div");
  row.className = "day";
  var s = document.createElement("span");
  s.textContent = d;
  var i = document.createElement("input");
  i.placeholder = "Dinner";
  i.setAttribute("aria-label", d + " dinner");
  i.addEventListener("input", count);
  row.appendChild(s);
  row.appendChild(i);
  box.appendChild(row);
});
function inputs() { return [].slice.call(box.querySelectorAll("input")); }
function count() {
  var n = inputs().filter(function (i) { return i.value.trim(); }).length;
  document.getElementById("count").textContent = n + " of 7 dinners planned";
}
document.getElementById("fill").addEventListener("click", function () {
  var pool = IDEAS.slice().sort(function () { return Math.random() - 0.5; });
  inputs().forEach(function (i, k) { if (!i.value.trim()) i.value = pool[k]; });
  count();
});
document.getElementById("clear").addEventListener("click", function () { inputs().forEach(function (i) { i.value = ""; }); count(); });
count();
</script></body></html>`;

export const MOCK_DIAGRAM = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 520 200" font-family="system-ui,sans-serif" font-size="14">
<title>How a question reaches Domi</title>
<desc>Your device, Domi's code and the AI model, one after another.</desc>
<rect width="520" height="200" rx="16" fill="#0b1015"/>
<g fill="none" stroke="#2FD394" stroke-width="2"><rect x="20" y="70" width="130" height="60" rx="12"/><rect x="195" y="70" width="130" height="60" rx="12"/><rect x="370" y="70" width="130" height="60" rx="12"/><path d="M150 100h45M325 100h45"/></g>
<g fill="#f2f5f7" text-anchor="middle"><text x="85" y="105">Your device</text><text x="260" y="105">Domi's code</text><text x="435" y="105">The AI model</text></g>
</svg>`;

const DOC = `# Weekend trip plan

## Friday
- Leave San Diego by 3 PM to beat the traffic on I-5.
- Dinner on the way: tacos in San Clemente.

## Saturday
- Morning hike, then the farmers market.
- Afternoon at the beach; sunset is the main event.

## Sunday
- Slow breakfast, pack up by 11 AM.
- Home before the evening rush.

## Packing list
- Sunscreen, a hat, a light jacket for the evening.
- Water, snacks, a phone charger for the car.
- A deck of cards for when the fog rolls in.`;

/** "Chart this: rent 1200, food 450" -> the pairs it names, as a ```chart block. Null when there are no numbers. */
function chartFrom(q) {
  const pairs = [...q.replace(/^[^:]*:/, "").matchAll(/([A-Za-z][A-Za-z '&-]{0,30}?)\s*[:=]?\s*\$?(-?\d[\d,]*(?:\.\d+)?)/g)].map((m) => [m[1].trim(), Number(m[2].replace(/,/g, ""))]).filter(([l, v]) => l && Number.isFinite(v)).slice(0, 12);
  if (pairs.length < 2) return null;
  const spec = { type: /\bpie\b/i.test(q) ? "pie" : /\b(line|trend|over time)\b/i.test(q) ? "line" : "bar", title: "What you gave me", labels: pairs.map((p) => p[0]), series: [{ name: "", values: pairs.map((p) => p[1]) }] };
  const total = pairs.reduce((n, p) => n + p[1], 0);
  return `Here's your chart. The biggest is **${pairs.slice().sort((a, b) => b[1] - a[1])[0][0]}**, and it all adds up to ${total.toLocaleString("en-US")}.\n\n\`\`\`chart\n${JSON.stringify(spec)}\n\`\`\`\n\n_Test mode: a canned answer, no AI was called._`;
}

// Code that works over every row of a file open on the person's device (`data`), written without seeing a row.
const FILE_RUN = "```run\nconst cols = Object.keys(data?.[0] || {});\nconst nums = cols.filter((c) => typeof data[0][c] === \"number\");\nconsole.log(`${(data || []).length} rows, ${cols.length} columns`);\nconst totals = nums.map((c) => ({ column: c, total: data.reduce((n, r) => n + (Number(r[c]) || 0), 0), biggest: Math.max(...data.map((r) => Number(r[c]) || 0)) }));\ntable(totals, \"Totals for every number column\");\n```";

/** The fake AI's canvas answer for a question, or null when the question asks for none. `system`: the system prompt. */
export function mockCanvasAnswer(q, system = "") {
  const s = String(q || "");
  const cleanRoom = /^Task: BUILD IT\./m.test(system);
  if (/SUMMARY of a file the person opened on their own device/.test(system)) {
    // An ordinary answer (the summary is in front of it): nothing it writes runs, so it says so in words.
    return `I can see this file's column names and its first rows only, so I won't guess totals. The file open on your device already shows every column's sum and average. To work out anything else over every row, turn sharing off and ask with **Build it**: I'll write code from your words alone, and your browser runs it over every row.\n\n_Test mode: a canned answer, no AI was called._`;
  }
  if (cleanRoom && /\b(?:every|each|all the) (?:rows?|columns?)\b|\bmy (?:file|csv|spreadsheet)\b/i.test(s)) {
    return `I'll work it out on your device, over every row of the file you opened there (I never see them):\n\n${FILE_RUN}\n\nThe table it makes was worked out by your browser.\n\n_Test mode: a canned answer, no AI was called._`;
  }
  if (/tip calculator/i.test(s)) return `Here's a tip calculator. Type the bill and it does the rest.\n\n\`\`\`html\n${MOCK_TIP_APP}\n\`\`\`\n\nWant it different? Ask again with **Build it** and describe the whole app, like "a tip calculator with bigger buttons and a 22% button".\n\n_Test mode: a canned answer, no AI was called._`;
  if (/meal planner/i.test(s)) return `Built you a 7-day meal planner. Tap **Fill my week** if you're out of ideas.\n\n\`\`\`html\n${MOCK_PLANNER_APP}\n\`\`\`\n\n_Test mode: a canned answer, no AI was called._`;
  if (/^chart\b/i.test(s)) return chartFrom(s);
  if (/^(?:show me |give me )?(?:a )?diagram\b/i.test(s)) return `Here's the diagram.\n\n\`\`\`svg\n${MOCK_DIAGRAM}\n\`\`\`\n\n_Test mode: a canned answer, no AI was called._`;
  if (/^write (?:me )?a (?:short |one-page )?(?:document|plan|memo)\b/i.test(s)) return `Here's a first draft.\n\n\`\`\`markdown\n${DOC}\n\`\`\`\n\n_Test mode: a canned answer, no AI was called._`;
  if (/^(?:add up|average)\b/i.test(s)) {
    const nums = (s.match(/-?\d+(?:\.\d+)?/g) || []).map(Number);
    return `I'll work that out exactly on your device rather than trust my own arithmetic:\n\n\`\`\`run\nconst nums = ${JSON.stringify(nums)};\nconst sum = nums.reduce((a, b) => a + b, 0);\nconsole.log("Sum:", sum);\nconsole.log("Average:", sum / nums.length);\n\`\`\`\n\n_Test mode: a canned answer, no AI was called._`;
  }
  if (/^compare .+ in a table/i.test(s)) return "Here's the side-by-side:\n\n| | Gemma 4 | DeepSeek V4.1 |\n|---|---|---|\n| Speed | Fast | Slower |\n| Best at | Everyday questions | Hard problems |\n| Price per answer | About $0.0007 | About $0.0018 |\n\n_Test mode: a canned answer, no AI was called._";
  if (/^show me (?:some )?javascript\b/i.test(s)) return "Here's a small one you can run:\n\n```js\nconst squares = [1, 2, 3, 4, 5].map((n) => n * n);\nconsole.log(squares.join(\", \"));\nreturn squares.reduce((a, b) => a + b, 0);\n```\n\n_Test mode: a canned answer, no AI was called._";
  return null;
}
