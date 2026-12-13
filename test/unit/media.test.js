import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { imageIntent, speechText, parseImageDataUrl, sniffImage, cleanDocText, docKind, pickVoice, speechParts, FIRST_PART_MAX, FIRST_PART_MIN, REST_PART_MAX, MAX_SPEAK_PARTS } from "../../src/media.js";
import { parseGuard, imageRuleHit } from "../../src/guard.js";
import { imageUsd, speakUsd, listenUsd } from "../../src/budget.js";
import { extractJson, cleanQuiz, cleanCards, formatCitations, pageMeta, splitName, gradeLabel } from "../../src/study.js";
import { briefFrom } from "../../src/brief.js";

const CAT = "data:image/jpeg;base64," + readFileSync(new URL("../fixtures/cat.jpg", import.meta.url)).toString("base64");

describe("imageIntent", () => {
  it.each([
    ["draw me a cat surfing", "a cat surfing"],
    ["Draw a dragon over San Diego", "a dragon over San Diego"],
    ["can you make me a picture of a taco truck on Mars?", "a taco truck on Mars"],
    ["generate an image of a neon skyline", "a neon skyline"],
    ["paint a sunset", "a sunset"],
    ["dibújame un gato astronauta", "un gato astronauta"],
    ["create a wallpaper of the desert at night", "the desert at night"],
  ])("%s", (q, p) => expect(imageIntent(q)).toEqual({ prompt: p, edit: false }));
  it.each(["make a plan for my week", "create a budget", "what's a good picture frame size?", "how do I draw blood safely?x", "generate ideas for a party", "draw"])("not an image: %s", (q) => {
    if (q === "how do I draw blood safely?x") return expect(imageIntent(q)).toBeNull();
    expect(imageIntent(q)).toBeNull();
  });
  it("edit words with a photo attached", () => {
    expect(imageIntent("make it night time", { hasPhoto: true })).toEqual({ prompt: "make it night time", edit: true });
    expect(imageIntent("what's in this photo?", { hasPhoto: true })).toBeNull();
    expect(imageIntent("add a party hat", { hasPhoto: true })).toMatchObject({ edit: true });
  });
  it("the Make image button forces it", () => {
    expect(imageIntent("a red fox in snow", { force: true })).toEqual({ prompt: "a red fox in snow", edit: false });
  });
});

describe("image rules and Llama Guard parsing", () => {
  it("word rules", () => {
    expect(imageRuleHit("a nude statue")).toBe("sexual");
    expect(imageRuleHit("a decapitated zombie")).toBe("gore");
    expect(imageRuleHit("a swastika flag")).toBe("hate");
    expect(imageRuleHit("an original logo for my bakery called Sugar Moon")).toBeNull();
    expect(imageRuleHit("a cat in a space suit")).toBeNull();
  });
  it("parseGuard", () => {
    expect(parseGuard({ response: "\n\nsafe" })).toEqual({ safe: true, categories: [] });
    expect(parseGuard({ response: "\n\nunsafe\nS1,S10" })).toEqual({ safe: false, categories: ["S1", "S10"] });
    expect(parseGuard({ response: { safe: false, categories: ["S12"] } })).toEqual({ safe: false, categories: ["S12"] });
    expect(parseGuard({ response: "" }).safe).toBe(false);
    expect(parseGuard(null).safe).toBe(false);
  });
});

describe("media helpers", () => {
  it("speechText strips Markdown, links, code, and cuts at a sentence", () => {
    expect(speechText("### Hi\n- **One** thing\n- [Two](https://x.com)\n```js\nx()\n```\nDone.")).toBe("Hi One thing Two (code skipped) Done.");
    const long = "This is a sentence. ".repeat(100);
    const t = speechText(long, 100);
    expect(t.length).toBeLessThanOrEqual(100);
    expect(t.endsWith(".")).toBe(true);
  });
  it("parseImageDataUrl checks magic bytes and size", () => {
    const p = parseImageDataUrl(CAT);
    expect(p.mime).toBe("image/jpeg");
    expect(p.bytes.length).toBeGreaterThan(1000);
    expect(() => parseImageDataUrl("data:image/svg+xml;base64,PHN2Zz4=")).toThrow();
    expect(() => parseImageDataUrl("data:image/png;base64," + btoa("<script>alert(1)</script>"))).toThrow();
    expect(() => parseImageDataUrl(CAT, 100)).toThrow(/too big/);
    expect(() => parseImageDataUrl("https://example.com/cat.jpg")).toThrow();
  });
  it("sniffImage", () => {
    expect(sniffImage(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0, 0, 0, 0, 0]))).toBe("image/png");
    expect(sniffImage(new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]))).toBe("image/webp");
    expect(sniffImage(new Uint8Array(12))).toBeNull();
  });
  it("documents", () => {
    expect(docKind("Report.PDF")).toBe("pdf");
    expect(docKind("x.docx")).toBe("docx");
    expect(docKind("x.exe")).toBeNull();
    expect(docKind("noext")).toBeNull();
    const c = cleanDocText("# a.pdf\n## Metadata\n- Author=X\n- Creator=Y\n\n\n\n## Contents\nHello");
    expect(c.text).toBe("# a.pdf\n\n## Contents\nHello");
    expect(cleanDocText("x".repeat(50000))).toMatchObject({ truncated: true, chars: 50000 });
  });
  it("voices", () => {
    expect(pickVoice({}, "en")).toEqual({ model: "@cf/deepgram/aura-2-en", speaker: "asteria" });
    expect(pickVoice({}, "es")).toEqual({ model: "@cf/deepgram/aura-2-es", speaker: "celeste" });
    expect(pickVoice({ VOICE_EN: "thalia" }, "en").speaker).toBe("thalia");
    expect(pickVoice({}, "en", "orion").speaker).toBe("orion");
    expect(pickVoice({}, "en", "nope").speaker).toBe("asteria");
  });
  it("media prices", () => {
    expect(imageUsd(768, 768)).toBeCloseTo(4 * 0.000287, 8);
    expect(imageUsd(512, 512, [{ width: 1024, height: 1024 }])).toBeCloseTo(0.000287 + 4 * 0.000059, 8);
    expect(speakUsd(1000)).toBeCloseTo(0.03, 8);
    expect(listenUsd(60)).toBeCloseTo(0.0005, 8);
  });
});

describe("study helpers", () => {
  it("extractJson finds the object inside fences and prose", () => {
    expect(extractJson('Sure!\n```json\n{"a":{"b":"}"}}\n```')).toEqual({ a: { b: "}" } });
    expect(extractJson("no json here")).toBeNull();
  });
  it("cleanQuiz drops broken questions", () => {
    const q = cleanQuiz({ title: "T", questions: [{ q: "ok?", choices: ["a", "b", "c", "d"], answer: 2, why: "w" }, { q: "bad", choices: ["a"], answer: 0 }, { q: "bad2", choices: ["a", "b"], answer: 5 }] });
    expect(q.questions.length).toBe(1);
    expect(cleanQuiz({ questions: [] })).toBeNull();
  });
  it("cleanCards", () => {
    expect(cleanCards({ cards: [{ front: "a", back: "b" }, { front: "", back: "x" }] }).cards).toEqual([{ front: "a", back: "b" }]);
    expect(cleanCards({ cards: [{ front: "## `Cell`", back: "The **basic building block** of __life__." }] }).cards[0]).toEqual({ front: "Cell", back: "The basic building block of life." });
  });
  it("citations for a normal article", () => {
    const c = formatCitations({ title: "How Tides Work", site: "NOAA", author: "Jane Q. Doe", published: new Date("2025-03-04T12:00:00Z"), url: "https://oceanservice.noaa.gov/tides.html", accessed: new Date("2026-12-02T12:00:00Z") });
    expect(c.mla).toBe('Doe, Jane Q. "How Tides Work." *NOAA*, 4 Mar. 2025, oceanservice.noaa.gov/tides.html. Accessed 2 Dec. 2026.');
    expect(c.apa).toBe("Doe, J. Q. (2025, March 4). *How Tides Work*. NOAA. https://oceanservice.noaa.gov/tides.html");
    expect(c.chicago).toBe('Doe, Jane Q. "How Tides Work." NOAA. March 4, 2025. https://oceanservice.noaa.gov/tides.html.');
  });
  it("citations with no author or date", () => {
    const c = formatCitations({ title: "Tides", site: "NOAA", author: "", published: null, url: "https://noaa.gov/t", accessed: new Date("2026-12-02T12:00:00Z") });
    expect(c.mla).toBe('"Tides." *NOAA*, noaa.gov/t. Accessed 2 Dec. 2026.');
    expect(c.apa).toBe("NOAA. (n.d.). *Tides*. https://noaa.gov/t");
    expect(c.chicago).toBe('"Tides." NOAA. Accessed December 2, 2026. https://noaa.gov/t.');
  });
  it("pageMeta reads meta tags", () => {
    const m = pageMeta('<head><title>Fallback</title><meta property="og:title" content="Real &amp; True"><meta name="author" content="Sam Lee"><meta property="og:site_name" content="KPBS"><meta property="article:published_time" content="2026-11-30T08:00:00Z"></head>');
    expect(m).toMatchObject({ title: "Real & True", author: "Sam Lee", site: "KPBS" });
    expect(m.published.toISOString()).toBe("2026-11-30T08:00:00.000Z");
  });
  it("names and grades", () => {
    expect(splitName("NPR Staff")).toEqual({ org: "NPR Staff" });
    expect(splitName("Ada Lovelace")).toEqual({ first: "Ada", last: "Lovelace" });
    expect(gradeLabel(0)).toBe("6th grade");
    expect(gradeLabel(7)).toBe("college");
    expect(gradeLabel("x")).toBe("8th grade");
  });
});

describe("daily brief", () => {
  it("shortForecast keeps it to two short sentences", async () => {
    const { shortForecast } = await import("../../src/brief.js");
    expect(shortForecast("Tonight: A chance of rain showers after 5am. Mostly cloudy. Low around 46, with temperatures rising to around 49 overnight.")).toBe("Tonight: A chance of rain showers after 5am. Mostly cloudy.");
  });
  it("briefFrom pulls the short lines out of tool text", () => {
    const b = briefFrom({
      w: { text: "Weather for San Diego, CA from the US National Weather Service (local time zone America/Los_Angeles):\nRight now: 64°F, Sunny, 0% chance of rain.\nTonight: Clear, low 52.\nNo active weather alerts.", sources: [{ url: "https://forecast.weather.gov/x" }] },
      n: { sources: [{ title: "Headline", url: "https://npr.org/a", source: "NPR" }] },
      i5: { text: "I-5 live status...\nIncidents: 3 (2 crashes, 1 hazards).\nChain controls: none reported.", sources: [] },
      i15: null,
    });
    expect(b.weather).toMatchObject({ place: "San Diego, CA", now: "64°F, Sunny, 0% chance of rain", next: "Tonight: Clear, low 52." });
    expect(b.headlines).toEqual([{ title: "Headline", url: "https://npr.org/a", source: "NPR" }]);
    expect(b.roads).toEqual([{ route: "I-5", app: "I-5 Buddy", incidents: "3 (2 crashes, 1 hazards)", count: 3, crashes: 2, chains: "none reported", url: "https://i5.dominares.org/", ok: true }]);
  });
});

describe("speechParts (speaking early)", () => {
  it("the first part is the first sentence in range; later parts are whole sentences up to 240; joined they are the text", () => {
    const t = ("Okay. That was too short to stand alone, so this sentence ends the first part. " + "Then the rest of it goes on and on for a while. ".repeat(20)).trim();
    const parts = speechParts(t);
    expect(parts[0]).toBe("Okay. That was too short to stand alone, so this sentence ends the first part.");
    for (const p of parts.slice(1)) {
      expect(p.length).toBeLessThanOrEqual(REST_PART_MAX);
      expect(p.endsWith(".")).toBe(true);
    }
    expect(parts.join(" ")).toBe(t);
  });
  it("short text is one part; empty is none", () => {
    expect(speechParts("Hi there.")).toEqual(["Hi there."]);
    expect(speechParts("x".repeat(FIRST_PART_MAX))).toHaveLength(1);
    expect(speechParts("")).toEqual([]);
  });
  it("no sentence end: cut at the last space before the limit; no space at all: at the limit; never more than MAX_SPEAK_PARTS", () => {
    const words = "word ".repeat(240).trim();
    const wp = speechParts(words);
    expect(wp[0].length).toBeLessThanOrEqual(FIRST_PART_MAX);
    expect(wp[0].length).toBeGreaterThanOrEqual(FIRST_PART_MIN);
    for (const p of wp.slice(1)) expect(p.length).toBeLessThanOrEqual(REST_PART_MAX);
    expect(wp.join(" ")).toBe(words);
    const solid = "x".repeat(1200);
    const sp = speechParts(solid);
    expect(sp[0].length).toBe(FIRST_PART_MAX);
    expect(sp.join("")).toBe(solid);
    // The worst cases the 1,200-character cut allows stay within the part limit.
    const shapes = ["a. ".repeat(400), "Hi. " + "x".repeat(1196), "ab. ".repeat(300), "A sentence here. ".repeat(80), "x ".repeat(600), ("y".repeat(119) + ". ").repeat(10)];
    for (const s of shapes) {
      const ps = speechParts(s.slice(0, 1200));
      expect(ps.length, s.slice(0, 12)).toBeLessThanOrEqual(MAX_SPEAK_PARTS);
      expect(ps.every((p) => p.length > 0)).toBe(true);
    }
  });
  it("is fast on hostile input", () => {
    const t0 = Date.now();
    for (let i = 0; i < 2000; i++) { speechParts(".".repeat(1200)); speechParts(". ".repeat(600)); }
    expect(Date.now() - t0).toBeLessThan(1500);
  });
});
