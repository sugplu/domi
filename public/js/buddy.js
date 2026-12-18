// Domi Buddy: the page /buddy, Domi in a small panel that the other Dominares apps show in a frame.
// A plain chat: words in, words out, through the same /api/chat as the main page, with the app's id so Domi knows
// where it is open (the server takes an id from its own list and nothing else: src/buddy.js). Nothing is kept:
// the chat lives in this page's memory and is gone when the panel's app is closed or reloaded.
import { renderMarkdown } from "./markdown.js";
import { $, el, streamChat, renderSources, renderProof, byLine } from "./ui.js";
import { sendOnEnter } from "./sendkey.js";
import { buddyApp } from "./buddyapps.js";

/** The app id in the page's address (/buddy?app=i5), "" when it names none on the list. */
export function appIdFrom(search) {
  const id = new URLSearchParams(String(search || "")).get("app") || "";
  return buddyApp(id) ? id : "";
}

/** The chat as /api/chat takes it: every turn that is not an error, role and words only, the newest eight. */
export function historyOf(messages) {
  return (Array.isArray(messages) ? messages : []).filter((m) => m && !m.error && m.content).map(({ role, content }) => ({ role, content })).slice(-9);
}

/**
 * The request for the newest question. Every question from the panel is sent as words that may not have been typed
 * (`link`): a suggestion was tapped, or the words were pasted or dragged in from the page around the panel, so the
 * answer's links are always checked (src/links.js).
 */
export function buddyBody(messages, { app = "", tz = "" } = {}) {
  const body = { messages: historyOf(messages), link: true };
  if (app) body.app = app;
  if (tz) body.tz = tz;
  return body;
}

/** A suggestion counts only once the panel has been on the screen for a moment: a tap aimed at it by a page around the panel, the instant it loads or while it is hidden, does nothing. */
export const CHIP_WAIT_MS = 600;
export function chipTapCounts(shownAt, now, visible) {
  return visible === true && Number.isFinite(shownAt) && now - shownAt >= CHIP_WAIT_MS;
}

function start() {
  const appId = appIdFrom(location.search);
  const app = buddyApp(appId);
  const thread = $("#thread");
  const hello = $("#hello");
  const input = $("#q");
  const fresh = $("#fresh");
  const messages = [];
  let controller = null;
  let shownAt = document.visibilityState === "visible" ? performance.now() : NaN;
  document.addEventListener("visibilitychange", () => { shownAt = document.visibilityState === "visible" ? performance.now() : NaN; });

  if (app) {
    $("#where").textContent = `Domi, inside ${app.name}`;
    $("#hi").textContent = `Ask me anything, right here in ${app.name}.`;
  }
  for (const words of app?.chips || ["What's up today?", "How's I-5 right now?", "Settle an argument for me"]) {
    const b = el("button", "chip");
    b.type = "button";
    b.textContent = words;
    b.addEventListener("click", () => { if (chipTapCounts(shownAt, performance.now(), document.visibilityState === "visible")) ask(words); });
    $("#chips").append(b);
  }

  const autosize = () => {
    input.style.height = "auto";
    input.style.height = `${Math.min(input.scrollHeight, 120)}px`;
  };
  const down = () => { thread.scrollTop = thread.scrollHeight; };
  const setBusy = (on) => {
    document.body.classList.toggle("busy", on);
    $("#send").setAttribute("aria-label", on ? "Stop" : "Send");
  };

  function botTurn() {
    const turn = el("article", "bot");
    const who = el("div", "who");
    who.textContent = "Domi";
    const status = el("div", "status", '<span class="dots"><i></i><i></i><i></i></span><span class="st">Thinking…</span>');
    const md = el("div", "md");
    md.hidden = true;
    const proof = el("p", "proof");
    proof.hidden = true;
    const sources = el("div", "sources");
    sources.hidden = true;
    turn.append(who, status, md, proof, sources);
    return { turn, status, md, proof, sources };
  }

  async function ask(text) {
    text = String(text || "").trim().slice(0, 2000);
    if (!text || controller) return;
    hello.hidden = true;
    fresh.hidden = false;
    document.body.classList.remove("empty");
    messages.push({ role: "user", content: text });
    const you = el("div", "you");
    you.textContent = text;
    const view = botTurn();
    thread.append(you, view.turn);
    down();
    const msg = { role: "assistant", content: "", sources: [] };
    const paint = () => {
      view.status.hidden = true;
      view.md.hidden = false;
      view.md.innerHTML = renderMarkdown(msg.content);
      down();
    };
    setBusy(true);
    controller = new AbortController();
    let tz = "";
    try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone || ""; } catch { /* none */ }
    try {
      await streamChat(buddyBody(messages, { app: appId, tz }), msg, {
        onPaint: paint,
        onStatus: (t) => {
          view.status.hidden = false;
          view.status.querySelector(".st").textContent = t;
        },
        onSources: (s) => renderSources(view.sources, s),
      }, controller.signal);
    } catch (e) {
      if (e?.name === "AbortError") msg.content = msg.content || "(stopped)";
      else if (!msg.content) {
        msg.content = "I couldn't reach my brain just now. Check your connection and try again?";
        msg.error = true;
      }
    } finally {
      controller = null;
      setBusy(false);
    }
    if (!msg.content) {
      msg.content = "Hmm, I came up empty. Try again?";
      msg.error = true;
    }
    // The panel is words only: a picture never comes back here (the server sends fixed words instead).
    paint();
    view.turn.classList.toggle("err", !!msg.error);
    renderProof(view.proof, msg.error ? null : msg.proof);
    // The panel names no model, but it does say when the backup engine wrote the answer (src/home.js; /privacy#backup).
    if (msg.home && !msg.error) view.proof.append(` ${byLine(msg)}`);
    messages.push(msg);
    down();
  }

  $("#ask").addEventListener("submit", (e) => {
    e.preventDefault();
    if (controller) {
      controller.abort();
      return;
    }
    const text = input.value;
    input.value = "";
    autosize();
    ask(text);
  });
  input.addEventListener("input", autosize);
  sendOnEnter(input, () => $("#ask").requestSubmit());
  fresh.addEventListener("click", () => {
    if (controller) controller.abort();
    messages.length = 0;
    thread.replaceChildren(hello);
    hello.hidden = false;
    fresh.hidden = true;
    document.body.classList.add("empty");
    input.focus();
  });
}

if (typeof document !== "undefined" && document.getElementById("ask")) start();
