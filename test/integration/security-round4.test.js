// Round 4: every prompt the image model gets ends with DRESSED, for a new picture and for an edit, while
// the words Domi keeps, shows and screens stay exactly what the person asked for. Fake AI only.
import { describe, it, expect } from "vitest";
import worker from "../../src/index.js";
import { createMockAI } from "../../src/mockai.js";
import { DRESSED, dressed } from "../../src/media.js";
import { fakeEnv, fakeLimiter } from "../helpers.js";

const ctx = () => ({ waitUntil() {}, passThroughOnException() {} });
const post = (body) => new Request("https://domi.dominares.org/api/image", {
  method: "POST",
  headers: { "content-type": "application/json", origin: "https://domi.dominares.org", "cf-connecting-ip": "203.0.113.44" },
  body: JSON.stringify(body),
});
const env = () => fakeEnv({ AI: createMockAI(), RL_IMAGE: fakeLimiter(), RL_VOICE: fakeLimiter() });
async function fluxPrompt(e) {
  const flux = e.AI.calls.filter((c) => c.model.includes("flux")).at(-1);
  const form = await new Response(flux.input.multipart.body, { headers: { "content-type": flux.input.multipart.contentType } }).formData();
  return form.get("prompt");
}

describe("round 4: the image model is told everyone is dressed", () => {
  it("adds DRESSED to a new picture's prompt when someone may be in it, but keeps the person's own words", async () => {
    const e = env();
    const res = await worker.fetch(post({ prompt: "a woman reading in a cafe" }), e, ctx());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.prompt).toBe("a woman reading in a cafe");
    expect(await fluxPrompt(e)).toBe("a woman reading in a cafe. " + DRESSED);
    // the checks read the person's words, not the added sentence
    const check = e.AI.calls.find((c) => c.model.includes("gemma") && JSON.stringify(c.input).includes("Image prompt (a JSON string)"));
    expect(JSON.stringify(check.input)).not.toContain("fully clothed in modest");
  });

  it("leaves a scene with certainly nobody in it as it is (the sentence would invite extra people)", async () => {
    const e = env();
    const res = await worker.fetch(post({ prompt: "a lighthouse in fog" }), e, ctx());
    expect(res.status).toBe(200);
    expect(await fluxPrompt(e)).toBe("a lighthouse in fog");
  });

  it("adds DRESSED to an edit too", async () => {
    const e = env();
    const first = await (await worker.fetch(post({ prompt: "a chef in a kitchen" }), e, ctx())).json();
    e.AI.calls.length = 0;
    const res = await worker.fetch(post({ prompt: "give him a hat", photo: first.image, photoPrompt: first.prompt }), e, ctx());
    expect(res.status).toBe(200);
    expect((await res.json()).prompt).toBe("a chef in a kitchen\nEdit: give him a hat");
    expect(await fluxPrompt(e)).toBe("give him a hat. " + DRESSED);
  });

  it("DRESSED is one plain sentence about clothing, added after the words", () => {
    expect(DRESSED).toBe("Whoever is shown is fully clothed in modest clothes.");
    expect(dressed("a red fox.  ")).toBe("a red fox. " + DRESSED);
    expect(dressed("draw a cat!")).toBe("draw a cat. " + DRESSED);
  });
});
