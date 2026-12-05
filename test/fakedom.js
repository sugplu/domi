// A small stand-in for a browser's DOM: enough of it to run the chat page's canvas code (public/js/canvas.js
// enhance(), and what a press on each of its buttons does) in Node, so a property test can render thousands of
// answers and press every button the way a script, a keyboard and a pointer would. It reads the fixed markup the page
// writes (and renderMarkdown's), answers simple selectors (a tag, #id, .class, [attr], [attr=value], descendants,
// lists) and keeps every frame made (`doc.frames`): on the chat page, a frame is the only way code Domi wrote runs.
// A test of the page's rules, not a browser: the real engines are driven by scripts/ui-smoke.mjs.

const ENTITY = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'", "&apos;": "'", "&nbsp;": " " };
const decode = (s) => String(s).replace(/&(?:amp|lt|gt|quot|#39|apos|nbsp);/g, (m) => ENTITY[m]);
const VOID = new Set(["br", "hr", "img", "input", "meta", "link", "source", "wbr", "col", "area", "base", "embed", "param", "track"]);

/** An event as the page's handlers read it. `isTrusted` and `detail` say who pressed: a script, a key or a pointer. */
export class FakeEvent {
  constructor(type, init = {}) {
    this.type = type;
    this.bubbles = false;
    this.detail = 0;
    this.isTrusted = false;
    this.defaultPrevented = false;
    Object.assign(this, init);
  }
  preventDefault() { this.defaultPrevented = true; }
  stopPropagation() { this.stopped = true; }
}

class Text {
  constructor(data, doc) {
    this.nodeType = 3;
    this.data = String(data);
    this.parentNode = null;
    this.ownerDocument = doc;
  }
  get textContent() { return this.data; }
  set textContent(v) { this.data = String(v); }
  remove() { this.parentNode?._drop(this); }
}

// ---------- selectors ----------

/** Splits on `sep` outside brackets and quotes. */
function split(s, sep) {
  const out = [];
  let cur = "";
  let depth = 0;
  let quote = "";
  for (const ch of s) {
    if (quote) { cur += ch; if (ch === quote) quote = ""; continue; }
    if (ch === '"' || ch === "'") { quote = ch; cur += ch; continue; }
    if (ch === "[") depth++;
    if (ch === "]") depth--;
    if (depth === 0 && (sep === " " ? /\s/.test(ch) : ch === sep)) { if (cur.trim()) out.push(cur.trim()); cur = ""; continue; }
    cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

const compoundCache = new Map();
function compound(s) {
  if (compoundCache.has(s)) return compoundCache.get(s);
  const c = { tag: null, id: null, classes: [], attrs: [] };
  const re = /^([a-zA-Z*][\w-]*)|#([\w-]+)|\.([\w-]+)|\[([\w:-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\]/g;
  let m;
  let at = 0;
  while ((m = re.exec(s)) && m.index === at) {
    at = re.lastIndex;
    if (m[1]) c.tag = m[1].toLowerCase();
    else if (m[2]) c.id = m[2];
    else if (m[3]) c.classes.push(m[3]);
    else c.attrs.push({ name: m[4].toLowerCase(), value: m[5] ?? m[6] ?? m[7] ?? null });
  }
  if (at !== s.length) throw new Error(`fakedom: selector not understood: ${s}`);
  compoundCache.set(s, c);
  return c;
}

function matchOne(n, c) {
  if (!n || n.nodeType !== 1) return false;
  if (c.tag && c.tag !== "*" && n.localName !== c.tag) return false;
  if (c.id && n.getAttribute("id") !== c.id) return false;
  if (c.classes.length) {
    const have = n.className.split(/\s+/);
    if (!c.classes.every((k) => have.includes(k))) return false;
  }
  for (const a of c.attrs) {
    if (!n.hasAttribute(a.name)) return false;
    if (a.value !== null && n.getAttribute(a.name) !== a.value) return false;
  }
  return true;
}

export function matches(n, selector) {
  return split(selector, ",").some((complex) => {
    const parts = split(complex, " ").map(compound);
    if (!matchOne(n, parts[parts.length - 1])) return false;
    let k = parts.length - 2;
    for (let up = n.parentNode; k >= 0 && up; up = up.parentNode) if (matchOne(up, parts[k])) k--;
    return k < 0;
  });
}

// ---------- markup ----------

const TOKEN = /<!--[\s\S]*?-->|<!doctype[^>]*>|<\/([a-zA-Z][\w:-]*)\s*>|<([a-zA-Z][\w:-]*)((?:\s+[^\s=>/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)\s*(\/?)>|([^<]+)|</gi;
const ATTR = /([^\s=>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;

function parseInto(parent, html) {
  const doc = parent.ownerDocument;
  const stack = [parent];
  for (const m of html.matchAll(TOKEN)) {
    const top = stack[stack.length - 1];
    if (m[1]) {
      const tag = m[1].toLowerCase();
      for (let i = stack.length - 1; i > 0; i--) if (stack[i].localName === tag) { stack.length = i; break; }
    } else if (m[2]) {
      const el = doc.createElement(m[2]);
      for (const a of (m[3] || "").matchAll(ATTR)) el.setAttribute(a[1], decode(a[2] ?? a[3] ?? a[4] ?? ""));
      top.append(el);
      if (!m[4] && !VOID.has(el.localName)) stack.push(el);
    } else if (m[5] !== undefined) {
      top.append(doc.createTextNode(decode(m[5])));
    } else if (m[0] === "<") {
      top.append(doc.createTextNode("<"));
    }
  }
}

// ---------- elements ----------

const prop = (name) => ({
  get() { return this.getAttribute(name) ?? ""; },
  set(v) { this.setAttribute(name, v); },
});
const flag = (name) => ({
  get() { return this.hasAttribute(name); },
  set(v) { if (v) this.setAttribute(name, ""); else this.removeAttribute(name); },
});

class Element {
  constructor(tag, doc, ns = null) {
    this.nodeType = 1;
    this.localName = String(tag).toLowerCase();
    this.tagName = this.localName.toUpperCase();
    this.namespaceURI = ns;
    this.ownerDocument = doc;
    this.parentNode = null;
    this.childNodes = [];
    this.attrs = new Map();
    this.listeners = {};
    this.style = {};
    this.scrollTop = 0;
    this._rect = null;
    if (this.localName === "iframe") doc.frames.push(this);
  }
  get children() { return this.childNodes.filter((n) => n.nodeType === 1); }
  get firstChild() { return this.childNodes[0] || null; }
  get isConnected() {
    let n = this;
    while (n.parentNode) n = n.parentNode;
    return n === this.ownerDocument.documentElement;
  }
  setAttribute(k, v) { this.attrs.set(String(k).toLowerCase(), String(v)); }
  getAttribute(k) { const v = this.attrs.get(String(k).toLowerCase()); return v === undefined ? null : v; }
  hasAttribute(k) { return this.attrs.has(String(k).toLowerCase()); }
  removeAttribute(k) { this.attrs.delete(String(k).toLowerCase()); }
  get classList() {
    const el = this;
    const list = () => el.className.split(/\s+/).filter(Boolean);
    return {
      add: (...c) => { el.className = [...new Set([...list(), ...c])].join(" "); },
      remove: (...c) => { el.className = list().filter((x) => !c.includes(x)).join(" "); },
      toggle: (c, on) => {
        const has = list().includes(c);
        const want = on === undefined ? !has : !!on;
        if (want && !has) el.classList.add(c);
        if (!want && has) el.classList.remove(c);
        return want;
      },
      contains: (c) => list().includes(c),
    };
  }
  get dataset() {
    const el = this;
    const attr = (k) => `data-${String(k).replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;
    return new Proxy({}, {
      get: (_, k) => (typeof k === "string" ? el.getAttribute(attr(k)) ?? undefined : undefined),
      set: (_, k, v) => { el.setAttribute(attr(k), v); return true; },
    });
  }
  get tabIndex() { return Number(this.getAttribute("tabindex") ?? -1); }
  set tabIndex(v) { this.setAttribute("tabindex", v); }
  // tree
  _drop(n) {
    const i = this.childNodes.indexOf(n);
    if (i >= 0) this.childNodes.splice(i, 1);
    n.parentNode = null;
  }
  _adopt(nodes) {
    return nodes.map((n) => (typeof n === "string" ? this.ownerDocument.createTextNode(n) : n)).map((n) => {
      n.parentNode?._drop(n);
      n.parentNode = this;
      return n;
    });
  }
  append(...nodes) { this.childNodes.push(...this._adopt(nodes)); }
  prepend(...nodes) { this.childNodes.unshift(...this._adopt(nodes)); }
  appendChild(n) { this.append(n); return n; }
  replaceChildren(...nodes) {
    for (const c of this.childNodes) c.parentNode = null;
    this.childNodes = [];
    this.append(...nodes);
  }
  remove() { this.parentNode?._drop(this); }
  before(...nodes) {
    const p = this.parentNode;
    if (!p) return;
    const add = p._adopt(nodes);
    p.childNodes.splice(p.childNodes.indexOf(this), 0, ...add);
  }
  after(...nodes) {
    const p = this.parentNode;
    if (!p) return;
    const add = p._adopt(nodes);
    p.childNodes.splice(p.childNodes.indexOf(this) + 1, 0, ...add);
  }
  replaceWith(...nodes) {
    const p = this.parentNode;
    if (!p) return;
    const add = p._adopt(nodes.filter((n) => n !== this));
    p.childNodes.splice(p.childNodes.indexOf(this), 1, ...add);
    this.parentNode = null;
  }
  contains(n) {
    for (let x = n; x; x = x.parentNode) if (x === this) return true;
    return false;
  }
  get textContent() { return this.childNodes.map((c) => c.textContent).join(""); }
  set textContent(v) {
    this.replaceChildren();
    if (v != null && v !== "") this.append(String(v));
  }
  set innerHTML(html) {
    this.replaceChildren();
    parseInto(this, String(html ?? ""));
  }
  querySelectorAll(sel) {
    const out = [];
    const walk = (n) => {
      for (const c of n.childNodes) {
        if (c.nodeType !== 1) continue;
        if (matches(c, sel)) out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  matches(sel) { return matches(this, sel); }
  closest(sel) {
    for (let n = this; n && n.nodeType === 1; n = n.parentNode) if (matches(n, sel)) return n;
    return null;
  }
  // events
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  removeEventListener(type, fn) { this.listeners[type] = (this.listeners[type] || []).filter((f) => f !== fn); }
  dispatchEvent(e) {
    e.target ||= this;
    for (let n = this; n; n = n.parentNode) {
      for (const fn of [...(n.listeners?.[e.type] || [])]) {
        e.currentTarget = n;
        fn.call(n, e);
      }
      if (!e.bubbles || e.stopped) break;
    }
    return !e.defaultPrevented;
  }
  /** What a script's `el.click()` does: an event that is not trusted. */
  click() { this.dispatchEvent(new FakeEvent("click", { bubbles: true, detail: 0, isTrusted: false })); }
  focus() { this.ownerDocument.activeElement = this; }
  blur() { if (this.ownerDocument.activeElement === this) this.ownerDocument.activeElement = this.ownerDocument.body; }
  scrollIntoView() { this.scrolledIntoView = (this.scrolledIntoView || 0) + 1; }
  getBoundingClientRect() { return this._rect || { left: 10, top: 10, width: 120, height: 40, right: 130, bottom: 50 }; }
  get contentWindow() { return (this._window ||= {}); }
}
for (const name of ["id", "type", "title", "src", "href", "download", "rel", "target", "alt", "placeholder", "role"]) Object.defineProperty(Element.prototype, name, prop(name));
Object.defineProperty(Element.prototype, "className", prop("class"));
for (const name of ["hidden", "disabled"]) Object.defineProperty(Element.prototype, name, flag(name));

class Doc {
  constructor() {
    this.frames = [];
    this.documentElement = new Element("html", this);
    this.body = new Element("body", this);
    this.documentElement.append(this.body);
    this.activeElement = this.body;
    /** (x, y) => the element on top there; the test says (null: nothing is: a key press counts as unseen). */
    this.hitTest = null;
  }
  createElement(tag) { return new Element(tag, this); }
  createElementNS(ns, tag) { return new Element(tag, this, ns); }
  createTextNode(t) { return new Text(t, this); }
  getElementById(id) { return this.documentElement.querySelector(`#${id}`); }
  querySelector(sel) { return this.documentElement.querySelector(sel); }
  querySelectorAll(sel) { return this.documentElement.querySelectorAll(sel); }
  elementFromPoint(x, y) { return this.hitTest ? this.hitTest(x, y) : null; }
}

/**
 * A parser good enough for tamePage(): it gives back the page as it was given (a page it reads is "clean"), so a page
 * the person tapped Open for reaches its frame here. (The real cleaning is tested in a real browser.)
 */
class FakeParser {
  parseFromString(html) {
    return { documentElement: { get outerHTML() { return String(html).replace(/^<!doctype html>/i, ""); } }, querySelectorAll: () => [] };
  }
}

/**
 * Installs a fresh document, window and DOMParser as globals and returns the document. `restore()` puts back what was
 * there before.
 */
export function installDom({ width = 1440, height = 900 } = {}) {
  const before = { document: globalThis.document, window: globalThis.window, DOMParser: globalThis.DOMParser };
  const doc = new Doc();
  globalThis.document = doc;
  globalThis.window = { innerWidth: width, innerHeight: height, addEventListener() {}, removeEventListener() {} };
  globalThis.DOMParser = FakeParser;
  doc.restore = () => Object.assign(globalThis, before);
  return doc;
}

/**
 * A press on `el`: by a script (`isTrusted` false; a script can make its click look like a pointer's, `detail` 1, but
 * never trusted), a key (`detail` 0) or a pointer (`detail` 1).
 */
export function press(el, how) {
  const e = new FakeEvent("click", { bubbles: true, isTrusted: how !== "script", detail: how === "key" ? 0 : 1 });
  el.dispatchEvent(e);
  return e;
}
