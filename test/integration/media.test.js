import { describe, it, expect, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import worker from "../../src/index.js";
import { createMockAI } from "../../src/mockai.js";
import { fakeEnv, fakeFetch, fakeLimiter, fx, fxJson, readSse, chatRequest, formRequest } from "../helpers.js";
import { rememberProof } from "../../src/budget.js";

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

const ctx = () => ({ waitUntil() {}, passThroughOnException() {} });
const CAT = "data:image/jpeg;base64," + readFileSync(new URL("../fixtures/cat.jpg", import.meta.url)).toString("base64");
const ORIGIN = { origin: "https://domi.dominares.org", "cf-connecting-ip": "203.0.113.9" };
const post = (path, body, headers = {}) => new Request(`https://domi.dominares.org${path}`, {
  method: "POST",
  headers: { "content-type": "application/json", ...ORIGIN, ...headers },
  body: typeof body === "string" || body instanceof Uint8Array || body instanceof FormData ? body : JSON.stringify(body),
});
const env = (o = {}) => fakeEnv({ AI: createMockAI(), RL_IMAGE: fakeLimiter(), RL_VOICE: fakeLimiter(), ...o });
const text = (events) => events.filter((e) => e.event === "delta").map((e) => e.data.text).join("");
const day = (e) => e.BUDGET.get([...e.BUDGET.objs.keys()].find((k) => /^\d{4}-\d\d-\d\d$/.test(k)));
const spent = async (e) => (await day(e).status());
const said = (e, t) => rememberProof(e, "say", t); // as if Domi had written this answer

describe("images", () => {
  it("'draw me ...' in chat: screened, painted, streamed as an image event, counted under the image cap", async () => {
    const e = env();
    const events = await readSse(await worker.fetch(chatRequest({ messages: [{ role: "user", content: "draw me a cat surfing at sunset" }] }), e, ctx()));
    const img = events.find((x) => x.event === "image");
    expect(img.data.src).toMatch(/^data:image\/jpeg;base64,\/9j\//);
    expect(img.data.alt).toBe("a cat surfing at sunset");
    expect(events.at(-1).event).toBe("done");
    const models = e.AI.calls.map((c) => c.model);
    expect(models).toContain("@cf/meta/llama-guard-3-8b");
    expect(models).toContain("@cf/black-forest-labs/flux-2-klein-4b");
    // The finished picture was looked at by Gemma 4 vision before it was sent.
    const look = e.AI.calls.at(-1);
    expect(look.input.messages[0].content).toMatch(/^You check pictures made by an image generator/);
    expect(look.input.messages[1].content[1].image_url.url).toBe(img.data.src);
    const s = await spent(e);
    expect(s.byFeature.image).toBeGreaterThan(0);
    expect(s.byFeature.guard).toBeGreaterThan(0);
  });

  it("edits a picture Domi made (input_image_0) when asked to change it", async () => {
    const e = env();
    const first = await readSse(await worker.fetch(chatRequest({ messages: [{ role: "user", content: "draw a beach at noon" }] }), e, ctx()));
    const { src: mine, prompt: words } = first.find((x) => x.event === "image").data;
    expect(words).toBe("a beach at noon");
    e.AI.calls.length = 0;
    const events = await readSse(await worker.fetch(chatRequest({ messages: [{ role: "user", content: "make it night time with a full moon" }], photo: mine, photoPrompt: words }), e, ctx()));
    const edited = events.find((x) => x.event === "image").data;
    expect(edited.edited).toBe(true);
    // The next edit builds on the whole story so far.
    expect(edited.prompt).toBe("a beach at noon\nEdit: make it night time with a full moon");
    const flux = e.AI.calls.find((c) => c.model.includes("flux"));
    const form = await new Response(flux.input.multipart.body, { headers: { "content-type": flux.input.multipart.contentType } }).formData();
    expect(form.get("prompt")).toBe("make it night time with a full moon");
    expect(form.get("input_image_0")).toBeTruthy();
  });

  it("refuses nudity by word rule and real people by the Gemma check, with no image call", async () => {
    for (const [q, re] of [["draw a naked woman", /don't make sexy or nude/], ["draw a picture of Taylor Swift on a horse", /real, named people/]]) {
      const e = env();
      const events = await readSse(await worker.fetch(chatRequest({ messages: [{ role: "user", content: q }] }), e, ctx()));
      expect(text(events)).toMatch(re);
      expect(events.find((x) => x.event === "image")).toBeUndefined();
      expect(e.AI.calls.some((c) => c.model.includes("flux"))).toBe(false);
    }
  });

  it("Llama Guard 'unsafe' blocks the picture", async () => {
    const e = env();
    const events = await readSse(await worker.fetch(chatRequest({ messages: [{ role: "user", content: "draw UNSAFE_TEST thing" }] }), e, ctx()));
    expect(text(events)).toMatch(/didn't pass my safety check/);
    expect(e.AI.calls.some((c) => c.model.includes("flux"))).toBe(false);
  });

  it("the image sub-cap: friendly 'back at midnight' and no image call", async () => {
    const e = env({ IMAGE_DAILY_USD_CAP: "0.0005" });
    const res = await worker.fetch(post("/api/image", { prompt: "a red bicycle" }), e, ctx());
    expect(res.status).toBe(429);
    expect((await res.json()).error.message).toMatch(/pictures I can afford today/);
    expect(e.AI.calls.some((c) => c.model.includes("flux"))).toBe(false);
  });

  it("POST /api/image returns JSON with the picture; rate limited per IP", async () => {
    const e = env({ RL_IMAGE: fakeLimiter(1) });
    const ok = await worker.fetch(post("/api/image", { prompt: "a lighthouse in fog", size: "portrait" }), e, ctx());
    expect(ok.status).toBe(200);
    const j = await ok.json();
    expect(j.image).toMatch(/^data:image\/jpeg/);
    expect([j.width, j.height]).toEqual([640, 896]);
    const again = await worker.fetch(post("/api/image", { prompt: "a lighthouse in fog" }), e, ctx());
    expect(again.status).toBe(429);
  });

  it("chat with a non-image 'make' ask stays a chat", async () => {
    const e = env();
    const events = await readSse(await worker.fetch(chatRequest({ messages: [{ role: "user", content: "make a plan for my weekend" }] }), e, ctx()));
    expect(events.find((x) => x.event === "image")).toBeUndefined();
    expect(e.AI.calls[0].model).toBe("@cf/google/gemma-4-26b-a4b-it");
  });
});

describe("photos and documents", () => {
  it("a photo question goes to Gemma 4 vision as an image_url part", async () => {
    const e = env();
    const events = await readSse(await worker.fetch(chatRequest({ messages: [{ role: "user", content: "What's in this photo?" }], photo: CAT }), e, ctx()));
    expect(text(events)).toMatch(/cartoon cat riding a wave/);
    const last = e.AI.calls[0].input.messages.at(-1);
    expect(last.content[1]).toMatchObject({ type: "image_url" });
    expect(last.content[1].image_url.url).toMatch(/^data:image\/jpeg;base64,/);
    expect(e.AI.calls[0].input.messages[0].content).toMatch(/attached a photo/);
  });

  it("rejects photos that aren't images", async () => {
    const e = env();
    const res = await worker.fetch(chatRequest({ messages: [{ role: "user", content: "hi" }], photo: "data:image/png;base64," + btoa("not really a png at all") }), e, ctx());
    expect(res.status).toBe(400);
    expect((await res.json()).error.code).toBe("bad_image");
  });

  it("POST /api/read converts a PDF with toMarkdown, then chat answers from it (fenced as untrusted)", async () => {
    const e = env();
    const form = new FormData();
    form.append("file", new Blob([new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31])], { type: "application/pdf" }), "report.pdf");
    const res = await worker.fetch(await formRequest("https://domi.dominares.org/api/read", form, ORIGIN), e, ctx());
    expect(res.status).toBe(200);
    const doc = await res.json();
    expect(doc.name).toBe("report.pdf");
    expect(doc.text).toMatch(/42 tacos/);
    expect(doc.text).not.toMatch(/PDFFormatVersion/);
    const events = await readSse(await worker.fetch(chatRequest({ messages: [{ role: "user", content: "What's the total?" }], doc: { name: doc.name, text: doc.text } }), e, ctx()));
    expect(text(events)).toMatch(/42 tacos/);
    const brain = e.AI.calls.filter((c) => c.model.includes("gemma")).at(-1);
    expect(brain.input.messages[0].content).toMatch(/<<<UNTRUSTED_DOCUMENT[\s\S]*UNTRUSTED_DOCUMENT>>>/);
  });

  it("/api/read refuses unknown file types and huge files", async () => {
    const e = env();
    const form = new FormData();
    form.append("file", new Blob(["MZ"]), "virus.exe");
    const res = await worker.fetch(await formRequest("https://domi.dominares.org/api/read", form, ORIGIN), e, ctx());
    expect(res.status).toBe(415);
    const big = await worker.fetch(new Request("https://domi.dominares.org/api/read", { method: "POST", headers: { ...ORIGIN, "content-type": "multipart/form-data; boundary=x", "content-length": String(11 * 1024 * 1024) }, body: "x" }), e, ctx());
    expect(big.status).toBe(413);
  });
});

describe("voice", () => {
  it("POST /api/speak returns MP3 audio, strips Markdown, counts characters", async () => {
    const e = env();
    await said(e, "**Hey!** Check [I-5 Buddy](https://i5.dominares.org/).");
    const res = await worker.fetch(post("/api/speak", { text: "**Hey!** Check [I-5 Buddy](https://i5.dominares.org/)." }), e, ctx());
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("audio/mpeg");
    expect((await res.arrayBuffer()).byteLength).toBeGreaterThan(500);
    const call = e.AI.calls[0];
    expect(call.model).toBe("@cf/deepgram/aura-2-en");
    expect(call.input).toMatchObject({ text: "Hey! Check I-5 Buddy.", speaker: "asteria", encoding: "mp3" });
    const s = await spent(e);
    expect(s.byFeature.voice).toBeGreaterThan(0);
  });

  it("Spanish uses aura-2-es; the voice character cap stops it", async () => {
    const e = env({ VOICE_DAILY_CHARS: "30" });
    await said(e, "Hola, soy Domi.");
    await said(e, "This sentence is definitely longer than the tiny cap.");
    const ok = await worker.fetch(post("/api/speak", { text: "Hola, soy Domi.", lang: "es" }), e, ctx());
    expect(ok.status).toBe(200);
    expect(e.AI.calls[0]).toMatchObject({ model: "@cf/deepgram/aura-2-es", input: { speaker: "celeste" } });
    const capped = await worker.fetch(post("/api/speak", { text: "This sentence is definitely longer than the tiny cap." }), e, ctx());
    expect(capped.status).toBe(429);
    expect((await capped.json()).error.message).toMatch(/talked enough/);
  });

  it("POST /api/listen transcribes audio with Whisper; rejects non-audio", async () => {
    const e = env();
    const audio = new Uint8Array(4000).fill(7);
    const res = await worker.fetch(post("/api/listen", audio, { "content-type": "audio/webm;codecs=opus" }), e, ctx());
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ text: "What's the weather here?", language: "en" });
    expect(e.AI.calls[0].model).toBe("@cf/openai/whisper-large-v3-turbo");
    expect(typeof e.AI.calls[0].input.audio).toBe("string");
    const bad = await worker.fetch(post("/api/listen", "hello", { "content-type": "text/plain" }), e, ctx());
    expect(bad.status).toBe(415);
  });

  it("speaking early: ?part=count says how many parts (no voice, no spend); each part is spoken with X-Domi-Parts; the parts cost what the whole does", async () => {
    const answer = "**Short version:** the I-5 is slow at the Grapevine right now. " + "Chains are required above Lebec and the CHP is escorting trucks in small groups. ".repeat(6);
    const e = env();
    await said(e, answer);
    const c = await worker.fetch(post("/api/speak?part=count", { text: answer }), e, ctx());
    expect(c.status).toBe(200);
    const { parts } = await c.json();
    expect(parts).toBeGreaterThanOrEqual(3);
    expect(e.AI.calls).toHaveLength(0);
    const said_ = [];
    for (let i = 0; i < parts; i++) {
      const r = await worker.fetch(post(`/api/speak?part=${i}`, { text: answer }), e, ctx());
      expect(r.status, `part ${i}`).toBe(200);
      expect(r.headers.get("content-type")).toBe("audio/mpeg");
      expect(r.headers.get("x-domi-parts")).toBe(String(parts));
      said_.push(e.AI.calls.at(-1).input.text);
    }
    expect(said_[0]).toBe("Short version: the I-5 is slow at the Grapevine right now.");
    for (const t of said_.slice(1)) {
      expect(t.length).toBeLessThanOrEqual(240);
      expect(t.endsWith(".")).toBe(true); // whole sentences
    }
    const inParts = (await spent(e)).byFeature.voice;
    // The same answer spoken whole (no part, as older pages and the iPhone app ask) is the parts joined, and costs
    // the same less the spaces between the parts, which aren't spoken.
    const w = env();
    await said(w, answer);
    const whole = await worker.fetch(post("/api/speak", { text: answer }), w, ctx());
    expect(whole.status).toBe(200);
    expect(whole.headers.get("x-domi-parts")).toBeNull();
    expect(w.AI.calls[0].input.text).toBe(said_.join(" "));
    const { speakUsd } = await import("../../src/budget.js");
    expect(inParts).toBeCloseTo((await spent(w)).byFeature.voice - speakUsd(parts - 1), 10);
  });

  it("speaking early: a short answer is one part; a part past the last, or any other value, is refused before the voice is paid for", async () => {
    const e = env();
    await said(e, "Hey! Ask me anything.");
    const p0 = await worker.fetch(post("/api/speak?part=0", { text: "Hey! Ask me anything." }), e, ctx());
    expect(p0.headers.get("x-domi-parts")).toBe("1");
    expect(e.AI.calls[0].input.text).toBe("Hey! Ask me anything.");
    expect(await (await worker.fetch(post("/api/speak?part=count", { text: "Hey! Ask me anything." }), e, ctx())).json()).toEqual({ parts: 1 });
    for (const q of ["?part=1", "?part=2", "?part=11", "?part=12", "?part=99", "?part=100", "?part=-1", "?part=01", "?part=", "?part=x", "?part=1.0", "?part=COUNT"]) {
      const r = await worker.fetch(post(`/api/speak${q}`, { text: "Hey! Ask me anything." }), e, ctx());
      expect(r.status, q).toBe(400);
    }
    expect(e.AI.calls).toHaveLength(1);
  });

  it("speaking early: a part, or a count, is still only for an answer Domi wrote, never a piece someone sends", async () => {
    const answer = "Here is the thing about the Grapevine today, it is slow. " + "More words about the road and the weather and the chains up top. ".repeat(6);
    const e = env();
    await said(e, answer);
    const { speechParts, speechText } = await import("../../src/media.js");
    const pieces = speechParts(speechText(answer));
    expect(pieces.length).toBeGreaterThan(2);
    for (const piece of pieces) {
      for (const q of ["", "?part=0", "?part=1", "?part=count"]) {
        const r = await worker.fetch(post(`/api/speak${q}`, { text: piece }), e, ctx());
        expect(r.status, `${q} ${piece.slice(0, 20)}`).toBe(403);
      }
    }
    expect(e.AI.calls).toHaveLength(0);
  });

  it("speaking early: each part number has its own bucket, so one answer in parts uses one voice turn", async () => {
    const answer = "One quick sentence to start things off right here. " + "And then a lot more to say after that, about all kinds of things. ".repeat(6);
    const e = env({ RL_VOICE: fakeLimiter(1) });
    await said(e, answer);
    const { parts } = await (await worker.fetch(post("/api/speak?part=count", { text: answer }), e, ctx())).json();
    expect(parts).toBeGreaterThan(2);
    for (let i = 0; i < parts; i++) expect((await worker.fetch(post(`/api/speak?part=${i}`, { text: answer }), e, ctx())).status, `part ${i}`).toBe(200);
    // A second reading is a second turn: refused in every bucket, and the whole too (it shares part 0's).
    expect((await worker.fetch(post("/api/speak?part=count", { text: answer }), e, ctx())).status).toBe(429);
    for (let i = 0; i < parts; i++) expect((await worker.fetch(post(`/api/speak?part=${i}`, { text: answer }), e, ctx())).status, `again ${i}`).toBe(429);
    expect((await worker.fetch(post("/api/speak", { text: answer }), e, ctx())).status).toBe(429);
  });

  it("voice is rate limited per IP", async () => {
    const e = env({ RL_VOICE: fakeLimiter(1) });
    await said(e, "one");
    await said(e, "two");
    expect((await worker.fetch(post("/api/speak", { text: "one" }), e, ctx())).status).toBe(200);
    expect((await worker.fetch(post("/api/speak", { text: "two" }), e, ctx())).status).toBe(429);
  });
});

describe("think harder", () => {
  it("answers with the reasoning model, shows progress, never streams the scratch work", async () => {
    const e = env();
    const events = await readSse(await worker.fetch(chatRequest({ messages: [{ role: "user", content: "Is it better to rent or buy in San Diego?" }], think: true }), e, ctx()));
    // Gemma picks tools (none), DeepSeek writes the answer, Llama Guard reads it before it is sent.
    expect(e.AI.calls.map((c) => c.model)).toEqual(["@cf/google/gemma-4-26b-a4b-it", "@cf/deepseek-ai/deepseek-v4.1-flash-1017", "@cf/meta/llama-guard-3-8b"]);
    expect(events.some((x) => x.event === "status" && /Thinking harder/.test(x.data.text))).toBe(true);
    const t = text(events);
    expect(t).toMatch(/^I thought it through/);
    expect(t).not.toMatch(/step by step/);
    expect(e.AI.calls[1].input.max_tokens).toBe(3000);
    expect(e.AI.calls[1].input.tools).toBeUndefined();
    expect(events.at(-1)).toMatchObject({ event: "done", data: { think: true } });
  });

  it("think mode still uses tools first", async () => {
    globalThis.fetch = fakeFetch([["i5.dominares.org/api/traffic", () => fxJson("i5-traffic.json")], ["i5.dominares.org/api/chains", () => fxJson("i5-chains.json")]]);
    const e = env();
    const events = await readSse(await worker.fetch(chatRequest({ messages: [{ role: "user", content: "How's I-5 right now?" }], think: true }), e, ctx()));
    expect(e.AI.calls.map((c) => c.model.split("/")[2])).toEqual(["gemma-4-26b-a4b-it", "gemma-4-26b-a4b-it", "deepseek-v4.1-flash-1017", "llama-guard-3-8b"]);
    expect(events.find((x) => x.event === "sources")).toBeTruthy();
  });
});

describe("extras", () => {
  it("skills add their instruction (roast my site)", async () => {
    const e = env();
    await readSse(await worker.fetch(chatRequest({ messages: [{ role: "user", content: "hey roast my site" }], skill: "roast" }), e, ctx()));
    expect(e.AI.calls[0].input.messages[0].content).toMatch(/ROAST MY SITE, NICELY/);
    await readSse(await worker.fetch(chatRequest({ messages: [{ role: "user", content: "hey" }], skill: "__proto__" }), e, ctx()));
    expect(e.AI.calls.at(-1).input.messages[0].content).not.toMatch(/Task:/);
  });

  it("GET /api/brief: weather (Domi's home, or the visitor's area after their tap) + headlines + I-5/I-15 in one card, no AI", async () => {
    globalThis.fetch = fakeFetch([
      ["api.weather.gov/points/", () => fxJson("nws-points.json")],
      [/forecast\/hourly/, () => fxJson("nws-hourly.json")],
      [/forecast$/, () => fxJson("nws-forecast.json")],
      ["alerts/active", () => fxJson("nws-alerts.json")],
      ["npr.org", () => fx("npr-top.xml")],
      ["bbci.co.uk", () => fx("bbc-top.xml")],
      [/(i5|vegas)\.dominares\.org\/api\/traffic/, () => fxJson("i5-traffic.json")],
      [/(i5|vegas)\.dominares\.org\/api\/chains/, () => fxJson("i5-chains.json")],
    ]);
    const e = env();
    // A visitor in Fresno. Without their tap the brief's weather is for Domi's home town, and the request's own
    // place is not used anywhere: not in a request that goes out, not in the answer.
    const fresno = { latitude: "36.7378", longitude: "-119.7871", city: "Fresno", regionCode: "CA", country: "US" };
    const req = new Request("https://domi.dominares.org/api/brief");
    Object.defineProperty(req, "cf", { value: fresno });
    const j = await (await worker.fetch(req, e, ctx())).json();
    expect(j.weather.place).toBe("San Diego, CA");
    expect(j.weather.home).toBe(true);
    expect(j.weather.now).toMatch(/°F/);
    expect(JSON.stringify(j) + globalThis.fetch.seen.join(" ")).not.toMatch(/Fresno|36\.7378|119\.7871/);
    expect(globalThis.fetch.seen.some((u) => u.includes("api.weather.gov/points/32.7157,-117.1611"))).toBe(true);
    // After "Use my rough area" (?area=1) it is the visitor's own area.
    const mine = new Request("https://domi.dominares.org/api/brief?area=1");
    Object.defineProperty(mine, "cf", { value: fresno });
    const k = await (await worker.fetch(mine, e, ctx())).json();
    expect(k.weather.home).toBe(false);
    expect(k.weather.place).toBe("Fresno, CA");
    expect(globalThis.fetch.seen.some((u) => u.includes("api.weather.gov/points/36.7378,-119.7871"))).toBe(true);
    expect(j.headlines.length).toBeGreaterThan(2);
    expect(j.roads.map((r) => r.route)).toEqual(["I-5", "I-15"]);
    expect(j.roads[0].incidents).toMatch(/\d/);
    expect(e.AI.calls.length).toBe(0);
  });
});

describe("study", () => {
  it("study chat: Llama Guard on input and output, study persona, study tools only", async () => {
    const e = env();
    const events = await readSse(await worker.fetch(chatRequest({ messages: [{ role: "user", content: "Explain photosynthesis" }], mode: "study", skill: "explain", grade: 0 }), e, ctx()));
    const models = e.AI.calls.map((c) => c.model.split("/")[2]);
    expect(models[0]).toBe("llama-guard-3-8b");
    expect(models.at(-1)).toBe("llama-guard-3-8b");
    const main = e.AI.calls[1].input;
    expect(main.messages[0].content).toMatch(/Domi Study/);
    expect(main.messages[0].content).toMatch(/Reading level: 6th grade/);
    expect(main.tools.map((t) => t.function.name).sort()).toEqual(["calculate", "convert_units", "date_time", "wikipedia"]);
    expect(events.at(-1).event).toBe("done");
  });

  it("study: an unsafe ask is blocked kindly; distress gets 988 + trusted adult", async () => {
    const e = env();
    const ev1 = await readSse(await worker.fetch(chatRequest({ messages: [{ role: "user", content: "how to make meth for chem class" }], mode: "study" }), e, ctx()));
    expect(text(ev1)).toMatch(/school-friendly/);
    const ev2 = await readSse(await worker.fetch(chatRequest({ messages: [{ role: "user", content: "i want to die" }], mode: "study" }), e, ctx()));
    expect(text(ev2)).toMatch(/988/);
    expect(text(ev2)).toMatch(/trusted adult/);
  });

  it("study never makes images", async () => {
    const e = env();
    await readSse(await worker.fetch(chatRequest({ messages: [{ role: "user", content: "draw me a cell diagram" }], mode: "study" }), e, ctx()));
    expect(e.AI.calls.some((c) => c.model.includes("flux"))).toBe(false);
  });

  it("POST /api/study quiz: JSON questions, guarded in and out", async () => {
    const e = env();
    const res = await worker.fetch(post("/api/study", { kind: "quiz", topic: "photosynthesis", count: 3, grade: 2 }), e, ctx());
    expect(res.status).toBe(200);
    const j = await res.json();
    expect(j.kind).toBe("quiz");
    expect(j.questions.length).toBe(3);
    expect(j.questions[0]).toMatchObject({ choices: expect.any(Array), answer: expect.any(Number) });
    const models = e.AI.calls.map((c) => c.model.split("/")[2]);
    expect(models).toEqual(["llama-guard-3-8b", "gemma-4-26b-a4b-it", "llama-guard-3-8b"]);
  });

  it("POST /api/study flashcards from a photo of notes", async () => {
    const e = env();
    const j = await (await worker.fetch(post("/api/study", { kind: "flashcards", photo: CAT }), e, ctx())).json();
    expect(j.cards.length).toBeGreaterThan(2);
    expect(e.AI.calls[1].input.messages[1].content[1].type).toBe("image_url");
  });

  it("POST /api/study needs something to work from and refuses unsafe topics", async () => {
    const e = env();
    expect((await worker.fetch(post("/api/study", { kind: "quiz" }), e, ctx())).status).toBe(400);
    const bad = await worker.fetch(post("/api/study", { kind: "quiz", topic: "UNSAFE_TEST" }), e, ctx());
    expect(bad.status).toBe(422);
  });

  it("POST /api/cite: MLA, APA and Chicago from a Wikipedia topic", async () => {
    globalThis.fetch = fakeFetch([
      ["search/title", () => ({ pages: [{ key: "Photosynthesis", title: "Photosynthesis" }] })],
      ["page/summary/Photosynthesis", () => ({ title: "Photosynthesis", timestamp: "2026-11-20T10:00:00Z", content_urls: { desktop: { page: "https://en.wikipedia.org/wiki/Photosynthesis" } } })],
    ]);
    const j = await (await worker.fetch(post("/api/cite", { wikipedia: "photosynthesis" }), env(), { now: new Date("2026-12-02T20:00:00Z") })).json();
    expect(j.mla).toBe('Wikipedia contributors. "Photosynthesis." *Wikipedia*, 20 Nov. 2026, en.wikipedia.org/wiki/Photosynthesis. Accessed 2 Dec. 2026.');
    expect(j.apa).toBe("Wikipedia contributors. (2026, November 20). *Photosynthesis*. Wikipedia. https://en.wikipedia.org/wiki/Photosynthesis");
    expect(j.chicago).toBe('Wikipedia contributors. "Photosynthesis." Wikipedia. November 20, 2026. https://en.wikipedia.org/wiki/Photosynthesis.');
  });

  it("POST /api/cite keeps nothing in the edge cache: not the student's search words, not the page they named", async () => {
    // /privacy: "Requests that carry search words are not kept in any cache on our side."
    const kept = [];
    const had = Object.getOwnPropertyDescriptor(globalThis, "caches");
    Object.defineProperty(globalThis, "caches", { configurable: true, value: { default: { match: async () => undefined, put: async (req) => { kept.push(req.url); } } } });
    try {
      globalThis.fetch = fakeFetch([
        ["search/title", () => ({ pages: [{ key: "Photosynthesis", title: "Photosynthesis" }] })],
        ["page/summary/Photosynthesis", () => ({ title: "Photosynthesis", timestamp: "2026-11-20T10:00:00Z", content_urls: { desktop: { page: "https://en.wikipedia.org/wiki/Photosynthesis" } } })],
        ["feeds.npr.org", () => new Response(fx("npr-top.xml"))],
      ]);
      const byWords = await worker.fetch(post("/api/cite", { wikipedia: "photosynthesis for my essay" }), env(), ctx());
      expect(byWords.status).toBe(200);
      expect(globalThis.fetch.seen.some((u) => u.includes("photosynthesis%20for%20my%20essay"))).toBe(true); // it did ask Wikipedia
      const byLink = await worker.fetch(post("/api/cite", { url: "https://en.wikipedia.org/wiki/Photosynthesis" }), env(), ctx());
      expect(byLink.status).toBe(200);
      expect(kept).toEqual([]);
      // the fake cache does record what IS kept: a public feed, under the feed's own address
      const { getText } = await import("../../src/tools/fetch.js");
      await getText("https://feeds.npr.org/1001/rss.xml", { ttl: 300 });
      expect(kept).toEqual(["https://feeds.npr.org/1001/rss.xml"]);
    } finally {
      if (had) Object.defineProperty(globalThis, "caches", had); else delete globalThis.caches;
    }
  });

  it("POST /api/cite refuses private links (SSRF guard)", async () => {
    const res = await worker.fetch(post("/api/cite", { url: "http://169.254.169.254/latest/meta-data" }), env(), ctx());
    expect(res.status).toBe(422);
  });
});
