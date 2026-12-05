// THE TWO RULES for code Domi writes. Every change to how a question is sent or how an answer's code is shown must
// keep both. (Pure functions: the chat page, public/js/app.js and canvas.js, decides with these, and
// test/integration/cleanroom.test.js holds them over questions from every origin, with and without Memory notes, a
// chat behind them and attached material, with Canvas on and off.)
//
// 1. NOTHING RUNS OR RENDERS AS A PAGE WITHOUT THE PERSON'S TAP, EVER. No mini app, chart page, diagram or run block
//    opens or runs by itself, whatever the question's origin (typed, a link, a paste, Undo, the browser putting words
//    back, a result from the device, a suggestion, a rebuild). A build answer shows a card: the app's title, one line
//    on what it does, a big Open (Run for a run block) with NOTICE under it, and "Show the code" behind a small link.
//    Only the person's own tap or click on that visible button runs it (canvas.js tapped(): a pointer's click, or a
//    key pressed on a button that is on screen and uncovered; never a script's click, and the focus is never handed
//    to one).
// 2. RUN EXISTS ONLY ON CLEAN-ROOM ANSWERS, ENFORCED ON THE SERVER. An Open or a Run appears only on an answer Domi's
//    server marked `cleanRoom` (src/chat.js), never on the page's own guess: an answer the build path wrote from the
//    current message's words alone, with no Memory notes, custom instructions, earlier turns, document, photo, file,
//    link, look-up or device-result text in front of the model, whatever the page sent. A message that itself
//    carries attached material (a document, a photo, a shared file's rows, a result from the device) is refused as a
//    build ("Building from attached material isn't possible; describe what you want."). Every other answer shows its
//    code as text, with "Build it", which puts the person's words in the ask box with Build it switched on and sends
//    nothing.
//
// Like any web page, code that runs could reach the internet from the person's device: NOTICE says so, plainly. The
// sealed frame, its policy, tame.js and the loop check stay as hardening, not the promise. CANVAS_RUN (a wrangler var,
// "on" in every environment) set to anything else gives no answer the mark: builds answer with their code as text, and
// the page says Canvas is resting.
//
// Where the box's words came from (TYPED or LINK) decides nothing about running any more. It still decides what the
// person is shown (a link's question in full over the box, before it is sent) and whether the answer's links are
// checked (`link: true`, src/links.js).

import { wantsCode, carriesDeviceResult, DEVICE_RESULT } from "./buildwords.js";

export { DEVICE_RESULT, carriesDeviceResult };

/** The person's own keys, a keyboard's suggestion, dictation or voice. */
export const TYPED = "typed";
/** Not typed: the address, a suggestion, a paste or a drop, Undo or Redo, the browser putting words back. */
export const LINK = "link";
/** What the page tells the person words that weren't typed came from (shown only). */
export const VIA = ["link", "suggestion", "paste", "undo", "restore"];

/** The plain line with every Open and Run. */
export const NOTICE = "Runs code Domi wrote on your device. Like any web page, it could reach the internet.";
/** What the page says while CANVAS_RUN is off (the server marks every answer `canvas: "resting"`). */
export const RESTING = "Canvas is resting";

/** The message carries attached material: a document, a photo, a shared file's rows or a result from the device. */
export const carriesOutside = (m) => !!(m && (m.doc || m.photo || m.hadPhoto || m.outside || carriesDeviceResult(m.content)));

// What the page sends back for its own special turns (src/chat.js reads the same two shapes).
const BRIEF_TURN = "[Domi showed today's brief: weather, headlines and roads]";

/**
 * The chat so far as the page sends it with a question (app.js apiHistory): every message but the failed ones, a
 * picture Domi made as a marker with its words, the daily brief as a marker. A question that carried attached material
 * (carriesOutside) says so, `outside: true`, every time it is sent: Domi's server keeps web search off while the chat
 * holds one, so words from it never become search words (src/chat.js chatHoldsMaterial). New chat clears it all.
 */
export function historyFor(messages) {
  return (Array.isArray(messages) ? messages : []).filter((m) => m && !m.error && (m.content || m.image || m.brief)).map((m) => {
    const content = m.image ? `[Domi made a picture: ${m.image.alt || "image"}] ${m.content || ""}`.trim() : m.brief ? BRIEF_TURN : m.content;
    return m.role === "user" && carriesOutside(m) ? { role: m.role, content, outside: true } : { role: m.role, content };
  });
}

/**
 * What the page does with the code in an answer: "tap" (an Open or a Run that does nothing until the person's own
 * tap) or "off" (text only: never run, drawn or parsed as a page). There is nothing that runs by itself. `answer`: the
 * assistant message; `question`: the person's message it answers. Only an answer the SERVER marked `cleanRoom` gets
 * an Open or a Run (rule 2), and not when the page knows its question carried attached material.
 */
export function runMode(answer, question) {
  if (!answer || answer.cleanRoom !== true || answer.error) return "off";
  if (!question || question.role !== "user" || carriesOutside(question)) return "off";
  return "tap";
}

/**
 * Whether a question is a build: Build it is armed, or its words ask for a mini app or a diagram (the same words the
 * server reads, public/js/buildwords.js). Never a picture request, and never a question that carries attached
 * material (the server refuses that as a build).
 */
export const asBuild = (m) => !!m && !m.make && !m.photo && !carriesOutside(m) && (m.skill === "build" || (!m.skill && wantsCode(m.content)));

/** Whether the page sends this question as a build: from the clean room (only when it carries nothing attached). */
export const sendsClean = (question) => !!question && question.build === true && !carriesOutside(question);

/**
 * The request body of a build: the question alone. No notes, no earlier turn, no time zone, no area, no document,
 * photo or result (the server drops anything else it is sent too).
 */
export function buildBody(question) {
  return { messages: [{ role: "user", content: String(question ?? "") }], skill: "build" };
}

/**
 * The person's message as the page keeps it and asks with it (app.js ask). `text` is already as it will be sent (a
 * question that wasn't typed went through linkText). A result from the device in it makes it outside, whether the
 * page put it there just now or Undo brought it back (the marker is in the words).
 */
export function makeQuestion(text, { from = LINK, via = "", photo = null, doc = "", skill = "", make = false, outside = false } = {}) {
  const m = { role: "user", content: String(text ?? ""), from: from === TYPED ? TYPED : LINK };
  if (m.from === LINK && VIA.includes(via)) m.via = via;
  if (photo) m.photo = photo;
  if (doc) m.doc = doc;
  if (skill) m.skill = skill;
  if (make) m.make = true;
  if (outside || carriesDeviceResult(m.content)) m.outside = true;
  if (asBuild(m)) m.build = true;
  return m;
}

/**
 * The request the page sends for its newest question `m`. A build goes from the clean room (buildBody: the question
 * alone, whatever else the chat holds). Anything else goes with what the chat gives it: `history` (the chat so far,
 * ending with this question), Memory `notes`, the time zone, the rough area, a photo, a document or a shared file's
 * summary. Words that weren't typed ask for the link check of the answer (`link: true`), a build's too (its links
 * can't carry anything private, but they can still be a lure).
 */
export function requestBody(m, { history = [], straight = false, think = false, tz = "", area = false, notes = null, photo = null, doc = null, brain = "" } = {}) {
  if (sendsClean(m)) return m.from === TYPED ? buildBody(m.content) : { ...buildBody(m.content), link: true };
  const body = { messages: history, straight: !!straight, think: !!think };
  if (tz) body.tz = tz;
  if (area) body.area = true;
  if (notes) body.notes = notes;
  if (photo?.src) {
    body.photo = photo.src;
    if (photo.prompt) body.photoPrompt = photo.prompt;
  }
  if (doc) body.doc = doc;
  if (m.skill) body.skill = m.skill;
  if (m.make) body.make = "image";
  // A result worked out on this device is in the question: attached material, never built.
  if (m.outside) body.outside = true;
  // Words that weren't typed: an order hidden in them could ask for a link that carries the notes or the chat, so the
  // answer's links are checked as after any outside text (src/links.js).
  if (m.from !== TYPED) body.link = true;
  if (brain === "strong") body.brain = "strong";
  return body;
}

/** The words of a message without a result from the device in them (everything from the marker's line on goes). */
export function ownWords(text) {
  const out = [];
  for (const line of String(text ?? "").split("\n")) {
    if (carriesDeviceResult(line)) break;
    out.push(line);
  }
  return out.join("\n").trim();
}

/**
 * The words "Build it" puts in the ask box, with Build it switched on, under an answer whose code is shown as text:
 * the person's own words of the question behind that answer (without a result from the device). Null when there are
 * none. Nothing else of the chat, and nothing is sent: the person reads them, changes them if they like and sends
 * them, and what they send is the only thing the clean room gets.
 */
export function rebuildWords(messages, index) {
  const list = Array.isArray(messages) ? messages : [];
  let i = Math.min(index, list.length) - 1;
  while (i >= 0 && list[i]?.role !== "user") i--;
  const q = list[i];
  if (!q || q.role !== "user") return null;
  return ownWords(q.content) || null;
}

// ---------- where the ask box's words came from ----------

// The input types of the person's own typing: keys, a keyboard's suggestion or correction, an input method composing,
// dictation into the box, new lines, and every kind of delete (a delete adds no words).
const TYPING = new Set([
  "insertText", "insertCompositionText", "insertFromComposition", "insertReplacementText", "insertLineBreak", "insertParagraph", "insertTranspose",
  "deleteContentBackward", "deleteContentForward", "deleteWordBackward", "deleteWordForward", "deleteSoftLineBackward", "deleteSoftLineForward",
  "deleteHardLineBackward", "deleteHardLineForward", "deleteEntireSoftLine", "deleteCompositionText", "deleteByCut", "deleteByDrag", "deleteContent",
]);

/** Whether an input event in the ask box is the person's own typing. Anything else (a paste, a drop, Undo, Redo, a name a browser made up or none at all) is not. */
export const typingInput = (inputType) => TYPING.has(String(inputType || ""));

/**
 * Where the box's words come from after an input event: typed again once the box is empty, typed while the person
 * types, and "not typed" after anything else, until the box is emptied. Undo and Redo count as not typed: they bring
 * back what was there before, which may have come from a link, a paste or the device.
 */
export function afterInput(box, inputType, value) {
  if (!value) return { from: TYPED, via: "" };
  if (typingInput(inputType)) return { from: box?.from === LINK ? LINK : TYPED, via: box?.from === LINK ? box.via || "" : "" };
  if (box?.from === LINK) return { from: LINK, via: box.via || "" };
  return { from: LINK, via: /^history/.test(String(inputType || "")) ? "undo" : "paste" };
}

// ---------- words that weren't typed: shown in full ----------

// Characters that draw nothing, so a reader can't see them, though a model reads them: control and format
// characters, the default-ignorable ones (zero-width spaces and joiners, direction marks, variation selectors, tag
// characters that spell words a model reads, Hangul fillers), blank glyphs (braille blank, a null notehead) and
// halves of broken characters. (New lines and tabs are not here: a tab becomes a space, a new line stays.)
const INVISIBLE = /[\p{Default_Ignorable_Code_Point}\p{Cs}\u2800\u{1D159}\uFFF9-\uFFFB\u{13430}-\u{1343F}]|[^\P{Cc}\n\t]/gu;
// The joiners and the emoji style mark inside an emoji (a family, a red heart, a keycap) draw the emoji: they stay.
const inEmoji = (c, i, str) => {
  if (c === "\u200D") return /\p{Extended_Pictographic}[\uFE0F\u{1F3FB}-\u{1F3FF}]?$/u.test(str.slice(Math.max(0, i - 4), i)) && /^\p{Extended_Pictographic}/u.test(str.slice(i + 1, i + 3));
  if (c === "\uFE0F" || c === "\uFE0E") {
    const prev = [...str.slice(Math.max(0, i - 2), i)].pop() || "";
    return /\p{Emoji}/u.test(prev) && !/\p{Default_Ignorable_Code_Point}/u.test(prev);
  }
  return false;
};
const lines = (text) => String(text ?? "").replace(/\r\n?|[\u2028\u2029\u0085]/g, "\n");
// A line with nothing a reader can see: nothing but spaces, marks and characters that draw nothing.
const VISIBLE = /[^\s\p{Default_Ignorable_Code_Point}\p{Cc}\p{Cf}\p{Cs}\p{Z}\p{M}\u2800\u{1D159}]/u;

/** How many characters that draw nothing `text` holds (the ones linkText takes out). */
export function invisibleCount(text) {
  let n = 0;
  lines(text).replace(INVISIBLE, (c, i, str) => {
    if (!inEmoji(c, i, str)) n++;
    return c;
  });
  return n;
}

/**
 * A question that wasn't typed (from the address, a suggestion, a paste or a drop), as it is shown and as it is
 * sent: every character that draws nothing taken out (so nothing in it is unseen, and no hidden text reaches the
 * model), at most six marks on one letter (a tower of them could cover the lines around it), every kind of space a
 * plain one and a run of them one, no spaces at a line's ends, new lines kept.
 */
export function linkText(text) {
  return lines(text)
    .replace(INVISIBLE, (c, i, str) => (inEmoji(c, i, str) ? c : ""))
    .replace(/(\p{M}{6})\p{M}+/gu, "$1")
    .replace(/[\t\p{Zs}]+/gu, " ")
    .replace(/ *\n */g, "\n")
    .trim();
}

/**
 * A question from a link, line by line as the banner shows it: every line in full, and a run of lines with nothing a
 * reader can see as one marked line (so words pushed down by empty lines are never out of sight). [{ text, empty }].
 */
export function linkLines(text) {
  const out = [];
  let blank = 0;
  const flush = () => {
    if (blank) out.push({ text: `(${blank} empty line${blank === 1 ? "" : "s"})`, empty: true });
    blank = 0;
  };
  for (const line of lines(text).split("\n")) {
    if (!VISIBLE.test(line)) { blank++; continue; }
    flush();
    out.push({ text: line, empty: false });
  }
  if (out.length) flush();
  return out;
}
