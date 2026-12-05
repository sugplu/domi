// /code: shows /code.json (every served file and its SHA-256) and, on "Check now", fetches each file again,
// fresh, and hashes it in this browser (crypto.subtle). Text only: nothing from the list is written as markup.

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
};

/** Hex SHA-256 of some bytes, worked out by this browser. */
export async function sha256Hex(buf) {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", buf));
  return [...d].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** "1.2 KB" */
export function size(n) {
  return n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`;
}

let list = [];
const cells = new Map();

function show() {
  const table = el("table", "code-table");
  const head = el("tr");
  head.append(el("th", "", "File"), el("th", "sz", "Size"), el("th", "hc", "SHA-256"), el("th", "st", "Checked"));
  table.append(head);
  for (const f of list) {
    const tr = el("tr");
    const p = el("td");
    if (f.path === "/frame/canvas") p.textContent = f.path;
    else {
      const a = el("a", "", f.path);
      a.href = f.path;
      p.append(a);
    }
    // On a phone the fingerprint goes under the file's name (there is no room for its own column).
    p.append(el("div", "h hm", f.sha256));
    const st = el("td", "st", "–");
    cells.set(f.path, st);
    tr.append(p, el("td", "sz", size(f.bytes)), el("td", "h hc", f.sha256), st);
    table.append(tr);
  }
  $("codeList").replaceChildren(table);
  $("codeStatus").textContent = `${list.length} files. Press Check now to have your browser check every one.`;
  $("checkNow").disabled = false;
}

async function checkAll() {
  const btn = $("checkNow");
  btn.disabled = true;
  let good = 0;
  let bad = 0;
  for (const f of list) {
    const cell = cells.get(f.path);
    cell.className = "st";
    cell.textContent = "…";
    try {
      const r = await fetch(f.path, { cache: "no-store", redirect: "follow", headers: { accept: f.path.endsWith(".json") ? "application/json" : "*/*" } });
      const got = await sha256Hex(await r.arrayBuffer());
      const same = got === f.sha256;
      cell.textContent = same ? "Matches" : "Different";
      cell.className = `st ${same ? "ok" : "no"}`;
      if (same) good++; else bad++;
    } catch {
      cell.textContent = "Didn't load";
      cell.className = "st no";
      bad++;
    }
    $("codeStatus").textContent = `Checked ${good + bad} of ${list.length}…`;
  }
  const s = $("codeStatus");
  s.textContent = bad ? `${good} match, ${bad} did not. A file that doesn't match is not the one listed here.` : `All ${good} files match, fingerprinted by your own browser just now.`;
  s.className = `code-status ${bad ? "bad" : "good"}`;
  btn.disabled = false;
}

if (typeof document !== "undefined" && $("codeList")) {
  fetch("/code.json", { cache: "no-store" })
    .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
    .then((j) => { list = Array.isArray(j.files) ? j.files : []; show(); })
    .catch(() => { $("codeStatus").textContent = "The list didn't load just now. Reload to try again."; });
  $("checkNow").addEventListener("click", checkAll);
}
