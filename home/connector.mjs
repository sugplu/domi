// The home engine's connector (README, "The home engine"; the other end is src/home.js).
//
// Runs on the operator's own computer, next to two llama.cpp servers that listen on that computer only. It calls
// Domi over one outgoing WebSocket and waits for work: nothing here listens for anything. It can do two things, ask
// the answer model and ask the safety model, at two fixed local addresses, whatever arrives on the line.
// It writes no message, question, answer or error text anywhere, and a little after the last question it clears both
// servers' memory of it (clearOut). With STATUS_FILE set it keeps one small file:
// whether the line is up, since when, and how many jobs went well or badly.
//
//   HOME_KEY_FILE=key node connector.mjs
//
// Needs Node 22 or newer and nothing else.

import { readFileSync, statSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const CLEAR_MS = { answer: 5 * 60 * 1000, guard: 60 * 1000 };
/** How long a connector whose line was taken by another one waits before it tries again. */
export const REPLACED_WAIT_MS = 10 * 60 * 1000;
const LOCAL = /^http:\/\/(127\.0\.0\.1|localhost):\d{2,5}$/;

export function config(env = process.env) {
  const c = {
    domi: env.DOMI_LINE || "wss://domi.dominares.org/api/home-engine",
    answer: env.ANSWER_URL || "http://127.0.0.1:7391",
    guard: env.GUARD_URL || "http://127.0.0.1:7392",
    status: env.STATUS_FILE || "",
    // How long after its last job each server's memory is cleared. The safety model has no use for old text; the
    // answer model keeps its place in the fixed instructions, ten seconds' reading, while questions keep coming.
    clear: { answer: Number(env.CLEAR_ANSWER_MS) || CLEAR_MS.answer, guard: Number(env.CLEAR_GUARD_MS) || CLEAR_MS.guard },
    keyFile: env.HOME_KEY_FILE || "",
  };
  if (!/^wss:\/\//.test(c.domi) && !/^ws:\/\/(127\.0\.0\.1|localhost):/.test(c.domi)) throw new Error("DOMI_LINE must be wss://");
  if (!LOCAL.test(c.answer) || !LOCAL.test(c.guard)) throw new Error("The models must be on this computer");
  if (!c.keyFile) throw new Error("HOME_KEY_FILE is not set");
  if (statSync(c.keyFile).mode & 0o077) throw new Error("The key file can be read by others: chmod 600 it");
  c.key = readFileSync(c.keyFile, "utf8").trim();
  if (c.key.length < 32) throw new Error("The key is too short");
  return c;
}

/**
 * Gives each of a server's places one word to read. That takes the last question out of it, and the states llama.cpp
 * saved along the way (320 MB each), which it otherwise keeps even while it sleeps.
 */
export async function clearOut(kind, c, fetcher = fetch) {
  const answer = kind === "answer";
  const messages = [{ role: "user", content: "ok" }, ...(answer ? [] : [{ role: "assistant", content: "ok" }])];
  for (const slot of answer ? [0, 1] : [0]) {
    await fetcher(`${answer ? c.answer : c.guard}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ messages, max_tokens: 1, cache_prompt: false, id_slot: slot }),
      signal: AbortSignal.timeout(40000),
    }).then(async (r) => { await r.text(); if (!r.ok) throw new Error("not cleared"); });
  }
}

const ROLES = { answer: new Set(["system", "user", "assistant"]), guard: new Set(["user", "assistant"]) };

/** A job as it may be run, or null. */
export function readJob(data) {
  let j;
  try { j = JSON.parse(data); } catch { return null; }
  if (!j || typeof j.id !== "string" || !Object.hasOwn(ROLES, j.kind) || !Array.isArray(j.messages) || !j.messages.length || j.messages.length > 20) return null;
  const messages = [];
  let size = 0;
  for (const m of j.messages) {
    if (!ROLES[j.kind].has(m?.role) || typeof m.content !== "string") return null;
    size += m.content.length;
    messages.push({ role: m.role, content: m.content });
  }
  if (size > 60000) return null;
  return { id: j.id.slice(0, 64), kind: j.kind, messages, max: Math.min(1000, Math.max(1, Number(j.max_tokens) || 700)) };
}

/** The id of a job Domi no longer wants (the person left), or "". */
export function readStop(data) {
  try {
    const j = JSON.parse(data);
    return j?.kind === "stop" && typeof j.id === "string" ? j.id.slice(0, 64) : "";
  } catch { return ""; }
}

export async function runJob(job, c, fetcher = fetch, stop = new AbortController().signal) {
  const answer = job.kind === "answer";
  const r = await fetcher(`${answer ? c.answer : c.guard}/v1/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ messages: job.messages, stream: false, cache_prompt: answer, max_tokens: answer ? job.max : 20, temperature: answer ? 0.5 : 0 }),
    // (llama-server stops writing when its caller hangs up.)
    signal: AbortSignal.any([stop, AbortSignal.timeout(answer ? 95000 : 40000)]),
  });
  if (!r.ok) throw new Error("engine");
  const ch = (await r.json())?.choices?.[0];
  const text = ch?.message?.content;
  if (typeof text !== "string" || !text.trim()) throw new Error("blank");
  return text;
}

export function start(c) {
  let wait = 1000;
  let ok = 0;
  let bad = 0;
  let ending = false;
  const busy = { answer: 0, guard: 0 };
  const timers = {};
  const took = (kind) => { busy[kind]++; clearTimeout(timers[kind]); };
  const left = (kind) => { busy[kind]--; clearSoon(kind, c.clear[kind]); };
  // Clears `kind` after `ms`, and tries again a minute later while it can't (a server that is busy loading, or down).
  const clearSoon = (kind, ms) => {
    clearTimeout(timers[kind]);
    timers[kind] = setTimeout(() => {
      timers[kind] = null;
      if (!busy[kind]) clearOut(kind, c).catch(() => { if (!busy[kind] && !timers[kind]) clearSoon(kind, 60000); });
    }, ms);
  };
  // Whatever an earlier run of this program left there (it was restarted, or it crashed) goes first.
  for (const kind of ["answer", "guard"]) clearSoon(kind, 5000);
  // Asked to stop (macOS gives it twenty seconds): what still waits to be cleared is cleared now.
  const end = async () => {
    if (ending) return;
    ending = true;
    const due = Object.keys(timers).filter((k) => timers[k]);
    await Promise.race([Promise.allSettled(due.map((k) => clearOut(k, c))), new Promise((r) => setTimeout(r, 15000))]);
    note(false, "stopped");
    process.exit(0);
  };
  process.once("SIGTERM", end);
  process.once("SIGINT", end);
  // `why`: "replaced" when another connector with the same key took the line; "stopped" when this one was stopped.
  const note = (up, why = "") => {
    if (!c.status) return;
    try { writeFileSync(c.status, JSON.stringify({ up, at: new Date().toISOString(), ok, bad, ...(why ? { why } : {}) }) + "\n"); } catch { /* no status */ }
  };
  const call = () => {
    const ws = new WebSocket(c.domi, { headers: { "x-domi-home-key": c.key } });
    let heard = Date.now();
    let over = false;
    const running = new Map(); // job id -> its AbortController
    const again = (e) => {
      if (over || ending) return;
      over = true;
      clearInterval(beat);
      for (const r of running.values()) r.abort(); // nobody is left to hear these
      try { ws.close(); } catch { /* closed */ }
      // Another connector with the same key took the line (Domi closes the older one with 4000): don't fight it for the
      // line every second. Try again in ten minutes, and say so in the status file.
      const replaced = e?.code === 4000;
      note(false, replaced ? "replaced" : "");
      setTimeout(call, replaced ? REPLACED_WAIT_MS : wait + Math.random() * 1000);
      if (!replaced) wait = Math.min(wait * 2, 60000);
    };
    // Every 20 s a ping; a minute without a pong (sleep, a dead network) is a dead line.
    const beat = setInterval(() => {
      if (Date.now() - heard > 60000) return again();
      try { if (ws.readyState === 1) ws.send("ping"); } catch { again(); }
    }, 20000);
    ws.onopen = () => { wait = 1000; heard = Date.now(); note(true); ws.send("ping"); };
    ws.onclose = again;
    ws.onerror = again;
    ws.onmessage = async (e) => {
      heard = Date.now();
      if (e.data === "pong") return;
      if (typeof e.data !== "string") return;
      const gone = readStop(e.data);
      if (gone) return void running.get(gone)?.abort();
      const job = readJob(e.data);
      if (!job || running.has(job.id)) return;
      const mine = new AbortController();
      running.set(job.id, mine);
      took(job.kind);
      let out;
      try { out = { id: job.id, ok: true, text: await runJob(job, c, fetch, mine.signal) }; ok++; } catch { out = { id: job.id, ok: false }; if (!mine.signal.aborted) bad++; }
      running.delete(job.id);
      left(job.kind);
      if (mine.signal.aborted) return;
      try { ws.send(JSON.stringify(out)); } catch { /* the line went down: Domi has moved on */ }
      note(ws.readyState === 1);
    };
  };
  call();
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { start(config()); } catch (e) { console.error(e.message); process.exit(1); }
}
