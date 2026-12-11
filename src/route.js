// Which path a chat takes, worked out in code from the newest message (no model call, no cost).
// - wantsBuild / wantsDiagram: the person asked for something to run or draw (a mini app, a page, a game, a
//   diagram): the "build" skill, written in the clean room (src/chat.js).
// - isHard: the question is the kind a bigger model answers better (code, maths, a comparison, a plan, a long
//   message). Such a question goes to the stronger model, with light reasoning and the same tools, while the
//   day and the person's share have room; everything else stays on the fast model.
// - answerUsd: what an answer costs on each path, from the price table the ledger itself uses.

import { PRICES } from "./budget.js";
import { BRAIN, THINKER } from "./ai.js";

// The words that make a question a build (and send it to the clean room), and the marker of a result from the device
// (attached material: never built), live in one file that the chat page reads too, so the page and the server always
// agree on which questions are builds.
export { wantsBuild, wantsDiagram, wantsCode, carriesDeviceResult, DEVICE_RESULT } from "../public/js/buildwords.js";

/** A hard question goes to the stronger model only while the day's budget is under this part spent... */
export const STRONG_DAY_MAX = 0.7;
/** ...and the person has used under this part of their own daily share (not asked of a tap on "Stronger brain"). */
export const STRONG_SHARE_MAX = 0.5;
/** The stronger path's answer ceiling: its light reasoning counts as output too. Under Think's 3,000. */
export const STRONG_MAX_TOKENS = 1200;
export const STRONG_EFFORT = "low";
/** At this score or above a question is "hard". */
export const HARD_SCORE = 2;

const CODE = /```|\b(?:function|regex|regexp|sql|stack ?trace|traceback|exception|segfault|compile|compiler|typeerror|syntaxerror|nullpointer|undefined is not|recursion|big[- ]o|algorithm|refactor|unit test|race condition|deadlock)\b|(?:^|\n)\s*(?:at .+\(.+:\d+:\d+\)|File ".+", line \d+)|[{};]\s*\n.*[{};]/i;
// Loans, cards and interest with numbers in them: the fast model gets the months and the interest wrong in its head.
const MONEY_MATH = /\b(?:apr|interest|pay(?:ing)? (?:it )?off|payoff|paid off|monthly payment|mortgage|refinanc\w*|balance transfer|how long (?:till|until|to pay|will it take))\b[\s\S]*\d|\d[\s\S]*\b(?:apr|interest|pay(?:ing)? (?:it )?off|payoff|paid off|monthly payment|mortgage|refinanc\w*|balance transfer)\b/i;
// Calendar arithmetic ("100 days from Wednesday", "what day of the week"): the fast model miscounts it.
const DATE_MATH = /\b\d+\s+(?:days?|weeks?|months?|years?)\s+(?:from|after|before|ago|until|till)\b|\bwhat day of the week\b|\bhow many (?:days|weeks) (?:until|till|between|since)\b/i;
const MATH = /\b(?:solve|prove|proof|derive|derivative|integral|equation|probability|theorem|matrix|eigen|logarithm|factor(?:ise|ize)|simplify|polynomial|standard deviation|compound interest|amortiz|permutation|combination)\b|\d\s*[-+*/^=]\s*\(?\d.*[-+*/^=]\s*\(?\d/i;
const THINKING = [/\bstep[- ]by[- ]step\b/i, /\bcompar(?:e|ed|ing|ison)\b|\bversus\b|\bvs\.?\b/i, /\bpros and cons\b|\btrade-?offs?\b|\badvantages and disadvantages\b/i, /\b(?:explain|tell me) why\b|\bwhy (?:does|do|did|is|are|would|can't|doesn't)\b/i, /\banaly[sz]e\b|\banalysis\b|\bevaluate\b|\bcritique\b/i, /\b(?:a|the|my) (?:plan|strategy|roadmap|architecture)\b|\bdesign (?:a|an|the)\b/i, /\bdebug\b|\boptimi[sz]e\b|\broot cause\b/i, /\bwhat (?:would|should) (?:i|we|you)\b|\bhow (?:would|should) (?:i|we|you)\b/i];

/** How hard the newest message looks, from its own words: 0 for "what's the weather", 2 and up for hard. */
export function hardness(text, { docChars = 0 } = {}) {
  const t = String(text || "");
  let score = 0;
  if (t.length > 280) score++; // length alone is never enough: a long paste with "summarise this" stays fast
  if (CODE.test(t)) score += 2;
  if (MATH.test(t) || (t.length <= 2000 && (MONEY_MATH.test(t) || DATE_MATH.test(t)))) score += 2;
  score += Math.min(2, THINKING.filter((re) => re.test(t)).length);
  if ((t.match(/\?/g) || []).length >= 2) score++;
  if (docChars > 8000) score++;
  return score;
}

export const isHard = (text, o) => hardness(text, o) >= HARD_SCORE;

/**
 * May this request use the stronger model? `want`: "hard" (the scorer said so) or "forced" (the person tapped
 * "Stronger brain"). `room`: { day, mine } = the part of the day's budget and of the person's share already
 * used (0 to 1), or null when the ledger did not answer (then: no).
 */
export function mayGoStrong(want, room) {
  if (!want || !room || !(room.day < STRONG_DAY_MAX)) return false;
  return want === "forced" || room.mine < STRONG_SHARE_MAX;
}

const GUARD = "@cf/meta/llama-guard-3-8b";
/**
 * Dollars for one answer: the chat model's input and output plus the answer check's reading.
 * `reasoningTokens` is the stronger model's scratch work (billed as output).
 */
export function answerUsd({ strong = false, inTokens, outTokens, reasoningTokens = 0, guardTokens = 600 }) {
  const p = PRICES[strong ? THINKER : BRAIN];
  return (inTokens * p.in + (outTokens + (strong ? reasoningTokens : 0)) * p.out + guardTokens * PRICES[GUARD].in) / 1e6;
}

/** Answers a daily budget buys when `strongShare` of them (0 to 1) take the stronger path. */
export function answersPerDay(usd, sizes, strongShare = 0) {
  const each = answerUsd({ ...sizes, strong: false }) * (1 - strongShare) + answerUsd({ ...sizes, strong: true }) * strongShare;
  return Math.floor(usd / each);
}
