// Which AI to talk to: the real Workers AI binding, or the fake one in tests/`dev:mock`.
import { createMockAI } from "./mockai.js";
import { plainInput } from "./codes.js";

export const BRAIN = "@cf/google/gemma-4-26b-a4b-it";
// "Think harder": a reasoning model. Probed 2026-12-02: streams `reasoning` deltas, then `content`.
export const THINKER = "@cf/deepseek-ai/deepseek-v4.1-flash-1017";

// Everything sent to a model goes through here, so no message can carry control codes (src/codes.js).
const plain = new WeakMap();
function withPlainCodes(ai) {
  if (!ai || typeof ai.run !== "function") return ai;
  if (!plain.has(ai)) {
    const safe = { run: (model, input, ...rest) => ai.run(model, plainInput(input), ...rest) };
    if (typeof ai.toMarkdown === "function") safe.toMarkdown = (...args) => ai.toMarkdown(...args);
    plain.set(ai, safe);
  }
  return plain.get(ai);
}

let sharedMock = null;
export function aiFor(env) {
  if (env.MOCK_AI === "1") return withPlainCodes((sharedMock ||= createMockAI({ delayMs: 15 })));
  return withPlainCodes(env.AI);
}
