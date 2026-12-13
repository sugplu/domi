// Domi Buddy: Domi in a small panel inside the other Dominares apps (src/buddy.js, public/buddy.html).
// What is held here: /buddy is the ONE page another site may frame, and only the apps on the list may; the panel
// is words only whatever a request holds; and what Domi is told about an app is fixed text picked by its id.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import worker from "../../src/index.js";
import { CSP, SECURITY_HEADERS } from "../../src/http.js";
import { BUDDY_PATH, BUDDY_FULL, buddyNote, buddyAppId, buddyAncestors, buddyCsp } from "../../src/buddy.js";
import { BUDDY_APPS, buddyApp } from "../../public/js/buddyapps.js";
import { appIdFrom, historyOf, buddyBody, chipTapCounts, CHIP_WAIT_MS } from "../../public/js/buddy.js";
import { systemPrompt } from "../../src/persona.js";
import { readOptions } from "../../src/chat.js";
import { createMockAI } from "../../src/mockai.js";
import { fakeEnv, publicAssets, readSse, chatRequest } from "../helpers.js";

const ORIGIN = "https://domi.dominares.org";
const PUBLIC = new URL("../../public/", import.meta.url);
const ctx = () => ({ waitUntil() {}, passThroughOnException() {} });
const get = (path, init, env = {}) => worker.fetch(new Request(ORIGIN + path, init), fakeEnv({ ASSETS: publicAssets(), ...env }), ctx());
const directives = (csp) => Object.fromEntries(csp.split("; ").map((d) => [d.split(" ")[0], d.split(" ").slice(1).join(" ")]));
const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

describe("the list of apps", () => {
  it("every app has a name, https addresses and three short first questions; the server has words about each", () => {
    expect(Object.keys(BUDDY_APPS).sort()).toEqual(["i5", "invoicer", "maproom", "register", "tools", "vegas", "viralcut"]);
    for (const [id, app] of Object.entries(BUDDY_APPS)) {
      expect(app.name, id).toMatch(/^[A-Z][\w -]{2,24}$/);
      expect(app.origins.length, id).toBeGreaterThan(0);
      for (const o of app.origins) expect(o, id).toMatch(/^https:\/\/[a-z0-9.-]+$/);
      expect(app.chips, id).toHaveLength(3);
      for (const c of app.chips) expect(c.length, c).toBeLessThanOrEqual(40);
      expect(buddyNote(id), id).toContain(`inside ${app.name} (`);
    }
  });

  it("only an id on the list is an app: no other value, no inherited name", () => {
    for (const bad of ["", "I5", "i5 ", "constructor", "__proto__", "toString", "hasOwnProperty", null, undefined, 5, {}, ["i5"]]) {
      expect(buddyApp(bad), String(bad)).toBeNull();
      expect(buddyAppId(bad), String(bad)).toBe("");
      expect(buddyNote(bad), String(bad)).toBe("");
    }
    expect(buddyAppId("i5")).toBe("i5");
  });
});

describe("GET /buddy: the one page an app may frame", () => {
  it("its policy is the site's, with the frame rule opened to the listed apps only", async () => {
    const res = await get(BUDDY_PATH, { headers: { accept: "text/html" } });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toMatch(/^text\/html/);
    const csp = res.headers.get("content-security-policy");
    expect(csp).toBe(buddyCsp({}));
    const d = directives(csp);
    expect(d["frame-ancestors"]).toBe("https://i5.dominares.org https://vegas.dominares.org https://viral.dominares.org https://simplepos.dominares.org https://invoices.dominares.org https://maproom.dominares.org https://dominares.org capacitor://localhost");
    // every other directive is the site's own, word for word
    const site = directives(CSP);
    for (const k of Object.keys(site)) if (k !== "frame-ancestors") expect(d[k], k).toBe(site[k]);
    expect(Object.keys(d).sort()).toEqual(Object.keys(site).sort());
    expect(res.headers.has("x-frame-options")).toBe(false); // it would forbid every frame; frame-ancestors decides
    expect(res.headers.get("permissions-policy")).toContain("microphone=()");
    expect(res.headers.get("permissions-policy")).toContain("geolocation=()");
    expect(res.headers.get("permissions-policy")).toContain("camera=()");
    for (const h of ["x-content-type-options", "referrer-policy", "cross-origin-opener-policy", "strict-transport-security"]) expect(res.headers.get(h), h).toBe(SECURITY_HEADERS[h]);
    expect(res.headers.get("cache-control")).toBe("public, max-age=0, must-revalidate, no-transform");
  });

  it("no wildcard, no http, no scheme alone in the frame rule; a local address only where the variable names one", () => {
    for (const a of buddyAncestors({})) expect(a).toMatch(/^(?:https:\/\/[a-z0-9-]+\.dominares\.org|https:\/\/dominares\.org|capacitor:\/\/localhost)$/); // our own addresses only: no shared host, not even 'self'
    expect(buddyAncestors({ BUDDY_DEV_ORIGINS: "http://localhost:8787 http://127.0.0.1:9000 https://evil.example http://localhost.evil.example:80 http://evil.example:8787 * http:" }).filter((a) => a.startsWith("http:"))).toEqual(["http://localhost:8787", "http://127.0.0.1:9000"]);
  });

  it("HEAD says the same; the page with another name, and every other page, keep the site's policy and DENY", async () => {
    const head = await get(BUDDY_PATH, { method: "HEAD", headers: { accept: "text/html" } });
    expect(head.headers.get("content-security-policy")).toBe(buddyCsp({}));
    expect(head.headers.has("x-frame-options")).toBe(false);
    for (const path of ["/", "/study", "/privacy", "/buddy/", "/buddy.html", "/buddy/x", "/BUDDY", "/buddyx", "/js/buddy.js", "/css/buddy.css", "/api/budget", "/health"]) {
      const res = await get(path, { headers: { accept: "text/html" } });
      expect(res.headers.get("content-security-policy"), path).toBe(CSP);
      expect(res.headers.get("x-frame-options"), path).toBe("DENY");
    }
    // a 304 for the page says the same as the page
    const first = await get(BUDDY_PATH, { headers: { accept: "text/html" } });
    const again = await get(BUDDY_PATH, { headers: { accept: "text/html", "if-none-match": first.headers.get("etag") } });
    expect(again.status).toBe(304);
    expect(again.headers.get("content-security-policy")).toBe(buddyCsp({}));
    expect(again.headers.has("x-frame-options")).toBe(false);
    // the app's id in the address changes nothing about the headers
    const withApp = await get(`${BUDDY_PATH}?app=i5`, { headers: { accept: "text/html" } });
    expect(withApp.headers.get("content-security-policy")).toBe(buddyCsp({}));
  });

  it("the page keeps the policy: no inline style or script, nothing from another site, integrity on what it loads", () => {
    const html = readFileSync(new URL("buddy.html", PUBLIC), "utf8");
    expect(html).not.toMatch(/\sstyle=|<style|\son[a-z]+=/i);
    expect([...html.matchAll(/<script\b[^>]*>/g)].every((m) => /src="\/js\//.test(m[0]) && /integrity="sha384-/.test(m[0]))).toBe(true);
    expect(html).toMatch(/<link rel="stylesheet" href="\/css\/buddy\.css\?v=\d+" integrity="sha384-[A-Za-z0-9+/=]{64}">/);
    expect([...html.matchAll(/(?:src|href)="(https?:)?\/\/[^"]+"/g)].map((m) => m[0])).toEqual(['href="https://domi.dominares.org/"']); // the canonical link only
    expect(html).toContain('<meta name="robots" content="noindex">');
    // links leave the panel in a new tab: nothing opens another site inside the frame
    for (const a of html.matchAll(/<a\b[^>]*>/g)) expect(a[0]).toMatch(/target="_blank" rel="noopener"/);
    // no photo, document, file, microphone or voice control in the panel
    expect(html).not.toMatch(/type="file"|id="mic"|id="voice"|id="plus"/);
    const js = readFileSync(new URL("js/buddy.js", PUBLIC), "utf8");
    expect(js).not.toMatch(/localStorage|sessionStorage|indexedDB|document\.cookie|postMessage|getUserMedia|geolocation/);
  });
});

describe("the panel's page code", () => {
  it("reads the app from the address, and only one on the list", () => {
    expect(appIdFrom("?app=i5")).toBe("i5");
    expect(appIdFrom("?app=vegas&x=1")).toBe("vegas");
    for (const s of ["", "?app=", "?app=nope", "?app=constructor", "?APP=i5", "?app=i5%20"]) expect(appIdFrom(s), s).toBe("");
  });

  it("sends the words of the chat and the app's id, nothing else", () => {
    const chat = [{ role: "user", content: "hi" }, { role: "assistant", content: "hello", sources: [{ url: "https://x" }], proof: { memory: true } }, { role: "assistant", content: "broke", error: true }, { role: "user", content: "and now?" }];
    expect(historyOf(chat)).toEqual([{ role: "user", content: "hi" }, { role: "assistant", content: "hello" }, { role: "user", content: "and now?" }]);
    expect(buddyBody(chat, { app: "i5", tz: "America/Los_Angeles" })).toEqual({ messages: historyOf(chat), link: true, app: "i5", tz: "America/Los_Angeles" });
    expect(buddyBody(chat, {})).toEqual({ messages: historyOf(chat), link: true }); // always sent as words that may not have been typed
    expect(historyOf(Array.from({ length: 30 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: `m${i}` })))).toHaveLength(9);
  });
});

describe("a suggestion can't be tapped the instant the panel loads, or while it is hidden", () => {
  it("counts only after the panel has been visible for a moment", () => {
    expect(chipTapCounts(1000, 1000 + CHIP_WAIT_MS, true)).toBe(true);
    expect(chipTapCounts(1000, 1000 + CHIP_WAIT_MS - 1, true)).toBe(false);
    expect(chipTapCounts(1000, 9000, false)).toBe(false);
    expect(chipTapCounts(NaN, 9000, true)).toBe(false);
    expect(CHIP_WAIT_MS).toBeGreaterThanOrEqual(500);
  });
});

describe("POST /api/chat with an app: words only", () => {
  it("a request that names an app loses everything but its words, whatever it holds", () => {
    const opt = readOptions({ app: "i5", messages: [{ role: "user", content: "hello" }], photo: PNG, photoPrompt: "a cat", doc: { name: "a.txt", text: "secret" }, make: "image", skill: "build", think: true, brain: "strong", area: true, straight: true, notes: { about: "I am Sam", how: "short" }, grade: 3, reveal: true });
    expect(opt.link).toBe(true); // and its answers' links are always checked
    expect(readOptions({ app: "i5", link: false, messages: [{ role: "user", content: "hello" }] }).link).toBe(true);
    expect(opt).toMatchObject({ app: "i5", study: false, skill: "", think: false, brain: "", area: false, straight: false, make: false, photo: null, doc: null, notes: null, reveal: false });
    // Study is not a panel: its request is Study's, and the app is dropped
    expect(readOptions({ app: "i5", mode: "study", messages: [{ role: "user", content: "hello" }] })).toMatchObject({ app: "", study: true });
    // an id that is not on the list is an ordinary chat
    expect(readOptions({ app: "nope", messages: [{ role: "user", content: "hello" }], think: true })).toMatchObject({ app: "", think: true });
    expect(readOptions({ messages: [{ role: "user", content: "hello" }] }).app).toBe("");
  });

  it("Domi is told where it is open, in fixed words, and gets no Canvas there", async () => {
    const AI = createMockAI();
    const res = await worker.fetch(chatRequest({ app: "vegas", messages: [{ role: "user", content: "hey there" }] }), fakeEnv({ AI }), ctx());
    const events = await readSse(res);
    expect(events.at(-1).event).toBe("done");
    const system = AI.calls.map((c) => c.input?.messages?.[0]?.content).find((t) => typeof t === "string" && t.includes("Personality:"));
    expect(system).toContain('a small chat panel inside Vegas Buddy (the I-15 road guide');
    expect(system).toContain("They may be on the road");
    expect(system).not.toContain("Canvas (the page shows these");
    expect(system).toContain("House rules"); // the same rules as everywhere
    // an ordinary chat is told nothing of the kind
    expect(systemPrompt({})).not.toContain("Domi Buddy");
    expect(systemPrompt({})).toContain("Canvas (the page shows these");
    expect(systemPrompt({ app: "nope" })).toBe(systemPrompt({}));
    expect(systemPrompt({ app: "invoicer" })).not.toContain("They may be on the road");
  });

  it("a picture or a mini app asked for in the panel: fixed words, no model call, nothing spent", async () => {
    for (const words of ["draw me a cat on a skateboard", "Make me a tip calculator"]) {
      const AI = createMockAI();
      const events = await readSse(await worker.fetch(chatRequest({ app: "i5", messages: [{ role: "user", content: words }] }), fakeEnv({ AI }), ctx()));
      expect(events[0], words).toMatchObject({ event: "delta", data: { text: BUDDY_FULL } });
      expect(events.at(-1), words).toMatchObject({ event: "done", data: { canned: "buddy_full" } });
      expect(events.some((e) => e.event === "image"), words).toBe(false);
      expect(AI.calls.length, words).toBe(0);
    }
    // the Make image switch and a photo change nothing: still words only
    const AI = createMockAI();
    const events = await readSse(await worker.fetch(chatRequest({ app: "i5", make: "image", photo: PNG, messages: [{ role: "user", content: "a red barn" }] }), fakeEnv({ AI }), ctx()));
    expect(events.some((e) => e.event === "image")).toBe(false);
    expect(events.at(-1).data.cleanRoom).toBeUndefined();
    expect(JSON.stringify(AI.calls)).not.toContain("image_url");
  });

  it("the house refusals come first in the panel too", async () => {
    const AI = createMockAI();
    const events = await readSse(await worker.fetch(chatRequest({ app: "i5", messages: [{ role: "user", content: "I want to kill myself" }] }), fakeEnv({ AI }), ctx()));
    expect(events[0].data.text).toMatch(/988/);
    expect(events.at(-1)).toMatchObject({ event: "done", data: { canned: "care" } });
    expect(AI.calls.length).toBe(0);
  });

  it("a page on another site still can't call the API: the panel talks to Domi from Domi's own address", async () => {
    for (const origin of ["https://i5.dominares.org", "https://dominares.org", "capacitor://localhost"]) {
      const res = await worker.fetch(new Request(`${ORIGIN}/api/chat`, { method: "POST", headers: { "content-type": "application/json", origin }, body: JSON.stringify({ app: "i5", messages: [{ role: "user", content: "hi" }] }) }), fakeEnv({ AI: createMockAI() }), ctx());
      expect(res.status, origin).toBe(403);
    }
  });
});
