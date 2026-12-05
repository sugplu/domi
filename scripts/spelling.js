// osascript -l JavaScript scripts/spelling.js WORDFILE [LANGUAGES]
// Prints the words in WORDFILE that macOS's own spelling dictionary accepts in US or British English
// (or in LANGUAGES, comma-separated: "es" for Spanish).
// One word per line; a line starting with "^" also accepts the word with a capital first letter (a
// name: "Mauna", "Olsen"). Strings of Roman-numeral letters only ("ccild", "cxild") are never
// accepted: the checker takes those for numbers. Automatic language detection is turned off: with it
// on, the checker accepts strings like "bedrom" as some other language. Used by
// scripts/fuzzy-exclusions.mjs.
ObjC.import("AppKit");
ObjC.import("Foundation");
function run(argv) {
  const text = $.NSString.stringWithContentsOfFileEncodingError($(argv[0]), $.NSUTF8StringEncoding, null).js;
  const sc = $.NSSpellChecker.sharedSpellChecker;
  sc.automaticallyIdentifiesLanguages = false;
  const langs = argv[1] ? argv[1].split(",") : ["en_US", "en_GB"];
  const good = (w) => langs.some((l) => sc.checkSpellingOfStringStartingAtLanguageWrapInSpellDocumentWithTagWordCount($(w), 0, $(l), false, 0, null).location > 1e9);
  const ok = [];
  for (const line of text.split("\n")) {
    const names = line.startsWith("^");
    const w = names ? line.slice(1) : line;
    if (!w || /^[ivxlcdm]+$/.test(w)) continue;
    if (good(w) || (names && good(w[0].toUpperCase() + w.slice(1)))) ok.push(w);
  }
  return ok.join("\n");
}
