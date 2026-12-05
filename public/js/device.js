// What stays on this device: Memory (your own notes), the Private session switch, and the sheet that shows
// and erases what this browser holds for Domi.
//
// Memory is OFF until the person turns it on. While it is off this file writes nothing to localStorage. When
// it is on, two short notes ("About me", "How to answer") are kept in this browser's localStorage and nowhere
// else: the chat page sends them along with a question, as that question's context, and Domi's server keeps
// them no longer than the question itself (not at all). They are shown here, can be changed here, and one
// button erases them.
//
// A Private session is stored nowhere: it is on only while the address says /#private (the part after the #
// never leaves the browser). The chat page reads isPrivateAddress() and does the rest (public/js/app.js).

import { el, ICON, toast } from "./ui.js";

export const MEMORY_KEY = "domi.memory.v1";
export const NOTE_MAX = 600;
const OURS = /^domi\./; // every key Domi's pages use, in either storage

const clean = (v) => String(v ?? "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").slice(0, NOTE_MAX);
const safe = (get) => { try { return get(); } catch { return null; } };
const local = () => safe(() => window.localStorage);
const session = () => safe(() => window.sessionStorage);

/** The notes as kept in this browser: { on, about, how }. Off (and empty) when nothing was ever saved. */
export function readMemory(store = local()) {
  try {
    const v = JSON.parse(store?.getItem(MEMORY_KEY) || "null");
    if (v && typeof v === "object") return { on: true, about: clean(v.about), how: clean(v.how) };
  } catch { /* unreadable: off */ }
  return { on: false, about: "", how: "" };
}

/** Saves the notes in this browser only. With `on` false it writes nothing and removes what was there. */
export function writeMemory({ on, about = "", how = "" }, store = local()) {
  if (!store) return false;
  try {
    if (!on) { store.removeItem(MEMORY_KEY); return true; }
    store.setItem(MEMORY_KEY, JSON.stringify({ about: clean(about), how: clean(how) }));
    return true;
  } catch { return false; }
}

/** What goes with a question: { about, how }, or null when Memory is off, empty, or the session is private. */
export function notesToSend({ privateOn = false } = {}, store = local()) {
  if (privateOn) return null;
  const m = readMemory(store);
  return m.on && (m.about.trim() || m.how.trim()) ? { about: m.about.trim(), how: m.how.trim() } : null;
}

/** Everything Domi's pages keep in this browser, by name and size: [{ where, key, chars }]. */
export function deviceHolds(stores = { "this browser (stays until you erase it)": local(), "this tab only (gone when the tab closes)": session() }) {
  const out = [];
  for (const [where, store] of Object.entries(stores)) {
    if (!store) continue;
    try {
      for (let i = 0; i < store.length; i++) {
        const key = store.key(i);
        if (OURS.test(key || "")) out.push({ where, key, chars: (store.getItem(key) || "").length });
      }
    } catch { /* storage is blocked: nothing is held */ }
  }
  return out;
}

/** Removes everything Domi's pages keep in this browser (both storages). Returns how many entries went. */
export function eraseDevice(stores = [local(), session()]) {
  let n = 0;
  for (const store of stores) {
    if (!store) continue;
    try {
      const keys = [];
      for (let i = 0; i < store.length; i++) { const k = store.key(i); if (OURS.test(k || "")) keys.push(k); }
      for (const k of keys) { store.removeItem(k); n++; }
    } catch { /* blocked */ }
  }
  return n;
}

const NAMES = { "domi.chat.v2": "This chat (text only)", "domi.memory.v1": "Your Memory notes" };
/** A held entry in plain words: "This chat (text only): 1,204 characters, in this tab only ...". */
export function holdLine(h) {
  const name = NAMES[h.key] || (/^domi\.study/.test(h.key) ? "Your Study page (chats, sets, timer)" : h.key);
  return `${name}: ${h.chars.toLocaleString("en-US")} characters, in ${h.where}`;
}

/** True when the address asks for a private session: /#private (alone or next to a question, #private&q=...). */
export function isPrivateAddress(hash = typeof location === "undefined" ? "" : location.hash) {
  return new URLSearchParams(String(hash).replace(/^#/, "")).has("private");
}

/**
 * Pads a request body (an object about to be JSON-encoded) so its length is a whole number of kilobytes: on
 * the wire a watcher sees sizes, and this hides how long a short message was. The server ignores `pad`.
 */
export function padded(body, step = 1024) {
  const base = JSON.stringify({ ...body, pad: "" }).length;
  return { ...body, pad: "x".repeat((step - (base % step)) % step) };
}

// ---------- the sheet ----------

function switchRow(id, title, text, on) {
  const row = el("div", "own-row");
  const label = el("label", "switch own-switch");
  const box = el("input");
  box.type = "checkbox";
  box.id = id;
  box.checked = on;
  const track = el("span", "track");
  track.setAttribute("aria-hidden", "true");
  const t = el("span", "lbl");
  t.textContent = title;
  label.append(box, track, t);
  const p = el("p", "own-text");
  p.textContent = text;
  row.append(label, p);
  return { row, box, text: p };
}

/**
 * Opens "Privacy and memory". `opts`: { privateOn, onPrivate(on), onErased(), messages } from the chat page.
 * Everything typed here stays in this browser: this file makes no request.
 */
export function openOwnSheet(opts = {}) {
  const dlg = el("dialog", "sheet own");
  dlg.setAttribute("aria-label", "Privacy and memory");
  const box = el("div", "sheet-in");
  const head = el("div", "sheet-head");
  const title = el("b");
  title.textContent = "Privacy and memory";
  const x = el("button", "icon-btn", ICON.x);
  x.type = "button";
  x.setAttribute("aria-label", "Close");
  head.append(title, x);

  // Private session
  const priv = switchRow("ownPrivate", "Private session", "", !!opts.privateOn);
  const privText = () => {
    priv.text.textContent = priv.box.checked
      ? "On. Nothing is written to this browser, your time zone and rough area are not sent, your Memory notes stay home, and each request is padded to a whole kilobyte. Reload or close the tab and this chat is gone. The address now ends in #private: bookmark it to always start this way."
      : "Off. Turn it on and nothing of this chat is written to this browser, your time zone and rough area are not sent, and it is gone when you reload or close the tab.";
  };
  privText();
  const privBox = priv.box;
  priv.box.addEventListener("change", () => { opts.onPrivate?.(priv.box.checked); privText(); paintMem(); paintHeld(); });

  // Memory
  const mem = readMemory();
  const memRow = switchRow("ownMemory", "Memory on this device", "", mem.on);
  const fields = el("div", "mem");
  const field = (id, labelText, hint, value) => {
    const l = el("label", "mem-field");
    l.htmlFor = id;
    const s = el("span");
    s.textContent = labelText;
    const t = el("textarea");
    t.id = id;
    t.rows = 3;
    t.maxLength = NOTE_MAX;
    t.placeholder = hint;
    t.value = value;
    t.autocomplete = "off";
    const c = el("small", "mem-count");
    const count = () => { c.textContent = `${t.value.length} / ${NOTE_MAX}`; };
    t.addEventListener("input", count);
    count();
    l.append(s, t, c);
    return { l, t, count };
  };
  const about = field("ownAbout", "About me", "e.g. I live in San Diego, I drive the 5 to work, I'm learning Spanish", mem.about);
  const how = field("ownHow", "How I'd like answers", "e.g. Short answers. Metric units. Explain like I'm new to this", mem.how);
  const acts = el("div", "sheet-acts");
  const save = el("button", "btn btn-light");
  save.type = "button";
  save.textContent = "Save on this device";
  const wipe = el("button", "btn btn-ghost");
  wipe.type = "button";
  wipe.textContent = "Erase my notes";
  acts.append(save, wipe);
  fields.append(about.l, how.l, acts);
  const paintMem = () => {
    const on = memRow.box.checked;
    // A Private session writes nothing to this browser, notes included: they can be erased, not saved.
    const priv = privBox.checked;
    memRow.box.disabled = priv && !on;
    save.disabled = priv;
    about.t.readOnly = priv;
    how.t.readOnly = priv;
    fields.hidden = !on;
    memRow.text.textContent = on
      ? `Your notes are kept in this browser only, never on Domi's side. They go along with each question so Domi can use them, and are gone from the server with the answer.${priv ? " In a private session they are not sent, and can't be changed (nothing is written to this browser): you can still erase them." : ""}`
      : priv ? "Off. A private session saves nothing in this browser, so Memory can't be turned on until the session ends." : "Off. Nothing is saved. Turn it on to tell Domi about you once, instead of in every chat. Your notes would be kept in this browser only.";
  };
  memRow.box.addEventListener("change", () => {
    if (memRow.box.checked) {
      if (!writeMemory({ on: true, about: about.t.value, how: how.t.value })) { memRow.box.checked = false; toast("This browser won't let Domi save here (private mode, or storage is blocked)."); }
    } else writeMemory({ on: false });
    paintMem();
    paintHeld();
  });
  save.addEventListener("click", () => {
    const ok = writeMemory({ on: true, about: about.t.value, how: how.t.value });
    toast(ok ? "Saved in this browser. Nowhere else." : "This browser won't let Domi save here.");
    paintHeld();
  });
  wipe.addEventListener("click", () => {
    writeMemory({ on: false });
    about.t.value = "";
    how.t.value = "";
    about.count();
    how.count();
    memRow.box.checked = false;
    paintMem();
    paintHeld();
    toast("Your notes are erased.");
  });

  // What this browser holds, live
  const heldTitle = el("h3", "own-h");
  heldTitle.textContent = "On this device right now";
  const held = el("ul", "own-held");
  const eraseAll = el("button", "btn btn-ghost own-erase");
  eraseAll.type = "button";
  eraseAll.textContent = "Erase everything on this device";
  const paintHeld = () => {
    const list = deviceHolds();
    held.replaceChildren();
    for (const h of list) { const li = el("li"); li.textContent = holdLine(h); held.append(li); }
    if (!list.length) { const li = el("li"); li.textContent = priv.box.checked ? "Nothing. This is a private session: the chat on your screen is in this page's memory only." : "Nothing is kept in this browser."; held.append(li); }
    eraseAll.disabled = !list.length && !(opts.messages?.() > 0);
  };
  eraseAll.addEventListener("click", () => {
    // The chat page clears its chat first (that may write its own key once more), and only then is everything
    // erased: nothing is written back after the erase.
    opts.onErased?.();
    eraseDevice();
    about.t.value = "";
    how.t.value = "";
    about.count();
    how.count();
    memRow.box.checked = false;
    paintMem();
    paintHeld();
    toast("Erased. Nothing of Domi's is left in this browser.");
  });

  const links = el("p", "fine own-links");
  for (const [href, text] of [["/private", "What Domi sees"], ["/anonymous", "Who can see what"], ["/code", "Check the code"]]) {
    const a = el("a");
    a.href = href;
    a.textContent = text;
    links.append(a);
  }
  box.append(head, priv.row, memRow.row, fields, heldTitle, held, eraseAll, links);
  dlg.append(box);
  paintMem();
  paintHeld();
  const close = () => { dlg.close(); dlg.remove(); opts.onClose?.(); };
  x.addEventListener("click", close);
  dlg.addEventListener("cancel", (e) => { e.preventDefault(); close(); });
  dlg.addEventListener("click", (e) => { if (e.target === dlg) close(); });
  document.body.append(dlg);
  dlg.showModal();
  return dlg;
}
