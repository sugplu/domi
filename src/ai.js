// Which AI to talk to: the real Workers AI binding, or the fake one in tests/`dev:mock`.
import { createMockAI } from "./mockai.js";

export const BRAIN = "@cf/google/gemma-4-26b-a4b-it";
// "Think harder": a reasoning model. Probed 2026-12-02: streams `reasoning` deltas, then `content`.
export const THINKER = "@cf/deepseek-ai/deepseek-v4.1-flash-1017";

let sharedMock = null;
export function aiFor(env) {
  if (env.MOCK_AI === "1") return (sharedMock ||= createMockAI({ delayMs: 15 }));
  return env.AI;
}
