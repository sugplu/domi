// Domi's chat page. History lives only in this tab (sessionStorage); "New chat" clears it. In a Private session
// (/#private) nothing is written to the browser at all. Memory notes are in public/js/device.js.
//
// What may run: read public/js/cleanroom.js first. Nothing runs or renders as a page without the person's own tap, ever,
// and an Open or a Run appears only on an answer Domi's server marked as written in the clean room (the current
// message's words alone). Every other answer's code is text.
import { renderMarkdown, escapeHtml } from "./markdown.js";
import {
  $, el, ICON, streamChat, renderSources, renderProof, imageFigure, downscalePhoto, readDocument, DOC_ACCEPT,
  speak, stopSpeaking, speakButton, canRecord, record, transcribe, toast, shareCard, copyButton, looksSpanish, setHint, reportButton,
  byLine, chatMarkdown, download,
} from "./ui.js";
import { sendOnEnter } from "./sendkey.js";
import { enhance, openCanvas, closeCanvas } from "./canvas.js";
import { isLocalFile, readLocalFile, summaryForDomi, SAMPLE_ROWS, LOCAL_TYPES } from "./sheet.js";
import { isPrivateAddress, notesToSend, padded, openOwnSheet, readMemory } from "./device.js";
import { TYPED, LINK, RESTING, DEVICE_RESULT, runMode, sendsClean, makeQuestion, requestBody, historyFor, rebuildWords, afterInput, linkLines, linkText, invisibleCount } from "./cleanroom.js";

const KEY = "domi.chat.v2";
const body = document.body;
const thread = $("#thread");
const form = $("#ask");
const input = $("#q");
const sendBtn = $("#send");
const note = $("#note");
const attach = $("#attach");
// The page of an earlier build has no line under the box (a tab left open over a deploy keeps its page and gets
// these scripts): it is given one here. Whatever a script needs and an earlier page lacks is made by the script.
const hintLine = $("#hint") || (() => {
  const p = el("p", "hint");
  p.id = "hint";
  p.hidden = true;
  form.after(p);
  input.setAttribute("aria-describedby", "hint");
  return p;
})();
const menu = $("#menu");
const topBar = $(".top");
const plus = $("#plus");
const photoIn = $("#photoIn");
const docIn = $("#docIn");
docIn.accept = DOC_ACCEPT;
// The picker for a file that is opened on this device and never uploaded (made here where an earlier page has none).
const dataIn = $("#dataIn") || (() => {
  const i = el("input", "sr");
  i.type = "file";
  i.id = "dataIn";
  i.tabIndex = -1;
  i.setAttribute("aria-hidden", "true");
  form.append(i);
  return i;
})();
dataIn.accept = LOCAL_TYPES.join(",");

// The hint in the ask box. `full` is shown where the box has room for it on one line; on a phone the box shows
// `short`, and what that leaves out (`more`) goes on the line under the box. Keep every `short` under 100 px in
// the box's font: that is all the room there is at 320 px wide (scripts/ui-smoke.mjs measures it).
const HINTS = {
  plain: { full: "Ask Domi anything", short: "Ask Domi" },
  make: { full: "Describe it, e.g. a taco truck on Mars", short: "Describe it", more: "e.g. a taco truck on Mars" },
  makePhoto: { full: "I don't edit uploaded photos. Remove it to draw something new", short: "Describe it", more: "I don't edit uploaded photos. Remove it to draw something new." },
  photo: { full: "Ask me about this photo", short: "Ask about it" },
};
const SKILL_UI = {
  roast: { label: "Roast my site", full: "Paste your site's link, e.g. https://yoursite.com", short: "Paste a link", more: "Your site's link, e.g. https://yoursite.com" },
  caption: { label: "Caption this", full: "Add a photo, then say the vibe (or just send)", short: "The vibe?", more: "Add a photo, then say the vibe (or just send)" },
  trip: { label: "Trip check", full: "Where to? e.g. San Diego to Vegas on Friday", short: "Where to?", more: "e.g. San Diego to Vegas on Friday" },
  error: { label: "Explain this error", full: "Paste the error message or stack trace", short: "Paste it", more: "The error message or the stack trace" },
  build: { label: "Build it", full: "What should I build? e.g. a tip calculator", short: "Build what?", more: "e.g. a tip calculator, a 7-day meal planner, a quiz. It opens right here, on your device, when you tap Open." },
  deep: { label: "Dig deeper", full: "Ask it. I'll check every live source I can and list them", short: "Ask it", more: "I'll check every live source I can and list what I checked." },
};

// Build it while Canvas is resting (CANVAS_RUN off): what Domi builds comes back as code to read, and nothing opens.
const BUILD_RESTING = { label: "Build it", full: "What should I build? (Canvas is resting: code only)", short: "Build what?", more: `e.g. a tip calculator. ${RESTING}: you get the code as text, and nothing opens or runs.` };

// A Private session: on only while the address ends in #private (a part of the address the browser never
// sends). Stored nowhere. While it is on nothing is written to this browser, the time zone and rough area are
// never sent, Memory notes stay home and every request is padded to a whole kilobyte.
let privateOn = isPrivateAddress();
let state = load();
// The answers this tab kept from before this page loaded (see canvasHeard).
const kept = new WeakSet(state.messages);
// Things waiting to go with the next message. `outside`: a result worked out on this device was put in the box (it
// can carry a file's own words or anything the code printed, so the message is attached material: never built; the
// marker in the words says so too, whatever brings them back).
const pending = { photo: null, skill: "", make: false, outside: false };
// Where the words in the ask box came from (public/js/cleanroom.js afterInput): TYPED (keys, dictation) or LINK (the
// address, a suggestion, a paste or a drop, Undo or Redo, the browser putting words back). It goes back to TYPED when
// the box is emptied. A question that wasn't typed is shown in full over the box until it is sent, and its answer's
// links are checked. (Nothing about running depends on it: nothing runs without the person's tap.)
let boxFrom = TYPED;
// What the person is told the words came from (shown only; boxFrom decides): "link", "paste", "undo" or "restore".
let boxVia = "";
// How many characters that draw nothing were taken out of a question from the address before it went in the box
// (the banner says so; a paste's are counted in the box itself, and taken out when it is sent).
let boxGone = 0;
// The person has typed in the box (or a key went to it) since the page started.
let touched = false;
// How a question that wasn't typed is labelled on its bubble.
const NOT_TYPED = { link: "↗ From a link, not typed", suggestion: "↗ A suggestion, not typed", paste: "↗ Pasted, not typed", undo: "↗ Put back by Undo, not typed", restore: "↗ Put back by the browser, not typed" };
// What the person tapped Open or Run for, per answer (in this page's memory only: after a reload nothing has been
// tapped, and nothing runs until it is again).
const approvals = new WeakMap();
const approvalsOf = (msg) => {
  let set = approvals.get(msg);
  if (!set) approvals.set(msg, (set = new Set()));
  return set;
};
// CANVAS_RUN is off on the server (from /api/budget, and from every answer's `canvas: "resting"`): nothing Domi builds
// opens or runs, and the page says so.
let canvasResting = false;
// The server has said Canvas runs, since this page loaded (/api/budget, fetched past any cache, or an answer that came
// in here without "resting"). Until it has, an answer kept in this tab from an earlier page (its `cleanRoom` mark is
// from then) gets no Open or Run: if CANVAS_RUN was turned off since, and /api/budget fails or is rate limited, a
// saved Open must not run anything (round 9's verifier). Fails closed.
let canvasHeard = false;
let controller = null;
// "Use my rough area" was tapped in this chat. Kept in memory only (never in storage): a reload, New chat or
// Forget this chat turns it off again. While it is off, Domi's server never uses where this visitor is.
let areaOk = false;

function load() {
  if (privateOn) {
    try { sessionStorage.removeItem(KEY); } catch { /* blocked */ }
    return { messages: [], straight: false, think: false, doc: null, local: null };
  }
  try {
    const s = JSON.parse(sessionStorage.getItem(KEY) || "null");
    // (An earlier build kept a document's text here: it is dropped, not read back.)
    if (s && Array.isArray(s.messages)) return { messages: s.messages.slice(-40), straight: !!s.straight, think: !!s.think, doc: null, local: null };
  } catch { /* fresh */ }
  // `local`: a file opened on this device ({ name, file, table, shared, summary, item }). It lives in this
  // page's memory only: it is never written to storage and never uploaded.
  return { messages: [], straight: false, think: false, doc: null, local: null };
}

function save() {
  // What the tab's storage keeps is the text of the chat. A photo the person added and the text of their
  // document stay in this page's memory only: they are never written to storage, so a reload, or a browser
  // that restores its tabs from disk, can't bring them back. (After a reload the photo or document is added again.)
  // Pictures Domi made are kept so they can still be edited; they are big, so if the storage is full the older
  // ones are dropped first. In a Private session nothing is written, and what an earlier page wrote is removed.
  if (privateOn) {
    try { sessionStorage.removeItem(KEY); } catch { /* blocked */ }
    return;
  }
  // An empty chat with the switches off is nothing to keep: nothing is written, and what was there goes.
  if (!state.messages.length && !state.straight && !state.think) {
    try { sessionStorage.removeItem(KEY); } catch { /* blocked */ }
    return;
  }
  const snap = (keep) => JSON.stringify({
    straight: state.straight,
    think: state.think,
    doc: null,
    messages: state.messages.slice(-40).map((m, i, a) => {
      const c = { ...m };
      if (c.photo) { c.photo = null; c.hadPhoto = true; }
      if (c.image && i < a.length - keep) c.image = { ...c.image, src: null };
      return c;
    }),
  });
  for (const keep of [Infinity, 4, 2, 0]) {
    try {
      sessionStorage.setItem(KEY, snap(keep));
      return;
    } catch { /* try smaller */ }
  }
  try { sessionStorage.removeItem(KEY); } catch { /* blocked */ }
}

function setMode() {
  const chatting = state.messages.length > 0;
  body.classList.toggle("chatting", chatting);
  body.classList.toggle("empty", !chatting);
}

// ---------- rendering ----------

function userBubble(m, index) {
  const wrap = el("div", "me-wrap");
  if (m.photo) {
    const im = el("img", "me-photo");
    im.src = m.photo;
    im.alt = "Your photo";
    wrap.append(im);
  } else if (m.hadPhoto) {
    wrap.append(el("div", "me-tag", "Photo (not kept in this tab)"));
  }
  if (m.doc) {
    const d = el("div", "me-tag", `${ICON.doc}<span></span>`);
    d.querySelector("span").textContent = m.doc;
    wrap.append(d);
  }
  if (m.skill && SKILL_UI[m.skill]) wrap.append(el("div", "me-tag", escapeHtml(SKILL_UI[m.skill].label)));
  if (m.from === LINK) wrap.append(el("div", "me-tag", NOT_TYPED[m.via] || "↗ Not typed"));
  if (m.outside) wrap.append(el("div", "me-tag", "Has a result from your device"));
  if (m.make) wrap.append(el("div", "me-tag", "✦ Make an image"));
  const n = el("div", "me");
  n.textContent = m.content;
  wrap.append(n);
  // The newest question can be changed and asked again: it goes back into the box, and it and its answer leave the chat.
  if (index === lastUserIndex()) {
    const edit = el("button", "act me-edit", `${ICON.edit}<span>Edit</span>`);
    edit.type = "button";
    edit.setAttribute("aria-label", "Edit this message and ask again");
    edit.addEventListener("click", () => editMessage(index));
    wrap.append(edit);
  }
  return wrap;
}

function lastUserIndex() {
  for (let i = state.messages.length - 1; i >= 0; i--) if (state.messages[i].role === "user") return i;
  return -1;
}

function editMessage(index) {
  if (controller) return;
  const m = state.messages[index];
  if (!m || m.role !== "user") return;
  state.messages.length = index; // this question and everything after it
  save();
  closeCanvas();
  pending.skill = m.skill && SKILL_UI[m.skill] ? m.skill : "";
  pending.make = !!m.make;
  pending.photo = m.photo || null;
  pending.outside = !!m.outside; // a result from this device goes back in the box with it
  renderAll();
  renderAttach();
  input.value = m.content;
  // Words that weren't typed stay so (an older message that doesn't say counts as not typed too).
  boxFrom = m.from === TYPED ? TYPED : LINK;
  boxVia = boxFrom === LINK ? (NOT_TYPED[m.via] && m.via !== "suggestion" ? m.via : "link") : "";
  boxGone = 0; // (what was sent had nothing invisible left in it)
  paintLinkBanner();
  autosize();
  input.focus();
  input.setSelectionRange(input.value.length, input.value.length);
}

function botTurn(msg, index) {
  const turn = el("article", "turn");
  turn.innerHTML = '<div class="av" aria-hidden="true"><svg viewBox="0 0 113 100"><use href="#dmark"/></svg></div>';
  const b = el("div", "body");
  const who = el("div", "who");
  who.textContent = msg?.build ? "Domi · built it" : msg?.think ? "Domi · thought harder" : msg?.deep ? "Domi · dug deeper" : "Domi";
  const status = el("div", "status");
  status.hidden = true;
  status.innerHTML = '<span class="dots"><i></i><i></i><i></i></span><span class="st"></span>';
  const media = el("div", "media");
  const md = el("div", "md");
  const sources = el("div", "sources");
  sources.hidden = true;
  const proof = el("p", "proof");
  proof.hidden = true;
  const by = el("p", "by");
  by.hidden = true;
  const acts = el("div", "acts");
  acts.hidden = true;
  b.append(who, status, media, md, proof, by, sources, acts);
  turn.append(b);
  const view = { turn, who, status, media, md, proof, by, sources, acts };
  if (msg) fillTurn(view, msg, index);
  return view;
}

function questionFor(index) {
  for (let i = index - 1; i >= 0; i--) if (state.messages[i].role === "user") return state.messages[i].content;
  return "";
}

/** Today's brief as the words on its card (for a report of it). */
function briefText(b) {
  const lines = [];
  if (b?.weather?.now) lines.push(`Weather${b.weather.place ? ` (${b.weather.place})` : ""}: ${b.weather.now}${b.weather.next ? `. ${b.weather.next}` : ""}`);
  for (const h of b?.headlines || []) lines.push(`${h.source}: ${h.title}`);
  for (const r of b?.roads || []) lines.push(`${r.route}: ${r.ok ? `${r.count} incidents` : "no answer"}`);
  return lines.join("\n");
}

/** What a report of this turn sends: the turn itself and nothing else of the chat. */
function reportFor(msg, index) {
  if (msg.image) return { kind: "picture", page: "chat", question: questionFor(index), answer: msg.content || "", image: msg.image };
  return { kind: "answer", page: "chat", question: questionFor(index), answer: msg.brief ? briefText(msg.brief) : msg.content };
}

function fillTurn(view, msg, index) {
  view.media.replaceChildren();
  if (msg.image) {
    const fig = imageFigure(msg.image);
    if (fig) view.media.append(fig);
    else view.media.append(el("div", "me-tag", "Picture (not kept in this tab)"));
  }
  if (msg.brief) view.media.append(briefCard(msg.brief));
  view.md.innerHTML = renderMarkdown(msg.content || "");
  view.md.hidden = !msg.content;
  view.md.classList.toggle("err", !!msg.error);
  // What Domi wrote becomes what it is: the card of a mini app or a diagram, a run block, a chart, a document card.
  // Nothing opens or runs by itself (public/js/cleanroom.js, rule 1), and an Open or a Run is there only when the
  // server marked the answer as written in the clean room (rule 2, runMode). Any other answer's code is text, with
  // Build it (or, while Canvas is resting, the line that says so).
  if (!msg.error && msg.content) {
    // While Canvas is resting, an answer kept from before it rested has no Open or Run either; nor has one kept from an
    // earlier page until the server has said Canvas runs.
    const mode = canvasResting || (kept.has(msg) && !canvasHeard) ? "off" : runMode(msg, askedFor(index));
    const resting = msg.canvas === "resting" || canvasResting;
    enhance(view.md, {
      mode,
      approvals: approvalsOf(msg),
      onUse: useResult,
      resting,
      rebuild: mode === "off" && !resting && rebuildWords(state.messages, index) ? () => buildFromWords(index) : null,
      data: () => state.local?.table.rows ?? null,
      dataName: () => state.local?.name || "",
      // The card says whose words a build came from: the person's own, or words they didn't type (a link's, a chip's...).
      typed: askedFor(index)?.from === TYPED,
      via: askedFor(index)?.via || "",
    });
  }
  renderSources(view.sources, msg.sources);
  renderProof(view.proof, msg.error ? null : msg.proof);
  view.by.textContent = byLine(msg);
  view.by.hidden = !view.by.textContent;
  view.acts.replaceChildren();
  // Domi wanted to know where the person is and has not been told: one tap shares the city-level area for this chat.
  if (msg.askArea && !areaOk && !privateOn && index === state.messages.length - 1) view.acts.append(areaButton(() => regenerate()));
  if (!msg.error && msg.content && !msg.brief && !msg.image) {
    view.acts.append(speakButton(() => msg.content), copyButton(() => msg.content));
    const share = el("button", "act", `${ICON.share}<span>Share</span>`);
    share.type = "button";
    share.addEventListener("click", () => shareCard(questionFor(index), msg.content));
    view.acts.append(share);
  }
  if (index === state.messages.length - 1 && !msg.brief) {
    const again = el("button", "act", `${ICON.again}<span>${msg.error ? "Try again" : msg.image ? "Another one" : "Regenerate"}</span>`);
    again.type = "button";
    again.addEventListener("click", () => regenerate());
    view.acts.append(again);
    // The fast model wrote this one: one tap asks the stronger model the same question. (Not under an answer of the
    // backup engine: then the stronger model is what is resting.)
    if (msg.model === "gemma" && !msg.home && !msg.error && !msg.image && msg.content) {
      const strong = el("button", "act strong", `${ICON.spark}<span>Stronger brain</span>`);
      strong.type = "button";
      strong.title = "Ask the stronger model the same question (slower, sharper, uses more of today's share)";
      strong.addEventListener("click", () => regenerate({ brain: "strong" }));
      view.acts.append(strong);
    }
  }
  // Every answer, picture and brief Domi shows can be reported (not Domi's own "couldn't reach" lines).
  if (!msg.error && (msg.content || msg.image || msg.brief)) {
    view.acts.append(reportButton(() => reportFor(msg, index), { done: !!msg.reported, onDone: () => { msg.reported = true; save(); } }));
  }
  view.acts.hidden = !view.acts.children.length;
}

/** The person's message an answer replied to, or null. */
function askedFor(index) {
  for (let i = Math.min(index, state.messages.length) - 1; i >= 0; i--) if (state.messages[i].role === "user") return state.messages[i];
  return null;
}

/**
 * "Build it", over code shown as text: the person's own words of the question behind that answer (rebuildWords: no
 * result from the device, nothing else of the chat) go back in the ask box with Build it switched on. Nothing is sent:
 * they read them, change them if they like and send them, and what they send is the only thing the clean room gets.
 * Words that weren't typed stay so (the banner shows them in full again).
 */
function buildFromWords(index) {
  if (controller) return void toast("One moment: Domi is still answering.");
  const words = rebuildWords(state.messages, index);
  if (!words) return;
  const asked = askedFor(index);
  closeCanvas();
  input.value = words.slice(0, 6000);
  boxFrom = asked?.from === TYPED ? TYPED : LINK;
  boxVia = boxFrom === LINK ? (NOT_TYPED[asked?.via] && asked.via !== "suggestion" ? asked.via : "link") : "";
  boxGone = 0;
  pending.outside = false; // the box's words are only these now
  pending.skill = "build";
  pending.make = false;
  renderAttach();
  paintLinkBanner();
  autosize();
  input.focus();
  input.setSelectionRange(input.value.length, input.value.length);
  // A photo, a document or a shared file going with the question means no build: the person is told.
  const held = pending.photo ? "the photo" : state.doc ? state.doc.name : state.local?.shared ? state.local.name : "";
  toast(held ? `Your words are in the box with Build it. Take ${held} off first: Domi builds only from your words alone.` : "Your words are back in the box with Build it. Change anything you like, then send.");
}

function renderAll() {
  thread.replaceChildren();
  state.messages.forEach((m, i) => {
    thread.append(m.role === "user" ? userBubble(m, i) : botTurn(m, i).turn);
  });
  setMode();
}

function scrollDown(force) {
  const nearBottom = window.innerHeight + window.scrollY >= document.body.scrollHeight - 260;
  if (force || nearBottom) window.scrollTo({ top: document.body.scrollHeight, behavior: force ? "auto" : "smooth" });
}

// ---------- "Use my rough area" ----------

/** The one control that lets Domi use where the person is (city level, from the connection). Nothing else does. */
function areaButton(then) {
  const b = el("button", "act area", "<span>Use my rough area</span>");
  b.type = "button";
  b.title = "Share your city-level area (from your connection) for this chat only. Not your exact location.";
  b.addEventListener("click", () => {
    areaOk = true;
    toast("Rough area is on for this chat. New chat turns it off.");
    then();
  });
  return b;
}

// ---------- the daily brief card ----------

function briefCard(b) {
  const card = el("div", "brief");
  const w = b.weather;
  const sec = (title, cls) => {
    const s = el("section", cls);
    const h = el("h4");
    h.textContent = title;
    s.append(h);
    card.append(s);
    return s;
  };
  const ws = sec(w?.place ? `Weather · ${w.place}${w.home ? " (Domi's home)" : ""}` : "Weather", "b-weather");
  if (w?.now) {
    const big = el("p", "b-big");
    big.textContent = w.now;
    ws.append(big);
    if (w.next) { const p = el("p"); p.textContent = w.next; ws.append(p); }
    if (w.alert) { const p = el("p", "b-alert"); p.textContent = "⚠ " + w.alert; ws.append(p); }
  } else {
    const p = el("p");
    p.textContent = w?.note || "Weather didn't answer just now.";
    ws.append(p);
  }
  if (w?.home && !privateOn) {
    const p = el("p", "b-area");
    p.append(areaButton(() => refreshBrief(b)));
    ws.append(p);
  }
  const hs = sec("Top headlines", "b-news");
  const ul = el("ul");
  for (const h of b.headlines || []) {
    let href;
    try { href = new URL(h.url).href; } catch { continue; }
    if (!/^https?:/.test(href)) continue;
    const li = el("li");
    const a = el("a");
    a.href = href;
    a.target = "_blank";
    a.rel = "noopener noreferrer nofollow";
    a.textContent = h.title;
    const s = el("small");
    s.textContent = h.source;
    li.append(a, s);
    ul.append(li);
  }
  if (!ul.children.length) ul.append(el("li", "", "The news feeds didn't answer just now."));
  hs.append(ul);
  const rs = sec("California roads", "b-roads");
  for (const r of b.roads || []) {
    const row = el("a", "b-road");
    row.href = r.route === "I-15" ? "https://vegas.dominares.org/" : "https://i5.dominares.org/";
    row.target = "_blank";
    row.rel = "noopener noreferrer";
    const tag = el("b");
    tag.textContent = r.route;
    const t = el("span");
    t.textContent = r.ok ? `${r.count} incidents${r.crashes ? ` · ${r.crashes} crash${r.crashes === 1 ? "" : "es"}` : ""}` : "Live feed didn't answer";
    const app = el("small");
    app.textContent = `${r.ok ? `Chains: ${r.chains || "none"} · ` : ""}${r.app} ›`;
    row.append(tag, t, app);
    rs.append(row);
  }
  return card;
}

/** The brief again, this time with the weather for the person's own rough area (they just tapped the button). */
async function refreshBrief(shown) {
  const msg = state.messages.find((m) => m.brief === shown);
  if (!msg) return;
  try {
    const j = await (await fetch("/api/brief?area=1")).json();
    if (j?.weather) msg.brief = { weather: j.weather, headlines: j.headlines, roads: j.roads };
  } catch { /* the card stays as it was */ }
  save();
  renderAll();
}

async function runBrief() {
  if (controller) return;
  state.messages.push({ role: "user", content: "What's up today?" });
  save();
  renderAll();
  const view = botTurn(null, -1);
  thread.append(view.turn);
  view.status.hidden = false;
  view.status.querySelector(".st").textContent = "Checking weather, headlines and roads…";
  scrollDown(true);
  setBusy(true);
  let msg;
  try {
    const r = await fetch(areaOk ? "/api/brief?area=1" : "/api/brief");
    const j = await r.json();
    msg = { role: "assistant", content: "", brief: { weather: j.weather, headlines: j.headlines, roads: j.roads } };
  } catch {
    msg = { role: "assistant", content: "I couldn't pull today's brief just now. Try again in a minute?", error: true };
  }
  setBusy(false);
  state.messages.push(msg);
  save();
  renderAll();
  scrollDown(true);
}

// ---------- asking ----------

// The chat so far, as it goes with a question (public/js/cleanroom.js historyFor): a question that carried attached
// material says so every time, so web search stays off while the chat holds it.
function apiHistory() {
  return historyFor(state.messages);
}

function setBusy(on) {
  body.classList.toggle("busy", on);
  sendBtn.setAttribute("aria-label", on ? "Stop" : "Send");
  sendBtn.classList.toggle("stop", on);
}

/**
 * Asks a question. `from`: where its words came from (TYPED only when the person typed or said every one of them;
 * anything else is LINK, the default). Words that weren't typed are sent as the banner showed them: with every
 * character that draws nothing taken out (public/js/cleanroom.js linkText). The message is made by
 * public/js/cleanroom.js makeQuestion: a build (Build it armed, or words that ask for an app or a diagram, the same
 * words the server reads) goes from the clean room, and a message that carries attached material never is one.
 */
async function ask(text, { from = LINK, via = "" } = {}) {
  text = from === TYPED ? String(text || "").trim() : linkText(text);
  if (controller) return null;
  if (!text && !pending.photo) return null;
  if (!text) text = pending.skill === "caption" ? "Caption this." : "What's in this photo?";
  const m = makeQuestion(text, {
    from,
    via,
    photo: pending.photo,
    doc: state.doc ? state.doc.name : state.local?.shared ? `${state.local.name}: column names + first ${sampleCount()} rows only` : "",
    skill: pending.skill,
    make: pending.make,
    outside: pending.outside,
  });
  state.messages.push(m);
  clearPending();
  save();
  renderAll();
  return answer();
}

async function regenerate(opts = {}) {
  if (controller) return;
  const last = state.messages[state.messages.length - 1];
  if (last && last.role === "assistant") state.messages.pop();
  save();
  renderAll();
  const msg = await answer(opts);
  if (msg?.strongOff) toast("The stronger model is resting just now (it's busy, or today's budget is nearly used), so Gemma answered.");
}

/**
 * The photo that goes with this turn: the user's own, or (for follow-ups) Domi's last picture with
 * the words it was drawn from (Domi checks an edit against them).
 */
function photoForTurn() {
  const n = state.messages.length;
  const u = state.messages[n - 1];
  if (u?.photo) return { src: u.photo, prompt: "" };
  const prev = state.messages[n - 2];
  if (prev?.role === "assistant" && prev.image?.src) return { src: prev.image.src, prompt: prev.image.prompt || "" };
  return null;
}

/**
 * The request for the newest question (public/js/cleanroom.js requestBody): a build goes from the clean room, the
 * question alone; anything else with the chat so far and what goes with it.
 */
function bodyFor(u, opts) {
  return requestBody(u, {
    history: apiHistory(),
    straight: state.straight,
    think: state.think,
    // The browser's time zone says roughly where a person is: a Private session leaves it out (Pacific time is used).
    tz: privateOn ? "" : Intl.DateTimeFormat().resolvedOptions().timeZone,
    area: areaOk && !privateOn,
    // Memory notes (only if the person turned Memory on, and never in a Private session) go with this question only.
    notes: notesToSend({ privateOn }),
    photo: photoForTurn(),
    // A file opened on this device: Domi gets its column names and first rows, and only once the person said so.
    doc: state.doc ? { name: state.doc.name, text: state.doc.text } : state.local?.shared ? { name: state.local.name, text: state.local.summary } : null,
    brain: opts.brain,
  });
}

async function answer(opts = {}) {
  const u = state.messages[state.messages.length - 1];
  const msg = { role: "assistant", content: "", sources: [] };
  // A build goes from the clean room: the question alone (public/js/cleanroom.js).
  const clean = sendsClean(u);
  if (state.think && !u.make && !u.photo && !clean) msg.think = true;
  const view = botTurn(null, -1);
  if (clean) view.who.textContent = "Domi · building it";
  else if (msg.think) view.who.textContent = "Domi · thinking harder";
  thread.append(view.turn);
  view.status.hidden = false;
  view.status.querySelector(".st").textContent = u.make ? "Painting…" : u.photo ? "Looking at your photo…" : "Thinking…";
  view.md.classList.add("cursor");
  scrollDown(true);
  setBusy(true);
  controller = new AbortController();
  let raf = 0;
  const paint = () => {
    raf = 0;
    view.md.hidden = false;
    view.md.innerHTML = renderMarkdown(msg.content);
    scrollDown(false);
  };
  let reqBody = bodyFor(u, opts);
  if (privateOn) reqBody = padded(reqBody);
  try {
    await streamChat(reqBody, msg, {
      onPaint: () => {
        view.status.hidden = true;
        if (!raf) raf = requestAnimationFrame(paint);
      },
      onStatus: (t) => {
        view.status.hidden = false;
        view.status.querySelector(".st").textContent = t;
      },
      onSources: (s) => renderSources(view.sources, s),
      onImage: (img) => {
        view.media.replaceChildren();
        const fig = imageFigure(img);
        if (fig) view.media.append(fig);
        scrollDown(true);
      },
    }, controller.signal);
  } catch (e) {
    if (e?.name === "AbortError") {
      msg.content = msg.content || "(stopped)";
    } else if (!msg.content) {
      msg.content = "I couldn't reach my brain just now. Check your connection and try again?";
      msg.error = true;
    }
  } finally {
    if (raf) cancelAnimationFrame(raf);
    controller = null;
    setBusy(false);
  }
  if (!msg.content && !msg.image) { msg.content = "Hmm, I came up empty. Try again?"; msg.error = true; }
  // Every answer says whether Canvas is resting (one a model wrote without saying so: it is on again).
  if (msg.canvas === "resting" && !canvasResting) {
    canvasResting = true;
    renderAttach();
    paintCanvasState();
  } else if (canvasResting && msg.model && !msg.error && msg.canvas !== "resting") {
    canvasResting = false;
    renderAttach();
    paintCanvasState();
  }
  if (msg.model && !msg.error && msg.canvas !== "resting") canvasHeard = true;
  state.messages.push(msg);
  save();
  renderAll();
  scrollDown(false);
  return msg;
}

/**
 * A result worked out on this device goes into the ask box only when the person taps for it; it is never sent by
 * itself. It can carry a file's own words or anything the code printed, so the message it goes in is attached
 * material: it is never built (the marker in its words says so to the page and to the server, however the words
 * come back), and any code in its answer is shown as text only.
 */
function useResult(text) {
  pending.outside = true;
  input.value = `${input.value ? `${input.value}\n` : ""}${DEVICE_RESULT}\n${text}`.slice(0, 6000);
  autosize();
  paintLinkBanner();
  input.focus();
}

function newChat() {
  closeCanvas();
  if (controller) controller.abort();
  controller = null;
  stopSpeaking();
  setBusy(false);
  state.messages = [];
  state.doc = null;
  state.local = null;
  areaOk = false;
  clearPending();
  save();
  renderAll();
  input.value = "";
  boxFrom = TYPED;
  boxVia = "";
  paintLinkBanner();
  autosize();
  input.focus();
  window.scrollTo({ top: 0 });
}

function autosize() {
  input.style.height = "auto";
  input.style.height = Math.min(input.scrollHeight, 200) + "px";
}

// ---------- a question from a link, shown in full ----------

// Over the ask box while it holds words from a link (the address, a paste, a drop): the question as it will be sent
// (linkText: nothing in it that draws nothing), every line in full, a run of empty lines marked, how many lines it
// has and how many invisible characters came out, so nothing in the question is out of sight. Where it is longer
// than the banner's box, "Show all" lets the banner grow to the whole text. Made here where an earlier page has none.
const linkBanner = $("#fromLink") || (() => {
  const d = el("div", "from-link");
  d.id = "fromLink";
  d.hidden = true;
  attach.before(d);
  return d;
})();
linkBanner.setAttribute("role", "region");
linkBanner.setAttribute("aria-label", "A question that wasn't typed here, in full");

let linkAll = false; // "Show all": the banner shows the whole question, however long
// The banner's first words, by where the words came from.
const FROM_HEAD = {
  link: "This question came from a link.",
  paste: "You pasted this question in.",
  undo: "Undo put these words back in the box.",
  restore: "Your browser put these words back in the box.",
};

function paintLinkBanner() {
  const shown = boxFrom === LINK ? linkText(input.value) : "";
  const on = !!shown;
  if (boxFrom !== LINK) boxGone = 0;
  linkBanner.hidden = !on;
  body.classList.toggle("has-link", on);
  if (!on) linkAll = false;
  linkBanner.classList.toggle("fl-all", on && linkAll);
  body.classList.toggle("link-all", on && linkAll);
  if (!on) return void linkBanner.replaceChildren();
  const lines = linkLines(shown);
  const count = shown.split("\n").length;
  const gone = boxGone + invisibleCount(input.value);
  const head = el("p", "fl-head");
  const b = el("b");
  b.textContent = FROM_HEAD[boxVia] || FROM_HEAD.link;
  const facts = el("span", "fl-facts");
  facts.textContent = [count > 1 ? ` ${count} lines.` : "", gone ? ` ${gone} invisible character${gone === 1 ? " was" : "s were"} taken out.` : ""].join("");
  const sm = el("span");
  sm.textContent = " Read all of it before you send it. Nothing Domi builds from it runs until you tap Open.";
  head.append(b, facts, sm);
  const clear = el("button", "icon-btn fl-x", ICON.x);
  clear.type = "button";
  clear.setAttribute("aria-label", "Clear this question");
  clear.addEventListener("click", () => {
    input.value = "";
    boxFrom = TYPED;
    boxVia = "";
    paintLinkBanner();
    autosize();
    input.focus();
  });
  const text = el("div", "fl-text");
  text.tabIndex = 0;
  text.setAttribute("aria-label", "The whole question");
  for (const l of lines) {
    const p = el("p", l.empty ? "fl-empty" : "");
    p.textContent = l.text;
    text.append(p);
  }
  linkBanner.replaceChildren(head, clear, text);
  // Longer than its box: one tap shows the whole question (and the dock stops sticking, so all of it can be scrolled
  // to). The box says there is more until then.
  if (linkAll || text.scrollHeight > text.clientHeight + 2) {
    const more = el("button", "act fl-more");
    more.type = "button";
    more.setAttribute("aria-expanded", String(linkAll));
    more.innerHTML = "<span></span>";
    more.querySelector("span").textContent = linkAll ? "Show less" : count > 1 ? `Show all ${count} lines` : "Show all of it";
    more.addEventListener("click", () => {
      linkAll = !linkAll;
      paintLinkBanner();
      linkBanner.querySelector(".fl-more")?.focus({ preventScroll: true });
      if (linkAll) linkBanner.scrollIntoView({ block: "start" });
    });
    text.classList.toggle("fl-cut", !linkAll);
    linkBanner.append(more);
  }
}

// The banner's room changes with the screen (a phone turned on its side, a window made shorter): it is laid out again,
// so a question longer than its box always says so and offers Show all. The focus stays where it was in it.
let bannerFrame = 0;
window.addEventListener("resize", () => {
  if (linkBanner.hidden || bannerFrame) return;
  bannerFrame = requestAnimationFrame(() => {
    bannerFrame = 0;
    if (linkBanner.hidden) return;
    const had = linkBanner.contains(document.activeElement) ? String(document.activeElement.className).split(" ").pop() : "";
    paintLinkBanner();
    if (had) linkBanner.querySelector(`.${had}`)?.focus({ preventScroll: true });
  });
});

// ---------- attachments, tools menu ----------

function pill(html, onRemove, cls = "") {
  const p = el("span", "pill " + cls, html);
  const x = el("button", "pill-x", ICON.x);
  x.type = "button";
  x.setAttribute("aria-label", "Remove");
  x.addEventListener("click", onRemove);
  p.append(x);
  return p;
}

// ---------- the home page while Canvas rests ----------
// With CANVAS_RUN off nothing Domi builds opens or runs, so the home page promises nothing that runs: its line says what
// is new and still works (charts drawn by this page's own code), the two chips that would build an app step aside
// (body.canvas-resting, public/css/domi.css), and the + menu's Build it says it gives code to read.
const eyebrow = $(".hero .eyebrow");
const eyebrowOn = eyebrow ? [...eyebrow.childNodes].map((n) => n.cloneNode(true)) : [];
const buildLine = $('#menu [data-act="build"] small');
const buildLineOn = buildLine?.textContent || "";
const EYEBROW_RESTING = "Charts drawn on your device";
function paintCanvasState() {
  document.body.classList.toggle("canvas-resting", canvasResting);
  if (eyebrow) {
    if (canvasResting) eyebrow.replaceChildren(el("b", "", "New"), document.createTextNode(` ${EYEBROW_RESTING}`));
    else eyebrow.replaceChildren(...eyebrowOn.map((n) => n.cloneNode(true)));
  }
  if (buildLine) buildLine.textContent = canvasResting ? "Canvas is resting: you get the code to read" : buildLineOn;
}

function renderAttach() {
  attach.replaceChildren();
  if (pending.photo) {
    const p = pill("<span>Photo</span>", () => { pending.photo = null; renderAttach(); }, "photo");
    const im = el("img");
    im.src = pending.photo;
    im.alt = "Photo to send";
    p.prepend(im);
    attach.append(p);
  }
  if (state.doc) {
    const p = pill(`${ICON.doc}<span></span>`, () => { state.doc = null; save(); renderAttach(); });
    p.querySelector("span").textContent = `${state.doc.name}${state.doc.truncated ? " (first part)" : ""}`;
    attach.append(p);
  }
  if (state.local) {
    const l = state.local;
    const p = pill("", () => { state.local = null; closeCanvas(); renderAttach(); renderAll(); });
    const open = el("button", "pill-open");
    open.type = "button";
    open.textContent = `${l.name} · ${l.shared ? `Domi sees columns + ${sampleCount()} rows` : "on this device only"}`;
    open.title = "Open it in the canvas";
    open.addEventListener("click", () => showLocal(open));
    p.prepend(open);
    p.classList.add("local");
    attach.append(p);
  }
  if (pending.make) attach.append(pill("<span>✦ Make an image</span>", () => { pending.make = false; renderAttach(); }, "mode"));
  if (pending.skill) attach.append(pill(`<span>${escapeHtml(SKILL_UI[pending.skill].label)}</span>`, () => { pending.skill = ""; renderAttach(); }, "mode"));
  attach.hidden = !attach.children.length;
  body.classList.toggle("has-attach", !attach.hidden);
  const hint = pending.make ? (pending.photo ? HINTS.makePhoto : HINTS.make)
    : pending.skill === "build" && canvasResting ? BUILD_RESTING
    : pending.skill ? SKILL_UI[pending.skill]
    : pending.photo ? HINTS.photo
    : state.doc ? { full: `Ask about ${state.doc.name}`, short: "Ask about it" }
    : state.local ? { full: state.local.shared ? `Ask about ${state.local.name}` : "Ask Domi anything", short: state.local.shared ? "Ask about it" : "Ask Domi" }
    : HINTS.plain;
  setHint(input, hint.full, hint.short, (fits) => {
    hintLine.textContent = fits ? "" : hint.more || "";
    hintLine.hidden = !hintLine.textContent;
  });
}

function clearPending() {
  pending.photo = null;
  pending.skill = "";
  pending.make = false;
  pending.outside = false;
  renderAttach();
}

function openMenu(open) {
  menu.hidden = !open;
  plus.setAttribute("aria-expanded", String(open));
  plus.classList.toggle("on", open);
  fitMenu();
  if (open) menu.querySelector("button")?.focus();
}

// In a chat the menu opens upwards from the ask box. On a short screen (a phone on its side) there is less room
// between the top bar and the box than the menu is tall, and its first lines were out of reach above the screen.
// There it takes the room there is and scrolls. Where it fits nothing is set, and it is as it always was.
function fitMenu() {
  menu.style.maxHeight = "";
  menu.style.overflowY = "";
  if (menu.hidden || !body.classList.contains("chatting")) return; // before the first message it hangs below the box and the page scrolls
  const room = menu.getBoundingClientRect().bottom - topBar.getBoundingClientRect().bottom - 8;
  if (menu.offsetHeight <= room) return;
  menu.style.maxHeight = `${Math.max(room, 96)}px`;
  menu.style.overflowY = "auto";
}

async function doAction(act) {
  openMenu(false);
  if (act === "photo") return photoIn.click();
  if (act === "doc") return docIn.click();
  if (act === "data") return dataIn.click();
  if (act === "brief") return runBrief();
  if (act === "export") {
    // Made here, in the browser, from what this tab holds: nothing is asked of the server.
    if (!state.messages.length) return toast("Nothing to save yet. Ask something first.");
    download(`domi-chat-${new Date().toLocaleDateString("en-CA")}.md`, chatMarkdown(state.messages, { brief: briefText }), "text/markdown");
    return toast("Saved as a Markdown file. It was made on this device.");
  }
  if (act === "own") return openOwn();
  if (act === "forget") {
    // The same as New chat, by the name people look for: the tab's history, any photo or document, and the
    // rough-area switch are all cleared. Nothing was kept on the server to begin with.
    newChat();
    return toast("Forgotten. This chat is gone from this tab.");
  }
  if (act === "image") { pending.make = true; pending.skill = ""; }
  else if (SKILL_UI[act]) { pending.skill = act; pending.make = false; if (act === "caption" && !pending.photo) photoIn.click(); }
  renderAttach();
  input.focus();
}

photoIn.addEventListener("change", async () => {
  const f = photoIn.files?.[0];
  photoIn.value = "";
  if (!f) return;
  try {
    pending.photo = await downscalePhoto(f);
    renderAttach();
    input.focus();
  } catch (e) { toast(e.message || "Couldn't open that photo."); }
});

docIn.addEventListener("change", async () => {
  const f = docIn.files?.[0];
  docIn.value = "";
  if (!f) return;
  toast(`Reading ${f.name}…`);
  try {
    const d = await readDocument(f);
    state.doc = { name: d.name, text: d.text, truncated: d.truncated };
    if (state.local) state.local.shared = false;
    save();
    renderAttach();
    toast(`Got it: ${d.name}. Ask me anything about it.`);
    input.focus();
  } catch (e) { toast(e.message); }
});

// ---------- a file opened on this device ----------

const sampleCount = () => Math.min(SAMPLE_ROWS, state.local?.table.rows.length ?? SAMPLE_ROWS);

/** Shows the file that is open on this device in the canvas, with what Domi has seen of it (nothing, until asked). */
function showLocal(from) {
  const l = state.local;
  if (!l) return;
  l.item ||= {
    kind: "file", title: l.name, columns: l.table.columns, rows: l.table.rows, total: l.table.total, cut: l.table.cut, note: l.table.note,
    sample: sampleCount(), summary: l.summary,
    onShare: (on) => {
      l.shared = on;
      if (on) state.doc = null;
      renderAttach();
      toast(on ? `With your next question Domi gets the column names and the first ${sampleCount()} rows. Nothing else.` : "Sharing is off. Domi sees nothing of this file.");
    },
  };
  l.item.shared = l.shared;
  openCanvas(l.item, from);
}

/** Reads a CSV, JSON or text file in this browser. It is not uploaded: no request is made here at all. */
async function openLocal(f) {
  try {
    const { name, table } = await readLocalFile(f);
    state.local = { name, table, shared: false, summary: summaryForDomi(name, table), item: null };
    renderAttach();
    renderAll(); // a run block's notice now names this file (it gets the rows only then: public/js/canvas.js runBlock)
    showLocal(plus);
    toast(`${name} is open on this device. It was not uploaded.`);
  } catch (e) { toast(e.message || "I couldn't open that file."); }
}

dataIn.addEventListener("change", () => {
  const f = dataIn.files?.[0];
  dataIn.value = "";
  if (f) openLocal(f);
});

// ---------- Privacy and memory ----------

const privChip = $("#privChip") || (() => {
  const b = el("button", "priv-chip");
  b.type = "button";
  b.id = "privChip";
  b.hidden = true;
  form.before(b);
  return b;
})();

function paintPrivate() {
  body.classList.toggle("private", privateOn);
  const mem = readMemory();
  privChip.hidden = !privateOn && !mem.on;
  privChip.innerHTML = `${ICON.lock || ""}<span></span>`;
  privChip.querySelector("span").textContent = privateOn ? "Private session · nothing saved in this browser" : "Memory on · your notes stay on this device";
  privChip.setAttribute("aria-label", `${privChip.querySelector("span").textContent}. Open Privacy and memory`);
}

function setPrivate(on) {
  privateOn = !!on;
  if (privateOn) {
    areaOk = false;
    try { sessionStorage.removeItem(KEY); } catch { /* blocked */ }
    history.replaceState(null, "", "/#private");
  } else {
    history.replaceState(null, "", "/");
    save();
  }
  paintPrivate();
  renderAll();
}

function openOwn() {
  openOwnSheet({
    privateOn,
    onPrivate: setPrivate,
    onErased: () => newChat(), // (the sheet erases the browser's storage after this, so nothing is written back)
    messages: () => state.messages.length,
    onClose: () => { paintPrivate(); input.focus(); },
  });
}
privChip.addEventListener("click", openOwn);

// ---------- talking ----------

const mic = $("#mic");
let dictation = null;

async function toggleDictation() {
  if (dictation) { dictation.stop(); return; }
  if (!canRecord()) return toast("This browser can't record audio.");
  try {
    dictation = await record({ autoStop: true, maxMs: 60000 });
  } catch {
    return toast("I need microphone permission to listen.");
  }
  mic.classList.add("rec");
  mic.setAttribute("aria-label", "Stop listening");
  const blob = await dictation.done;
  dictation = null;
  mic.classList.remove("rec");
  mic.setAttribute("aria-label", "Talk instead of typing");
  if (!blob) return toast("I didn't hear anything.");
  mic.classList.add("busy");
  try {
    const { text } = await transcribe(blob);
    if (text) {
      input.value = (input.value ? input.value + " " : "") + text;
      autosize();
      input.focus();
    } else toast("I didn't catch that. Try again?");
  } catch (e) { toast(e.message); }
  mic.classList.remove("busy");
}

// Hands-free voice mode: listen -> answer -> speak -> listen again.
const vUI = $("#voiceUI");
const vState = $("#vstate");
const vSaid = $("#vsaid");
const vOrb = $("#vorb");
let voiceOn = false;
let voiceRec = null;

function vSet(name, text) {
  vUI.dataset.state = name;
  vState.textContent = text;
}

async function voiceLoop() {
  while (voiceOn) {
    vSet("listening", "Listening…");
    try {
      voiceRec = await record({ autoStop: true, maxMs: 30000, onLevel: (l) => vOrb.style.setProperty("--lvl", l.toFixed(3)) });
    } catch {
      vSet("idle", "I need microphone permission for voice mode.");
      voiceOn = false;
      return;
    }
    const blob = await voiceRec.done;
    voiceRec = null;
    vOrb.style.setProperty("--lvl", "0");
    if (!voiceOn) return;
    if (!blob) { vSet("idle", "I didn't hear anything. Tap the D to try again."); voiceOn = false; return; }
    vSet("thinking", "Got it…");
    let heard;
    try { heard = await transcribe(blob); } catch (e) { vSet("idle", e.message); voiceOn = false; return; }
    if (!voiceOn) return;
    if (!heard.text) { vSet("listening", "Didn't catch that. Go again."); continue; }
    vSaid.textContent = `“${heard.text}”`;
    vSet("thinking", "Thinking…");
    const msg = await ask(heard.text, { from: TYPED }); // the person's own spoken words
    if (!voiceOn || !msg) return;
    // Domi only reads out answers it wrote (the server checks), so an error is shown, not spoken.
    if (msg.error || !msg.content) { vSet("idle", msg.content || "Hmm, I came up empty. Tap the D to try again."); voiceOn = false; return; }
    vSet("speaking", "Speaking…");
    try { await speak(msg.content, { lang: heard.language === "es" || looksSpanish(msg.content) ? "es" : "en" }); } catch (e) { toast(e.message); }
  }
}

function startVoice() {
  if (!canRecord()) return toast("This browser can't record audio.");
  voiceOn = true;
  vUI.hidden = false;
  body.classList.add("voicing");
  vSaid.textContent = "";
  voiceLoop();
}

function endVoice() {
  voiceOn = false;
  voiceRec?.stop();
  stopSpeaking();
  vUI.hidden = true;
  body.classList.remove("voicing");
}

vOrb.addEventListener("click", () => {
  if (vUI.dataset.state === "listening") voiceRec?.stop();
  else if (vUI.dataset.state === "speaking") stopSpeaking();
  else if (!voiceOn) { voiceOn = true; voiceLoop(); }
});
$("#vtap").addEventListener("click", () => voiceRec?.stop());
$("#vend").addEventListener("click", endVoice);

// ---------- wire up ----------

const straightBox = $("#straight");
const thinkBox = $("#think");
straightBox.checked = state.straight;
thinkBox.checked = state.think;
straightBox.addEventListener("change", () => { state.straight = straightBox.checked; save(); });
thinkBox.addEventListener("change", () => { state.think = thinkBox.checked; save(); if (state.think) toast("Think harder is on: slower, sharper answers."); });
$("#newchat").addEventListener("click", newChat);
plus.addEventListener("click", () => openMenu(menu.hidden));
menu.querySelectorAll("button[data-act]").forEach((b) => b.addEventListener("click", () => doAction(b.dataset.act)));
document.addEventListener("click", (e) => { if (!menu.hidden && !menu.contains(e.target) && !plus.contains(e.target)) openMenu(false); });
window.addEventListener("resize", fitMenu);
// The room also changes when the dock does while the menu is open (the line under the box wraps once a font
// arrives, a pill is added): the menu is fitted again.
if (window.ResizeObserver) new ResizeObserver(() => { if (!menu.hidden) fitMenu(); }).observe($("#dock"));
mic.addEventListener("click", toggleDictation);
$("#voice").addEventListener("click", startVoice);
form.addEventListener("submit", (e) => {
  e.preventDefault();
  if (controller) { controller.abort(); return; }
  const t = input.value;
  const from = boxFrom;
  const via = boxVia;
  input.value = "";
  boxFrom = TYPED;
  boxVia = "";
  paintLinkBanner();
  autosize();
  ask(t, { from, via });
});
// Typing keeps the words typed; anything else (a paste, a drop, Undo, Redo) makes them "not typed" (cleanroom.js
// afterInput) until the box is emptied. (A result from the device that Undo brings back says so in its words.)
input.addEventListener("input", (e) => {
  touched = true;
  const next = afterInput({ from: boxFrom, via: boxVia }, e.inputType, input.value);
  boxFrom = next.from;
  boxVia = next.via;
  if (!input.value) pending.outside = false;
  paintLinkBanner();
  autosize();
});
sendOnEnter(input, () => { if (!controller) form.requestSubmit(); });
input.addEventListener("keydown", () => { touched = true; });
input.addEventListener("drop", (e) => { if (e.dataTransfer?.types?.includes("text/plain")) { if (boxFrom === TYPED) boxVia = "paste"; boxFrom = LINK; } });
input.addEventListener("paste", async (e) => {
  if (e.clipboardData?.types?.includes("text/plain")) { if (boxFrom === TYPED) boxVia = "paste"; boxFrom = LINK; }
  const f = [...(e.clipboardData?.files || [])].find((x) => x.type.startsWith("image/"));
  if (!f) return;
  e.preventDefault();
  try { pending.photo = await downscalePhoto(f); renderAttach(); } catch (err) { toast(err.message); }
});
document.addEventListener("keydown", (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
    e.preventDefault();
    newChat();
  } else if (e.key === "Escape") {
    if (!vUI.hidden) endVoice();
    else if (!menu.hidden) openMenu(false);
    else if (closeCanvas()) { /* the canvas was open: Esc closed it */ }
    else if (controller) controller.abort();
    else stopSpeaking();
  } else if (e.key === "/" && !/INPUT|TEXTAREA/.test(document.activeElement?.tagName || "")) {
    e.preventDefault();
    input.focus();
  }
});
document.querySelectorAll("#chips .chip").forEach((a) => {
  a.addEventListener("click", (e) => {
    if (a.dataset.act) { e.preventDefault(); doAction(a.dataset.act); return; }
    // The page's own question chips (/#q=...; an earlier build's page has /?q=...): a tap asks it.
    const href = a.getAttribute("href") || "";
    if (href.startsWith("/#q=") || href.startsWith("/?q=")) {
      e.preventDefault();
      // A chip that shows the canvas off asks with its skill ("Build it") already set. A suggestion is not typed
      // words (its answer's links are checked); what Domi builds from it, like anything it builds, waits for a tap.
      if (a.dataset.skill && SKILL_UI[a.dataset.skill]) { pending.skill = a.dataset.skill; pending.make = false; }
      ask(new URLSearchParams(href.slice(2)).get("q"), { from: LINK, via: "suggestion" });
    }
  });
});
// Drop a photo or document anywhere on the page.
document.addEventListener("dragover", (e) => { if (e.dataTransfer?.types?.includes("Files")) e.preventDefault(); });
document.addEventListener("drop", async (e) => {
  const f = e.dataTransfer?.files?.[0];
  if (!f) return;
  e.preventDefault();
  if (f.type.startsWith("image/")) {
    try { pending.photo = await downscalePhoto(f); renderAttach(); } catch (err) { toast(err.message); }
  } else if (isLocalFile(f.name)) {
    // A CSV, JSON or text file dropped on the page is opened on this device and never uploaded.
    // ("Add a document" in the + menu still sends a file to Domi to read, as it says.)
    openLocal(f);
  } else {
    try {
      const d = await readDocument(f);
      state.doc = { name: d.name, text: d.text, truncated: d.truncated };
      save();
      renderAttach();
    } catch (err) { toast(err.message); }
  }
});
if (!canRecord()) { mic.hidden = true; $("#voice").hidden = true; }

renderAll();
renderAttach();
if (state.messages.length) scrollDown(true);

// Words already in the box as the page starts were put there by the browser, not typed: going Back to this page (a
// browser fills a form in again), or a tab brought back. They are shown in full like a link's, and are not typed.
function restoredWords() {
  if (!input.value) return;
  const words = linkText(input.value).slice(0, 6000);
  boxGone = invisibleCount(input.value);
  input.value = words;
  boxFrom = LINK;
  boxVia = "restore";
  paintLinkBanner();
  autosize();
}
restoredWords();
// A browser that fills the box in a little later: the same, as long as the person hasn't touched the box yet. (A page
// kept whole by the browser and shown again keeps what it knew.)
window.addEventListener("pageshow", (e) => { if (!e.persisted && !touched && input.value && boxFrom === TYPED && !controller) restoredWords(); });

// A question in the address only FILLS the box and waits for the person to press send. A link must never
// spend from a visitor's address on its own, or put words in Domi's mouth on Domi's own page.
// The question rides behind the "#" (/#q=...), the part of an address a browser keeps to itself: it is never
// sent to our server or to the network on the way. An older link (/?q=...) is moved there by the server before
// this page loads; one that still arrives in the query is read the same way. The address bar is cleaned either way.
function questionInAddress() {
  const fromHash = new URLSearchParams(location.hash.slice(1)).get("q");
  const fromQuery = new URLSearchParams(location.search).get("q");
  const q = fromHash ?? fromQuery;
  if (q == null) return false;
  history.replaceState(null, "", "/");
  // A Private session keeps its own mark (#private) in the address, and nothing else.
  if (privateOn) history.replaceState(null, "", "/#private");
  // From a link: shown in full over the box (every line, the empty ones marked, nothing that draws nothing: linkText),
  // and, like anything Domi builds, what it builds from it waits for a tap (public/js/cleanroom.js). Nothing to see:
  // nothing goes in.
  const words = linkText(q).slice(0, 6000);
  if (!words) return false;
  input.value = words;
  boxFrom = LINK;
  boxVia = "link";
  boxGone = invisibleCount(q);
  paintLinkBanner();
  autosize();
  input.focus({ preventScroll: true });
  input.setSelectionRange(input.value.length, input.value.length);
  // The whole question and the send button on screen together (on the first screen the dock sits under the hero).
  requestAnimationFrame(() => $("#dock")?.scrollIntoView({ block: "end" }));
  return true;
}
// A link to /#q=... opened while this page is already showing changes only the fragment: no reload.
// A link to /#private opened while the page is showing turns the Private session on (first, so the address is
// cleaned to /#private, not to /).
window.addEventListener("hashchange", () => { if (isPrivateAddress() && !privateOn) setPrivate(true); });
window.addEventListener("hashchange", questionInAddress);
paintPrivate();
if (!questionInAddress() && !state.messages.length) input.focus({ preventScroll: true });

// Let people know up front when the daily budget is spent, and when Canvas is resting. Past any cache (the answer is
// sent with max-age=30): a reload just after the switch must not hear an old "on".
fetch("/api/budget", { cache: "no-store" }).then((r) => r.json()).then((b) => {
  if (b && b.open === false) {
    note.textContent = b.backup === true
      ? "Domi's main brain is resting until midnight Pacific. Its backup is answering plain questions, a bit slower."
      : "Domi's tapped out for today and back at midnight Pacific.";
    note.classList.add("warn");
  }
  if (b?.canvas === "resting" && !canvasResting) {
    canvasResting = true;
    renderAttach();
    paintCanvasState();
    renderAll();
  } else if (b?.canvas === "on" && !canvasHeard) {
    canvasHeard = true;
    renderAll(); // answers kept from an earlier page get their Open and Run back
  }
}).catch(() => {});
