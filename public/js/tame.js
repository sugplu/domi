// What this page does to a page Domi wrote before the canvas runs it. This page does it, never the frame.
//
// The canvas runs a page only as the two rules in public/js/cleanroom.js allow (an answer the server marked as built in
// the clean room, and only after the person's own tap on its Open or Run; every other page is shown as code, never
// parsed as a page). Even then, before it runs:
// 1. Out go every <link>, <base>, <noscript>, nested frame (iframe, frame, frameset, object, embed, applet,
//    portal, fencedframe) and <meta http-equiv>, every script that is not plain JavaScript or a data block
//    (speculation rules, import maps and the like) or that names a file, and every srcdoc and ping attribute.
//    The frame's policy refuses what most of them would load, with one exception found by test: WebKit (Safari
//    and the iPhone app) opens a connection for <link rel=preconnect> whatever the policy says (a DNS look-up,
//    then a TLS hello that names the host in plain text), from markup alone, scripts on or off.
// 2. ...until nothing changes. The page is parsed, cleaned and written out as text, and the frame parses that
//    text again. A crafted page can be written so that the second parse builds elements the first one never saw
//    (nested forms with MathML or SVG, "mutation XSS"): a <link> hidden that way came out of one pass whole. So
//    the text is parsed and cleaned again until a parse finds nothing to take out AND writes the same text back;
//    a page that never settles is not run at all (null). What goes to the frame is exactly a text whose own
//    parse was found clean. DOMParser and the frame use the same parser; the one element whose parse depends on
//    whether scripts are on (<noscript>) is among those taken out, so the frame builds the tree that was checked.
// 3. Scripts on: every while and for loop in the page's scripts and handlers gets a time check (guardLoops), so
//    a loop that never ends is stopped after 2 seconds instead of freezing the page. Safari runs a frame on the
//    page's own thread, so there a frozen frame is a frozen chat. This changes only the text inside scripts and
//    handlers (letters and brackets, never markup), and the result is parsed and checked once more.
// 4. Scripts off (scripts: false): scripts, event handlers and javascript: links go too.
//
// What is left can still run a script, and a script can open WebRTC or (in WebKit) make a preconnect link itself:
// no policy shuts those. That is why this is hardening and the two rules are the promise: what runs was written
// from the question alone, so it holds nothing private. DOMParser makes an inert document: nothing in it runs or
// loads (tried in Chromium and WebKit).

/** The function a loop calls (the canvas prelude in src/canvas.js defines it inside the frame). */
export const LOOP_FN = "__domiLoop";

const WORD = /[A-Za-z0-9_$#\\\u0080-￿]/;
const DIGIT = /[0-9]/;
// After these words a "/" starts a regular expression, not a division.
const REGEX_AFTER = new Set(["return", "typeof", "instanceof", "in", "of", "new", "delete", "void", "throw", "case", "do", "else", "yield", "await", "extends"]);
// A ")" that closes the head of one of these is followed by a statement, where "/" starts a regular expression.
const HEADS = new Set(["if", "while", "for", "with"]);
const SPACE = new Set([" ", "\t", "\n", "\r", "\f", "\v", " ", "﻿", " ", " "]);

const blank = (t) => !t.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, "").trim();

/**
 * Puts a time check into the head of every while, do-while and for (;;) loop of a script:
 *   while (c)          -> while (__domiLoop((c)))
 *   do ... while (c)   -> do ... while (__domiLoop((c)))
 *   for (a; b; c)      -> for (a; __domiLoop((b)); c)      for (;;) -> for (;__domiLoop(1);)
 * __domiLoop(v) returns v, so a loop does what it did; once one task has run loops for 2 seconds it throws.
 * The check sits in the condition, outside the body, so a try/catch inside a loop can't swallow it. for-in and
 * for-of are left alone (they end with their object; an endless generator loops inside, and that loop is
 * checked). Strings, comments, template literals and regular expressions are skipped as a tokenizer would.
 * Anything it can't read whole (an unclosed string, comment or bracket) comes back unchanged.
 */
export function guardLoops(src) {
  const s = String(src ?? "");
  const n = s.length;
  const edits = []; // [start, end, text]
  const stack = []; // open brackets: { ch: "(" | "[" | "{" | "${", head, loop }
  let i = 0;
  let regexOk = true; // may a "/" here start a regular expression?
  let word = ""; // the last token, when it was a word that can be a keyword
  let before = ""; // the word token before that one (for "for await")
  let member = false; // the next word comes after "." or "?.": a property name, never a keyword
  let inTemplate = false; // in the text of a template literal
  const op = () => { regexOk = true; before = word; word = ""; member = false; };
  const value = () => { regexOk = false; before = word; word = ""; member = false; };
  while (i < n) {
    const c = s[i];
    if (inTemplate) {
      if (c === "\\") { i += 2; continue; }
      if (c === "`") { inTemplate = false; i++; value(); continue; }
      if (c === "$" && s[i + 1] === "{") { stack.push({ ch: "${" }); inTemplate = false; i += 2; op(); continue; }
      i++;
      continue;
    }
    if (SPACE.has(c)) { i++; continue; }
    if (c === "/" && s[i + 1] === "/") { const e = s.indexOf("\n", i); i = e < 0 ? n : e; continue; }
    if (c === "/" && s[i + 1] === "*") { const e = s.indexOf("*/", i + 2); if (e < 0) return s; i = e + 2; continue; }
    if (c === '"' || c === "'") {
      let j = i + 1;
      for (;;) {
        if (j >= n) return s;
        const d = s[j];
        if (d === "\\") { j += s[j + 1] === "\r" && s[j + 2] === "\n" ? 3 : 2; continue; }
        if (d === c) break;
        if (d === "\n" || d === "\r") return s;
        j++;
      }
      i = j + 1;
      value();
      continue;
    }
    if (c === "`") { inTemplate = true; i++; member = false; continue; }
    if (c === "/") {
      if (!regexOk) { i += s[i + 1] === "=" ? 2 : 1; op(); continue; }
      let j = i + 1;
      let cls = false;
      for (;;) {
        if (j >= n) return s;
        const d = s[j];
        if (d === "\\") { j += 2; continue; }
        if (d === "\n" || d === "\r") return s;
        if (cls) { if (d === "]") cls = false; } else if (d === "[") cls = true; else if (d === "/") break;
        j++;
      }
      j++;
      while (j < n && /[A-Za-z]/.test(s[j])) j++;
      i = j;
      value();
      continue;
    }
    if (c === "." && s[i + 1] === "." && s[i + 2] === ".") { i += 3; op(); continue; }
    if ((c === "." && DIGIT.test(s[i + 1] || "")) || DIGIT.test(c)) {
      let j = i + 1;
      while (j < n && (WORD.test(s[j]) || s[j] === ".")) j++;
      i = j;
      value();
      continue;
    }
    if (c === ".") { i++; regexOk = false; before = word; word = ""; member = true; continue; }
    if (c === "?" && s[i + 1] === "." && !DIGIT.test(s[i + 2] || "")) { i += 2; regexOk = false; before = word; word = ""; member = true; continue; }
    if (WORD.test(c)) {
      let j = i + 1;
      while (j < n && WORD.test(s[j])) j++;
      const w = s.slice(i, j);
      const prop = member;
      before = word;
      word = prop ? "" : w;
      member = false;
      regexOk = !prop && REGEX_AFTER.has(w);
      i = j;
      continue;
    }
    if (c === "(") {
      const kw = word;
      const entry = { ch: "(", head: HEADS.has(kw) || (kw === "await" && before === "for"), loop: null };
      if (kw === "while") entry.loop = { kind: "while", open: i };
      else if (kw === "for") entry.loop = { kind: "for", open: i, semis: [] };
      stack.push(entry);
      i++;
      op();
      continue;
    }
    if (c === ")") {
      const top = stack.pop();
      if (!top || top.ch !== "(") return s;
      const L = top.loop;
      if (L?.kind === "while") {
        if (!blank(s.slice(L.open + 1, i))) edits.push([L.open + 1, L.open + 1, `${LOOP_FN}((`], [i, i, "))"]);
      } else if (L?.kind === "for" && L.semis.length === 2) {
        const [a, b] = L.semis;
        if (blank(s.slice(a + 1, b))) edits.push([a + 1, b, `${LOOP_FN}(1)`]);
        else edits.push([a + 1, a + 1, `${LOOP_FN}((`], [b, b, "))"]);
      }
      i++;
      if (top.head) op(); else value();
      continue;
    }
    if (c === "[" || c === "{") { stack.push({ ch: c }); i++; op(); continue; }
    if (c === "]") { const top = stack.pop(); if (!top || top.ch !== "[") return s; i++; value(); continue; }
    if (c === "}") {
      const top = stack.pop();
      if (!top) return s;
      i++;
      if (top.ch === "${") { inTemplate = true; continue; }
      if (top.ch !== "{") return s;
      op();
      continue;
    }
    if (c === ";") {
      const top = stack[stack.length - 1];
      if (top?.loop?.kind === "for") top.loop.semis.push(i);
      i++;
      op();
      continue;
    }
    // ++ and -- leave what came before as it was (after a value it is still a value).
    if ((c === "+" || c === "-") && s[i + 1] === c) { i += 2; before = word; word = ""; member = false; continue; }
    i++;
    op();
  }
  if (stack.length || inTemplate) return s;
  if (!edits.length) return s;
  edits.sort((x, y) => x[0] - y[0]);
  let out = "";
  let at = 0;
  for (const [a, b, t] of edits) {
    out += s.slice(at, a) + t;
    at = b;
  }
  return out + s.slice(at);
}

const JS_TYPE = /^(?:|module|(?:text|application)\/(?:x-)?(?:java|ecma)script|text\/jscript|text\/livescript)$/i;
// Script blocks that only hold data for the page's own code; anything else (speculation rules, import maps, web
// bundles) can make the browser fetch something by itself, and goes.
const DATA_TYPE = /^(?:application|text)\/(?:json|ld\+json|plain|csv|markdown|html|template|x-template)$/i;
const DROP = "link,base,noscript,iframe,frame,frameset,object,embed,applet,portal,fencedframe,meta[http-equiv]";
const JS_URL = /^[\s\u0000-\u001f]*javascript:/i;
const URL_ATTR = /(?:^|:)(?:href|src|action|formaction|data)$/i;
/** How many times a page is parsed and cleaned before it is given up on (a normal page settles in one or two). */
export const TAME_PASSES = 6;

const parse = (html) => new DOMParser().parseFromString(html, "text/html");
const textOf = (doc) => `<!doctype html>${doc.documentElement.outerHTML}`;

/** The document and the content of every <template> in it (a fragment of its own, which a script can put in the page). */
function rootsOf(doc) {
  const roots = [doc];
  for (let k = 0; k < roots.length; k++) for (const t of roots[k].querySelectorAll("template")) roots.push(t.content);
  return roots;
}

/** Takes out what could load, open or connect (and with scripts off, every script). Returns how much went. */
function strip(doc, scripts) {
  let n = 0;
  for (const root of rootsOf(doc)) {
    for (const node of root.querySelectorAll(DROP)) { node.remove(); n++; }
    for (const sc of root.querySelectorAll("script")) {
      const type = (sc.getAttribute("type") || "").trim();
      const external = sc.hasAttribute("src") || sc.hasAttribute("href") || sc.hasAttribute("xlink:href");
      if (!scripts || external || !(JS_TYPE.test(type) || DATA_TYPE.test(type))) { sc.remove(); n++; }
    }
    for (const node of root.querySelectorAll("*")) {
      for (const a of [...node.attributes]) {
        const name = a.name.toLowerCase();
        const scriptish = name.startsWith("on") || (URL_ATTR.test(name) && JS_URL.test(a.value));
        if (name === "srcdoc" || name === "ping" || (!scripts && scriptish)) { node.removeAttributeNode(a); n++; }
      }
    }
  }
  return n;
}

/** Puts the loop check into every script, handler and javascript: link that may run. */
function guard(doc) {
  for (const root of rootsOf(doc)) {
    for (const sc of root.querySelectorAll("script")) {
      if (JS_TYPE.test((sc.getAttribute("type") || "").trim())) sc.textContent = guardLoops(sc.textContent);
    }
    for (const node of root.querySelectorAll("*")) {
      for (const a of [...node.attributes]) {
        const name = a.name.toLowerCase();
        if (name.startsWith("on")) a.value = guardLoops(a.value);
        else if (URL_ATTR.test(name) && JS_URL.test(a.value)) a.value = a.value.replace(/^([\s\u0000-\u001f]*javascript:)([\s\S]*)$/i, (m, head, body) => head + guardLoops(body));
      }
    }
  }
}

/**
 * The page Domi wrote, ready for the canvas frame: what could load or open something taken out until a parse of
 * the text finds nothing more (see the top of this file), and the scripts either given loop checks
 * (`scripts: true`) or taken out (`scripts: false`). Returns a whole HTML document, or null when the page never
 * settles (or this browser has no DOMParser): such a page is not run.
 */
export function tamePage(html, { scripts = false } = {}) {
  if (typeof DOMParser === "undefined") return null;
  let text = String(html ?? "");
  let doc = parse(text);
  for (let pass = 1; ; pass++) {
    const removed = strip(doc, scripts);
    const next = textOf(doc);
    if (!removed && next === text) break; // this text's own parse is clean, and writes the same text back
    if (pass >= TAME_PASSES) return null;
    text = next;
    doc = parse(text);
  }
  if (!scripts) return text;
  guard(doc);
  const out = textOf(doc);
  return strip(parse(out), true) ? null : out;
}
