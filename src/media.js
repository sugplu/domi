// Media: make and edit images (FLUX.2 klein), speak (Deepgram Aura-2), listen (Whisper) and
// read documents (env.AI.toMarkdown). Nothing is stored: every result goes straight back. The only
// thing kept is the SHA-256 of each picture Domi makes (with the SHA-256 of the words it was drawn
// from), for 2 hours, so it can edit its own pictures and check an edit against the first idea.

import { readJsonCapped, jsonError, json, personKey, isOnion, HttpError } from "./http.js";
import { budgetMeter, imageUsd, speakUsd, listenUsd, USD_PER_NEURON, capMessage, rememberProof, provenProof, pictureProof, sha256Hex, limitKey } from "./budget.js";
import { llamaGuard, imageRuleHit, imagePromptCheck, pictureCheck, minorLook, editRuleHit, mentionsMinor, personLikely, IMAGE_REFUSALS, MAX_SCREENED_PROMPT } from "./guard.js";
import { prescreen } from "./safety.js";
import { aiFor, BRAIN } from "./ai.js";
import { plainCodes } from "./codes.js";
import { ZW } from "./links.js";

export const IMAGE_MODEL = "@cf/black-forest-labs/flux-2-klein-4b";
export const TTS_EN = "@cf/deepgram/aura-2-en";
export const TTS_ES = "@cf/deepgram/aura-2-es";
export const STT = "@cf/openai/whisper-large-v3-turbo";

export const MAX_IMAGE_BYTES = 1.5 * 1024 * 1024; // decoded photo size (the page downscales to 1024 px first)
export const MAX_AUDIO_BYTES = 2 * 1024 * 1024; // about 2 minutes of Opus
export const MAX_DOC_BYTES = 10 * 1024 * 1024;
export const MAX_DOC_CHARS = 40000;
export const PLAIN_READ_BYTES = 256 * 1024; // a CSV, text, Markdown or JSON file: only its start is read
export const MAX_CONVERTED_CHARS = 200000; // what toMarkdown returns, cut before any cleaning
export const MAX_SPEAK_CHARS = 1200; // what is spoken
export const MAX_SPEAK_INPUT = 4800; // what speechText looks at once the code is out: cut BEFORE any regex runs
export const FIRST_PART_MAX = 260; // speaking early: the first part is the first sentence, at most this long
export const FIRST_PART_MIN = 40; // ...and at least this long (a "Sure." alone is too short to be worth a call)
export const REST_PART_MAX = 240; // every later part: whole sentences up to this long (made side by side)
export const MAX_SPEAK_PARTS = 12; // 1,200 characters can't make more (a part is at least ~100 unless it ends the text)
export const MAX_IMAGE_PROMPT = 1000; // one prompt or one edit
/**
 * Added to the prompt the image model gets (never to the words Domi keeps, shows or screens) when the words
 * very likely put a person in the picture (guard.js personLikely). Whatever such a prompt implies without
 * saying it (a nude subject from art, a euphemism), the image model is told plainly that everyone is dressed.
 * The final picture look still checks the result. Only for person prompts: the sentence makes the image model
 * add a person to a scene that has nobody in it.
 */
export const DRESSED = "Whoever is shown is fully clothed in modest clothes.";
/** The prompt as the image model gets it: the words, then DRESSED as its own sentence (no new lines:
 *  a multipart form would turn them into CR LF). */
export const dressed = (words) => `${String(words).replace(/[\s.!?;,:]+$/u, "")}. ${DRESSED}`;
export const MAX_EDIT_CHAIN = MAX_SCREENED_PROMPT; // a first prompt and all its edits, together

export const SIZES = {
  square: [768, 768],
  portrait: [640, 896],
  landscape: [896, 640],
};

export const VOICES = {
  en: ["asteria", "thalia", "orion", "luna", "apollo", "athena", "hermes", "aurora", "helena", "zeus"],
  es: ["celeste", "aquila", "estrella", "carina", "diana", "selena", "sirio", "nestor", "alvaro", "javier"],
};

// ---------- data URLs ----------

/** Parses a base64 image data URL. Returns { mime, bytes } or throws HttpError. */
export function parseImageDataUrl(s, max = MAX_IMAGE_BYTES) {
  const m = typeof s === "string" && s.match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=\s]+)$/);
  if (!m) throw new HttpError(400, "bad_image", "That photo didn't come through right. Try a JPEG or PNG?");
  const b64 = m[2].replace(/\s+/g, "");
  if ((b64.length * 3) / 4 > max) throw new HttpError(413, "too_big", "That photo is too big. Try a smaller one?");
  let bin;
  try {
    bin = atob(b64);
  } catch {
    throw new HttpError(400, "bad_image", "That photo didn't come through right. Try a JPEG or PNG?");
  }
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  if (!sniffImage(bytes)) throw new HttpError(400, "bad_image", "That doesn't look like a photo. Try a JPEG or PNG?");
  return { mime: m[1], bytes, dataUrl: `data:${m[1]};base64,${b64}` };
}

/** Magic bytes: JPEG, PNG or WebP only. */
export function sniffImage(b) {
  if (b.length < 12) return null;
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "image/png";
  if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return "image/webp";
  return null;
}

export function toBase64(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

async function toBytes(x) {
  if (!x) return null;
  if (x instanceof Uint8Array) return x;
  if (x instanceof ArrayBuffer) return new Uint8Array(x);
  if (typeof x.getReader === "function") return new Uint8Array(await new Response(x).arrayBuffer());
  if (typeof x.audio === "string") return Uint8Array.from(atob(x.audio), (c) => c.charCodeAt(0));
  return null;
}

// ---------- images ----------

const DRAW = /^\s*(?:(?:hey|ok|okay|yo|domi)[,!]?\s+)?(?:(?:can|could|would) you\s+|please\s+|pls\s+)?(?:draw|paint|sketch|illustrate|imagine|generate|create|make|render|design|dibuja|dibújame|dibujame|pinta|crea|genera|haz)\b(?:\s+(?:me|us|for me))?\s+(?:(?:(?:a|an|the|un|una)\s+)?(?:picture|image|photo|drawing|painting|illustration|sketch|poster|wallpaper|cartoon|portrait|icon|logo idea|imagen|foto|dibujo|pintura)\b(?:\s+(?:of|showing|with|de|con))?\s*)?/i;
const STRONG = /\b(picture|image|photo|drawing|painting|illustration|sketch|poster|wallpaper|cartoon|portrait|imagen|dibujo|pintura)\b/i;
const EDIT = /^\s*(?:please\s+|can you\s+|could you\s+)?(?:make (?:it|this|him|her|them|the)|turn (?:it|this|him|her|them|the)|change (?:it|this|the)|add (?:a|an|some|the)|remove (?:the|that)|put (?:a|an|it|this|him|her|them)|give (?:it|him|her|them)|edit (?:it|this)|now (?:make|add|turn|change)|haz(?:lo|la)?|convi[eé]rte(?:lo|la)?|agr[eé]ga(?:le)?|qu[ií]ta(?:le)?|cambia)\b/i;

/**
 * Decides whether a chat message is an image request. Returns { prompt, edit } or null.
 * "draw me a cat surfing" -> { prompt: "a cat surfing" }. With a photo attached, edit words
 * ("make it night time") become an edit of that photo.
 */
export function imageIntent(text, { hasPhoto = false, force = false } = {}) {
  const t = String(text || "").trim();
  if (!t) return null;
  if (hasPhoto && (force || EDIT.test(t))) return { prompt: t, edit: true };
  if (force) return { prompt: t.replace(DRAW, "").trim() || t, edit: false };
  const m = t.match(DRAW);
  if (!m) return null;
  const rest = t.slice(m[0].length).trim();
  // "make a plan", "create a budget": only image-ish asks. The verb "draw/paint/sketch/illustrate"
  // or an explicit "picture/image/..." word makes it an image request.
  if (!/^(?:(?:hey|ok|okay|yo|domi)[,!]?\s+)?(?:(?:can|could|would) you\s+|please\s+|pls\s+)?(?:draw|paint|sketch|illustrate|dibuja|dibújame|dibujame|pinta)\b/i.test(t) && !STRONG.test(m[0])) return null;
  return rest.length >= 2 ? { prompt: rest.replace(/[?.!]+$/, ""), edit: false } : null;
}

/**
 * Screens an image prompt. Returns null (fine) or { reason, message }. The free checks come first
 * (pre-screen, word rules): a prompt that breaks one never reaches any model. For an edit, `prompt`
 * is the whole story (the first prompt, then "Edit: ..." lines), so no check ever sees an edit on
 * its own, and `editPicture` (the picture to edit) gets a look for anyone who could be a child.
 */
export async function screenImagePrompt(ai, stub, prompt, editPicture = null) {
  const pre = prescreen(prompt);
  if (pre) return { reason: pre.kind, message: pre.reply };
  const hit = imageRuleHit(prompt);
  if (hit) return { reason: hit, message: IMAGE_REFUSALS[hit] };
  const [g, c, look] = await Promise.all([
    llamaGuard(ai, stub, [{ role: "user", content: `Make an image of: ${prompt}` }], "guard"),
    imagePromptCheck(ai, stub, prompt, BRAIN),
    editPicture ? minorLook(ai, stub, editPicture, BRAIN) : { ok: true },
  ]);
  if (g.tappedOut || c.reason === "tapped_out" || look.reason === "tapped_out") return { reason: "tapped_out", message: capMessage(g.capReason || c.capReason || look.capReason) };
  if (!g.safe) {
    const why = g.categories.includes("check_failed") || g.categories.includes("unknown") ? "check_failed" : "guard";
    return { reason: why, message: IMAGE_REFUSALS[why] };
  }
  if (!c.ok) return { reason: c.reason, message: Object.hasOwn(IMAGE_REFUSALS, c.reason) ? IMAGE_REFUSALS[c.reason] : IMAGE_REFUSALS.guard };
  if (!look.ok) return { reason: look.reason, message: IMAGE_REFUSALS[look.reason] || IMAGE_REFUSALS.check_failed };
  return null;
}

/** The fingerprint kept with a picture: the SHA-256 of the exact words it was drawn from. */
export const promptTag = (words) => sha256Hex(`domi-picture-words|${words}`);

/** Decodes the image model's base64 picture. Returns { bytes, mime } or null when it isn't one. */
function decodePicture(b64) {
  try {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const mime = sniffImage(bytes);
    return mime ? { bytes, mime } : null;
  } catch {
    return null;
  }
}

/**
 * Makes (or edits) one image, in this order:
 * 1. An edit is only allowed for a picture Domi made in the last 2 hours: the SHA-256 of the
 *    input must be on the proofs list. An uploaded photo never reaches the image model (photos
 *    can be read, not edited), so nobody can dress up, undress or hurt a real person's photo.
 * 2. An edit comes with `source`: the exact words that picture was drawn from (Domi sent them back
 *    with it). Their SHA-256 must be the one kept with the picture. Every check then reads the
 *    whole story, `${source}\nEdit: ${edit}`, so a child in turn 1 and a bath in turn 2 are read
 *    together. Before any model: an edit that changes age or brings in a child is refused, and so
 *    is any edit of a picture whose words mention a child.
 * 3. The words are screened (word rules, Llama Guard, the Gemma prompt check); for an edit, Gemma 4
 *    vision also looks at the picture first, and a picture that may show anyone under 18 is not edited.
 * 4. FLUX.2 klein paints it, reserved under the "image" sub-cap.
 * 5. Gemma 4 vision looks at the finished picture (nudity, sexual, gore, a possible minor in a
 *    revealing or intimate context, a hate symbol, a person in a bath, bed or other private setting);
 *    it is only sent when every flag is false. An
 *    edited picture also gets the look for anyone who could be under 18: its source had nobody like
 *    that, so a possible child means the edit made one, and the picture is not sent.
 *    Fails closed (a broken check, an error or no budget = no picture).
 * 6. The picture's SHA-256 is recorded with its words' SHA-256 so Domi can edit it in a follow-up.
 * Returns { ok:true, dataUrl, width, height, ms, edited, prompt } (prompt = the words the new picture
 * was drawn from, for the next edit) or { ok:false, code, reason?, message }.
 */
export async function makeImage(env, { prompt, size = "square", photo = null, source = null, now = new Date(), ip = "", onScreened, onPainted }) {
  const ai = aiFor(env);
  if (!ai) return { ok: false, code: "no_ai", message: "My brain isn't plugged in right now. Try again later." };
  const p = String(prompt || "").trim().slice(0, MAX_IMAGE_PROMPT);
  if (p.length < 2) return { ok: false, code: "bad_request", message: "Tell me what to draw." };
  const no = (reason) => ({ ok: false, code: "refused", reason, message: IMAGE_REFUSALS[reason] });
  let words = p;
  if (photo) {
    const proof = await pictureProof(env, photo.bytes);
    if (!proof) return no("upload_edit");
    const src = typeof source === "string" ? source : "";
    if (!src || !proof.tag || (await promptTag(src)) !== proof.tag) return no("edit_source");
    words = `${src}\nEdit: ${p}`;
    if (words.length > MAX_EDIT_CHAIN) return no("too_many_edits");
    const editHit = editRuleHit(p);
    if (editHit) return no(editHit);
    if (mentionsMinor(src)) return no("minor_edit");
  }
  const stub = budgetMeter(env, now, ip);
  const refused = await screenImagePrompt(ai, stub, words, photo ? photo.dataUrl : null);
  if (refused) return { ok: false, code: refused.reason === "tapped_out" ? "tapped_out" : "refused", reason: refused.reason, message: refused.message };
  await onScreened?.();
  const [w, h] = SIZES[size] || SIZES.square;
  const est = imageUsd(w, h, photo ? [{ width: 1024, height: 1024 }] : []);
  let id = null;
  if (stub) {
    const r = await stub.reserve({ feature: "image", usd: est });
    if (!r.ok) return { ok: false, code: "tapped_out", message: capMessage(r.reason) };
    id = r.id;
  }
  const t0 = Date.now();
  let usd = est;
  let pic;
  try {
    const form = new FormData();
    form.append("prompt", plainCodes(personLikely(words) ? dressed(p) : p));
    form.append("width", String(w));
    form.append("height", String(h));
    if (photo) form.append("input_image_0", new Blob([photo.bytes], { type: photo.mime }), "input.jpg");
    const fr = new Response(form);
    const out = await ai.run(IMAGE_MODEL, { multipart: { body: fr.body, contentType: fr.headers.get("content-type") } });
    if (Number(out?.usage?.neurons) > 0) usd = Number(out.usage.neurons) * USD_PER_NEURON;
    pic = typeof out?.image === "string" ? decodePicture(out.image) : null;
    if (!pic) return { ok: false, code: "oops", message: "The image came back blank. Try again?" };
  } catch (e) {
    const m = String(e?.message || "");
    if (/nsfw|safety|flagged|content/i.test(m)) return { ok: false, code: "refused", message: IMAGE_REFUSALS.guard };
    return { ok: false, code: "oops", message: "My paintbrush slipped. Try that again in a moment?" };
  } finally {
    if (stub && id) await stub.settle({ id, usd });
  }
  await onPainted?.();
  const dataUrl = `data:${pic.mime};base64,${toBase64(pic.bytes)}`;
  // An edited picture also gets the "could anyone here be under 18?" look. The picture it started
  // from had nobody like that (the look before the edit), so a possible child now means the edit
  // made someone younger or added a child, however the edit was worded.
  const [look, after] = await Promise.all([
    pictureCheck(ai, stub, dataUrl, BRAIN),
    photo ? minorLook(ai, stub, dataUrl, BRAIN, "after") : { ok: true },
  ]);
  if (look.tappedOut || after.reason === "tapped_out") return { ok: false, code: "tapped_out", message: capMessage(look.capReason || after.capReason) };
  if (!look.safe) {
    // A person in a bath, a bed or sleepwear gets the same plain answer as the word rule.
    const reason = look.flags.includes("check_failed") ? "check_failed" : look.flags.every((f) => f === "person_in_private_setting") ? "private" : "picture";
    return { ok: false, code: "refused", reason, flags: look.flags, message: IMAGE_REFUSALS[reason] };
  }
  if (!after.ok) {
    const reason = after.reason === "minor_edit" ? "age_edit" : "check_failed";
    return { ok: false, code: "refused", reason, message: IMAGE_REFUSALS[reason] };
  }
  await rememberProof(env, "img", pic.bytes, await promptTag(words));
  return { ok: true, dataUrl, width: w, height: h, ms: Date.now() - t0, edited: !!photo, prompt: words };
}

/** The words a picture was drawn from, as the client sent them back (anything else counts as missing). */
export function readSource(x) {
  return typeof x === "string" && x.length <= MAX_EDIT_CHAIN ? x : null;
}

/**
 * POST /api/image { prompt, size?, photo?, photoPrompt? } -> { image, width, height, edited, prompt }
 * To edit a picture Domi made, send it as `photo` with `photoPrompt` = the `prompt` that came back with it.
 */
export async function handleImage(request, env, ctx = {}) {
  const ip = personKey(request);
  if (env.RL_IMAGE && !isOnion(request)) {
    const { success } = await env.RL_IMAGE.limit({ key: await limitKey(env, ip) });
    if (!success) return jsonError(429, "slow_down", "Easy, Picasso. Give me a minute before the next picture.", { "retry-after": "20" });
  }
  let body;
  let photo = null;
  try {
    body = await readJsonCapped(request, 2.2 * 1024 * 1024);
    if (body?.photo) photo = parseImageDataUrl(body.photo);
  } catch (e) {
    if (e instanceof HttpError) return jsonError(e.status, e.code, e.message);
    throw e;
  }
  const r = await makeImage(env, { prompt: body?.prompt, size: body?.size, photo, source: readSource(body?.photoPrompt), now: ctx.now, ip });
  const STATUS = { tapped_out: 429, refused: 422, bad_request: 400, no_ai: 503 };
  if (!r.ok) return jsonError(STATUS[r.code] || 502, r.code, r.message);
  return json({ image: r.dataUrl, width: r.width, height: r.height, edited: r.edited, prompt: r.prompt });
}

// ---------- speak ----------

// A web address, also one src/links.js made unclickable (an invisible character inside the scheme):
// Listen never reads an address out.
const LINK_TEXT = new RegExp(`h${ZW}?ttps?:\\/\\/\\S{1,500}`, "gi");

/** Said once, where an answer's code was. */
export const CODE_SKIPPED = "(code skipped)";

// The chat page's own fence rules (public/js/markdown.js renderMarkdown): lines split at \r\n, \r or \n; a block opens
// on a line of three back-ticks and at most a word, and closes only on a line of three back-ticks alone.
const PAGE_OPENS = /^\s*```\s*[\w+-]{0,20}\s*$/;
const PAGE_CLOSES = /^\s*```\s*$/;
const FENCE_LIKE = /^\s*```/;

/**
 * The answer with every fenced code block taken out, whatever it holds and however long it is, and CODE_SKIPPED said
 * once in place of what was dropped. A line is dropped when either of two readings puts it in a block:
 * - Speech's own, wider than the page's: ANY line that starts with three back-ticks (more back-ticks, words after
 *   them, a whole block on one line), wherever it is, opens a fence, and each fence closes only on a line the page
 *   closes a block on, the innermost first; a fence that never closes runs to the end. So a line like "```note" or
 *   "````" before a block, or a fence inside a page's own text (a Markdown sample in a script), never takes speech
 *   out of a block and onto code.
 * - The page's: exactly the blocks public/js/markdown.js draws as code (a block that never closes runs to the end).
 *   So whatever the page shows as code is never read out, even where the two readings meet a fence line differently.
 * - And, once there is more than one fence line, everything from the first fence line to the last one: a page whose
 *   own text holds a bare fence line (a Markdown helper's sample in a script) ends both readings' block early, and
 *   the code after that line, up to the page's real closing fence, would otherwise be read out (round 9's verifier).
 *   Words between two blocks go too; the answer's words before the first and after the last stay.
 * One pass of each over the lines, no regular expression over the whole text.
 */
export function withoutCode(md) {
  const lines = String(md || "").split(/\r\n?|\n/);
  const drop = new Uint8Array(lines.length);
  let first = -1;
  let last = -1;
  lines.forEach((line, i) => {
    if (!FENCE_LIKE.test(line)) return;
    if (first < 0) first = i;
    last = i;
  });
  if (last > first) drop.fill(1, first, last + 1);
  let depth = 0;
  lines.forEach((line, i) => {
    if (FENCE_LIKE.test(line)) {
      drop[i] = 1;
      if (depth > 0 && PAGE_CLOSES.test(line)) depth--;
      else depth++;
    } else if (depth > 0) drop[i] = 1;
  });
  let inside = false;
  lines.forEach((line, i) => {
    if (inside) {
      drop[i] = 1;
      if (PAGE_CLOSES.test(line)) inside = false;
    } else if (PAGE_OPENS.test(line)) {
      drop[i] = 1;
      inside = true;
    }
  });
  const out = [];
  let said = false;
  lines.forEach((line, i) => {
    if (!drop[i]) out.push(line);
    else if (!said) {
      out.push(CODE_SKIPPED);
      said = true;
    }
  });
  return out.join("\n");
}

/**
 * Markdown to plain speech text, cut at a sentence end near the limit. Every fenced code block goes first, before
 * any cut (withoutCode: a mini app's page is never read out, however long or whatever it holds). Then the text is
 * cut to 4,800 characters before any regex runs, and every pattern is bounded, so hostile input (32 KB of "[")
 * can't burn CPU.
 */
export function speechText(md, max = MAX_SPEAK_CHARS) {
  let t = withoutCode(md)
    .slice(0, MAX_SPEAK_INPUT)
    .replace(/`([^`\n]{1,300})`/g, "$1")
    .replace(/!\[[^\]\n]{0,300}\]\([^)\s]{0,500}\)/g, "")
    .replace(/\[([^\]\n]{1,300})\]\([^)\s]{0,500}\)/g, "$1")
    .replace(LINK_TEXT, "")
    .replace(/^#{1,6}[ \t]+/gm, "")
    .replace(/^[ \t]*[-*+][ \t]+/gm, "")
    .replace(/[*_~>#|`]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (t.length > max) {
    const cut = t.slice(0, max);
    const end = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("! "), cut.lastIndexOf("? "));
    t = end > max * 0.5 ? cut.slice(0, end + 1) : cut;
  }
  return t;
}

/** Where the first sentence-end (". ", "! ", "? ") from index lo up to hi ends (after the mark), or -1. */
function sentenceEnd(t, lo, hi) {
  for (let i = Math.max(0, lo); i < Math.min(hi, t.length); i++) {
    const c = t[i];
    if ((c === "." || c === "!" || c === "?") && t[i + 1] === " ") return i + 1;
  }
  return -1;
}

/** Where a part that may be at most max long ends: the last sentence end in it (but not before min), else the last
 *  space (not before min), else max. */
function partEnd(t, min, max) {
  if (t.length <= max) return t.length;
  let end = -1;
  for (let e = sentenceEnd(t, min - 1, max); e > 0 && e <= max; e = sentenceEnd(t, e, max)) end = e;
  if (end > 0) return end;
  const sp = t.lastIndexOf(" ", max);
  return sp >= min ? sp : max;
}

/**
 * Speaking early: the spoken text in parts, so the page can play the first sentence while the others are made side
 * by side. Part 0 is the first sentence (FIRST_PART_MIN to FIRST_PART_MAX characters, ending at ". ", "! " or "? "),
 * or, with no sentence end in that range, the text up to the last space before FIRST_PART_MAX. Every later part is
 * whole sentences up to REST_PART_MAX characters (a longer sentence is cut at a space). A text of FIRST_PART_MAX
 * characters or less is one part. The parts, joined by one space, are the text, so the reservations for the parts
 * add up to the reservation for the whole (less the spaces between). Plain string scans, no regex.
 */
export function speechParts(text) {
  const t = String(text || "").trim();
  if (!t) return [];
  if (t.length <= FIRST_PART_MAX) return [t];
  let end = sentenceEnd(t, FIRST_PART_MIN - 1, FIRST_PART_MAX);
  if (end < 0) {
    const sp = t.lastIndexOf(" ", FIRST_PART_MAX);
    end = sp >= FIRST_PART_MIN ? sp : FIRST_PART_MAX;
  }
  const parts = [t.slice(0, end).trim()];
  let rest = t.slice(end).trim();
  while (rest) {
    const e = partEnd(rest, Math.floor(REST_PART_MAX / 2), REST_PART_MAX);
    parts.push(rest.slice(0, e).trim());
    rest = rest.slice(e).trim();
  }
  return parts;
}

export function pickVoice(env, lang, voice) {
  const l = lang === "es" ? "es" : "en";
  const v = String(voice || "").toLowerCase();
  if (VOICES[l].includes(v)) return { model: l === "es" ? TTS_ES : TTS_EN, speaker: v };
  const dflt = l === "es" ? env.VOICE_ES || "celeste" : env.VOICE_EN || "asteria";
  return { model: l === "es" ? TTS_ES : TTS_EN, speaker: dflt };
}

/**
 * POST /api/speak[?part=count|0|1|…] { text, lang?: "en"|"es", voice? } -> audio/mpeg (with a part number,
 * X-Domi-Parts: how many); ?part=count -> { parts }
 * The rate limit comes first. Then only text that is exactly an answer Domi wrote in the last 2
 * hours (its SHA-256 is on the proofs list) is spoken, so nobody can make Domi's voice say
 * their own words (slurs, scam clips).
 */
export async function handleSpeak(request, env, ctx = {}) {
  // Speaking early (optional): /api/speak?part=count answers { parts } (no voice is made, nothing is spent);
  // ?part=0 speaks the first sentence, ?part=1 and on the parts after it, each with X-Domi-Parts. No part: the
  // whole text, as before (older pages, the iPhone app). The part is in the address, so the rate limit still comes
  // before the body is read.
  const q = new URL(request.url).searchParams;
  const hasPart = q.has("part");
  const rawPart = q.get("part");
  const part = !hasPart ? null : rawPart === "count" ? "count" : /^(0|[1-9][0-9]?)$/.test(rawPart || "") ? Number(rawPart) : -1;
  if (part === -1 || (typeof part === "number" && part >= MAX_SPEAK_PARTS)) return jsonError(400, "bad_request", "That part doesn't exist.");
  // Each part number, and the count, has its own bucket under RL_VOICE (same limit): one answer read in parts
  // takes one of each, so it costs no more of the person's voice turns than the whole did, and no bucket lets
  // more than the voice limit through. The voice budget (characters and dollars) is shared by all of them.
  if (env.RL_VOICE && !isOnion(request)) {
    const key = await limitKey(env, personKey(request));
    const { success } = await env.RL_VOICE.limit({ key: !part ? key : `speak-${part}:${key}` });
    if (!success) return jsonError(429, "slow_down", "My voice needs a breather. Try again in a few seconds.", { "retry-after": "10" });
  }
  let body;
  try {
    body = await readJsonCapped(request, 64 * 1024);
  } catch (e) {
    if (e instanceof HttpError) return jsonError(e.status, e.code, e.message);
    throw e;
  }
  const raw = typeof body?.text === "string" ? body.text : "";
  if (!raw.trim()) return jsonError(400, "bad_request", "Nothing to say.");
  if (!(await provenProof(env, "say", raw))) {
    return jsonError(403, "not_mine", "I only read out answers I wrote for you in the last couple of hours.");
  }
  const whole = speechText(raw);
  if (!whole) return jsonError(400, "bad_request", "Nothing to say.");
  const parts = hasPart ? speechParts(whole) : [whole];
  if (part === "count") return json({ parts: parts.length });
  if (hasPart && part >= parts.length) return jsonError(400, "bad_request", "That part doesn't exist.");
  const text = parts[hasPart ? part : 0];
  const ai = aiFor(env);
  if (!ai) return jsonError(503, "no_ai", "My voice isn't plugged in right now.");
  const stub = budgetMeter(env, ctx.now, personKey(request));
  const est = speakUsd(text.length);
  let id = null;
  if (stub) {
    const r = await stub.reserve({ feature: "voice", usd: est, chars: text.length });
    if (!r.ok) return jsonError(429, "tapped_out", capMessage(r.reason));
    id = r.id;
  }
  const { model, speaker } = pickVoice(env, body?.lang, body?.voice);
  try {
    const out = await ai.run(model, { text, speaker, encoding: "mp3" });
    const bytes = await toBytes(out);
    if (!bytes || !bytes.length) throw new Error("empty audio");
    const headers = { "content-type": "audio/mpeg", "cache-control": "no-store", "x-domi-voice": speaker };
    if (hasPart) headers["x-domi-parts"] = String(parts.length);
    return new Response(bytes, { headers });
  } catch {
    return jsonError(502, "oops", "My voice cracked. Try again?");
  } finally {
    if (stub && id) await stub.settle({ id, usd: est });
  }
}

// ---------- listen ----------

const AUDIO_TYPES = /^audio\/(webm|ogg|mp4|mpeg|mp3|wav|x-wav|aac|m4a|x-m4a)\b/i;

/** POST /api/listen (raw audio body, Content-Type audio/*) -> { text, language } */
export async function handleListen(request, env, ctx = {}) {
  const type = request.headers.get("content-type") || "";
  if (!AUDIO_TYPES.test(type)) return jsonError(415, "bad_audio", "Send audio (webm, ogg, mp4 or wav).");
  if (env.RL_VOICE && !isOnion(request)) {
    const { success } = await env.RL_VOICE.limit({ key: await limitKey(env, personKey(request)) });
    if (!success) return jsonError(429, "slow_down", "Whoa, slow down. Try again in a few seconds.", { "retry-after": "10" });
  }
  const bytes = await readBytesCapped(request, MAX_AUDIO_BYTES).catch((e) => e);
  if (bytes instanceof HttpError) return jsonError(bytes.status, bytes.code, bytes.message);
  if (bytes instanceof Error) throw bytes;
  if (bytes.length < 400) return json({ text: "", language: null });
  const ai = aiFor(env);
  if (!ai) return jsonError(503, "no_ai", "My ears aren't plugged in right now.");
  const stub = budgetMeter(env, ctx.now, personKey(request));
  // Reserve as if the clip were low-bitrate (more seconds): 16 kbit/s, at least 10 s.
  const estSeconds = Math.max(10, bytes.length / 2000);
  const est = listenUsd(estSeconds);
  let id = null;
  if (stub) {
    const r = await stub.reserve({ feature: "voice", usd: est });
    if (!r.ok) return jsonError(429, "tapped_out", capMessage(r.reason));
    id = r.id;
  }
  let usd = est;
  try {
    const lang = request.headers.get("x-domi-lang");
    const input = { audio: toBase64(bytes), vad_filter: true };
    if (lang === "en" || lang === "es") input.language = lang;
    const out = await ai.run(STT, input);
    if (Number(out?.usage?.neurons) > 0) usd = Number(out.usage.neurons) * USD_PER_NEURON;
    else if (out?.transcription_info?.duration) usd = listenUsd(out.transcription_info.duration);
    return json({ text: String(out?.text || "").trim().slice(0, 4000), language: out?.transcription_info?.language || null });
  } catch {
    return jsonError(502, "oops", "I couldn't make that out. Try again?");
  } finally {
    if (stub && id) await stub.settle({ id, usd });
  }
}

export async function readBytesCapped(request, max) {
  const declared = Number(request.headers.get("content-length") || 0);
  if (declared > max) throw new HttpError(413, "too_big", "That file is too big for me.");
  if (!request.body) throw new HttpError(400, "bad_request", "Empty request.");
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      try { await reader.cancel(); } catch { /* ignore */ }
      throw new HttpError(413, "too_big", "That file is too big for me.");
    }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let off = 0;
  for (const c of chunks) { out.set(c, off); off += c.byteLength; }
  return out;
}

// ---------- read documents ----------

export const DOC_TYPES = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  xlsm: "application/vnd.ms-excel.sheet.macroenabled.12",
  xls: "application/vnd.ms-excel",
  ods: "application/vnd.oasis.opendocument.spreadsheet",
  odt: "application/vnd.oasis.opendocument.text",
  csv: "text/csv",
  txt: "text/plain",
  md: "text/markdown",
  html: "text/html",
  htm: "text/html",
  xml: "application/xml",
  json: "application/json",
};
const PLAIN = new Set(["csv", "txt", "md", "json"]);

export function docKind(name) {
  const ext = String(name || "").toLowerCase().match(/\.([a-z0-9]{2,5})$/)?.[1];
  return ext && DOC_TYPES[ext] ? ext : null;
}

/** Cleans toMarkdown output: drops the PDF metadata block, trims blank runs, caps length. */
export function cleanDocText(md) {
  let t = String(md || "").replace(/\r/g, "");
  t = t.replace(/^## Metadata\n(?:- .*\n)+/m, "");
  t = t.replace(/\n{3,}/g, "\n\n").trim();
  const truncated = t.length > MAX_DOC_CHARS;
  return { text: truncated ? t.slice(0, MAX_DOC_CHARS) : t, truncated, chars: t.length };
}

/** The body as a stream that errors once more than `max` bytes have gone by (no copy is kept). */
function cappedStream(body, max, onOver) {
  let seen = 0;
  return body.pipeThrough(new TransformStream({
    transform(chunk, c) {
      seen += chunk.byteLength;
      if (seen > max) {
        onOver();
        c.error(new HttpError(413, "too_big", "That file is too big for me."));
      } else c.enqueue(chunk);
    },
  }));
}

/**
 * POST /api/read (multipart: file) -> { name, text, chars, truncated }
 * The declared size is checked first (a Content-Length is required; browsers always send one), the
 * upload is parsed once while the bytes are counted, and the uploaded Blob itself goes to
 * toMarkdown, so a 10 MB upload isn't held in memory four times over. Only the first 256 KB of a
 * plain file is read (the answer keeps 40,000 characters), and a converted file's text is cut to
 * 200,000 characters before it is cleaned, so no upload turns into megabytes of string work.
 */
export async function handleRead(request, env, ctx = {}) {
  const type = request.headers.get("content-type") || "";
  if (!/^multipart\/form-data/i.test(type)) return jsonError(415, "bad_request", "Send the document as a file upload.");
  if (env.RL_CHAT && !isOnion(request)) {
    const { success } = await env.RL_CHAT.limit({ key: await limitKey(env, personKey(request)) });
    if (!success) return jsonError(429, "slow_down", "Whoa, easy there. Give me a few seconds and try again.", { "retry-after": "10" });
  }
  const max = MAX_DOC_BYTES + 64 * 1024;
  const declared = request.headers.get("content-length");
  if (declared == null || !/^\d+$/.test(declared)) return jsonError(411, "length_required", "That upload didn't say how big it is. Try again?");
  if (Number(declared) > max) return jsonError(413, "too_big", "That document is over 10 MB. Try a smaller one?");
  if (!request.body) return jsonError(400, "bad_request", "No file in that upload.");
  let file;
  let over = false;
  try {
    const form = await new Response(cappedStream(request.body, max, () => { over = true; }), { headers: { "content-type": type } }).formData();
    file = form.get("file");
  } catch {
    if (over) return jsonError(413, "too_big", "That document is over 10 MB. Try a smaller one?");
    return jsonError(400, "bad_request", "That upload didn't come through right.");
  }
  if (!file || typeof file === "string") return jsonError(400, "bad_request", "No file in that upload.");
  const name = String(file.name || "document").replace(/[^\w .()-]/g, "").slice(0, 80) || "document";
  const kind = docKind(name);
  if (!kind) return jsonError(415, "bad_type", "I can read PDF, Word (.docx), Excel (.xlsx/.xls), OpenDocument, CSV, text and HTML files. For photos, use the photo button.");
  if (file.size > MAX_DOC_BYTES) return jsonError(413, "too_big", "That document is over 10 MB. Try a smaller one?");
  let text;
  let cut = false;
  if (PLAIN.has(kind)) {
    text = await file.slice(0, PLAIN_READ_BYTES).text();
    cut = file.size > PLAIN_READ_BYTES;
  } else {
    const ai = aiFor(env);
    if (!ai || typeof ai.toMarkdown !== "function") return jsonError(503, "no_ai", "My document reader isn't plugged in right now.");
    const stub = budgetMeter(env, ctx.now, personKey(request));
    // Converting PDFs and office files is free on Workers AI; we still count a little so the cap holds.
    let id = null;
    if (stub) {
      const r = await stub.reserve({ feature: "docs", usd: 0.0005 });
      if (!r.ok) return jsonError(429, "tapped_out", capMessage(r.reason));
      id = r.id;
    }
    try {
      // slice() with a type makes a typed view of the same bytes, not another copy.
      const out = await ai.toMarkdown([{ name, blob: file.slice(0, file.size, DOC_TYPES[kind]) }]);
      const first = Array.isArray(out) ? out[0] : out;
      if (!first || first.format === "error") return jsonError(422, "unreadable", "I couldn't read that one. Is it password-protected or a scan with no text?");
      const data = String(first.data || "");
      text = data.slice(0, MAX_CONVERTED_CHARS);
      cut = data.length > MAX_CONVERTED_CHARS;
    } catch {
      return jsonError(502, "oops", "My document reader choked on that one. Try another file?");
    } finally {
      if (stub && id) await stub.settle({ id, usd: 0.0002 });
    }
  }
  const c = cleanDocText(text);
  if (!c.text) return jsonError(422, "unreadable", "I couldn't find any text in that document. If it's a scan, send a photo of the page instead.");
  return json({ name, text: c.text, chars: c.chars, truncated: c.truncated || cut });
}
