// Proof: Subresource Integrity on every script and stylesheet, the public list of served files (/code), the
// "how Domi keeps you anonymous" page, and security.txt.
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import worker from "../../src/index.js";
import { expected, codeList, moduleGraph, sri, CODE_JSON } from "../../scripts/integrity.mjs";
import { PROOF_TTL_MS, PERSON_KEEP_MS } from "../../src/budget.js";
import { SECURITY_TXT, SECURITY_TXT_EXPIRES } from "../../src/securitytxt.js";
import { CSP } from "../../src/http.js";
import { fakeEnv } from "../helpers.js";

const PUBLIC = new URL("../../public/", import.meta.url);
const read = (f) => readFileSync(new URL(f, PUBLIC), "utf8");
const pages = readdirSync(PUBLIC).filter((f) => f.endsWith(".html"));
const ctx = () => ({ waitUntil() {}, passThroughOnException() {} });
const said = (html) => html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/g, " ").replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ");

describe("Subresource Integrity (scripts/integrity.mjs)", () => {
  it("every page and public/code.json are current (run node scripts/integrity.mjs after changing public/)", async () => {
    const { stale, served } = await expected();
    expect(stale).toEqual([]);
    expect(read(CODE_JSON)).toBe(codeList(undefined, served));
  });
  it("every script and stylesheet a page loads carries the right sha384, and every module it imports is preloaded with one", () => {
    for (const page of pages) {
      const html = read(page);
      const tags = [...html.matchAll(/<script type="module" src="\/([^"?]+)[^"]*"([^>]*)>|<link rel="(?:stylesheet|modulepreload)" href="\/([^"?]+)[^"]*"([^>]*)>/g)];
      const entries = [];
      for (const m of tags) {
        const file = m[1] || m[3];
        const rest = m[2] ?? m[4];
        if (m[1]) entries.push(file);
        expect(rest, `${page}: ${file}`).toContain(`integrity="${sri(readFileSync(new URL(file, PUBLIC)))}"`);
      }
      // No <script src> of any other kind, and nothing from another host.
      expect(html.match(/<script\b[^>]*\bsrc=/g)?.length ?? 0, page).toBe(entries.length);
      const loads = [...html.matchAll(/<(?:script|link|img|iframe|source|video|audio|object|embed)\b[^>]*>/g)].map((m) => m[0]).filter((tag) => /(?:src|href)="(?:https?:)?\/\//.test(tag) && !/rel="canonical"/.test(tag));
      expect(loads, `${page} loads nothing from another host`).toEqual([]);
      for (const dep of moduleGraph(entries)) expect(html, `${page} preloads ${dep}`).toContain(`<link rel="modulepreload" href="/${dep}" integrity="${sri(readFileSync(new URL(dep, PUBLIC)))}">`);
    }
  });
  it("the list has every file in public/ (but itself) with its served address, and the Worker's own two", () => {
    const list = JSON.parse(read(CODE_JSON)).files;
    const paths = list.map((f) => f.path);
    for (const p of ["/", "/study", "/anonymous", "/code", "/js/app.js", "/js/device.js", "/css/domi.css", "/frame/canvas", "/.well-known/security.txt"]) expect(paths).toContain(p);
    expect(paths).not.toContain("/code.json");
    for (const f of list) expect(f.sha256).toMatch(/^[0-9a-f]{64}$/);
  });
  it("/code checks the files in the visitor's own browser, and says it proves the front end only", () => {
    const html = said(read("code.html"));
    expect(html).toContain("This proves the front end only.");
    expect(html).toContain("can't be checked from outside");
    const js = read("js/code.js");
    expect(js).toContain('crypto.subtle.digest("SHA-256"');
    expect(js).toContain('cache: "no-store"');
    expect(js).not.toMatch(/innerHTML/);
  });
});

describe("/anonymous: how Domi keeps you anonymous", () => {
  const html = read("anonymous.html");
  const t = said(html);
  it("has the what-goes-where picture, drawn in the page (no inline style, nothing loaded), with words for screen readers", () => {
    expect(html).toMatch(/<svg class="dg" viewBox="[^"]+" role="img" aria-labelledby="dgTitle dgDesc">/);
    expect(html).not.toMatch(/\sstyle="/);
    for (const box of ["1  Your device", "2  The network", "3  Domi's code, on Cloudflare", "4  The AI model", "5  Public sources"]) expect(html).toContain(box.replace("'", "'"));
    expect(t).toContain("In words");
  });
  it("its lifetimes are the code's", () => {
    expect(PROOF_TTL_MS).toBe(2 * 3600 * 1000);
    expect(PERSON_KEEP_MS).toBe(30 * 3600 * 1000);
    expect(t).toContain("fingerprints of its own answers for 2 hours");
    expect(t).toContain("deleted after 30 hours");
  });
  it("claims nothing on the may-not list, and names what it can't promise", () => {
    expect(t).not.toMatch(/untraceable|fully anonymous|zero[- ]knowledge|end[- ]to[- ]end|cannot see your|can't see your|works the same|only open models|no logs anywhere|never seen/i);
    for (const s of ["The server's code can't be proven from outside.", "The network sees your address.", "The model reads your message.", "During the day, the salt sits next to the counts.", "A closed tab can come back."]) expect(t).toContain(s);
  });
  it("is linked from /private, /privacy's neighbours and the Privacy and memory sheet", () => {
    expect(read("private.html")).toContain('href="/anonymous"');
    expect(read("js/device.js")).toContain('"/anonymous"');
    expect(read("sitemap.xml")).toContain("https://domi.dominares.org/anonymous");
  });
});

describe("the wording that changed so every sentence holds", () => {
  it("no page says Domi works the same through a VPN or Tor (never tested)", () => {
    for (const page of pages) expect(said(read(page)), page).not.toMatch(/works the same through|Domi works the same\./);
  });
  it("/privacy names the tab-restore caveat, the voice partner and Cloudflare's own words, with a link", () => {
    const t = said(read("privacy.html"));
    expect(t).toContain("Reopen closed tab");
    expect(t).toContain("Deepgram's Aura-2 voice");
    expect(read("privacy.html")).toContain('href="https://developers.cloudflare.com/workers-ai/platform/data-usage/" rel="noopener noreferrer"');
    expect(t).toContain("Runs on your device");
  });
  it("no page says a mini app can't reach the internet: browsers leave WebRTC and (in WebKit) a preconnect open to a script", () => {
    for (const page of pages) expect(said(read(page)), page).not.toMatch(/can't connect to anything|can't reach the (?:network|internet)|connect to nothing|no third-party anything/i);
    // The WebKit door is a preconnect (a preload link is refused by WebKit's policy check, tried by a verifier).
    for (const page of pages) expect(said(read(page)), page).not.toMatch(/\bpreload(?:ing)?\b/i);
    const privacy = said(read("privacy.html"));
    expect(privacy).toContain('WebRTC in every browser, and a "preconnect" link the script makes in Safari and the iPhone app');
    expect(privacy).toContain("Domi's own pages load nothing from anyone else");
    const anon = said(read("anonymous.html"));
    expect(anon).toContain('in Safari and the iPhone app, a "preconnect" link it makes');
    const js = readFileSync(new URL("../../public/js/canvas.js", import.meta.url), "utf8");
    // (round 5: the canvas says a running page COULD reach the internet; it never says it can't)
    expect(js).not.toMatch(/(?:can't|cannot|can not|never) reach the internet|can't read your chat or reach|sealed off/);
    expect(js).not.toMatch(/\bpreload\b/);
    // ...nor any Markdown file at the top of the repository: README.md and whatever notes this copy of the code has
    // (named by what is there, so a copy without some of them checks the ones it has)
    const notes = readdirSync(new URL("../../", import.meta.url)).filter((n) => n.endsWith(".md")).map((n) => `../../${n}`);
    expect(notes).toContain("../../README.md");
    for (const f of ["../../public/js/tame.js", "../../src/canvas.js", ...notes]) {
      const t = readFileSync(new URL(f, import.meta.url), "utf8");
      expect(t, f).not.toMatch(/WebKit fetches (?:a )?`?<?link rel=["']?preload|a kind of preloading|preload as=fetch>?`? from any host/);
    }
  });
  it("/privacy, /anonymous and the canvas say what holds: web code that could reach the internet, written from the question alone, and nothing runs without a tap", () => {
    const privacy = said(read("privacy.html"));
    const anon = said(read("anonymous.html"));
    for (const [name, t] of [["/privacy", privacy], ["/anonymous", anon]]) {
      expect(t, name).toContain("as web code");
      expect(t, name).toMatch(/could reach the internet/);
      expect(t, name).toContain("sees your network address");
      expect(t, name).toContain("from your question alone");
      expect(t, name).toMatch(/(?:can't|never) hold(?:s)? your notes or your chat/);
      expect(t, name).toContain("never runs without your tap");
      // round 5: the two rules, in the same words on both pages, and the switch that rests the canvas
      expect(t, name).toContain("Nothing runs or opens as a page without your tap, ever");
      expect(t, name).toContain("Run exists only on clean-room answers, and Domi's server decides");
      expect(t, name).toContain("Canvas is resting");
      expect(t, name).toContain("Runs code Domi wrote on your device. Like any web page, it could reach the internet.");
      // and nothing left of the rule it replaces (typed words ran by themselves)
      expect(t, name).not.toMatch(/runs as it arrives|Only your own typing runs|only typed words run|run by themselves|One built from words you typed runs/i);
      // and nothing that claims more than the two rules: no box that seals a script off, no "your own words" run rule
      expect(t, name).not.toMatch(/sealed off from the internet|can't load, connect or call|has neither door|only when Domi wrote it from your own words|Build it in a new chat|two side doors/);
    }
    expect(privacy).toContain('"Runs code Domi wrote on your device. Like any web page, it could reach the internet."');
    expect(privacy).toContain('"Building from attached material isn\'t possible; describe what you want."');
    expect(privacy).toContain("The sealed box is extra, not the promise.");
    expect(anon).toContain("A running mini app is web code.");
    expect(anon).toContain("So the promise is not the box.");
    // the canvas says it under what runs, and the notice over Run is the same line
    const canvas = readFileSync(new URL("../../public/js/canvas.js", import.meta.url), "utf8");
    expect(canvas).toContain("so it never saw your notes or this chat. It runs on this device as web code: like any web page it could reach the internet, which shows your network address to whatever it contacts.");
    expect(read("js/cleanroom.js")).toContain('export const NOTICE = "Runs code Domi wrote on your device. Like any web page, it could reach the internet.";');
    // and the pages that mention the canvas don't call it sealed off either
    for (const page of pages) expect(said(read(page)), page).not.toMatch(/run in a sealed box on your own device|outside Domi's sealed box/);
  });
});

describe("GET /.well-known/security.txt", () => {
  it("answers RFC 9116 text with a contact and an Expires under a year and more than 30 days away", async () => {
    const r = await worker.fetch(new Request("https://domi.dominares.org/.well-known/security.txt"), fakeEnv({}), ctx());
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toMatch(/^text\/plain/);
    expect(r.headers.get("content-security-policy")).toBe(CSP);
    const body = await r.text();
    expect(body).toBe(SECURITY_TXT);
    expect(body).toMatch(/^Contact: mailto:support@dominares\.org$/m);
    const left = Date.parse(SECURITY_TXT_EXPIRES) - Date.now();
    expect(left, "security.txt expires within 30 days: renew SECURITY_TXT_EXPIRES in src/securitytxt.js").toBeGreaterThan(30 * 86400e3);
    expect(left).toBeLessThan(366 * 86400e3);
  });
});
