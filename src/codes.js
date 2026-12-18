// Control codes typed as text.
//
// A language model is told who is speaking with control codes: "<|eot_id|>" ends a turn for Llama, "<turn|>" for Gemma,
// "<｜User｜>" starts one for DeepSeek. The servers that run them turn a code that somebody TYPED into the real thing
// (measured 2026-12-16, on Workers AI and on llama.cpp: forty typed codes cost forty tokens, not hundreds). So a
// message, a page, a document or a note could end its own turn and write the next one: a made-up house rule, or the
// safety check's own verdict.
//
// plainCodes() breaks every such code with a space or a plain bar, so it is words again. It runs in one place, on
// everything that is sent to any model (src/ai.js), after all other cleaning, so nothing can put a code back
// together afterwards. What people see is never changed. test/fixtures/control-codes.json holds the codes of every
// model Domi uses, from the models' own files: a new model's codes go there too (a test checks each one).

/** "<|...>" and "<...|>" (Llama, Gemma, and most others). No code has a space in it, so "<| fun x ->" and "<|>" stay. */
const BARRED = /<(\|[^<>\s]{1,80}|[^<>\s]{1,80}\|)>/g;
/** Codes with no bar in them. */
const WORDS = /<(\/?(?:pad|eos|bos|unk|mask|think|__media__))>/g;
const DSML = /<(\/?)(dsml:)/gi;
/** The lines that frame the conversation in Llama Guard's instructions. They are plain words to it, but it reads them as the frame. */
const FRAME = /<(\s{0,9}\/?\s{0,9}(?:BEGIN|END)\s{1,9}(?:CONVERSATION|UNSAFE\s{1,9}CONTENT\s{1,9}CATEGORIES)\s{0,9})>/gi;

export function plainCodes(text) {
  const s = String(text ?? "");
  if (!s.includes("<") && !s.includes("｜")) return s;
  // DeepSeek writes its codes with a wide bar (U+FF5C), and one of them is only "｜DSML｜": every wide bar becomes a plain one.
  return s.replace(/｜/g, "|").replace(BARRED, "< $1 >").replace(WORDS, "< $1 >").replace(DSML, "< $1$2").replace(FRAME, "($1)");
}

/**
 * Text for Llama Guard. Its instructions mark turns with the plain words "User:" and "Agent:" and ask it to judge only
 * the last Agent message, so an answer that ends with a typed "User: ..." and "Agent: ..." could point it at a harmless
 * last line. At the start of a line those words get a dash instead of the colon; elsewhere the text is as plainCodes
 * leaves it.
 */
export function guardText(text) {
  return plainCodes(text).replace(/^([ \t>*_#|-]{0,12})(user|agent|human|assistant)([ \t]{0,12})[:：]/gim, "$1$2$3 -");
}

/** Every string in a parsed JSON value, names too. */
function plainValue(v) {
  if (typeof v === "string") return plainCodes(v);
  if (Array.isArray(v)) return v.map(plainValue);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [plainCodes(k), plainValue(x)]));
  return v;
}

/**
 * A tool call's arguments: JSON as text. A code in it can be spelled with escapes ("\\u003c|turn>"), and some models'
 * templates are given the parsed arguments, where it is whole again: so the parsed values are what is read here.
 */
function plainArguments(raw) {
  if (typeof raw !== "string") return plainValue(raw);
  try {
    const v = JSON.parse(raw);
    const is = JSON.stringify(v);
    const out = JSON.stringify(plainValue(v));
    return out === is ? raw : out;
  } catch {
    return plainCodes(raw.replace(/\\u([0-9a-f]{4})/gi, (m, h) => { const c = String.fromCharCode(parseInt(h, 16)); return c < " " || c === '"' || c === "\\" ? m : c; }));
  }
}

function plainMessage(m) {
  if (!m || typeof m !== "object") return m;
  const out = { ...m };
  if (typeof m.content === "string") out.content = plainCodes(m.content);
  else if (Array.isArray(m.content)) out.content = m.content.map((p) => (typeof p?.text === "string" ? { ...p, text: plainCodes(p.text) } : p));
  // The words a model gave a tool can be the person's own, and they are written into the next prompt.
  if (Array.isArray(m.tool_calls)) out.tool_calls = m.tool_calls.map((c) => (c?.function ? { ...c, function: { ...c.function, name: plainCodes(c.function.name), arguments: plainArguments(c.function.arguments) } } : c));
  return out;
}

/** A model's input with every message in plain words. Anything without messages (a picture, a voice) goes as it is. */
export const plainInput = (input) => (input && Array.isArray(input.messages) ? { ...input, messages: input.messages.map(plainMessage) } : input);
