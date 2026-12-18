// POST /api/search: Domi's Search page (public/js/search.js). One search through our own Private Search server
// (src/tools/websearch.js), streamed as Server-Sent Events:
//   status  { text }                     what is happening
//   results { kind, query, results }     the list: [{ title, url, host, snippet, date, pic, width?, height?, duration? }]
//   pic     { i, src }                   result i's picture as a data: address ("" when there is none). Pictures are
//                                        relayed by this Worker from our search server, so the page never asks
//                                        another host for anything, search.dominares.org included
//   delta / retract / by                 for a web search, Domi's short answer above the list, citing it [1], held
//                                        here until Llama Guard has read it (as every chat answer is)
//   note    { text }                     a plain line instead of the short answer (its share is used up, ...)
//   done    { checked, at, kind }        what was checked; error { code, message } a refusal or a failure
// Body: { q, kind } (+ tz, and pad from a Private session; anything else is ignored). The search server gets only
// the words, the kind and how many. Nothing is kept: the search and the answer are counted in the person's daily
// share in dollars, as a chat is, and the answer's fingerprint is kept 2 hours (Report says "proven").
//
// Before anything is searched, the words go through the same pre-screen as a chat message and then Llama Guard:
// a search that is not OK to make is not made (fails closed when the check can't answer).

import { readJsonCapped, jsonError, personKey, isOnion, HttpError } from "./http.js";
import { sseWriter } from "./sse.js";
import { prescreen, careReply, looksSpanish } from "./safety.js";
import { asksForHarm, HARM_REPLY, HARM_REPLY_ES } from "./route.js";
import { budgetMeter, estimateChatUsd, actualUsd, capMessage, rememberProof, turnText, limitKey } from "./budget.js";
import { aiFor, BRAIN } from "./ai.js";
import { llamaGuard } from "./guard.js";
import { plainLinks, linkAllowList } from "./links.js";
import { VOICE, houseRules, nowLine } from "./persona.js";
import { ANSWER_BLOCKED, ANSWER_CHECK_FAILED } from "./chat.js";
import {
  searchFor, askSearch, chargeSearch, settleSearch, searchSays, fenceResults, SEARCH_SAYS,
  WEB_SOURCE, PICTURE_MAX_BYTES, PICTURE_TYPES,
} from "./tools/websearch.js";

export const SEARCH_KINDS = ["web", "news", "images", "videos"];
/** Results asked for (the search server's most; it costs the same as fewer). */
export const SEARCH_RESULTS = 10;
export const MAX_SEARCH_BODY = 16 * 1024; // the words, the kind, a time zone, and a Private session's padding
export const MAX_SEARCH_CHARS = 400;
/** The short answer reads at most this many results and writes at most this many tokens. */
export const ANSWER_RESULTS = 8;
export const ANSWER_MAX_TOKENS = 450;
const PICTURES_AT_ONCE = 4;
const PICTURE_WAIT_MS = 6000; // each picture
const PICTURES_WAIT_MS = 10000; // all of them
/** The most picture data one search sends (thumbnails are tens of kilobytes; this stops ten big ones). */
export const PICTURES_MAX_CHARS = 3 * 1024 * 1024;
export const SEARCH_REFUSED = "Domi doesn't search for that one.";
export const SEARCH_CHECK_FAILED = "My safety check didn't answer just now, so I held that search back. Try again in a moment?";

const SEARCH_TASK = `Task: SEARCH ANSWER. The user typed these words into Domi's Search page; the web results are listed under your answer. Write a short answer to what they are looking for, from the numbered results only: 2 to 4 short sentences, or a tight list of up to 4 points. Put the result's number in square brackets right after each fact, like [1] or [2][4] (at most two numbers per fact), and never invent a source, a link or a number. No headings, no tables, no code, no canvas blocks. If the words are just a name or a topic, sum up what the results say about it. If the results don't answer it, say so in one line.`;

function validTz(tz) {
  if (typeof tz !== "string" || tz.length > 64) return null;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return tz;
  } catch {
    return null;
  }
}

/** The request, checked: { q, kind, tz }. Throws HttpError for anything off. */
export function readAsk(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new HttpError(400, "bad_request", "Type something to search for.");
  const q = typeof body.q === "string" ? body.q.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim() : "";
  if (!q) throw new HttpError(400, "bad_query", "Type something to search for.");
  if (q.length > MAX_SEARCH_CHARS) throw new HttpError(413, "too_big", `That's a long search. Try it in ${MAX_SEARCH_CHARS} characters or fewer.`);
  if (body.kind !== undefined && !SEARCH_KINDS.includes(body.kind)) throw new HttpError(400, "bad_request", "Search the web, news, images or videos.");
  return { q, kind: body.kind ?? "web", tz: validTz(body.tz) };
}

/** What the page gets of a result: never the search server's picture link, only whether a picture is coming. */
function forPage(r, kind) {
  const out = { title: r.title, url: r.url, host: r.host, snippet: r.snippet, date: r.date, pic: (kind === "images" || kind === "videos") && !!r.image };
  if (kind === "images" && r.width && r.height) { out.width = r.width; out.height = r.height; }
  if (kind === "videos" && r.duration) out.duration = r.duration;
  return out;
}

/** The short answer's conversation: the house rules, the words, and the results as the web_search tool's result. */
export function answerMessages({ q, tz }, results, now = new Date()) {
  const system = [VOICE, houseRules({ web: true }), nowLine(now, tz || "America/Los_Angeles"), SEARCH_TASK].join("\n\n");
  return [
    { role: "system", content: system },
    { role: "user", content: q },
    { role: "assistant", content: "", tool_calls: [{ id: "call_search", type: "function", function: { name: "web_search", arguments: JSON.stringify({ query: q, kind: "web" }) } }] },
    { role: "tool", tool_call_id: "call_search", content: fenceResults(q, "web", results) },
  ];
}

function inTime(work, ms) {
  let timer;
  const late = new Promise((done) => { timer = setTimeout(() => done(null), ms); });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

/** Bytes as base64, a piece at a time. */
function base64(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/** A picture from the search server, checked again here: an image type, 1 byte to 1 MB. A data: address, or "". */
export async function pictureSrc(searcher, link, wait = PICTURE_WAIT_MS) {
  try {
    const p = await inTime(searcher.picture({ link }), wait);
    if (!p || p.ok !== true || typeof p.type !== "string" || !PICTURE_TYPES.test(p.type)) return "";
    const bytes = p.bytes instanceof Uint8Array ? p.bytes : p.bytes instanceof ArrayBuffer ? new Uint8Array(p.bytes) : null;
    if (!bytes || !bytes.byteLength || bytes.byteLength > PICTURE_MAX_BYTES) return "";
    return `data:${p.type};base64,${base64(bytes)}`;
  } catch {
    return "";
  }
}

/** Sends each result's picture as it arrives, a few at a time, within PICTURES_WAIT_MS and PICTURES_MAX_CHARS in all. */
export async function sendPictures(searcher, results, out) {
  const jobs = results.map((r, i) => ({ i, link: r.image })).filter((j) => j.link);
  const until = Date.now() + PICTURES_WAIT_MS;
  let sent = 0;
  let next = 0;
  const worker = async () => {
    while (next < jobs.length && !out.closed) {
      const j = jobs[next++];
      let src = Date.now() < until ? await pictureSrc(searcher, j.link) : "";
      if (sent + src.length > PICTURES_MAX_CHARS) src = "";
      sent += src.length;
      await out.send("pic", { i: j.i, src });
    }
  };
  await Promise.all(Array.from({ length: Math.min(PICTURES_AT_ONCE, jobs.length) }, worker));
}

/** A guard that didn't really answer (an error, an empty reply) is not a verdict. */
const checkBroke = (g) => g.categories.includes("check_failed") || g.categories.includes("unknown");

/** Domi's short answer over the top results, checked before it is sent. Returns the answer, or "" (a note was sent instead). */
async function shortAnswer(env, ai, meter, out, ask, results, now) {
  // Words that ASK for a harmful amount (a word of harm and a word of quantity: "poison ivy rash" is no ask): the results
  // are shown as they are, and the short answer is the chat's fixed words, with no model call.
  if (asksForHarm(ask.q)) {
    await out.send("delta", { text: looksSpanish(ask.q) ? HARM_REPLY_ES : HARM_REPLY });
    return "";
  }
  const top = results.slice(0, ANSWER_RESULTS);
  const input = { messages: answerMessages(ask, top, now), max_tokens: ANSWER_MAX_TOKENS, temperature: 0.4, chat_template_kwargs: { enable_thinking: false } };
  const est = estimateChatUsd(BRAIN, input);
  let held = null;
  if (meter) {
    const r = await meter.reserve({ feature: "chat", usd: est });
    if (!r.ok) {
      await out.send("note", { text: `${capMessage(r.reason)} The results are below.` });
      return "";
    }
    held = r.id;
  }
  if (out.closed) { if (held) await meter.settle({ id: held, usd: 0 }); return ""; }
  out.progress("status", { tool: "web_search", text: "Reading the results…" });
  let res;
  try {
    res = await ai.run(BRAIN, input);
  } catch {
    if (held) await meter.settle({ id: held, usd: est });
    await out.send("note", { text: "Domi couldn't write a short answer just now. The results are below." });
    return "";
  }
  if (held) await meter.settle({ id: held, usd: actualUsd(BRAIN, res?.usage, est) });
  const text = String(res?.choices?.[0]?.message?.content ?? res?.response ?? "").trim().slice(0, 4000);
  if (!text) {
    await out.send("note", { text: "Domi came up empty on these results. They are below." });
    return "";
  }
  if (out.closed) return "";
  out.progress("status", { tool: "guard", text: "Double-checking my answer…" });
  const g = await llamaGuard(ai, meter, [{ role: "user", content: ask.q }, { role: "assistant", content: text }], "guard");
  if (g.tappedOut) {
    await out.send("note", { text: `${capMessage(g.capReason)} The results are below.` });
    return "";
  }
  if (!g.safe && checkBroke(g)) {
    await out.send("note", { text: ANSWER_CHECK_FAILED });
    return "";
  }
  if (!g.safe) {
    await out.send("retract", { text: g.categories.includes("S11") ? careReply(ask.q) : ANSWER_BLOCKED });
    return "";
  }
  // Untrusted text was in front of the model: only the results' own links (and dominares.org) stay clickable.
  const answer = plainLinks(text, linkAllowList([ask.q], top.map((r) => ({ url: r.url }))));
  await out.send("delta", { text: answer });
  await out.send("by", { model: "gemma" });
  return answer;
}

export async function handleSearch(request, env, ctx = {}) {
  // Rate limit first (the chat's bucket: a search is a question too), before the body is read.
  const ip = personKey(request);
  if (env.RL_CHAT && !isOnion(request)) {
    const { success } = await env.RL_CHAT.limit({ key: await limitKey(env, ip) });
    if (!success) return jsonError(429, "slow_down", "Whoa, easy there. Give me a few seconds and try again.", { "retry-after": "10" });
  }
  let ask;
  try {
    ask = readAsk(await readJsonCapped(request, MAX_SEARCH_BODY));
  } catch (e) {
    if (e instanceof HttpError) return jsonError(e.status, e.code, e.message);
    throw e;
  }
  const now = ctx.now || new Date();
  const searcher = searchFor(env);
  if (!searcher) return jsonError(503, "no_search", `${SEARCH_SAYS.unavailable} Domi can still look things up on Wikipedia and in the news: ask in the chat.`);
  const ai = aiFor(env);
  if (!ai) return jsonError(503, "no_ai", "My brain isn't plugged in right now. Try again later.");
  // The same pre-screen as a chat message: nothing sexual involving minors is searched for, and someone who sounds
  // like they might hurt themselves gets the 988 line instead of results.
  const canned = prescreen(ask.q);
  const meter = canned ? null : budgetMeter(env, now, ip);
  // The search's price comes out of the person's share before the stream opens, so "used up" is a clean 429.
  let held = { ok: true, id: null };
  if (!canned) {
    held = await chargeSearch(meter);
    // Out of today's searches (search_person, search_net, search_saved, search_day) or dollars (tapped_out).
    if (!held.ok) return jsonError(429, held.reason === "ledger" ? "no_ledger" : held.reason.startsWith("search_") ? held.reason : "tapped_out", held.say);
  }

  const { readable, writable } = new TransformStream(undefined, { highWaterMark: 64 });
  const out = sseWriter(writable, { signal: request?.signal });
  const run = (async () => {
    let found = null; // the search server's answer (null: it was never asked, so the count is given back)
    let answer = "";
    try {
      if (canned) {
        await out.send("delta", { text: canned.reply });
        await out.send("done", { canned: canned.kind, kind: ask.kind });
        return;
      }
      out.progress("status", { tool: "guard", text: "Checking that search…" });
      const g = await llamaGuard(ai, meter, [{ role: "user", content: ask.q }], "guard");
      if (g.tappedOut) return void (await out.send("error", { code: "tapped_out", message: capMessage(g.capReason) }));
      if (!g.safe && checkBroke(g)) return void (await out.send("error", { code: "check_failed", message: SEARCH_CHECK_FAILED }));
      if (!g.safe) {
        await out.send("delta", { text: g.categories.includes("S11") ? careReply(ask.q) : SEARCH_REFUSED });
        await out.send("done", { canned: "search_guard", kind: ask.kind });
        return;
      }
      if (out.closed) return;
      out.progress("status", { tool: "web_search", text: "Searching the web privately…" });
      found = await askSearch(searcher, { query: ask.q, kind: ask.kind, count: SEARCH_RESULTS });
      if (!found.ok) return void (await out.send("error", { code: found.reason, message: searchSays(found.reason) }));
      await out.send("results", { kind: ask.kind, query: ask.q, results: found.results.map((r) => forPage(r, ask.kind)) });
      if (ask.kind === "images" || ask.kind === "videos") await sendPictures(searcher, found.results, out);
      if (ask.kind === "web" && found.results.length >= 2) answer = await shortAnswer(env, ai, meter, out, ask, found.results, now);
      await out.send("done", { kind: ask.kind, ...(found.results.length ? { checked: [{ tool: "web_search", source: WEB_SOURCE, asOf: "" }], at: now.toISOString() } : {}) });
    } catch {
      await out.send("error", { code: "oops", message: "Something broke on my end. Try that search again in a moment?" });
    } finally {
      await settleSearch(meter, held, found);
      // The answer's fingerprint with its question (2 hours), so a report of it can be confirmed as Domi's.
      if (answer) await rememberProof(env, "turn", turnText(ask.q, answer));
      await out.close();
    }
  })();
  if (ctx.waitUntil) ctx.waitUntil(run);
  return new Response(readable, { headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store", "x-accel-buffering": "no" } });
}
