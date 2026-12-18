// Server-Sent Events: our encoder (to the browser) and a parser for Workers AI streams (from the model).

import { utf8Bytes } from "./budget.js";

const enc = new TextEncoder();

/** One SSE frame: `event: <name>\ndata: <json>\n\n`. Data is always JSON so newlines can't break framing. */
export function sseFrame(event, data) {
  if (!/^[a-z_]+$/.test(event)) throw new Error("bad event name");
  return enc.encode(`event: ${event}\ndata: ${JSON.stringify(data ?? {})}\n\n`);
}

/**
 * Wraps a WritableStream writer for our SSE events. Never throws after the client leaves.
 * - send(): waits until the frame is taken (answers, sources, done, errors).
 * - progress(): fire-and-forget for status frames. Dropped while the client isn't reading, so a
 *   stalled client can't hold the request (or a budget reservation) open.
 * - closed: true after close(), or once the runtime reports the client gone: the stream was
 *   cancelled, a write failed, or the request's signal aborted (the signal only fires with the
 *   enable_request_signal compatibility flag, which is not set: local dev couldn't show that it works).
 * - text: the answer the page shows, built exactly the way the page builds it (delta appends,
 *   retract replaces, error adds a line). Its SHA-256 lets /api/speak read out only Domi's answers.
 */
export function sseWriter(writable, { signal } = {}) {
  const writer = writable.getWriter();
  let closed = false;
  let shown = "";
  let chips = 0;
  writer.closed.catch(() => { closed = true; });
  signal?.addEventListener?.("abort", () => { closed = true; });
  const track = (event, data) => {
    if (event === "delta") shown += data?.text || "";
    else if (event === "retract") shown = data?.text || "";
    else if (event === "sources") chips = data?.sources?.length || 0;
    else if (event === "error") shown = (shown ? shown + "\n\n" : "") + (data?.message || "Something broke.");
  };
  return {
    async send(event, data) {
      if (closed) return false;
      const frame = sseFrame(event, data);
      track(event, data);
      try {
        await writer.write(frame);
        return true;
      } catch {
        closed = true;
        return false;
      }
    },
    progress(event, data) {
      if (closed) return false;
      if (writer.desiredSize !== null && writer.desiredSize <= 0) return false;
      writer.write(sseFrame(event, data)).catch(() => { closed = true; });
      return true;
    },
    async close() {
      if (closed) return;
      closed = true;
      try { await writer.close(); } catch { /* client gone */ }
    },
    get closed() { return closed; },
    get text() { return shown; },
    /** How many source chips the page shows now. */
    get chips() { return chips; },
  };
}

/**
 * Parses an SSE byte stream into JSON payloads of `data:` lines (OpenAI-style chunks from
 * Workers AI). Yields parsed objects; skips `[DONE]` and lines that are not JSON.
 */
export async function* parseSseJson(stream) {
  const reader = stream.getReader();
  const dec = new TextDecoder();
  let buf = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += typeof value === "string" ? value : dec.decode(value, { stream: true });
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).replace(/\r$/, "");
        buf = buf.slice(nl + 1);
        const obj = parseDataLine(line);
        if (obj !== undefined) yield obj;
      }
    }
    buf += dec.decode();
    const last = parseDataLine(buf.trim());
    if (last !== undefined) yield last;
  } finally {
    try { reader.releaseLock(); } catch { /* ignore */ }
  }
}

function parseDataLine(line) {
  if (!line.startsWith("data:")) return undefined;
  const payload = line.slice(5).trim();
  if (!payload || payload === "[DONE]") return undefined;
  try {
    return JSON.parse(payload);
  } catch {
    return undefined;
  }
}

/**
 * Folds Workers AI chat-completion chunks into: text deltas (via onDelta), tool calls
 * (assembled by index), finish reason and usage. Seen on 2026-12-02 for Gemma 4: every chunk
 * carries an incremental `usage` (first chunk = prompt), tool calls arrive as
 * `delta.tool_calls[{index,id,function:{name,arguments}}]` with arguments split across chunks.
 * onToolCall() is called (not awaited) for every chunk that carries a tool call.
 */
export async function foldChatStream(stream, onDelta, onReasoning, onToolCall) {
  const calls = [];
  let text = "";
  let finish = null;
  let neuronsSum = 0;
  let promptTokens = 0;
  let completionTokens = 0;
  let finalUsage = null;
  let reasoningChars = 0;
  let reasoningBytes = 0;
  for await (const chunk of parseSseJson(stream)) {
    // Legacy Workers AI text stream shape: { response: "..." }
    if (typeof chunk.response === "string" && !chunk.choices) {
      if (chunk.response) { text += chunk.response; await onDelta?.(chunk.response); }
      if (chunk.usage) finalUsage = chunk.usage;
      continue;
    }
    const u = chunk.usage;
    const choices = Array.isArray(chunk.choices) ? chunk.choices : [];
    if (u) {
      if (choices.length === 0) finalUsage = u; // OpenAI include_usage summary chunk
      neuronsSum += Number(u.neurons) || 0;
      promptTokens = Math.max(promptTokens, Number(u.prompt_tokens) || 0);
      completionTokens += Number(u.completion_tokens) || 0;
    }
    for (const ch of choices) {
      const d = ch.delta || ch.message || {};
      // Some models send the scratch work in both fields: count the longer one (never under-count).
      const rc = typeof d.reasoning_content === "string" ? d.reasoning_content : "";
      const rr = typeof d.reasoning === "string" ? d.reasoning : "";
      const think = rc.length >= rr.length ? rc : rr;
      if (think) {
        reasoningChars += think.length;
        reasoningBytes += utf8Bytes(think);
        await onReasoning?.(reasoningChars);
      }
      if (typeof d.content === "string" && d.content) {
        text += d.content;
        await onDelta?.(d.content);
      }
      if (Array.isArray(d.tool_calls)) {
        if (d.tool_calls.length) onToolCall?.();
        for (const tc of d.tool_calls) {
          const i = Number.isInteger(tc.index) ? tc.index : calls.length;
          const slot = (calls[i] ||= { id: "", name: "", arguments: "" });
          if (tc.id) slot.id = tc.id;
          if (tc.function?.name) slot.name += tc.function.name;
          if (tc.function?.arguments) {
            slot.arguments += typeof tc.function.arguments === "string"
              ? tc.function.arguments
              : JSON.stringify(tc.function.arguments);
          }
        }
      }
      if (ch.finish_reason) finish = ch.finish_reason;
    }
  }
  const usage = finalUsage
    ? { neurons: Number(finalUsage.neurons) || neuronsSum, prompt_tokens: finalUsage.prompt_tokens ?? promptTokens, completion_tokens: finalUsage.completion_tokens ?? completionTokens }
    : { neurons: neuronsSum, prompt_tokens: promptTokens, completion_tokens: completionTokens };
  return {
    text,
    toolCalls: calls.filter(Boolean).filter((c) => c.name).map((c, i) => ({ ...c, id: c.id || `call_${i}` })),
    finish,
    usage,
    reasoningChars,
    reasoningBytes,
  };
}

/**
 * A model call that never answers must not hold a person on "Double-checking my answer…" for ever (seen 2026-12-10:
 * four streams stopped mid-answer at the same moment and never ended).
 * - withTimeout: the promise, or a rejection after `ms`.
 * - stallGuard: the stream, erroring when no chunk has come for `ms` (the source is cancelled).
 */
export const FIRST_BYTE_MS = 45000;
export const STALL_MS = 30000;
export const GUARD_MS = 25000;
export function withTimeout(promise, ms, what = "the model") {
  let timer;
  const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${what} did not answer in ${Math.round(ms / 1000)} s`)), ms); });
  return Promise.race([Promise.resolve(promise), late]).finally(() => clearTimeout(timer));
}
export function stallGuard(stream, ms = STALL_MS) {
  if (!stream || typeof stream.getReader !== "function") return stream;
  const reader = stream.getReader();
  return new ReadableStream({
    async pull(controller) {
      try {
        const { done, value } = await withTimeout(reader.read(), ms, "the model's stream");
        if (done) controller.close();
        else controller.enqueue(value);
      } catch (e) {
        reader.cancel(e).catch(() => {});
        controller.error(e);
      }
    },
    cancel(reason) { return reader.cancel(reason); },
  });
}
