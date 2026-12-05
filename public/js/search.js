// Search the web, privately: the chat page turns into a search page (the "morph"). From "Search the web" in the
// + menu or the chip on the home screen: one box, Web / News / Images / Videos, a clean list of results (pictures
// and videos as a grid) and, for a web search, Domi's short answer above the list, citing it [1].
//
// What it asks and of whom: one POST to Domi's own /api/search with the words in its body (never in an address),
// the kind, and the browser's time zone (not in a Private session, which pads the body like a chat). Domi's server
// asks our own search server, which asks Brave. The results' pictures come back inside Domi's own answer as data:
// addresses, so this page loads nothing from any other host, search.dominares.org included. A result opens only
// when it is tapped (a new tab, no referrer). Nothing is written to this browser.
//
// This file makes everything it needs (the menu line, the chip, the page), so app.js and the page's HTML only
// load it; a page of an earlier build that gets this script has Search too.
import { $, el, readEvents, proofFrom, proofLine, byLine, copyButton, reportButton, setHint } from "./ui.js";
import { renderMarkdown } from "./markdown.js";
import { isPrivateAddress, padded } from "./device.js";

export const KINDS = [["web", "Web"], ["news", "News"], ["images", "Images"], ["videos", "Videos"]];
const GLASS = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.2" fill="none" stroke="currentColor" stroke-width="2"/><path d="M15.3 15.3 20 20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>';
const BACK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const GO = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
/** The only picture addresses this page ever shows: data: images that came in Domi's own answer. */
export const PICTURE = /^data:image\/(?:jpeg|png|webp|gif|avif);base64,[A-Za-z0-9+/]+={0,2}$/;

/** A result's link, or null: http(s) only. */
export function resultHref(url) {
  try {
    const u = new URL(String(url));
    return u.protocol === "https:" || u.protocol === "http:" ? u.href : null;
  } catch {
    return null;
  }
}

const body = document.body;
let kind = "web";
let controller = null;
let opener = null;
let shown = null; // what the page shows now: { q, kind, items, answer }

// ---------- the page ----------

const view = el("section", "search");
view.id = "search";
view.hidden = true;
view.setAttribute("aria-labelledby", "sTitle");
view.innerHTML = `
  <div class="s-head">
    <button class="btn btn-ghost s-back" type="button" aria-label="Back to the chat">${BACK}<span>Chat</span></button>
    <h2 class="s-title" id="sTitle">Search the web</h2>
    <span class="s-pill">Private</span>
  </div>
  <form class="s-form" role="search" novalidate>
    <div class="s-box">
      <span class="s-glass">${GLASS}</span>
      <label class="sr" for="sq">Search the web, privately</label>
      <input id="sq" type="search" maxlength="400" enterkeyhint="search" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" dir="auto" placeholder="Search the web">
      <button class="send s-go" type="submit" aria-label="Search">${GO}</button>
    </div>
  </form>
  <div class="s-kinds" role="group" aria-label="What to search">${KINDS.map(([k, label]) => `<button type="button" data-kind="${k}" aria-pressed="${k === "web"}">${label}</button>`).join("")}</div>
  <p class="s-how">Your words go to our own search server, which asks Brave. Brave sees our server, not you. <a href="/privacy#search">How it works</a></p>
  <p class="s-status" role="status" aria-live="polite"></p>
  <p class="sr s-said" role="status" aria-live="polite" aria-atomic="true"></p>
  <section class="s-answer" aria-label="Domi's short answer" hidden>
    <div class="who">Domi</div>
    <div class="status" hidden><span class="dots"><i></i><i></i><i></i></span><span class="st"></span></div>
    <div class="md"></div>
    <p class="proof" hidden></p>
    <p class="by" hidden></p>
    <div class="acts" hidden></div>
  </section>
  <ol class="s-list" aria-label="Results" hidden></ol>
  <ul class="s-grid" aria-label="Results" hidden></ul>
  <p class="s-foot" hidden></p>`;

const form = view.querySelector(".s-form");
const box = view.querySelector("#sq");
const statusLine = view.querySelector(".s-status");
// What a screen reader hears besides the status line: a refusal, a failure, a note in place of the short answer, the
// care reply, and the short answer itself (the status line says only what is happening and how many were found).
const said = view.querySelector(".s-said");
const card = view.querySelector(".s-answer");
const cardStatus = card.querySelector(".status");
const cardMd = card.querySelector(".md");
const cardProof = card.querySelector(".proof");
const cardBy = card.querySelector(".by");
const cardActs = card.querySelector(".acts");
const list = view.querySelector(".s-list");
const grid = view.querySelector(".s-grid");
const foot = view.querySelector(".s-foot");

function mount() {
  if (view.isConnected) return;
  const after = $("#thread") || $("#hero");
  if (after) after.after(view);
  else ($("main") || body).prepend(view);
}

// ---------- the doors: a line in the + menu and a chip on the home screen ----------

const menu = $("#menu");
const plus = $("#plus");
function closeMenu() {
  if (!menu) return;
  menu.hidden = true;
  menu.style.maxHeight = "";
  menu.style.overflowY = "";
  plus?.setAttribute("aria-expanded", "false");
  plus?.classList.remove("on");
}
if (menu && !menu.querySelector("[data-search]")) {
  const line = el("button", "", `<i>${GLASS}</i><span><b>Search the web</b><small>Private: Brave results, asked by our server</small></span>`);
  line.type = "button";
  line.setAttribute("role", "menuitem");
  line.dataset.search = "open";
  const brief = menu.querySelector('[data-act="brief"]');
  if (brief) brief.after(line);
  else menu.append(line);
  line.addEventListener("click", () => { closeMenu(); openSearch(); });
}
const chips = $("#chips");
if (chips && !chips.querySelector("[data-search]")) {
  const chip = el("button", "chip s-chip", `<span>${GLASS}</span>Web search`);
  chip.type = "button";
  chip.dataset.search = "open";
  const study = chips.querySelector('a[href="/study"]');
  if (study) study.before(chip);
  else chips.append(chip);
  chip.addEventListener("click", () => openSearch());
}

export function openSearch() {
  mount();
  if (!body.classList.contains("searching")) opener = document.activeElement;
  view.hidden = false;
  body.classList.add("searching");
  window.scrollTo({ top: 0 });
  setHint(box, "Search the web, privately", "Search the web");
  box.focus({ preventScroll: true });
}

export function closeSearch() {
  controller?.abort();
  controller = null;
  view.hidden = true;
  body.classList.remove("searching");
  view.removeAttribute("aria-busy");
  const ask = $("#q");
  if (ask && ask.offsetParent) ask.focus({ preventScroll: true });
  else opener?.focus?.({ preventScroll: true });
}

// ---------- asking ----------

function say(text) {
  statusLine.textContent = text;
}

/** Tells a screen reader `text` (a refusal, a failure, a note or the short answer), once, as it changes. */
let saying = 0;
function announce(text) {
  clearTimeout(saying);
  said.textContent = "";
  // (emptied first and filled a moment later, so the same words twice are still said twice)
  if (text) saying = setTimeout(() => { said.textContent = text; }, 60);
}

/** The words as the status line quotes them: at most about 80 characters (the line wraps anywhere too). */
const quoted = (q) => `“${q.length > 80 ? `${q.slice(0, 79).trimEnd()}…` : q}”`;

function clearResults() {
  shown = null;
  announce("");
  list.replaceChildren();
  grid.replaceChildren();
  list.hidden = true;
  grid.hidden = true;
  foot.hidden = true;
  card.hidden = true;
  card.classList.remove("s-note");
  cardMd.replaceChildren();
  cardMd.classList.remove("err");
  cardStatus.hidden = true;
  cardProof.hidden = true;
  cardBy.hidden = true;
  cardActs.replaceChildren();
  cardActs.hidden = true;
}

function cardWorking(text) {
  card.hidden = false;
  cardStatus.hidden = false;
  cardStatus.querySelector(".st").textContent = text;
}

/** One result in the list: its number (what the answer cites), host and date, title, and its text. */
function listItem(r, n) {
  const li = el("li", "s-item");
  li.id = `s-r${n}`;
  const href = resultHref(r.url);
  const a = el(href ? "a" : "div", "s-link");
  if (href) {
    a.href = href;
    a.target = "_blank";
    a.rel = "noopener noreferrer nofollow";
  }
  const site = el("span", "s-site");
  const num = el("span", "s-num");
  num.textContent = String(n);
  num.setAttribute("aria-hidden", "true"); // the list itself says which result this is
  const where = el("span");
  where.textContent = [r.host, r.date].filter(Boolean).join(" · ");
  site.append(num, where);
  const h = el("h3");
  h.dir = "auto";
  h.textContent = r.title || r.host || href || "";
  a.append(site, h);
  li.append(a);
  if (r.snippet) {
    const p = el("p", "s-snip");
    p.dir = "auto";
    p.textContent = r.snippet;
    li.append(p);
  }
  return li;
}

/** One picture or video in the grid. Its picture arrives later (a pic event), or never: then it says so. */
function gridItem(r, n, isVideo) {
  const li = el("li", "s-tile");
  li.id = `s-r${n}`;
  const href = resultHref(r.url);
  const a = el(href ? "a" : "div", "s-tile-in");
  if (href) {
    a.href = href;
    a.target = "_blank";
    a.rel = "noopener noreferrer nofollow";
  }
  const frame = el("span", `s-pic${r.pic ? " wait" : " none"}`);
  if (isVideo && r.duration) {
    const d = el("span", "s-dur");
    d.textContent = r.duration;
    frame.append(d);
  }
  const cap = el("span", "s-cap");
  cap.dir = "auto";
  cap.textContent = r.title || r.host || "";
  const host = el("span", "s-host");
  host.textContent = [r.host, isVideo ? r.date : ""].filter(Boolean).join(" · ");
  a.append(frame, cap, host);
  li.append(a);
  return li;
}

function showPicture(i, src) {
  const tile = grid.children[i];
  const frame = tile?.querySelector(".s-pic");
  if (!frame) return;
  frame.classList.remove("wait");
  if (typeof src !== "string" || !PICTURE.test(src)) {
    frame.classList.add("none");
    return;
  }
  const img = el("img");
  img.alt = ""; // the caption right under it says what it is (read once, not twice)
  img.decoding = "async";
  img.src = src;
  frame.prepend(img);
}

/** Scrolls to result n and puts the focus on it (a citation in the answer was tapped). */
function showResult(n) {
  const li = view.querySelector(`#s-r${n}`);
  if (!li) return;
  li.scrollIntoView({ behavior: "smooth", block: "center" });
  li.querySelector("a, .s-link, .s-tile-in")?.focus?.({ preventScroll: true });
  li.classList.remove("flash");
  void li.offsetWidth;
  li.classList.add("flash");
}

/** The answer's [n] become buttons that go to result n (never a link: the address stays as it is). */
export function citeButtons(node, items, onPick) {
  const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
  const texts = [];
  while (walker.nextNode()) texts.push(walker.currentNode);
  for (const t of texts) {
    if (t.parentElement?.closest("code, pre, a, button")) continue;
    const parts = t.data.split(/(\[\d{1,2}\])/);
    if (parts.length < 2) continue;
    const frag = document.createDocumentFragment();
    for (const p of parts) {
      const n = Number(p.match(/^\[(\d{1,2})\]$/)?.[1] || 0);
      if (n >= 1 && n <= items.length) {
        const b = el("button", "s-cite");
        b.type = "button";
        b.textContent = p;
        b.setAttribute("aria-label", `Source ${n}: ${items[n - 1].title || items[n - 1].host || ""}`);
        b.addEventListener("click", () => onPick(n));
        frag.append(b);
      } else if (p) {
        frag.append(p);
      }
    }
    t.replaceWith(frag);
  }
}

function paintAnswer() {
  if (!shown) return;
  card.hidden = false;
  cardStatus.hidden = true;
  cardMd.innerHTML = renderMarkdown(shown.answer);
  citeButtons(cardMd, shown.items, showResult);
}

function answerActions() {
  cardActs.replaceChildren();
  if (!shown?.answer || card.classList.contains("s-note")) return;
  const q = shown.q;
  const answer = shown.answer;
  cardActs.append(copyButton(() => answer), reportButton(() => ({ kind: "answer", page: "chat", question: q, answer })));
  cardActs.hidden = false;
}

function onEvent(event, data) {
  if (!shown) return;
  if (event === "status") {
    // Before the results: the line at the top. After them (a web search): the answer's own line.
    if (shown.items.length && shown.kind === "web") cardWorking(data.text || "Working…");
    else if (!shown.items.length) say(data.text || "Working…");
  } else if (event === "results") {
    const items = Array.isArray(data.results) ? data.results : [];
    shown.items = items;
    const pictures = shown.kind === "images" || shown.kind === "videos";
    const holder = pictures ? grid : list;
    holder.replaceChildren(...items.map((r, i) => (pictures ? gridItem(r, i + 1, shown.kind === "videos") : listItem(r, i + 1))));
    holder.hidden = !items.length;
    const what = { web: "results", news: "news stories", images: "pictures", videos: "videos" }[shown.kind];
    say(items.length ? `${items.length} ${items.length === 1 ? what.replace(/s$/, "") : what} for ${quoted(shown.q)}.` : `Nothing found for ${quoted(shown.q)}. Try other words?`);
    if (shown.kind === "web" && items.length >= 2) cardWorking("Reading the results…");
    foot.textContent = "Results from Brave Search, asked by Dominares' own server. They open in a new tab." + (pictures ? " Pictures come to you through Domi, so no other site sees you look." : "");
    foot.hidden = !items.length;
  } else if (event === "pic") {
    showPicture(Number(data.i), data.src);
  } else if (event === "delta") {
    shown.answer += data.text || "";
    paintAnswer();
  } else if (event === "retract") {
    // The short answer didn't pass its check: its refusal stands in its place, as a note.
    shown.answer = data.text || "";
    paintAnswer();
    card.classList.add("s-note");
    announce(cardMd.textContent);
  } else if (event === "note") {
    card.hidden = false;
    card.classList.add("s-note");
    cardStatus.hidden = true;
    cardMd.textContent = data.text || "";
    announce(cardMd.textContent);
  } else if (event === "by") {
    cardBy.textContent = byLine({ model: data.model });
    cardBy.hidden = !cardBy.textContent;
  } else if (event === "done") {
    cardStatus.hidden = true;
    // A search Domi didn't make (the words were refused, or someone sounded in trouble): its reply, as a note.
    if (data.canned) {
      card.classList.add("s-note");
      say("");
      announce(cardMd.textContent);
      return;
    }
    const line = proofLine(proofFrom(data));
    if (shown.answer && !card.classList.contains("s-note")) {
      cardProof.textContent = line;
      cardProof.hidden = !line;
      cardProof.classList.toggle("live", !!line);
      answerActions();
      announce(`Domi's short answer: ${cardMd.textContent}`);
    } else if (line && !foot.hidden) {
      foot.textContent = `${line} ${foot.textContent}`;
    }
    // "Reading the results…" with no answer after it: nothing to show there.
    if (!shown.answer && !card.classList.contains("s-note")) card.hidden = true;
  } else if (event === "error") {
    cardStatus.hidden = true;
    card.hidden = false;
    card.classList.add("s-note");
    cardMd.textContent = data.message || "Something broke. Try again?";
    if (!shown.items.length) say("");
    announce(cardMd.textContent);
  }
}

async function search() {
  const q = box.value.replace(/\s+/g, " ").trim().slice(0, 400);
  if (!q) {
    box.focus();
    return;
  }
  controller?.abort();
  const mine = new AbortController();
  controller = mine;
  clearResults();
  shown = { q, kind, items: [], answer: "" };
  say("Searching the web privately…");
  view.setAttribute("aria-busy", "true");
  // The words go in the body. A Private session sends no time zone and pads the body, as its chats do.
  const priv = isPrivateAddress();
  let req = { q, kind };
  if (!priv) req.tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  if (priv) req = padded(req);
  try {
    const res = await fetch("/api/search", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(req), signal: mine.signal });
    if (!res.ok || !(res.headers.get("content-type") || "").includes("text/event-stream")) {
      let message = "Something went wrong. Try again?";
      try { message = (await res.json()).error?.message || message; } catch { /* not JSON */ }
      onEvent("error", { message });
      say("");
    } else {
      await readEvents(res.body, (event, data) => { if (controller === mine) onEvent(event, data || {}); });
    }
  } catch (e) {
    if (e?.name !== "AbortError" && controller === mine) {
      onEvent("error", { message: "I couldn't reach Domi just now. Check your connection and try again?" });
      say("");
    }
  } finally {
    if (controller === mine) {
      controller = null;
      view.removeAttribute("aria-busy");
      cardStatus.hidden = true;
    }
  }
}

function setKind(next) {
  kind = KINDS.some(([k]) => k === next) ? next : "web";
  for (const b of view.querySelectorAll(".s-kinds button")) b.setAttribute("aria-pressed", String(b.dataset.kind === kind));
}

// ---------- wire up ----------

form.addEventListener("submit", (e) => {
  e.preventDefault();
  box.blur(); // a phone's keyboard goes down, so the results can be seen
  search();
});
view.querySelector(".s-back").addEventListener("click", closeSearch);
view.querySelector(".s-kinds").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-kind]");
  if (!b) return;
  const words = box.value.replace(/\s+/g, " ").trim();
  const again = b.dataset.kind !== kind || words !== shown?.q;
  setKind(b.dataset.kind);
  // A new kind (or new words) is a new search. The same kind for the same words is not searched (and paid for) twice.
  if (words && again) search();
  else if (!words) box.focus();
});
// Left and right arrows move along Web / News / Images / Videos.
view.querySelector(".s-kinds").addEventListener("keydown", (e) => {
  if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
  const all = [...view.querySelectorAll(".s-kinds button")];
  const at = all.indexOf(document.activeElement);
  if (at < 0) return;
  e.preventDefault();
  all[(at + (e.key === "ArrowRight" ? 1 : all.length - 1)) % all.length].focus();
});
// New chat (the + at the top, or its name on a wide screen) clears the chat (app.js) and closes the Search page too.
$("#newchat")?.addEventListener("click", () => { if (body.classList.contains("searching")) closeSearch(); });
document.addEventListener("keydown", (e) => {
  if (!body.classList.contains("searching")) return;
  if (e.key === "Escape") {
    if (document.querySelector("dialog[open]")) return; // a report form is open: Escape closes that first
    closeSearch();
  } else if (e.key === "/" && !/INPUT|TEXTAREA/.test(document.activeElement?.tagName || "")) {
    e.preventDefault();
    box.focus();
  } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
    closeSearch(); // New chat (app.js) clears the chat; the search page goes too
  }
});
