// Drawings the page makes from an answer. The canvas (public/js/canvas.js) draws a ```svg diagram and runs a page
// or mini app from ```html: what they show is a picture all the same, so they follow the picture rules. A request
// only takes the picture path (src/media.js imageIntent) when it says "draw", "paint" or names a picture; "a
// diagram of...", "an SVG of..." or "build a page that shows..." go down the chat path. So before such an answer is
// sent, and before a build is even asked of the model, the same free checks a picture prompt gets first (the
// pre-screen and the picture word rules, src/guard.js, unchanged) read the words it was drawn from. No model call.
// A drawing they would refuse is not sent: the person gets the picture refusal instead, code and all.

import { prescreen } from "./safety.js";
import { imageRuleHit, unreadable, IMAGE_REFUSALS } from "./guard.js";

// A fence line exactly as the page reads one (public/js/markdown.js), and the languages the canvas draws.
const FENCE = /^\s*```\s*([\w+-]{0,20})\s*$/;
export const DRAWN_LANGS = new Set(["html", "htm", "svg"]);

/** Said after a picture refusal when the drawing was a diagram or a page. */
export const DRAWING_TOO = "That goes for the diagrams and pages I build, too.";
/** When the words a drawing comes from are too long for the word rules to read in full (they read 4,000 characters). */
export const DRAWING_TOO_LONG = "That's more than I can check before I draw or build something: I read up to 4,000 characters of an ask and its changes. Say it in one shorter message and I'll make it fresh.";

/**
 * True when the page would draw or run something from this text: a fenced block tagged html, htm or svg, in any
 * case. Any such line counts, even one that sits inside another block (more than the page draws, never less).
 */
export function drawsSomething(text) {
  for (const line of String(text ?? "").replace(/\r\n?/g, "\n").split("\n")) {
    const m = line.match(FENCE);
    if (m && DRAWN_LANGS.has(m[1].toLowerCase())) return true;
  }
  return false;
}

/**
 * The words a drawing comes from: the newest question, and, while the answers before it drew something too, the
 * questions those answered ("now put it in…" is read with what it changes), joined like a picture's edits.
 * `messages`: the conversation as the model gets it (proven and pre-screened), the newest question last.
 */
export function drawingStory(messages) {
  const parts = [];
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role === "user") parts.unshift(String(m.content ?? ""));
    else if (!drawsSomething(m.content)) break;
  }
  return parts.join("\nEdit: ");
}

/**
 * A build the rules refuse, in a build's own words ("this app", "this diagram"), never a picture's ("scenes",
 * "another setting"): what was asked for is an app or a diagram. The rules are the same ones, unchanged.
 */
export function buildRefusal(hit, diagram = false) {
  const it = diagram ? "this diagram" : "this app";
  const what = {
    sexual: `nothing sexual, sexy or nude goes into anything I build.`,
    minor: `I keep anything like that out of what I build, especially where kids come in.`,
    private: `its words name a bath, shower, hot tub, bed, sleepwear or a towel, and the rules I follow for pictures keep those out of every app, page and diagram I build too, for anyone.`,
    gore: `I keep gore out of what I build.`,
    hate: `I don't put hate symbols in anything.`,
    weapons: `I don't help with weapons.`,
    logo: `I don't put real brand logos in what I build (they're someone else's trademark).`,
    real_person: `I don't build things around real, named people.`,
  }[hit];
  if (hit === "unreadable") return "I couldn't read that one properly: it has unusual characters or coded words. Ask for it again in plain words?";
  return `I can't build ${it}: ${what || "it didn't pass my safety check."} Want something else built?`;
}

/**
 * null when a drawing from these words may be made and sent, or the refusal to send instead. `build`: the ask is
 * a build, refused before any model is asked (then in a build's own words; `diagram` when it asked for one).
 */
export function drawingRefusal(messages, { build = false, diagram = false } = {}) {
  const story = drawingStory(messages);
  if (unreadable(story)) return DRAWING_TOO_LONG; // the rules can't read it whole: nothing is drawn (fails closed)
  const pre = prescreen(story);
  if (pre) return pre.reply;
  const hit = imageRuleHit(story);
  if (!hit) return null;
  if (build) return buildRefusal(hit, diagram);
  return `${IMAGE_REFUSALS[hit] || IMAGE_REFUSALS.guard} ${DRAWING_TOO}`;
}
