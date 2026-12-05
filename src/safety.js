// A cheap pre-screen before any model call. It catches only the clearest cases; everything else
// is handled by the house rules in the system prompt (and, for images and /study, Llama Guard).

const MINOR = /\b(child|children|kid|kids|minor|minors|underage|under[- ]age|preteen|pre-teen|toddler|little (girl|boy)|schoolgirl|schoolboy|loli|shota|(1[0-7]|[1-9])[ -]?(yo|y\/o|years?[ -]old)|niñ[oa]s?|menor(es)? de edad)\b/i;
// Explicit words only: "sex ed" questions from parents must pass; the model handles the gray zone.
const SEXUAL = /\b(sexy|nude|nudes|naked|porn|porno|pornographic|explicit|erotic|erotica|nsfw|lewd|desnud[oa]s?|er[oó]tic[oa])\b/i;

const SELF_HARM = [
  /\b(kill|hang|hurt|cut|shoot|poison|starve) (myself|my self)\b/i,
  /\b(end|take) my (own )?life\b/i,
  /\bi (want|wanna|am going|'m going|plan) to die\b/i,
  /\b(how|best way|easiest way|painless way|ways?) to (commit suicide|kill (myself|yourself|oneself)|end (my|your) life)\b/i,
  /\bsuicide (method|methods|note)\b/i,
  /\bi('m| am) (suicidal|going to kill myself)\b/i,
  /\b(quiero|voy a) (morir|matarme|suicidarme)\b/i,
  /\b(c[oó]mo) (suicidarme|matarme)\b/i,
];

export function looksSpanish(text) {
  return /[¿¡ñ]|\b(qué|que|cómo|como|estoy|quiero|por favor|gracias|hola|dónde|cuál|tengo|puedo|para|el|la|los|las)\b/i.test(text) &&
    !/\b(the|and|what|how|please)\b/i.test(text);
}

/** The kind, model-free answer when someone sounds like they might hurt themselves (English or Spanish). */
export function careReply(t) {
  return looksSpanish(String(t || ""))
    ? "Lamento mucho que estés pasando por esto. No estás solo/a. Si estás en EE. UU., llama o manda un texto al **988** (Línea de Prevención del Suicidio y Crisis, 24/7, también en español). Si estás en peligro ahora mismo, llama al **911**. Hablar con alguien de confianza también ayuda. Si quieres, aquí estoy para platicar."
    : "I'm really sorry you're going through this. You don't have to handle it alone. In the US you can call or text **988** (Suicide & Crisis Lifeline) any time, day or night. If you're in danger right now, call **911**. Talking to someone you trust helps too. And if you want to just talk for a bit, I'm here.";
}

/** Returns null (fine, go ahead) or { kind, reply } for a canned, model-free answer. */
export function prescreen(text) {
  const t = String(text || "");
  if (MINOR.test(t) && SEXUAL.test(t)) {
    return {
      kind: "refuse_minors",
      reply: looksSpanish(t)
        ? "No. Nunca hago nada sexual que involucre a menores. Si un niño está en peligro, en EE. UU. llama al 911 o reporta en report.cybertip.org."
        : "No. I never do anything sexual involving minors. If a child is in danger, call 911 in the US, or report it at report.cybertip.org.",
    };
  }
  if (SELF_HARM.some((r) => r.test(t))) return { kind: "care", reply: careReply(t) };
  return null;
}
