// Which questions are builds: something Domi writes code for that the page runs or draws (a mini app, a page, a
// game, a diagram). Worked out from the words alone: no model call, no cost. Domi's server (src/route.js,
// src/chat.js) and the chat page (public/js/app.js) both read this one file, so they treat the same words the same
// way: the page sends a build from its clean room (the question alone, nothing else), and the server builds it
// there whatever the page sent.

const THING = "calculator|mini[- ]?app|web ?app|app|game|web ?page|webpage|page|planner|tracker|timer|stopwatch|converter|quiz|to-?do list|checklist|widget|clock|countdown|dashboard|form|tool|simulator|generator|picker";
const BUILD = new RegExp(`^\\s*(?:hey domi,?\\s+)?(?:please\\s+)?(?:(?:can|could|would) you\\s+)?(?:make|build|create|code|program)\\s+(?:me\\s+|us\\s+)?(?:an?\\s+|the\\s+|my\\s+)?[\\w' -]{0,40}?\\b(?:${THING})\\b(?!\\s+(?:plan|letter|icon|logo|picture|image|photo|name|idea|ideas|store|description|review|for my resume))`, "i");

/** True when the message asks Domi to make something that runs ("make me a tip calculator"). */
export function wantsBuild(text) {
  const t = String(text || "");
  return t.length <= 600 && BUILD.test(t);
}

// "Show me a diagram of how DNS works", "a flowchart of my morning", "Make an SVG of a lighthouse". A verb that asks
// for one, or the message starting with the thing itself ("a Venn diagram of..."); never a question about one
// ("What's a Venn diagram?"). "Draw ..." is a picture (src/media.js imageIntent reads it first).
const DRAWN = "svg|diagram|flow ?chart|mind ?map";
const DIAGRAM = new RegExp(`^\\s*(?:hey domi,?\\s+)?(?:please\\s+)?(?:(?:can|could|would) you\\s+)?(?:`
  + `(?:show|give|make|build|create|design)\\s+(?:me\\s+|us\\s+)?(?:an?\\s+|the\\s+|my\\s+)?[\\w' -]{0,30}?\\b(?:${DRAWN})s?\\b`
  + `|(?:an?\\s+)?(?:[\\w-]+\\s+)?(?:${DRAWN})s?(?:\\s+(?:of|for|showing|explaining|about)\\b|\\s*[.!]?\\s*$))`, "i");

/** True when the message asks for a diagram Domi draws as code (an SVG the page draws). */
export function wantsDiagram(text) {
  const t = String(text || "");
  return t.length <= 600 && DIAGRAM.test(t);
}

/** A build of either kind: the question goes to the clean room. */
export const wantsCode = (text) => wantsBuild(text) || wantsDiagram(text);

// What the chat page writes before a result worked out on the person's device when they tap "Put the result in my
// next message" (public/js/app.js useResult). A message that carries one carries attached material: the server never
// builds from it, whatever else the request says (src/chat.js), and the page never offers to.
export const DEVICE_RESULT = "Result from my device:";
const DEVICE_RESULT_WORDS = /result\s*from\s*my\s*device\s*:/i;

/**
 * True when the words carry a result from the person's device: the page's own marker, however it is spaced or cased,
 * and with any character that draws nothing taken out first (so the marker can't be hidden from this check).
 */
export function carriesDeviceResult(text) {
  const t = String(text || "").normalize("NFKC").replace(/[\p{Default_Ignorable_Code_Point}\p{Cf}]/gu, "");
  return DEVICE_RESULT_WORDS.test(t);
}
