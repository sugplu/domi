// POST /api/report: "Report this answer". The page sends one turn that the person reported: Domi's answer and
// the question it answered (or, for a picture, the words it was drawn from and the picture's SHA-256, never the
// picture, and not Domi's line next to it), a reason from a short list and an optional note. Nothing else of the
// conversation.
//
// A report is the only thing Domi keeps of what anybody typed. It is kept in the REPORTS KV namespace for at
// most 30 days (the write carries its own expiry: KV deletes it), and read by the owner with
// `node scripts/reports.mjs`, which asks wrangler with the owner's own Cloudflare sign-in: there is no reading
// route on the Worker and no secret. A report never holds an IP address, a user agent, a place, or any id of the
// person: only the fields in `record` below.
//
// Against floods: the usual per-person rate limit (its own bucket), a 64 KB body, a cap on every field, a daily
// count per person and per IPv6 network (kept in the day's ledger under the same hashed ids as the budget, and
// deleted with them), a daily count for everybody together, and the same report sent again is stored once.

import { readJsonCapped, json, jsonError, personKey, isOnion, HttpError } from "./http.js";
import { budgetStub, proofStub, idsFor, daySalt, pacificDate, provenProof, sha256Hex, turnText, limitKey } from "./budget.js";

export const SUPPORT = "support@dominares.org";
/** The short list on the form. The ids are what is stored; the page shows the labels. */
export const REPORT_REASONS = ["sexual", "violent", "hate", "wrong", "other"];
/** A report is deleted 30 days after it was sent. */
export const REPORT_TTL_S = 30 * 24 * 60 * 60;
export const MAX_REPORT_BODY = 64 * 1024;
export const MAX_NOTE = 500;
export const MAX_ANSWER = 16000;
export const MAX_QUESTION = 6000;
export const MAX_PROMPT = 4000;
/** Reports a day: from one person, from one IPv6 /56, from one /48, and from everybody together. */
export const REPORT_LIMITS = { person: 10, net56: 20, net48: 40, day: 200 };

/** The limits in force: the numbers above, unless REPORTS_PER_PERSON or REPORTS_PER_DAY say otherwise (the mock server's one-address browser test). */
export function reportLimits(env = {}) {
  const n = (v, d) => (Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : d);
  const person = n(env.REPORTS_PER_PERSON, REPORT_LIMITS.person);
  return { person, net56: person * 2, net48: person * 4, day: n(env.REPORTS_PER_DAY, REPORT_LIMITS.day) };
}

const HEX64 = /^[0-9a-f]{64}$/;
// Control characters (but not new line or tab), and the characters that reorder or hide text. A report is read
// in a terminal: none of these may reach it.
const UNPRINTABLE = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff\ufff9-\ufffb]/g;

/** Text as it is stored: a string, without unprintable characters, at most `max` characters. */
export function cleanText(value, max) {
  const s = typeof value === "string" ? value.replace(UNPRINTABLE, "").replace(/\r\n?/g, "\n").trim() : "";
  const chars = Array.from(s);
  return chars.length > max ? { text: chars.slice(0, max).join(""), cut: true } : { text: s, cut: false };
}

const MAIL = `I couldn't save your report just now. Please email it to ${SUPPORT} instead.`;

export async function handleReport(request, env, ctx = {}) {
  const ip = personKey(request);
  // Through the onion mirror the pool's own limit was counted at the door (src/index.js), not a per-address one.
  if (env.RL_CHAT && !isOnion(request)) {
    const { success } = await env.RL_CHAT.limit({ key: `report:${await limitKey(env, ip)}` });
    if (!success) return jsonError(429, "slow_down", "Easy there. Try again in a minute.", { "retry-after": "20" });
  }
  let body;
  try {
    body = await readJsonCapped(request, MAX_REPORT_BODY);
  } catch (e) {
    if (e instanceof HttpError) return jsonError(e.status, e.code, e.status === 413 ? "That report is too long. Shorten the note and try again." : e.message);
    throw e;
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) return jsonError(400, "bad_request", "That report didn't make sense to me.");

  const kind = body.kind === "picture" ? "picture" : body.kind === "answer" ? "answer" : "";
  if (!kind) return jsonError(400, "bad_request", "That report didn't make sense to me.");
  const reason = typeof body.reason === "string" && REPORT_REASONS.includes(body.reason) ? body.reason : "";
  if (!reason) return jsonError(400, "bad_reason", "Pick what's wrong with it first.");
  if (body.note != null && typeof body.note !== "string") return jsonError(400, "bad_request", "That report didn't make sense to me.");
  const note = cleanText(body.note, MAX_NOTE);
  if (note.cut) return jsonError(400, "too_long", `Keep the note under ${MAX_NOTE} characters.`);
  const question = cleanText(body.question, MAX_QUESTION);
  const answer = cleanText(body.answer, MAX_ANSWER);
  const hash = typeof body.hash === "string" && HEX64.test(body.hash) ? body.hash : "";
  const prompt = cleanText(body.prompt, MAX_PROMPT);
  if (kind === "answer" && !answer.text) return jsonError(400, "bad_request", "There is no answer in that report.");
  if (kind === "picture" && !hash && !prompt.text) return jsonError(400, "bad_request", "There is no picture in that report.");

  if (!env.REPORTS || !env.BUDGET) return jsonError(503, "no_store", MAIL);

  // Did Domi really send this in the last 2 hours? (Its answers and pictures leave SHA-256 proofs for that long.)
  // A report of something else is still kept: `proven: false` tells the owner it could not be confirmed.
  let proven = false;
  try {
    if (kind === "picture") proven = !!hash && (await proofStub(env).seen({ kind: "img", hash })) === true;
    else if (typeof body.answer === "string") {
      proven = (typeof body.question === "string" && (await provenProof(env, "turn", turnText(body.question, body.answer)))) || (await provenProof(env, "say", body.answer));
    }
  } catch { proven = false; }

  const now = ctx.now || new Date();
  const day = pacificDate(now);
  const record = {
    v: 1,
    at: now.toISOString(),
    page: body.page === "study" ? "study" : "chat",
    kind,
    reason,
    note: note.text,
    question: kind === "answer" ? question.text : "",
    // A picture's report holds its words and its fingerprint only: Domi's line next to it is dropped if it is sent.
    answer: kind === "answer" ? answer.text : "",
    picture: kind === "picture" ? { hash, prompt: prompt.text } : null,
    proven: proven === true,
    cut: kind === "answer" ? question.cut || answer.cut : prompt.cut,
  };
  // The same report sent again is the same id: it is stored once.
  const id = (await sha256Hex(JSON.stringify([record.page, kind, reason, record.note, record.question, record.answer, record.picture]))).slice(0, 32);

  const ledger = budgetStub(env, now);
  const salt = await daySalt(env, now);
  const { who, nets, pool } = await idsFor(salt, ip);
  let slot;
  try {
    slot = await ledger.reportSlot({ id, who, nets, pool, limits: reportLimits(env) });
  } catch {
    return jsonError(503, "no_store", MAIL);
  }
  if (!slot.ok) {
    if (slot.reason === "duplicate") return json({ ok: true, id: id.slice(0, 8), again: true });
    if (slot.reason === "day") return jsonError(429, "reports_full", `I've taken all the reports I can hold today. Please email this one to ${SUPPORT}.`, { "retry-after": "3600" });
    const from = slot.reason === "net" ? "your network" : slot.reason === "onion" ? "the onion address" : "you";
    return jsonError(429, "reports_share", `That's a lot of reports from ${from} today. For anything more, please email ${SUPPORT}.`, { "retry-after": "3600" });
  }
  try {
    await env.REPORTS.put(`r:${record.at}:${id}`, JSON.stringify({ id, ...record }), { expirationTtl: REPORT_TTL_S });
  } catch {
    try { await ledger.reportForget({ id }); } catch { /* the count stays one high: harmless */ }
    return jsonError(503, "no_store", MAIL);
  }
  return json({ ok: true, id: id.slice(0, 8) });
}
