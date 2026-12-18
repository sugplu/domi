// /private: asks the server what it saw of this request and what it keeps (GET /api/seen), and shows the answer.
// Text only (textContent): nothing from the answer is ever written as markup. The "On this device" box is filled
// from this browser's own storage (public/js/device.js), with no request.
import { deviceHolds, holdLine, eraseDevice, readMemory } from "./device.js";

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
};

/** Seconds as people say them: "30 hours", "2 minutes", "30 days". 0: not kept. -1: kept, no person data. */
export function howLong(seconds) {
  if (seconds === 0) return "Not kept";
  if (seconds < 0) return "Kept (no person in it)";
  const units = [[86400, "day"], [3600, "hour"], [60, "minute"], [1, "second"]];
  for (const [size, name] of units) {
    if (seconds >= size && seconds % size === 0) {
      const n = seconds / size;
      return `${n} ${name}${n === 1 ? "" : "s"}`;
    }
  }
  return `${Math.round(seconds / 60)} minutes`;
}

function rows(box, list) {
  const dl = el("dl", "seen-list");
  for (const [k, v, cls] of list) {
    dl.append(el("dt", "", k), el("dd", cls || "", v));
  }
  box.replaceChildren(dl);
}

/** Through the onion mirror, with no counts in the receipt (the mirror holds them back): what the rows say instead. */
export const NOT_SHOWN = "Not shown through the onion mirror";

/**
 * The "You" rows from the server's receipt. Through Domi's onion address (`via: "onion"`) they show the onion pool,
 * which everyone who comes that way shares, and no address. A receipt without counts says so, never zero.
 */
export function youRows(y = {}) {
  const onion = y.via === "onion";
  const t = y.today && typeof y.today === "object" ? y.today : null;
  const l = y.limits || {};
  const count = (k) => (t ? `${t[k] || 0} of ${l[k] || 0}` : NOT_SHOWN);
  const usd = !t ? NOT_SHOWN : `$${Number(t.usd || 0).toFixed(4)} of ${onion ? "the onion pool's" : "your"} $${Number(l.usd || 0).toFixed(2)} daily share${onion ? " (everyone on the onion address together)" : ""}`;
  return [
    ["Your address, as the network reported it", onion ? "None: you came through Domi's onion mirror, and Domi's server neither reads nor shows the mirror's address" : y.address || "(none reported)"],
    ["What Domi counts you under", `${y.countedAs || ""} (${y.countedHow || ""})`],
    [onion ? "The onion pool's scrambled id today (the same for everyone on the onion address)" : "Your scrambled id today (this is what is kept, never the address)", y.idToday || (t ? "" : NOT_SHOWN), "mono"],
    ["AI time used today", usd],
    ["Voice used today", t ? `${count("voiceChars")} characters` : NOT_SHOWN],
    ["Reports sent today", count("reports")],
    ["Web searches today", count("searches")],
    ...(l.backup ? [["Answers from Domi's backup engine today", count("backup")]] : []),
  ];
}

/** The "Where you are" rows. Through the onion mirror no guess about the visitor's place comes at all. */
export function placeRows(p = {}) {
  return [
    ["A city-level guess came with this request", p.mirror ? "None about you (any guess would be of the onion mirror's place, and Domi doesn't look at it)" : p.attached ? "Yes (the network attaches one to every request)" : "No"],
    ["Did Domi use it for this request?", p.used ? "Yes" : "No"],
    ["When it is used", p.rule || ""],
  ];
}

function show(s) {
  rows($("you"), youRows(s.you || {}));
  rows($("read"), (s.request?.read || []).map((r) => [r.name, r.why]));
  rows($("ignored"), (s.request?.ignored || []).map((h) => [h.name, h.sent ? "Your browser sent it. Domi did not read it." : "Not sent with this request."]));
  rows($("place"), placeRows(s.place || {}));
  rows($("query"), [["Did this request carry anything in its address after a ?", s.request?.queryString ? "Yes" : "No, nothing"]]);
  rows($("headers"), Object.entries(s.headers || {}).map(([k, v]) => [k, v, "mono"]));
  const table = el("table", "seen-table");
  const head = el("tr");
  head.append(el("th", "", "What"), el("th", "", "Where"), el("th", "", "Kept for"));
  table.append(head);
  for (const k of s.kept || []) {
    const tr = el("tr");
    tr.append(el("td", "", k.what), el("td", "", k.where), el("td", "seen-for", howLong(Number(k.seconds))));
    table.append(tr);
  }
  $("kept").replaceChildren(table, el("p", "seen-at", `Answered by the server at ${new Date(s.at).toLocaleString()}. ${s.network || ""}`));
}

function showDevice() {
  const box = $("device");
  if (!box) return;
  const held = deviceHolds();
  const mem = readMemory();
  const list = [["Memory", mem.on ? "On. Your notes are kept in this browser only" : "Off. No notes are kept"]];
  for (const h of held) list.push(["Kept here", holdLine(h)]);
  if (!held.length) list.push(["Kept here", "Nothing. Domi's pages keep nothing in this browser right now."]);
  rows(box, list);
  const b = $("eraseDevice");
  if (b) b.disabled = !held.length;
}

if (typeof document !== "undefined" && $("device")) {
  showDevice();
  $("eraseDevice")?.addEventListener("click", () => { eraseDevice(); showDevice(); });
  window.addEventListener("storage", showDevice);
}

if (typeof document !== "undefined" && $("you")) {
  fetch("/api/seen", { cache: "no-store" })
    .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
    .then(show)
    .catch(() => {
      $("you").replaceChildren(el("p", "seen-wait", "The server didn't answer just now. Reload to ask again."));
    });
}
