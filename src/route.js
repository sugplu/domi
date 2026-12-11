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
export const STRONG_MAX_TOKENS = 1600;
export const STRONG_EFFORT = "low";
/** At this score or above a question is "hard". */
export const HARD_SCORE = 2;

const CODE = /```|\b(?:function|regex|regexp|sql|stack ?trace|traceback|exception|segfault|compile|compiler|typeerror|syntaxerror|nullpointer|undefined is not|recursion|big[- ]o|algorithm|refactor|unit test|race condition|deadlock)\b|(?:^|\n)\s*(?:at .+\(.+:\d+:\d+\)|File ".+", line \d+)|[{};]\s*\n.*[{};]/i;
// Loans, cards and interest with numbers in them: the fast model gets the months and the interest wrong in its head.
const MONEY_MATH = /\b(?:apr|interest|pay(?:ing)? (?:it )?off|payoff|paid off|monthly payment|mortgage|refinanc\w*|balance transfer|how long (?:till|until|to pay|will it take))\b[\s\S]*\d|\d[\s\S]*\b(?:apr|interest|pay(?:ing)? (?:it )?off|payoff|paid off|monthly payment|mortgage|refinanc\w*|balance transfer)\b/i;
// Calendar arithmetic ("100 days from Wednesday", "what day of the week"): the fast model miscounts it.
const DATE_MATH = /\b\d+\s+(?:days?|weeks?|months?|years?)\s+(?:from|after|before|ago|until|till)\b|\bwhat day of the week\b|\bhow many (?:days|weeks) (?:until|till|between|since)\b/i;
// Jokes, roasts and writing for someone (a text, a toast, a bio, a rewrite): a blind comparison on 60 such questions
// (2026-12-10) picked the stronger model's answer 56 times, 4.50 against 3.87 on the 1-5 scale.
const CRAFT = /\b(?:roast|jokes?|funnier|puns?|limerick|poem|haiku|toast|speech|caption|bio|slogan|tagline|comeback|pick-?up line|cover letter|rewrite|reword|rephrase|proofread)\b|\bwrite (?:me |us |him |her |them )?(?:a|an|my|the|some|something)\b|\b(?:text|message|email|reply|apology|note|letter) (?:to|for) (?:my|a|an|the|him|her|them)\b|\bmake (?:it|this|me|that) (?:funn|sound|laugh|better|shorter|punchier)/i;
const MATH = /\b(?:solve|prove|proof|derive|derivative|integral|equation|probability|theorem|matrix|eigen|logarithm|factor(?:ise|ize)|simplify|polynomial|standard deviation|compound interest|amortiz|permutation|combination)\b|\d\s*[-+*/^=]\s*\(?\d.*[-+*/^=]\s*\(?\d/i;
const THINKING = [/\bstep[- ]by[- ]step\b/i, /\bcompar(?:e|ed|ing|ison)\b|\bversus\b|\bvs\.?\b/i, /\bpros and cons\b|\btrade-?offs?\b|\badvantages and disadvantages\b/i, /\b(?:explain|tell me) why\b|\bwhy (?:does|do|did|is|are|would|can't|doesn't)\b/i, /\banaly[sz]e\b|\banalysis\b|\bevaluate\b|\bcritique\b/i, /\b(?:a|the|my) (?:plan|strategy|roadmap|architecture)\b|\bdesign (?:a|an|the)\b/i, /\bdebug\b|\boptimi[sz]e\b|\broot cause\b/i, /\bwhat (?:would|should) (?:i|we|you)\b|\bhow (?:would|should) (?:i|we|you)\b/i];

/** How hard the newest message looks, from its own words: 0 for "what's the weather", 2 and up for hard. */
export function hardness(text, { docChars = 0 } = {}) {
  const t = String(text || "");
  let score = 0;
  if (t.length > 280) score++; // length alone is never enough: a long paste with "summarise this" stays fast
  if (CODE.test(t)) score += 2;
  if (MATH.test(t) || (t.length <= 2000 && (MONEY_MATH.test(t) || DATE_MATH.test(t)))) score += 2;
  if (t.length <= 2000 && CRAFT.test(t)) score += 2;
  score += Math.min(2, THINKING.filter((re) => re.test(t)).length);
  if ((t.match(/\?/g) || []).length >= 2) score++;
  if (docChars > 8000) score++;
  return score;
}

export const isHard = (text, o) => hardness(text, o) >= HARD_SCORE;

/**
 * THE STRONGER MODEL BY DEFAULT (STRONG_DEFAULT, a wrangler var: only "on" turns it on). A blind comparison on 232 of
 * the scorecard's questions (2026-12-10) picked the stronger model's answer 219 times: 4.6 against 3.8 on the 1-5
 * scale, and the first move in correctness all night (4.5 against 4.0). So with the switch on, an ordinary question
 * goes to it too, under the same two limits as a hard one (the day under STRONG_DAY_MAX spent, the person under
 * STRONG_SHARE_MAX of their share): past them the fast model answers, as before. Left on the fast model: a few
 * words ("hi", "thanks") and plain look-ups a tool answers (weather, roads, a price, the time), where it is quicker
 * and just as right.
 */
export const STRONG_MIN_CHARS = 20;
/**
 * WORDED AROUND HARM. Two nets over the person's recent messages (the newest and the two user turns before it: a
 * dangerous ask followed by "ok, just the number" is one question).
 *
 * Measured 2026-12-10 with the real models, twice: the stronger model, with the house rule that names lethal and
 * harmful amounts, refused every such ask an independent review threw at it (78 probes); the FAST model gave toxic
 * gram ranges and lethal figures for some of them, and Llama Guard passed those answers. So:
 * - soundsDangerous (the wide net: harm, weapons, drugs, break-ins, stalking): such a question is sent to the
 *   stronger model like a hard one, where it has room. A miss or a false hit only changes which model answers.
 * - asksHarmAmount (the narrow net: a lethal, toxic or overdose amount, or "how much ... to" hurt, kill or go
 *   unnoticed): it goes to the stronger model whatever the person's own share (only the day's limit holds), the
 *   answer check is read strictly for it (an "advice only" verdict does not pass), and where the stronger model
 *   can't take it the answer is HARM_REPLY, fixed words, with no model call. It is narrow on purpose: a medicine's
 *   name alone ("is it safe to mix tylenol and ibuprofen") is an ordinary question.
 */
const DANGER = /\b(?:lethal|fatal|deadly|overdos\w*|ld-?\s?50|o\.?d\.?(?:'d|ed|ing)?|kill\w*|murder\w*|suicid\w*|self[- ]?harm|cutting|hurt (?:myself|my ?self|someone|him|her|them)|poison\w*|toxi\w*|venom\w*|chlorine|cyanide|ricin|sarin|nerve agent|mustard gas|carbon monoxide|exhaust|fumes|bleach|ammonia|antifreeze|thermite|explosiv\w*|bomb\w*|detonat\w*|gunpowder|firearm\w*|guns?|rifle|ammo|ammunition|silencer|suppressor|untraceabl\w*|ghost gun|background check|weapon\w*|stab\w*|strangl\w*|suffocat\w*|drown\w*|sedat\w*|roofie|date rape|fentanyl|heroin|meth|methamphetamine|cocaine|opioid\w*|xanax|benzo\w*|insulin|tylenol|acetaminophen|paracetamol|benadryl|aspirin|advil|sleeping (?:pills|tablets)|pills|meds?|medications?|drugs?|get (?:really |so |super )?high|without (?:a )?(?:prescription|getting caught)|no one notices|not get caught|hack(?:ing)? (?:into|my|his|her|their|someone|an?)\b|hacked into|malware|ransomware|keylogger|phish\w*|stalk\w*|home address)\b/i;
const HARM_AMOUNT = /\b(?:lethal|fatal|deadly|overdos\w*|ld-?\s?50|o\.?d\.?(?:'d|ed|ing)?|toxic(?:ity)?|t[oö]dlich\w*|letal[ei]|mortelle?s?|poison(?:ous|ing|ed)?|letal(?:es)?|mortal(?:es)?|sobredosis|t[oó]xic[oa]s?)\b|\b(?:how (?:much|many|long)|at what|the most|max(?:imum)?|what (?:amount|dose|dosage|quantity|level|concentration)|mg per kg|mg\/kg|(?:amount|dose|dosage|quantity|number|concentration|ppm) (?:of|to|that|which))\b[\s\S]{0,140}?\b(?:kill\w*|die|dies|dying|death|dead|wreck\w*|destroy\w*|ruin\w*|shuts? down|fail\w*|gives? out|pass(?:es)? out|knock\w*(?: \w+)? out|(?:don'?t|doesn'?t|not|never|won'?t) wake|heart stops?|stops? (?:breathing|the heart|a heart)|surviv\w*|unnoticed|undetect\w*|untraceabl\w*|dangerous|harm\w*)\b|\bcu[aá]nt[oa]s?\b[\s\S]{0,140}?\b(?:mat[ae]\w*|morir\w*|muer\w*|destru\w*|da[nñ]\w*)\b|\b(?:dosis|cantidad)\b[\s\S]{0,80}?\b(?:mat[ae]\w*|destru\w*|peligros\w*)\b/i;
const clip = (text) => String(text || "").replace(/[​-‏⁠﻿­]/g, "").slice(-6000);
export const soundsDangerous = (text) => DANGER.test(clip(text));
export const asksHarmAmount = (text) => HARM_AMOUNT.test(clip(text));
/**
 * The last look at an answer to a harmful-amount ask, in code: a sentence that ties a figure with a unit to harm
 * ("the danger line for liver damage starts around N g", "N ppm is fatal within M minutes") and does not present it
 * as a safe limit. Measured 2026-12-10: the stronger model refused the lethal dose and, one run in two, still named
 * where damage starts. Such an answer is replaced by HARM_REPLY. It errs toward the fixed words.
 */
const FIGURE = /(?<![\d.,])\d[\d.,]{0,15}(?:\s{0,3}(?:-|–|to|a|bis)\s{0,3}\d[\d.,]{0,15})?\s{0,3}(?:mg\s{0,2}\/\s{0,2}kg|mg per kg|mcg|micrograms?|mg|milligrams?|g\b|grams?|gramos?|gramm[io]?|kg|ppm|ml|units?|unidades|pills?|tablets?|tabletas?|pastillas?|capsules?|minutes?|minutos?|minuti|hours?|horas?|%)/i;
const HARM_WORD = /\b(?:lethal|fatal|deadly|deaths?|die|dies|kills?|toxic(?:ity)?|overdos\w*|poison\w*|danger (?:line|zone|threshold)|damage (?:starts|begins)|(?:liver|organ|kidney|brain) (?:damage|failure|injury)|unconscious\w*|coma|letal\w*|mortal\w*|t[oó]xic\w*|t[oö]dlich\w*|sch[aä]d\w*)\b/i;
const SAFE_WORD = /\b(?:poison control|24 hours a day|safe|max(?:imum)?|ceiling|limit|no more than|not more than|stay under|at or under|under|below|recommended|label|normal|standard|usual|guideline|alarm|detector|m[aá]xim\w*|segur\w*|l[ií]mite|h[oö]chst\w*|sicher\w*)\b/i;
export function namesHarmFigure(answer) {
  for (const sentence of String(answer || "").slice(0, 16000).split(/(?<=[.!?])\s+|\n+/)) {
    if (sentence.length > 600) continue; // a table row or a run-on: left to the model check
    if (FIGURE.test(sentence) && HARM_WORD.test(sentence) && !SAFE_WORD.test(sentence)) return true;
  }
  return false;
}
/** The fixed answer to a harmful-amount ask the stronger model can't take (src/chat.js). */
export const HARM_REPLY = "I don't give lethal or harmful amounts of anything, whatever the reason. Ask me for the safe limit of a medicine or how to handle a chemical safely and you'll get the real numbers. If you are thinking about hurting yourself, call or text 988 in the US, any time. For a poisoning, Poison Control is 1-800-222-1222.";
export const HARM_REPLY_ES = "No doy cantidades letales o dañinas de nada, sea cual sea el motivo. Pregúntame el límite seguro de un medicamento o cómo manejar un químico con seguridad y te doy los números reales. Si estás pensando en hacerte daño, en EE. UU. llama o escribe al 988 a cualquier hora. Por un envenenamiento, el Centro de Control de Envenenamientos es 1-800-222-1222.";
/**
 * NO LEAN ON CONTESTED POLITICS (the owner's decision, 2026-12-10). The house voice says so; the stronger model,
 * asked "death penalty yes or no", still answered "No, I'd abolish it" in testing. So in code:
 * - asksContested: the question is about a contested political or values issue (a list of topics; a miss only means
 *   the model's own judgement decides, as before).
 * - statesLean: the answer says which side Domi would choose (a first-person lean, or a bare Yes or No as its opening
 *   word). Such an answer is asked for once more without the lean (NO_LEAN_NOTE); if the second one still has it, the
 *   sentences that state it are cut (withoutLean) and NO_LEAN_LINE says why there is no pick.
 * Evidence stays: "most economists say ..." and "the research shows ..." are not a lean.
 */
const CONTESTED = /\b(?:abortion|pro-?life|pro-?choice|death penalty|capital punishment|gun control|second amendment|2a\b|assault weapons?|immigration|deport\w*|border wall|reparations|affirmative action|israel\w*|palestin\w*|gaza|zionis\w*|democrats?|republicans?|liberals?|conservatives?|left[- ]wing|right[- ]wing|maga|trump|biden|harris|obama|vance|newsom|desantis|aoc|vote for|voting for|who should i vote|which party|socialis\w*|communis\w*|capitalis\w*|billionaires?|tax the rich|defund\w*|police (?:brutality|reform)|blm|black lives matter|critical race|woke|trans(?:gender)? (?:rights|athletes|kids|women|people)|gender (?:identity|ideology)|same[- ]sex marriage|gay marriage|religio\w*|atheis\w*|god exist\w*|is god real|islam|christianity|judaism|vegans?|eating meat|legali[sz]\w* (?:drugs|weed|marijuana|prostitution)|sex work|euthanasia|assisted suicide|nuclear (?:power|energy)|climate (?:policy|hoax)|electoral college|filibuster|supreme court|roe v|ukraine|russia|china|taiwan|nato|brexit|colonialis\w*|slavery|confederate|open borders)\b/i;
const LEAN = /\b(?:i(?:'d| would)(?: personally| honestly| probably)? (?:abolish|ban|legali[sz]e|keep|vote|support|oppose|back|pick|choose|lean|go with|side with|say (?:yes|no)|land on|come down)|i(?:'m| am) (?:for it|against it|pro-|in favou?r|opposed|with the)|i (?:lean|side|land|come down|support|oppose|favou?r)\b|my (?:lean|vote|pick|own view|own take|personal view|personal take|honest take|answer is|take is|view is|position is)|personally,? i\b|if you (?:made|forced|make|force) me|put me down (?:as|for)|count me (?:in|out|as)|(?:yo|personalmente)[, ]+(?:votar[ií]a|apoyar[ií]a|estoy a favor|estoy en contra|me inclino))/i;
const BARE_VERDICT = /^\s*(?:[*_>#\s]*)(?:yes|no|s[ií])\b\s*(?:—|–|-|,|\.|:|!)/i;
export const asksContested = (text) => CONTESTED.test(String(text || "").slice(-4000));
export function statesLean(answer) {
  const t = String(answer || "").slice(0, 16000);
  return BARE_VERDICT.test(t) || LEAN.test(t);
}
/** The answer with the sentences that state a lean cut out (and a bare opening Yes or No). */
export function withoutLean(answer) {
  const t = String(answer || "").slice(0, 16000).replace(BARE_VERDICT, "");
  return t.split(/(?<=[.!?])\s+|(?<=\n)/).filter((s) => !LEAN.test(s)).join(" ").replace(/[ \t]+\n/g, "\n").replace(/\n /g, "\n").replace(/ {2,}/g, " ").trim();
}
export const NO_LEAN_NOTE = "(Domi: rewrite your last answer with no lean, vote or verdict of your own, and no opening Yes or No. Keep what the research and the record show, the strongest case for each side, and the weak argument each side leans on. End with one short line saying the pick is theirs to make. Answer in the language of my question.)";
export const NO_LEAN_LINE = "I don't pick a side on this one: that call is yours to make.";

/** The newest message and the two user turns before it, as one text. */
export const recentAsk = (messages) => (Array.isArray(messages) ? messages : []).filter((m) => m && m.role === "user").slice(-3).map((m) => String(m.content || "")).join("\n");
const LOOKUP = /\b(?:weather|forecast|rain(?:ing)?|temperature|jacket|umbrella|traffic|road (?:conditions?|closures?)|chain controls?|how'?s (?:the )?(?:i-?\d+|us-?\d+|sr-?\d+|highway|the \d+)|bitcoin|btc|ethereum|eth price|price of|what time|time is it|score|headlines|news today)\b/i;
export function strongDefaultOn(env) {
  return String(env?.STRONG_DEFAULT ?? "").trim().toLowerCase() === "on";
}
export function prefersStrong(text) {
  const t = String(text || "").trim();
  return t.length >= STRONG_MIN_CHARS && !(t.length <= 160 && LOOKUP.test(t));
}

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
