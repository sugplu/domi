import { describe, it, expect } from "vitest";
import { sseFrame, parseSseJson, foldChatStream } from "../../src/sse.js";

const dec = new TextDecoder();
function streamOf(...parts) {
  const enc = new TextEncoder();
  return new ReadableStream({ start(c) { for (const p of parts) c.enqueue(enc.encode(p)); c.close(); } });
}

describe("SSE", () => {
  it("encodes frames as JSON so newlines can't break framing", () => {
    expect(dec.decode(sseFrame("delta", { text: "a\n\nb" }))).toBe('event: delta\ndata: {"text":"a\\n\\nb"}\n\n');
    expect(() => sseFrame("bad event\ndata: x", {})).toThrow();
  });
  it("parses data lines split across chunks and skips [DONE]", async () => {
    const out = [];
    for await (const o of parseSseJson(streamOf('data: {"a":', '1}\n\ndata: [DONE]\n\n', 'data: {"b":2}'))) out.push(o);
    expect(out).toEqual([{ a: 1 }, { b: 2 }]);
  });
  it("folds Gemma 4 chunks: text, tool calls by index, usage", async () => {
    const c = (o) => `data: ${JSON.stringify(o)}\n\n`;
    const s = streamOf(
      c({ choices: [{ index: 0, delta: { role: "assistant", content: "" } }], usage: { prompt_tokens: 494, completion_tokens: 0, neurons: 4.49 } }),
      c({ choices: [{ index: 0, delta: { tool_calls: [{ id: "call_1", index: 0, type: "function", function: { name: "news", arguments: "" } }] } }], usage: { completion_tokens: 5, neurons: 0.13 } }),
      c({ choices: [{ index: 0, delta: { tool_calls: [{ id: null, index: 0, function: { name: null, arguments: '{"section": "top"}' } }] } }], usage: { completion_tokens: 6, neurons: 0.16 } }),
      c({ choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }], usage: { completion_tokens: 0, neurons: 0 } }),
      "data: [DONE]\n\n",
    );
    const f = await foldChatStream(s);
    expect(f.toolCalls).toEqual([{ id: "call_1", name: "news", arguments: '{"section": "top"}' }]);
    expect(f.finish).toBe("tool_calls");
    expect(f.usage.neurons).toBeCloseTo(4.78);
    expect(f.usage.prompt_tokens).toBe(494);
  });
  it("streams text deltas to the callback and prefers a final usage chunk", async () => {
    const c = (o) => `data: ${JSON.stringify(o)}\n\n`;
    const seen = [];
    const f = await foldChatStream(streamOf(
      c({ choices: [{ index: 0, delta: { content: "Hi " } }] }),
      c({ choices: [{ index: 0, delta: { content: "there" }, finish_reason: "stop" }] }),
      c({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 2, neurons: 9 } }),
    ), (t) => seen.push(t));
    expect(seen).toEqual(["Hi ", "there"]);
    expect(f.text).toBe("Hi there");
    expect(f.usage.neurons).toBe(9);
  });
});
