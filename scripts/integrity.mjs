// Subresource Integrity and the public list of served files (/code).
//
//   node scripts/integrity.mjs          writes them: run it after changing anything in public/ (a test fails
//                                       until you do)
//   node scripts/integrity.mjs --check  exits 1 if anything is stale, writes nothing
//
// What it does:
// 1. Every page in public/ gets integrity="sha384-..." on each of its own <script type="module" src> and
//    <link rel="stylesheet" href>. A module script's imports are not covered by the attribute on the entry
//    script, so for every module a page's scripts import (all the way down) the page gets
//    <link rel="modulepreload" href="/js/x.js" integrity="sha384-..."> with the exact address the import
//    resolves to. A browser that has the file with other bytes than these refuses to run it (a blank page:
//    that is why a test recomputes every hash and fails when one is stale).
// 2. public/code.json lists every file in public/ (but itself: a file can't hold its own hash) at the address it
//    is served from, with its size and SHA-256, plus the canvas shell the Worker serves at /frame/canvas.
//    /code shows the list and re-hashes the files in the visitor's own browser.
//
// This proves the front end only: whoever serves the page could serve other hashes with it. It makes a silent
// change on the way (a proxy rewriting a script) break loudly instead, and lets anyone compare what they were
// served with this list and with a checkout of the code.

import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { join, relative, sep, posix } from "node:path";

const ROOT = fileURLToPath(new URL("../public/", import.meta.url));
export const CODE_JSON = "code.json";
const MARK = "<!-- integrity: written by scripts/integrity.mjs -->";

const sha = (algo, bytes, enc = "base64") => createHash(algo).update(bytes).digest(enc);
export const sri = (bytes) => `sha384-${sha("sha384", bytes)}`;

function walk(dir) {
  const out = [];
  for (const name of readdirSync(dir).sort()) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...walk(p));
    else out.push(p);
  }
  return out;
}

/** The address a file in public/ is served from (pages without .html, index at /). */
export function servedPath(rel) {
  const p = "/" + rel.split(sep).join("/");
  if (p === "/index.html") return "/";
  if (p.endsWith(".html")) return p.slice(0, -5);
  return p;
}

/** Static imports of a module, as files in public/ ("js/ui.js"). */
export function importsOf(rel, root = ROOT) {
  const src = readFileSync(join(root, rel), "utf8");
  const found = new Set();
  for (const m of src.matchAll(/(?:^|[;\n])\s*(?:import|export)\s[^;]*?\bfrom\s*"(\.{1,2}\/[^"]+)"|(?:^|[;\n])\s*import\s*"(\.{1,2}\/[^"]+)"/g)) {
    const spec = m[1] || m[2];
    found.add(posix.normalize(posix.join(posix.dirname(rel.split(sep).join("/")), spec)));
  }
  return [...found];
}

/** Every module reachable from these entry modules, entries excluded, in a stable order. */
export function moduleGraph(entries, root = ROOT) {
  const seen = new Set(entries);
  const order = [];
  const visit = (rel) => {
    for (const dep of importsOf(rel, root)) {
      if (seen.has(dep)) continue;
      seen.add(dep);
      order.push(dep);
      visit(dep);
    }
  };
  entries.forEach(visit);
  return order;
}

const fileOf = (url) => url.replace(/^\//, "").replace(/[?#].*$/, "");

/** The page with every integrity attribute and modulepreload line as they must be. */
export function withIntegrity(html, root = ROOT) {
  // Take away what an earlier run wrote, so this is the same from any starting point.
  let out = html.replace(new RegExp(`\\n?${MARK}(?:\\n<link rel="modulepreload"[^>]*>)*`, "g"), "").replace(/ integrity="sha384-[^"]*"/g, "");
  const entries = [];
  out = out.replace(/<script type="module" src="(\/[^"]+)"><\/script>/g, (tag, src) => {
    entries.push(fileOf(src));
    return `<script type="module" src="${src}" integrity="${sri(readFileSync(join(root, fileOf(src))))}"></script>`;
  });
  out = out.replace(/<link rel="stylesheet" href="(\/[^"]+)">/g, (tag, href) => `<link rel="stylesheet" href="${href}" integrity="${sri(readFileSync(join(root, fileOf(href))))}">`);
  const deps = moduleGraph(entries, root);
  if (deps.length) {
    const lines = deps.map((d) => `<link rel="modulepreload" href="/${d}" integrity="${sri(readFileSync(join(root, d)))}">`);
    // Right after the last module script of the head.
    const at = out.lastIndexOf("</script>", out.indexOf("</head>"));
    const lastModule = out.lastIndexOf('<script type="module"', out.indexOf("</head>"));
    const end = out.indexOf("</script>", lastModule) + "</script>".length;
    if (lastModule < 0 || at < 0) throw new Error("no module script in the head");
    out = `${out.slice(0, end)}\n${MARK}\n${lines.join("\n")}${out.slice(end)}`;
  }
  return out;
}

/** public/code.json as it must be. `served`: what the Worker itself serves ({ path, file, text }). */
export function codeList(root = ROOT, served = []) {
  const files = walk(root)
    .map((abs) => relative(root, abs))
    .filter((rel) => rel !== CODE_JSON && !rel.split(sep).some((p) => p.startsWith(".")))
    .map((rel) => {
      const bytes = readFileSync(join(root, rel));
      return { path: servedPath(rel), file: `public/${rel.split(sep).join("/")}`, bytes: bytes.length, sha256: sha("sha256", bytes, "hex") };
    });
  const worker = served.map(({ path, file, text }) => ({ path, file, bytes: Buffer.byteLength(text), sha256: sha("sha256", Buffer.from(text), "hex") }));
  return JSON.stringify({
    about: "Every file Domi's site serves from public/, at the address it is served from, with its size in bytes and its SHA-256, and the canvas shell the Worker serves. This proves the front end only. Written by scripts/integrity.mjs.",
    files: [...files, ...worker],
  }, null, 1) + "\n";
}

/** Everything the script would write: { "index.html": "...", ..., "code.json": "..." }. */
export async function expected(root = ROOT) {
  const out = {};
  for (const abs of walk(root)) {
    const rel = relative(root, abs);
    if (rel.endsWith(".html")) out[rel] = withIntegrity(readFileSync(abs, "utf8"), root);
  }
  // Pages first (their bytes change), then the list of every file's hash.
  const { FRAME_HTML } = await import(new URL("../src/canvas.js", import.meta.url).href);
  const { SECURITY_TXT } = await import(new URL("../src/securitytxt.js", import.meta.url).href);
  const stale = [];
  for (const [rel, html] of Object.entries(out)) if (readFileSync(join(root, rel), "utf8") !== html) stale.push(rel);
  const served = [
    { path: "/frame/canvas", file: "src/canvas.js (FRAME_HTML, served by the Worker)", text: FRAME_HTML },
    { path: "/.well-known/security.txt", file: "src/securitytxt.js (served by the Worker)", text: SECURITY_TXT },
  ];
  return { pages: out, stale, served };
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  const check = process.argv.includes("--check");
  const { pages, stale, served } = await expected();
  if (!check) for (const rel of stale) writeFileSync(join(ROOT, rel), pages[rel]);
  const list = codeList(ROOT, served);
  const current = (() => { try { return readFileSync(join(ROOT, CODE_JSON), "utf8"); } catch { return ""; } })();
  const listStale = check ? codeList(ROOT, served) !== current || stale.length > 0 : list !== current;
  if (check) {
    if (stale.length || listStale) { console.log(`stale: ${[...stale, ...(listStale ? [CODE_JSON] : [])].join(", ")}. Run: node scripts/integrity.mjs`); process.exit(1); }
    console.log("integrity: every page and code.json are current");
  } else {
    if (listStale) writeFileSync(join(ROOT, CODE_JSON), list);
    console.log(`integrity: ${stale.length} page(s) rewritten${listStale ? ", code.json written" : ""}`);
  }
}
