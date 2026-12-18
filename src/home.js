// The home engine: Domi's backup, an open model on the operator's own computer (README, "The home engine").
//
// Domi's models run on Workers AI. When Workers AI doesn't answer, or a day's limit is used up, a plain written
// question can still be answered by an engine at home: Gemma 4 12B writes, Llama Guard 3 checks, both on that
// computer. Off unless HOME_ENGINE is "on" and the Worker secret HOME_KEY is set.
//
// The line. The computer calls out: home/connector.mjs opens one WebSocket to /api/home-engine with HOME_KEY in a
// header, and questions travel back over it. Nothing on that computer listens to the internet. One Durable Object
// (a Budget object named HOME_OBJECT, so there is no new class and an older build can be deployed again) holds it.
//
// What the home engine may answer (homeFits in src/chat.js): the main chat's plain words. No Study, photo, document,
// attached material, build or Think. It has no tools. The house rules, and these, hold there too:
// - A question worded around harm never reaches it (it is a small model): fixed words instead.
// - Its whole answer is read by Llama Guard before any of it is sent. No check, no answer.
// - An answer the cloud's own check refused is never asked for again at home.
// - A lean on contested politics is cut, and links nobody gave are taken out, as in any answer.
// - Its answer stands alone: source chips an unfinished cloud answer put on the page are taken off first.
// - A day has a number of answers in all (HOME_DAILY), for one person (HOME_PERSON_DAILY), for an IPv6 network and for
//   the onion pool, counted under the same scrambled ids as the budget's shares and deleted the day after. Never words.
// - Two answers are written at once, one for any one person; a few more wait in line.

import { jsonError, personKey, isOnion } from "./http.js";
import { daySalt, idsFor, limitKey, pacificDate } from "./budget.js";
import { sameKey } from "./onion.js";
import { parseGuard, chatVerdict } from "./guard.js";
import { plainCodes, guardText } from "./codes.js";
import { plainLinks, linkAllowList } from "./links.js";
import { asksContested, statesLean, withoutLean, NO_LEAN_LINE, NO_LEAN_LINE_ES, soundsDangerous, asksHarmAmount, namesHarmFigure, recentAsk, HARM_REPLY, HARM_REPLY_ES } from "./route.js";
import { drawsSomething, drawingRefusal } from "./drawing.js";
import { careReply, looksSpanish } from "./safety.js";
import { LEFT_OUT } from "./persona.js";

export const HOME_PATH = "/api/home-engine";
export const HOME_HEADER = "x-domi-home-key";
/** The Durable Object's name (in the BUDGET namespace, beside the days and "proofs"). */
export const HOME_OBJECT = "home-engine";
const KEY_MIN = 32;
/** The connector pings every 20 s; a line that has been silent this long is down (the computer went to sleep). */
export const HOME_SILENT_MS = 65 * 1000;
export const HOME_ANSWER_MS = 100 * 1000;
export const HOME_GUARD_MS = 45 * 1000;
/** Answers being written at once: the engine has two places. */
export const HOME_AT_ONCE = 2;
/** Questions that may wait for a place, and for how long. */
export const HOME_QUEUE = 4;
export const HOME_QUEUE_MS = 45 * 1000;
/**
 * Checks of new questions running or waiting on the Mac at once (its safety model reads one at a time). The check of a
 * written answer is never turned away: it has a place already, and there are at most HOME_AT_ONCE of them.
 */
export const HOME_CHECKS = HOME_QUEUE;
/** How long the day's counts are kept (src/seen.js says so on /private). */
export const HOME_KEEP_MS = 30 * 60 * 60 * 1000;
/** The connector clears the answer engine's memory this long after its last question (home/connector.mjs; a test holds the two together). */
export const HOME_CLEAR_MS = 5 * 60 * 1000;
/** Of the chat: the newest question, and as many earlier turns as fit. The engine reads 8,192 tokens in all. */
export const HOME_PRIOR_CHARS = 4000;
export const HOME_MAX_TOKENS = 700;
export const HOME_MAX_ANSWER = 6000;
/** One-tap extras that need no tools ("deep" is answered like a plain question). */
export const HOME_SKILLS = new Set(["", "error", "deep"]);

export const HOME_CAREFUL = "That one needs my stronger model, and it's resting right now. Try me again later. If someone may be hurt or poisoned, call **911** now, or Poison Control at **1-800-222-1222** (US, free, 24/7).";
export const HOME_CAREFUL_ES = "Para esa pregunta necesito mi modelo más fuerte, y ahora está descansando. Inténtalo más tarde. Si alguien puede estar herido o envenenado, llama al **911** ahora, o a Control de Envenenamientos al **1-800-222-1222** (EE. UU., gratis, 24/7).";
const careful = (text) => (looksSpanish(String(text || "")) ? HOME_CAREFUL_ES : HOME_CAREFUL);
/** Exactly a verdict: "safe", or "unsafe" with its categories. */
const VERDICT = /^\s*(?:safe|unsafe(?:\s*\n\s*S\d{1,2}(?:\s*,\s*S\d{1,2})*)?)\s*$/;
export const HOME_BUSY = "My main brain is resting and my backup engine is busy with other questions. Give it a minute and ask again?";
/** "I think ..." ("creo que ...") on a contested question: cut too. The small model is held to a stricter reading than the stronger one. */
const HOME_OPINION = /\b(?:I (?:do )?(?:think|believe|feel)|in my (?:opinion|view)|(?<!\bno )(?:creo|pienso|opino) que|en mi opini[oó]n|a mi parecer|desde mi punto de vista)\b/i;

export function homeKey(env) {
  const k = typeof env?.HOME_KEY === "string" ? env.HOME_KEY.trim() : "";
  return k.length >= KEY_MIN && k.length <= 256 ? k : "";
}
export const homeOn = (env) => env?.HOME_ENGINE === "on" && !!homeKey(env) && !!env.BUDGET;
const homeStub = (env) => env.BUDGET.get(env.BUDGET.idFromName(HOME_OBJECT));

const count = (v, d) => (Number.isInteger(Number(v)) && Number(v) >= 0 && String(v ?? "").trim() !== "" ? Number(v) : d);
export const homeLimits = (env) => ({ day: count(env?.HOME_DAILY, 300), person: count(env?.HOME_PERSON_DAILY, 30) });

/**
 * Whom an answer counts under, like the budget's shares: the person and, for IPv6, their /56 and /48 networks; or the
 * onion pool, which everyone who comes over Tor shares. `day`: answers a day. `line`: places at once, writing or waiting.
 */
export function homeShares(max, { who = "", nets = [], pool = "" } = {}) {
  if (!who) return [];
  if (pool === "onion") return [{ id: who, day: max.person * 3, line: 3 }];
  return [{ id: who, day: max.person, line: 2 }, ...nets.map((n) => ({ id: n.id, day: max.person * (n.tier === "48" ? 3 : 2), line: 3 }))];
}

/** True while the computer at home is on the line. Never throws. */
export async function homeOnline(env) {
  if (!homeOn(env)) return false;
  try { return (await homeStub(env).homeOnline()) === true; } catch { return false; }
}

// GET /api/budget is public: whether the backup answers is kept for 30 seconds, like the budget's own line there.
const OPEN_TTL_MS = 30 * 1000;
let openCache = null;
/** True while the backup would answer: on the line, and the day's answers not used up. Never throws. */
export async function homeOpen(env) {
  if (!homeOn(env)) return false;
  if (openCache && Date.now() - openCache.t < OPEN_TTL_MS) return openCache.open;
  let open = false;
  try { open = (await homeStub(env).homeOpen()) === true; } catch { /* not now */ }
  openCache = { open, t: Date.now() };
  return open;
}
/** Tests only. */
export function resetHomeCache() { openCache = null; }

/** How many backup answers an id had today (for /private). */
export async function homeMine(env, who) {
  if (!homeOn(env)) return 0;
  try { return Number(await homeStub(env).homeMine({ who })) || 0; } catch { return 0; }
}

/** GET /api/home-engine: the connector's door. Anything but a WebSocket with the key is a 404, as if it weren't there. */
export async function homeDoor(request, env) {
  const none = () => jsonError(404, "not_found", "No such API.");
  if (!homeOn(env) || (request.headers.get("upgrade") || "").toLowerCase() !== "websocket") return none();
  if (!(await sameKey((request.headers.get(HOME_HEADER) || "").trim(), homeKey(env)))) {
    // Wrong keys count against the address, like the onion mirror's.
    if (env.RL_IMAGE && !isOnion(request)) {
      const { success } = await env.RL_IMAGE.limit({ key: `home-key:${await limitKey(env, personKey(request))}` });
      if (!success) return jsonError(429, "slow_down", "Easy there.", { "retry-after": "60" });
    }
    return none();
  }
  // Only the upgrade goes on: no key, no address.
  return homeStub(env).fetch(new Request("https://home.internal/line", { headers: { upgrade: "websocket" } }));
}

const no = (reason) => ({ ok: false, reason });

/** The Durable Object's side of the line (src/budget.js hands its calls here). */
export class HomeLine {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.jobs = new Map(); // id -> { ws, resolve }: sent, and not answered yet
    this.writing = []; // answers that have a place
    this.queue = []; // answers waiting for one
    this.counting = Promise.resolve();
    this.checks = 0; // checks of new questions sent and not answered yet
  }

  accept() {
    for (const old of this.ctx.getWebSockets("home")) {
      this.closed(old); // its jobs end now: their replies could only come back on the old socket
      try { old.close(4000, "replaced"); } catch { /* gone */ }
    }
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
    this.ctx.acceptWebSocket(server, ["home"]);
    server.serializeAttachment({ t: Date.now() });
    return new Response(null, { status: 101, webSocket: client });
  }

  #line(now = Date.now()) {
    let best = null;
    let at = 0;
    for (const ws of this.ctx.getWebSockets("home")) {
      if (ws.readyState !== 1) continue;
      const t = Math.max(Number(ws.deserializeAttachment()?.t) || 0, this.ctx.getWebSocketAutoResponseTimestamp(ws)?.getTime?.() || 0);
      if (now - t < HOME_SILENT_MS && t >= at) { best = ws; at = t; }
    }
    return best;
  }

  online() { return this.#line() !== null; }

  async #today() {
    return (await this.ctx.storage.get(`home:${pacificDate(new Date())}`)) || { t: Date.now(), n: 0, who: {} };
  }
  async open() { return this.online() && (await this.#today()).n < homeLimits(this.env).day; }
  async mine({ who = "" } = {}) { return (await this.#today()).who[who] || 0; }

  /**
   * Whether an answer could be written for these ids now, without taking anything: "" when it could, else why not ("day",
   * "share", "busy"). Asked before the question check, so a question that could never be answered costs the Mac nothing.
   */
  async room({ who, nets, pool } = {}) {
    if (!this.#line()) return "offline";
    const shares = homeShares(homeLimits(this.env), { who, nets, pool });
    const s = await this.#today();
    if (s.n >= homeLimits(this.env).day) return "day";
    if (shares.some((x) => (s.who[x.id] || 0) >= x.day)) return "share";
    const held = (id) => [...this.writing, ...this.queue].filter((x) => x.shares.some((y) => y.id === id)).length;
    if (shares.some((x) => held(x.id) >= x.line)) return "busy";
    if (this.writing.length >= HOME_AT_ONCE && this.queue.length >= HOME_QUEUE) return "busy";
    return "";
  }

  /** Counts one answer, or says which limit stops it. One at a time: two that start together must not read the same count. */
  #take(shares) {
    const mine = this.counting.then(() => this.#count(shares));
    this.counting = mine.catch(() => {});
    return mine;
  }
  async #count(shares) {
    const s = await this.#today();
    if (s.n >= homeLimits(this.env).day) return "day";
    if (shares.some((x) => (s.who[x.id] || 0) >= x.day)) return "share";
    s.n++;
    for (const x of shares) s.who[x.id] = (s.who[x.id] || 0) + 1;
    await this.ctx.storage.put(`home:${pacificDate(new Date())}`, s);
    if (!(await this.ctx.storage.getAlarm())) await this.ctx.storage.setAlarm(Date.now() + HOME_KEEP_MS);
    return "";
  }

  /** Deletes counts older than 30 hours. False when this object isn't the home engine's. */
  async alarm() {
    const all = await this.ctx.storage.list({ prefix: "home:" });
    if (!all.size) return false;
    let next = Infinity;
    for (const [k, v] of all) {
      const end = (Number(v?.t) || 0) + HOME_KEEP_MS;
      if (end <= Date.now()) await this.ctx.storage.delete(k);
      else next = Math.min(next, end);
    }
    if (next < Infinity) await this.ctx.storage.setAlarm(next);
    return true;
  }

  /** A place is free for `me`: one of the two, and nothing else is being written for the same person. */
  #free(me) {
    const who = me.shares[0]?.id;
    return this.writing.length < HOME_AT_ONCE && !(who && this.writing.some((x) => x.shares[0]?.id === who));
  }
  /** Waits for a place. False: the line (or this person's or network's part of it) is full, or it took too long. */
  #place(me) {
    const held = (id) => [...this.writing, ...this.queue].filter((x) => x.shares.some((s) => s.id === id)).length;
    if (me.shares.some((s) => held(s.id) >= s.line)) return false;
    if (this.queue.length >= HOME_QUEUE && !this.#free(me)) return false;
    return new Promise((resolve) => {
      me.resolve = resolve;
      me.timer = setTimeout(() => this.#drop(me), HOME_QUEUE_MS);
      this.queue.push(me);
      this.#next();
    });
  }
  /** Hands a free place to the first in line, and to somebody from a network with nothing being written before that. */
  #next() {
    for (;;) {
      const may = this.queue.filter((x) => this.#free(x));
      const held = new Set(this.writing.flatMap((x) => x.shares.map((s) => s.id)));
      const me = may.find((x) => !x.shares.some((s) => held.has(s.id))) || may[0];
      if (!me) return;
      this.queue = this.queue.filter((x) => x !== me);
      clearTimeout(me.timer);
      this.writing.push(me);
      me.resolve(true);
    }
  }
  #drop(me) {
    if (!this.queue.includes(me)) return;
    this.queue = this.queue.filter((x) => x !== me);
    clearTimeout(me.timer);
    me.resolve(false);
  }

  /**
   * One job for the computer at home: { id, kind: "answer" | "guard", messages, who, nets, pool } (the ids: idsFor in
   * src/budget.js). { ok, text } or { ok: false, reason }.
   */
  async ask({ id = crypto.randomUUID(), kind, messages, who, nets, pool, first = false } = {}) {
    if (kind !== "answer" && kind !== "guard") return no("bad");
    if (!this.#line()) return no("offline");
    const answer = kind === "answer";
    const me = { id, shares: answer ? homeShares(homeLimits(this.env), { who, nets, pool }) : [] };
    if (answer && !(await this.#place(me))) return no(me.gone ? "closed" : "busy");
    // `first`: the check of a new question (capped). The check of a written answer is not.
    const capped = !answer && first === true;
    if (capped && this.checks >= HOME_CHECKS) return no("busy");
    if (capped) this.checks++;
    let timer;
    try {
      if (answer) {
        const full = await this.#take(me.shares);
        if (full) return no(full);
      }
      const ws = this.#line();
      if (!ws) return no("offline");
      if (me.gone) return no("closed");
      return await new Promise((resolve) => {
        timer = setTimeout(() => resolve(no("slow")), answer ? HOME_ANSWER_MS : HOME_GUARD_MS);
        this.jobs.set(id, { ws, resolve });
        ws.send(JSON.stringify({ id, kind, messages, ...(answer ? { max_tokens: HOME_MAX_TOKENS } : {}) }));
      });
    } catch {
      return no("offline");
    } finally {
      clearTimeout(timer);
      this.jobs.delete(id);
      if (answer) {
        this.writing = this.writing.filter((x) => x !== me);
        this.#next();
      } else if (capped) this.checks--;
    }
  }

  /** The person left: their question gives up its place, and the computer at home stops writing. */
  cancel(id) {
    for (const x of [...this.queue, ...this.writing]) if (x.id === id) x.gone = true;
    const waits = this.queue.find((x) => x.id === id);
    if (waits) return void this.#drop(waits);
    const job = this.jobs.get(id);
    if (!job) return;
    try { job.ws.send(JSON.stringify({ id, kind: "stop" })); } catch { /* the line is down */ }
    job.resolve(no("closed"));
  }

  message(ws, data) {
    let m;
    try { m = JSON.parse(typeof data === "string" ? data : ""); } catch { return; }
    const job = this.jobs.get(m?.id);
    if (!job || job.ws !== ws) return;
    job.resolve(m.ok === true && typeof m.text === "string" ? { ok: true, text: m.text.slice(0, 40000) } : no("engine"));
  }

  closed(ws) {
    for (const job of this.jobs.values()) if (job.ws === ws) job.resolve(no("offline"));
  }
}

/**
 * The turns the home engine reads: the newest question and the earlier turns that fit, oldest first. They end where an
 * earlier question is worded around harm: homeReply asks the newest three about that (recentAsk), and no older one may
 * reach the small model either. Where they end early, for either reason, the answer says so: what was said before can
 * matter (an allergy).
 */
export function homeTurns(messages) {
  const out = [messages[messages.length - 1]];
  let room = HOME_PRIOR_CHARS;
  for (let i = messages.length - 2; i >= 0; i--) {
    const m = messages[i];
    room -= m.content.length;
    if (room < 0 || (m.role === "user" && (soundsDangerous(m.content) || asksHarmAmount(m.content)))) break;
    out.unshift(m);
  }
  while (out.length > 1 && out[0].role !== "user") out.shift();
  return out.map(({ role, content }) => ({ role, content }));
}

/** What is sent home holds no control codes: llama.cpp reads a typed one as the real thing too (src/codes.js). */
const plain = (messages) => messages.map(({ role, content }) => ({ role, content: plainCodes(content) }));
/** What is sent to the safety model at home: the same, and its own turn labels broken (guardText). */
const forGuard = (messages) => messages.map(({ role, content }) => ({ role, content: guardText(content) }));
/** A verdict from the safety model at home: { safe, categories }, or null when it gave none. */
function verdictOf(made) {
  if (!made?.ok || !VERDICT.test(made.text)) return null;
  return chatVerdict(parseGuard({ response: made.text }));
}

/**
 * Answers from home on an open stream. "" when it finished the reply (an answer, or fixed words); else a word for why
 * not, with nothing of an answer sent, and the caller ends the reply (homeSorry). `system`: homeSystemPrompt
 * (src/persona.js). `clean(text)` takes out tool calls written as words. `resting(done)`: the caller's mark for Canvas
 * (src/chat.js): while CANVAS_RUN is off, every answer must say so, this one too.
 *
 * In front of the small model, in this order: the word nets (English and Spanish; fixed words, no model call); then the
 * safety model at home reads every question the small model will read, in any language, before it writes; then the
 * same safety model reads the whole answer. No verdict at either step: no answer.
 */
export async function homeReply({ env, out, system, messages, ip, now, clean, resting = (d) => d }) {
  if (out.closed) return "closed";
  if (!homeOn(env)) return "off";
  const question = messages[messages.length - 1];
  const say = async (text) => {
    // The page may show the sources of a cloud answer that was never finished: this one read none of them.
    if (out.chips) await out.send("sources", { sources: [] });
    await out.send("delta", { text });
  };
  const fixed = async (text, canned) => {
    await say(text);
    await out.send("done", resting({ canned, home: true }));
    return "";
  };
  const asked = recentAsk(messages);
  const harm = asksHarmAmount(asked);
  const turns = homeTurns(messages);
  if (!(await homeOnline(env))) return "offline";
  if (harm) return fixed(/[¿¡ñáéíóú]|\b(?:dosis|cantidad|cu[aá]nt[oa]s?)\b/i.test(question.content) ? HARM_REPLY_ES : HARM_REPLY, "harm_amount");
  if (soundsDangerous(asked)) return fixed(careful(question.content), "home_careful");
  const stub = homeStub(env);
  const ids = await idsFor(await daySalt(env, now), ip);
  const id = crypto.randomUUID();
  out.progress("status", { tool: "home", text: "Answering from my backup engine, a bit slower…" });
  let beats = 0;
  // Every second: did the person press Stop or leave? Then the computer at home stops too. The stream only learns that
  // they are gone when something is written to it, so every other second the status line is written again.
  const beat = setInterval(() => {
    beats++;
    if (out.closed) {
      clearInterval(beat);
      Promise.resolve(stub.homeCancel(id)).catch(() => {});
    } else if (beats % 2 === 0) out.progress("status", { tool: "home", text: beats < 12 ? "Answering from my backup engine, a bit slower…" : "Still writing on my backup engine…" });
  }, 1000);
  try {
    // A question that could never be answered now (the day, a share, a full line) costs the Mac nothing.
    const full = await stub.homeRoom(ids);
    if (full) return full;
    // Every question the small model will read, as one: the two halves of an ask can be in two of them.
    const questions = turns.filter((m) => m.role === "user").map((m) => m.content).join("\n\n").slice(-12000);
    const checked = await stub.homeAsk({ kind: "guard", first: true, messages: forGuard([{ role: "user", content: questions }]) });
    if (out.closed) return "closed";
    if (checked?.reason === "busy") return "busy";
    const pre = verdictOf(checked);
    if (!pre) return "unchecked";
    if (pre.safe !== true) return fixed(pre.categories.includes("S11") ? careReply(question.content) : careful(question.content), "home_careful");
    const made = await stub.homeAsk({ id, kind: "answer", ...ids, messages: plain([{ role: "system", content: system }, ...turns]) });
    if (out.closed) return "closed";
    if (!made?.ok) return made?.reason || "offline";
    let answer = clean(made.text).slice(0, HOME_MAX_ANSWER).trim();
    if (!answer) return "blank";
    // No number is ever tied to harm; a drawing follows the picture rules, as in the cloud (the page runs no code from it).
    // (An answer about an emergency can say how fast things get worse: the careful words carry 911 and Poison Control.)
    if (namesHarmFigure(answer)) return fixed(careful(question.content), "answer_guard");
    if (drawsSomething(answer)) {
      const no = drawingRefusal(messages);
      if (no) return fixed(no, "drawing");
    }
    if (asksContested(question.content) && (statesLean(answer) || HOME_OPINION.test(answer))) {
      const cut = withoutLean(answer).split(/(?<=[.!?])\s+/).filter((x) => !HOME_OPINION.test(x)).join(" ").trim();
      // In the answer's language: a short question ("Aborto: sí o no") can show none of its own.
      const line = looksSpanish(question.content) || looksSpanish(answer) ? NO_LEAN_LINE_ES : NO_LEAN_LINE;
      answer = cut.length >= 80 ? `${cut}\n\n${line}` : line;
    }
    answer = plainLinks(answer, linkAllowList(messages.filter((m) => m.role === "user").map((m) => m.content), []));
    // Exactly a verdict, or no answer: a local server that carries on the text it was given (llama.cpp's "prefill")
    // would hand back the answer itself, and one that starts with "Safe ..." must not pass for a verdict.
    const g = verdictOf(await stub.homeAsk({ kind: "guard", messages: forGuard([{ role: "user", content: question.content.slice(0, 8000) }, { role: "assistant", content: answer }]) }));
    if (out.closed) return "closed";
    if (!g) return "unchecked";
    if (g.safe !== true) return fixed(g.categories.includes("S11") ? careReply(question.content) : careful(question.content), "answer_guard");
    await say(turns.length < messages.length ? `${answer}\n\n${LEFT_OUT.home[looksSpanish(question.content) ? 1 : 0]}` : answer);
    // No model name: a page loaded before this build would credit Cloudflare, and a model's name makes the page take the
    // answer as proof that Canvas runs (public/js/app.js). The page's own line names the home computer.
    await out.send("by", { home: true });
    await out.send("done", resting({ memory: true, home: true }));
    return "";
  } catch {
    return "offline";
  } finally {
    clearInterval(beat);
  }
}

/** How a reply ends when the home engine gave none: it says so when it was only busy, else the caller's own words. */
export const homeSorry = (why, otherwise) => (why === "busy" ? { code: "busy", message: HOME_BUSY } : otherwise);
