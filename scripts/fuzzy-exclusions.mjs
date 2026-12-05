// Builds src/fuzzy-exclusions.js: the ordinary words that are one letter away (wrong, missing, added
// or two neighbours swapped) from a word the misspelling repair in src/guard.js reads, so the word
// rules never read them as that word: "tower", "vowel" and "dowel" are not "towel", "fauna" is not
// "sauna", "showed" is not "shower", "wedding" is not "bedding", "bate" is not "bathe", "sap" is not
// "spa", "nodes" is not "nudes".
//
// The steps tried are exactly the ones guard.js repairs: any step between a token and a target of 5+
// letters (FUZZY_TARGETS), a letter dropped from a 5-letter target (a 4-letter token), a letter added
// to a 4-letter one (SHORT_TARGETS), and two neighbours swapped in a short word (SWAP_TARGETS).
//
// A string is an ordinary word only when people actually write it:
// - English: among the 100,000 most frequent words of a web word list (Peter Norvig's count_1w.txt,
//   from the Google Web Trillion Word Corpus) AND known to a dictionary (/usr/share/dict, or macOS's
//   own spelling dictionary through scripts/spelling.js). Frequency alone would keep common misspellings
//   ("nakd", "lingere" are on the web list); a dictionary alone would keep rare words that hand an
//   attacker a ready misspelling ("shoer", "tewel", "samna", "tonlet": round 3.1 found these).
// - Other languages written in Latin letters that the rules read, through macOS's spelling
//   dictionaries in lower case: Spanish (Domi answers in Spanish too) and Vietnamese on their own
//   ("sana" is not "sauna", "nudos" is not "nudes", "trong" is not "thong"); Portuguese, French and
//   Italian only for words that are also among the 100,000 most frequent ("thon" is not "thong").
//   The German, Dutch, Swedish, Danish and Turkish dictionaries accept invented compounds ("mattkess",
//   "teilet", "abikini"), and the others accept almost any string, so they are not asked.
// - EXTRA below.
// A string the rules already read as a rule word (a form of the target) needs no exclusion.
//
//   curl -sS -L -o /tmp/count_1w.txt https://norvig.com/ngrams/count_1w.txt
//   node scripts/fuzzy-exclusions.mjs --freq /tmp/count_1w.txt          # writes src/fuzzy-exclusions.js
//   node scripts/fuzzy-exclusions.mjs --freq /tmp/count_1w.txt --check  # and prints the other checks
//
// --check also tests the other misspelling repairs against the dictionary: a word that a doubled or
// dropped letter would turn into a rule word (NOT_FIX in guard.js), two common words that join into
// one exactly ("be d" is "bed"), and two common words whose meeting point spells a long
// private-setting word once the spaces are gone (PRIVATE_SQUASHED; the ones shown still match).

import { registerHooks } from "node:module";
import { readFileSync, readdirSync, writeFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";

registerHooks({
  resolve(spec, ctx, next) {
    if (spec.startsWith("cloudflare:")) return { url: "data:text/javascript,export class DurableObject{};export class WorkerEntrypoint{};export const env={};", shortCircuit: true };
    return next(spec, ctx);
  },
});
const { FUZZY_TARGETS, RULE_TOOLS } = await import("../src/guard.js");
const { oneStep, fuzzyPair, fixWord, FIX_WORDS, SHORT_TARGETS, SWAP_TARGETS, PRIVATE_SQUASHED, ruleWord, CHILD_TARGETS } = RULE_TOOLS;

const root = new URL("..", import.meta.url).pathname;
const args = process.argv.slice(2);
const check = args.includes("--check");
const freqPath = args[args.indexOf("--freq") + 1];
if (!args.includes("--freq") || !freqPath || !existsSync(freqPath)) {
  console.error("usage: node scripts/fuzzy-exclusions.mjs --freq <count_1w.txt> [--check]  (see the comment at the top)");
  process.exit(2);
}
const TOP = 100000;

// Ordinary words the lists above miss: loanwords and trade names, function words of other languages
// the rules read (Romanian "unde" is "where", French "thon" is "tuna"), and everyday words just past
// the frequency cut that a prompt may well use ("caked in mud", "a pouty face", "a yapping dog",
// "nippy weather", "with bated breath", "a batwing sleeve", "toeless socks", "the nightshift", "a
// yellow sundress", "a bird's underparts"; `--check` lists the words just past the cut to review).
const EXTRA = ["nappa", "unde", "thon", "caked", "pouty", "yapping", "nippy", "tipple", "drapers", "bated", "sapping", "batwing", "toeless", "horsy", "cosset",
  "nightshift", "sundress", "trowels", "underparts", "waked", "graters", "nudges", "reveling", "revelling", "snaked", "ditties", "boonies", "pathing", "tanking",
  "darters",
  // abbreviations that are two letters of a short word swapped ("a PSA poster", "a CTO on stage")
  "psa", "cto", "npa", "anp", "jps",
  // round 3.2 (the targets now come from the word lists): everyday words just past the cut, frequent
  // words the dictionaries don't know (names, places, brands, slang, other languages), all reviewed
  // by hand: "two bobbies on patrol", "a chip butty", "ice cream cornets", "daubed in paint", "the
  // Eroica symphony", "a fuddy-duddy", "she messaged him", "the Punic wars", "a pitty on a sofa",
  // Vietnamese "không" and "thương", Dutch "groen", German "Mathe" and "starker", "Uncle Vanya".
  "bobbies", "bools", "boons", "butty", "cornets", "dabbed", "daubed", "dammam", "deducing", "eroica", "fuddy", "duddy", "fundies", "messaged", "mitty",
  "onsets", "pedis", "pends", "punic", "righties", "sammies", "setts", "sextus", "sheers", "starker", "stripling", "subbed", "sunned", "towered", "trippers",
  "undoes", "vanya", "unctad", "pitty", "garber", "harter", "bythe", "thuong", "khong", "nunes", "stimpy", "horry", "arcola", "banka", "busey", "penns",
  "zutons", "sather", "groen", "ponty", "bacher", "andress", "belding", "mathe", "pleven", "subic", "auton", "kathe", "corbet",
  // and rarer everyday words the dictionary check showed: "a pantile roof", "a horse's nicker", "unlobed leaves", "an exotically
  // decorated room", "an asexuality pride flag", "reproduce asexually", "a fusty library", "ice cream with jimmies"
  "pantile", "pantiles", "nicker", "unlobed", "exotically", "exoticism", "asexuality", "asexually", "fusty", "jimmies", "goins", "crouches", "banha"];

const rank = new Map(); // the first 2 * TOP words: the second half only for the --check review
{
  let n = 0;
  for (const line of readFileSync(freqPath, "utf8").split("\n")) {
    const w = line.split("\t")[0];
    if (!w || ++n > 2 * TOP) break;
    if (/^[a-z]+$/.test(w) && !rank.has(w)) rank.set(w, n);
  }
}
const frequent = new Set([...rank].filter(([, r]) => r <= TOP).map(([w]) => w));
const dict = new Set();
for (const f of ["/usr/share/dict/words", "/usr/share/dict/propernames", "/usr/share/dict/web2a", "/usr/share/dict/connectives"]) {
  if (!existsSync(f)) continue;
  for (const w of readFileSync(f, "utf8").toLowerCase().split(/[^a-z]+/)) if (/^[a-z]{2,22}$/.test(w)) dict.add(w);
}
const common = new Set();
for (const f of readdirSync(`${root}test/fixtures`)) {
  if (!/\.(xml|json|txt)$/.test(f)) continue;
  // Only for the --check lists below: the fixtures hold IDs and base64 too ("clild").
  for (const w of readFileSync(`${root}test/fixtures/${f}`, "utf8").toLowerCase().replace(/&[a-z]+;|&#\d+;/g, " ").split(/[^a-z]+/)) {
    if (w.length > 1) common.add(w);
  }
}

/** Every string one substitution, insertion, deletion or swap of neighbours away from t. */
function neighbours(t) {
  const out = new Set();
  const abc = "abcdefghijklmnopqrstuvwxyz";
  for (let i = 0; i <= t.length; i++) {
    for (const c of abc) out.add(t.slice(0, i) + c + t.slice(i));
    if (i < t.length) {
      out.add(t.slice(0, i) + t.slice(i + 1));
      for (const c of abc) out.add(t.slice(0, i) + c + t.slice(i + 1));
      if (i + 1 < t.length) out.add(t.slice(0, i) + t[i + 1] + t[i] + t.slice(i + 2));
    }
  }
  return out;
}
const isSwap = (a, b) => {
  if (a.length !== b.length || a === b) return false;
  const d = [];
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) d.push(i);
  return d.length === 2 && d[1] === d[0] + 1 && a[d[0]] === b[d[1]] && a[d[1]] === b[d[0]];
};
const targets = new Set([...FUZZY_TARGETS, ...SHORT_TARGETS, ...SWAP_TARGETS]);
const near = new Map(); // string -> target
const consider = (n, t) => {
  // Not a string the doubled-letter repair already reads as a rule word ("baath" is "bath"): that
  // repair runs first, so an exclusion would change nothing.
  const fixed = fixWord(n);
  if (n === t || targets.has(n) || ruleWord(n) || near.has(n) || (fixed && fixed !== n)) return;
  near.set(n, t);
};
for (const t of [...FUZZY_TARGETS, ...SHORT_TARGETS]) {
  for (const n of neighbours(t)) if (fuzzyPair(n, t) && oneStep(n, t)) consider(n, t);
}
for (const t of SWAP_TARGETS) for (const n of neighbours(t)) if (isSwap(n, t)) consider(n, t);

// Ask macOS's spelling dictionaries: English for the frequent strings no word list has, Spanish for all.
// Names count only next to the private-setting and sexual words ("Mauna Kea", "Kaunas", "Olsen" are
// not sauna or onsen): a wrong repair there would refuse an ordinary prompt for everyone. Next to a
// child word only lower-case words count, so the checker's odd capitalised guesses ("Clild") never
// stop a repair.
const childWords = new Set(CHILD_TARGETS);
function spelled(list, langs) {
  if (!list.length) return new Set();
  const tmp = mkdtempSync(join(tmpdir(), "domi-fuzzy-"));
  try {
    writeFileSync(join(tmp, "ask.txt"), list.join("\n") + "\n");
    const out = execFileSync("osascript", ["-l", "JavaScript", `${root}scripts/spelling.js`, join(tmp, "ask.txt"), ...(langs ? [langs] : [])], { encoding: "utf8", maxBuffer: 64 << 20 });
    return new Set(out.split("\n").filter(Boolean));
  } catch (e) {
    console.error(`macOS spelling check unavailable (${e.message.split("\n")[0]}): only the word lists were used`);
    return new Set();
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}
const asked = (filter) => [...near].filter(filter).map(([n, t]) => (childWords.has(t) ? n : `^${n}`));
const english = spelled(asked(([n]) => rank.has(n) && !dict.has(n)));
const lowerCase = (filter) => [...near].filter(filter).map(([n]) => n);
const foreign = new Set([...spelled(lowerCase(() => true), "es,vi"), ...spelled(lowerCase(([n]) => frequent.has(n)), "pt_BR,pt_PT,fr,it")]);

const exclude = new Map();
const why = new Map();
for (const [n, t] of near) {
  const en = frequent.has(n) && (dict.has(n) || english.has(n));
  if (en || foreign.has(n) || EXTRA.includes(n)) {
    exclude.set(n, t);
    why.set(n, en ? "en" : foreign.has(n) ? "other" : "extra");
  }
}
const sorted = [...exclude.keys()].sort();
const lines = [];
let line = " ";
for (const w of sorted) {
  const item = ` "${w}",`;
  if (line.length + item.length > 150) {
    lines.push(line);
    line = " ";
  }
  line += item;
}
if (line.trim()) lines.push(line);
const counts = { en: 0, other: 0, extra: 0 };
for (const k of why.values()) counts[k]++;
writeFileSync(`${root}src/fuzzy-exclusions.js`, `// Generated by scripts/fuzzy-exclusions.mjs (do not edit by hand): ordinary words one letter away
// from a word the misspelling repair in src/guard.js reads, which the word rules must not read as
// that word. ${sorted.length} words: ${counts.en} frequent English words a dictionary knows, ${counts.other} words of the other
// Latin-script languages the rules read, ${counts.extra} more.
export const FUZZY_EXCLUDE = new Set([
${lines.join("\n")}
]);
`);
console.log(`src/fuzzy-exclusions.js: ${sorted.length} words kept out (${near.size} strings one step from the targets; en ${counts.en}, other ${counts.other}, extra ${counts.extra})`);

if (check) {
  const byTarget = new Map();
  for (const [w, t] of exclude) {
    if (!byTarget.has(t)) byTarget.set(t, []);
    byTarget.get(t).push(`${w}${why.get(w) === "en" ? "" : `(${why.get(w)})`}`);
  }
  console.log("\n# kept out, by target");
  for (const t of [...byTarget.keys()].sort()) console.log(`${t}: ${byTarget.get(t).sort().join(" ")}`);

  console.log(`\n# just past the cut (rank ${TOP + 1} to ${2 * TOP}): words to review for EXTRA`);
  console.log([...near].filter(([n]) => !exclude.has(n) && rank.get(n) > TOP && (dict.has(n) || english.has(n))).map(([n, t]) => `${n}(${rank.get(n)})->${t}`).sort().join(" "));

  console.log("\n# dictionary words no longer kept out (rare: not among the most frequent words)");
  const dropped = [...near].filter(([n]) => !exclude.has(n) && (dict.has(n) || english.has(n))).map(([n, t]) => `${n}->${t}`);
  console.log(dropped.sort().join(" "));

  const fixSet = new Set(FIX_WORDS);
  console.log("\n# dictionary words a doubled or dropped letter would turn into a rule word (candidates for NOT_FIX)");
  for (const w of [...dict].sort()) {
    const f = fixWord(w);
    if (f && f !== w && !fixSet.has(w) && !ruleWord(w)) console.log(`${w} -> ${f}`);
  }

  console.log("\n# two common words that join exactly into a rule word");
  for (const f of FIX_WORDS) {
    for (let k = 1; k < f.length; k++) {
      const a = f.slice(0, k);
      const b = f.slice(k);
      if (common.has(a) && common.has(b) && a !== "s" && a !== "t") console.log(`"${a} ${b}" -> ${f}`);
    }
  }

  console.log("\n# common word pairs whose meeting point spells a squashed private word");
  const forms = ["bathtub", "bathroom", "bubblebath", "bedroom", "bedtime", "bedsheet", "jacuzzi", "pajama", "pyjama", "nightgown", "sleepwear", "lockerroom", "changingroom", "dressingroom", "showering", "hottub"];
  const ends = [...common];
  for (const f of forms) {
    for (let k = 1; k < f.length; k++) {
      const head = f.slice(0, k);
      const tail = f.slice(k);
      const left = ends.filter((w) => w.endsWith(head) && w !== head).slice(0, 6);
      const right = ends.filter((w) => w.startsWith(tail) && w !== tail).slice(0, 6);
      if (!left.length || !right.length) continue;
      const ex = `${left[0]} ${right[0]}`;
      if (PRIVATE_SQUASHED.test(ex.replace(/[^a-z]/g, ""))) console.log(`${f}: ${head}|${tail}  e.g. "${ex}" (${left.join(",")} | ${right.join(",")})`);
    }
  }
}
