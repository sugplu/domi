// The pages themselves: every HTML response says no-transform, so no proxy rewrites it on the way out;
// /favicon.ico is an icon; and what the pages' own markup must keep to (the layout itself is measured in a
// browser by scripts/ui-smoke.mjs).
// The assets binding is stood in for by the real files in public/ (publicAssets in ../helpers.js); the browser
// test (scripts/ui-smoke.mjs) asks the real binding the same questions through `wrangler dev`.
import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import worker from "../../src/index.js";
import * as entry from "../../src/index.js";
import { MAX_Q_ENCODED } from "../../src/question.js";
import { CSP, noTransform, withSecurityHeaders } from "../../src/http.js";
import { createMockAI } from "../../src/mockai.js";
import { personId, pacificDate, PERSON_KEEP_MS, PROOF_TTL_MS, RESERVATION_KEEP_MS } from "../../src/budget.js";
import { BRIEF_TTL_MS } from "../../src/brief.js";
import { REPORT_TTL_S as REPORT_KEEP_S } from "../../src/report.js";
import { keptList, IGNORED_HEADERS, LIMITER_WINDOW_S, EDGE_CACHE_MAX_S } from "../../src/seen.js";
import { fakeEnv, fakeKv, fakeLimiter, publicAssets, saltOf } from "../helpers.js";

const ORIGIN = "https://domi.dominares.org";
const PUBLIC = new URL("../../public/", import.meta.url);
const ctx = () => ({ waitUntil() {}, passThroughOnException() {} });
const ask = (path, init) => worker.fetch(new Request(ORIGIN + path, init), fakeEnv({ ASSETS: publicAssets() }), ctx());
const directives = (res) => (res.headers.get("cache-control") || "").split(",").map((d) => d.trim());

/** Every HTML file in public/, with the address it is served at: index.html at /, x.html at /x. */
function pages(dir = "") {
  return readdirSync(new URL(dir, PUBLIC), { withFileTypes: true }).flatMap((e) => {
    if (e.isDirectory()) return pages(`${dir}${e.name}/`);
    if (!e.name.endsWith(".html")) return [];
    const name = `${dir}${e.name.slice(0, -5)}`;
    return [{ path: name === "index" ? "/" : `/${name.replace(/\/index$/, "")}`, file: `${dir}${e.name}` }];
  });
}
// Domi Buddy's page (/buddy) is the one page with rules of its own: who may frame it, its own small stylesheet,
// no footer. test/integration/buddy.test.js holds it to those; every other page is held to the rules here.
const PAGES = pages().filter((p) => p.path !== "/buddy");
const MISSING = ["/no-such-page", "/study/extra", "/.env", "/wp-login.php", "/api", "/icons/"];

describe("every HTML response carries Cache-Control: no-transform", () => {
  it("the list is every page in public/: the chat, Study, Privacy, Terms and the not-found page", () => {
    expect(PAGES.map((p) => p.path).sort()).toEqual(["/", "/404", "/anonymous", "/code", "/privacy", "/private", "/study", "/terms"]);
  });

  it.each(PAGES)("$path: sent as written, asked for again on every visit, never to be rewritten", async ({ path, file }) => {
    const res = await ask(path, { headers: { accept: "text/html" } });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toMatch(/^text\/html/);
    // max-age=0 and must-revalidate: no browser shows an old page with new scripts after a deploy (it used to
    // be kept for five minutes). The ETag makes the check a 304.
    expect(res.headers.get("cache-control")).toBe("public, max-age=0, must-revalidate, no-transform");
    expect(res.headers.get("etag")).toMatch(/^"[0-9a-f]+"$/);
    expect(res.headers.get("content-security-policy")).toBe(CSP);
    expect(await res.text()).toBe(readFileSync(new URL(file, PUBLIC), "utf8"));
  });

  it("a page is never fresher than its scripts and stylesheets: all of them are checked again on every load", async () => {
    const policy = (cc) => (cc || "").split(",").map((d) => d.trim()).filter((d) => d !== "no-transform").join(", ");
    const page = policy((await ask("/", { headers: { accept: "text/html" } })).headers.get("cache-control"));
    expect(page).toBe("public, max-age=0, must-revalidate");
    for (const file of ["/js/app.js", "/js/ui.js", "/js/study.js", "/css/domi.css", "/css/study.css"]) {
      expect(policy((await ask(file)).headers.get("cache-control")), file).toBe(page);
    }
  });

  it.each(PAGES)("$path: a HEAD request and a 304 say it too", async ({ path }) => {
    const head = await ask(path, { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(directives(head)).toContain("no-transform");
    const again = await ask(path, { headers: { "if-none-match": (await ask(path)).headers.get("etag") } });
    expect(again.status).toBe(304);
    expect(again.headers.get("content-type")).toMatch(/^text\/html/);
    expect(again.headers.get("cache-control")).toBe("public, max-age=0, must-revalidate, no-transform");
  });

  it.each(MISSING)("%s: the not-found page says it, and is still checked again on every visit", async (path) => {
    const res = await ask(path, { headers: { accept: "text/html" } });
    expect(res.status).toBe(404);
    expect(res.headers.get("content-type")).toMatch(/^text\/html/);
    expect(res.headers.get("cache-control")).toBe("public, max-age=0, must-revalidate, no-transform");
    expect(res.headers.get("content-security-policy")).toBe(CSP);
    expect(await res.text()).toBe(readFileSync(new URL("404.html", PUBLIC), "utf8"));
  });

  it("any other HTML response gets it on the way out, whatever made it and whatever its status", () => {
    const sent = (headers, status = 200) => withSecurityHeaders(new Response("<!doctype html><p>hi</p>", { status, headers })).headers.get("cache-control");
    expect(sent({ "content-type": "text/html" })).toBe("public, max-age=0, must-revalidate, no-transform");
    expect(sent({ "content-type": "Text/HTML; charset=UTF-8", "cache-control": "no-store" }, 500)).toBe("no-store, no-transform");
    expect(sent({ "content-type": "text/html; charset=utf-8", "cache-control": "private, max-age=60" }, 403)).toBe("private, max-age=60, no-transform");
    expect(sent({ "content-type": "text/html", "cache-control": "public, No-Transform, max-age=5" })).toBe("public, No-Transform, max-age=5");
  });

  it("noTransform adds the directive once and keeps the rest", () => {
    expect(noTransform("public, max-age=300, must-revalidate")).toBe("public, max-age=300, must-revalidate, no-transform");
    expect(noTransform("no-store,no-transform")).toBe("no-store, no-transform");
    expect(noTransform("")).toBe("public, max-age=0, must-revalidate, no-transform");
    expect(noTransform(null)).toBe("public, max-age=0, must-revalidate, no-transform");
  });

  it("what is not HTML keeps the caching it had", async () => {
    const css = await ask("/css/domi.css");
    expect(css.status).toBe(200);
    expect(css.headers.get("content-type")).toMatch(/^text\/css/);
    expect(css.headers.get("cache-control")).toBe("public, max-age=0, must-revalidate");
    const moved = await ask("/study/");
    expect([moved.status, moved.headers.get("location"), moved.headers.get("cache-control")]).toEqual([307, "/study", null]);
    expect((await ask("/index.html")).headers.get("location")).toBe("/");
    expect((await ask("/health")).headers.get("cache-control")).toBe("no-store");
    expect((await ask("/api/budget")).headers.get("cache-control")).toBe("public, max-age=30");
    const post = await ask("/", { method: "POST" });
    expect([post.status, post.headers.get("cache-control")]).toEqual([405, "no-store"]);
  });
});

describe("/terms", () => {
  const html = () => readFileSync(new URL("terms.html", PUBLIC), "utf8");
  const words = () => html().slice(html().indexOf("<main")).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

  it("is served like /privacy: the same headers, the same look", async () => {
    const [terms, privacy] = await Promise.all(["/terms", "/privacy"].map((path) => ask(path, { headers: { accept: "text/html" } })));
    expect(terms.status).toBe(200);
    for (const h of ["content-type", "cache-control", "content-security-policy", "x-content-type-options", "x-frame-options", "referrer-policy", "permissions-policy", "strict-transport-security", "cross-origin-opener-policy"]) {
      expect(terms.headers.get(h), h).toBe(privacy.headers.get(h));
    }
    expect(directives(terms)).toContain("no-transform");
    // the same shell: everything before <title> and the header and footer are Privacy's
    const p = readFileSync(new URL("privacy.html", PUBLIC), "utf8");
    const shell = (page) => [page.slice(0, page.indexOf("<title>")), page.slice(page.indexOf("<body>"), page.indexOf('<p class="kicker">')), page.slice(page.indexOf("<footer"))];
    expect(shell(html())).toEqual(shell(p));
    expect(html()).toContain('<link rel="canonical" href="https://domi.dominares.org/terms">');
    expect(html()).toContain("<title>Terms · Domi</title>");
  });

  it("says what a public AI's terms must say, in plain words", () => {
    const t = words();
    expect(t).toMatch(/Domi is an AI chat assistant made by Dominares/); // what Domi is
    expect(t).toMatch(/no account, no ads and no paid plan/);
    expect(t).toMatch(/offered in the United States/);
    expect(t).toMatch(/It makes mistakes/); // answers can be wrong
    expect(t).toMatch(/In an emergency call 911/); // not for emergencies
    expect(t).toMatch(/call or text 988/);
    expect(t).toMatch(/not a doctor, a lawyer or a financial adviser/); // not medical, legal or financial advice
    expect(t).toMatch(/You must be 13 or older/); // age
    expect(t).toMatch(/What is not allowed/);
    expect(t).toMatch(/Anything sexual involving a minor/);
    expect(t).toMatch(/get around Domi's safety checks or its limits/);
    expect(t).toMatch(/The daily limit/);
    expect(t).toMatch(/midnight Pacific time/);
    expect(t).toMatch(/Every answer and every picture has a Report button/); // how to report
    expect(t).toMatch(/laws of the State of California/); // governing place
    expect(t.match(/support@dominares\.org/g).length).toBeGreaterThanOrEqual(3); // contact (twice in the text, once in the footer)
    expect(html()).toContain('<a href="/privacy#reports">Privacy</a>');
    // short: a page, not a contract
    expect(t.split(" ").length).toBeLessThan(900);
    // and no sentence about ads, accounts or payments Domi does not have
    expect(t).not.toMatch(/subscription|billing|refund|your account|password/i);
  });

  it("states the daily limit that production runs on", () => {
    const cap = readFileSync(new URL("../../wrangler.jsonc", import.meta.url), "utf8").match(/"vars": \{[\s\S]*?"DAILY_USD_CAP": "(\d+)\.00"/)[1];
    expect(cap).toBe("3");
    expect(words()).toContain(`about $${cap} a day`);
  });

  it("every page's footer links to Privacy, Terms and the support address, and the sitemap lists /terms", () => {
    for (const { path, file } of PAGES) {
      const page = readFileSync(new URL(file, PUBLIC), "utf8");
      const footer = page.slice(page.indexOf("<footer"), page.indexOf("</footer>"));
      expect(footer.replace(/\s+/g, ""), path).toContain('<ahref="/privacy">Privacy</a><ahref="/terms">Terms</a><ahref="mailto:support@dominares.org">support@dominares.org</a>');
    }
    // where the pages already point to Privacy outside the footer (the line under the ask box, Study's note), Terms is next to it
    for (const path of ["/", "/study"]) expect(readFileSync(new URL(PAGES.find((x) => x.path === path).file, PUBLIC), "utf8"), path).toContain('<a href="/privacy">Privacy</a> · <a href="/terms">Terms</a></p>');
    const sitemap = readFileSync(new URL("sitemap.xml", PUBLIC), "utf8");
    expect([...sitemap.matchAll(/<loc>https:\/\/domi\.dominares\.org(\/[a-z]*)<\/loc>/g)].map((m) => m[1])).toEqual(["/", "/study", "/private", "/anonymous", "/code", "/privacy", "/terms"]);
    expect(readFileSync(new URL("manifest.webmanifest", PUBLIC), "utf8")).not.toMatch(/privacy|terms/); // the manifest links neither
  });
});

describe("what the pages say about keeping things, now that reports exist", () => {
  const page = (name) => readFileSync(new URL(`${name}.html`, PUBLIC), "utf8");
  const said = (html) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

  it("no page says \"nothing saved\" or \"nothing stored\" without the exception: unless you report an answer", () => {
    for (const { path, file } of PAGES) {
      const html = readFileSync(new URL(file, PUBLIC), "utf8");
      const claims = [...html.matchAll(/nothing (?:is )?(?:saved|stored|kept)[^.<"]*/gi)].map((m) => m[0]);
      for (const claim of claims) expect(claim, path).toMatch(/unless you report an answer/);
    }
    expect(page("index")).toContain("Free, no account, nothing saved unless you report an answer.</p>");
    expect(page("privacy")).toContain("<h1>Nothing saved, unless you report an answer.</h1>");
    expect(page("study")).toContain("Free · no account · hints before answers");
    expect(page("terms")).toContain("Domi keeps nothing you type unless you report an answer.");
    // the manifest and the share card make no such claim at all
    expect(readFileSync(new URL("manifest.webmanifest", PUBLIC), "utf8")).not.toMatch(/saved|stored/i);
  });

  it("/privacy says what a report contains, that it is kept at most 30 days, and who reads it; the code agrees", async () => {
    const { REPORT_TTL_S } = await import("../../src/report.js");
    const html = page("privacy");
    const section = said(html.slice(html.indexOf('<h2 id="reports">'), html.indexOf("<h2>Domi Study</h2>")));
    expect(REPORT_TTL_S / 86400).toBe(30);
    expect(section).toMatch(/for at most 30 days/);
    expect(section).toMatch(/deleted automatically 30 days after it was sent/);
    expect(section).toMatch(/the reason you picked, your note if you wrote one, the answer you reported and the question it answered, whether it came from Domi or Domi Study, and the time/);
    expect(section).toMatch(/the words it was drawn from and a fingerprint of the picture \(a SHA-256 hash\), not the picture itself/);
    expect(section).toMatch(/does not contain: the rest of your chat, your photos or documents, your IP address/);
    expect(section).toMatch(/Who reads it: the owner of Dominares/);
    expect(section).toMatch(/only when you press Send/);
    expect(section).toMatch(/support@dominares\.org/);
    // each stored field is named there: the record of src/report.js, in the page's words
    const fields = { at: /the time/, page: /Domi or Domi Study/, kind: /For a picture/, reason: /reason you picked/, note: /your note/, question: /question it answered/, answer: /answer you reported/, picture: /fingerprint of the picture/, proven: /confirm that Domi really sent/ };
    const record = readFileSync(new URL("../../src/report.js", import.meta.url), "utf8").match(/const record = \{([\s\S]*?)\n  \};/)[1];
    const keys = [...record.matchAll(/^\s{4}([a-z]+)[:,]/gm)].map((m) => m[1]).filter((k) => k !== "v" && k !== "cut");
    expect(keys.sort()).toEqual(Object.keys(fields).sort());
    for (const [k, re] of Object.entries(fields)) expect(section, k).toMatch(re);
  });

  it("the report form's Privacy link lands on that section", () => {
    expect(page("privacy")).toContain('<h2 id="reports">Reports</h2>');
    expect(readFileSync(new URL("js/ui.js", PUBLIC), "utf8")).toContain('<a href="/privacy#reports">Privacy</a>');
    expect(page("terms")).toContain('href="/privacy#reports"');
  });

  it("everything else /privacy said is still there", () => {
    const t = said(page("privacy"));
    for (const kept of [
      // (was "no third-party anything on the page": untrue once a mini app's own script could reach out; review fix 2)
      "no accounts, no cookies, no analytics and no ads, and Domi's own pages load nothing from anyone else",
      "We don't store your chats. We don't keep server logs of what you type (logging is switched off).",
      "Your chat history lives only in this browser tab (session storage).",
      "They are not stored on our side. Domi answers questions about your photos but never edits them.",
      "We don't keep the file or the text.",
      "sent straight back to you. We don't keep them.",
      "for 2 hours",
      "then thrown away",
      "Nothing is uploaded.",
      "We never ask for your exact location, and we don't store it.",
      "those counts are deleted the day after",
      "Domi is for people 13 and older.",
    ]) expect(t, kept).toContain(kept);
  });
});

describe("the scripts and the pages of earlier builds", () => {
  // A tab left open over a deploy keeps its page and gets today's scripts. The two builds that have been live
  // are kept in test/fixtures/old-pages; the browser test loads them with today's assets and sends a question
  // ("skew" in scripts/ui-smoke.mjs). Here: every element a page script looks up by id is in those pages too,
  // or is on the short list of what the script makes for itself when it is missing.
  const MADE_BY_THE_SCRIPT = { "app.js": ["hint", "dataIn", "fromLink", "privChip"], "study.js": [] };
  const BUILDS = ["1aa3d3f", "d3e16c0"];
  const old = (sha, name) => readFileSync(new URL(`../fixtures/old-pages/${sha}/${name}.html`, import.meta.url), "utf8");
  const idsLookedUp = (js) => [...new Set([...js.matchAll(/(?:\$|querySelector(?:All)?)\(\s*"([^"]+)"/g)].flatMap((m) => [...m[1].matchAll(/#([A-Za-z][\w-]*)/g)].map((x) => x[1])))];

  it.each([["app.js", "index"], ["study.js", "study"]])("%s finds every element it looks up in the %s page of 1aa3d3f and of d3e16c0", (script, pageName) => {
    const js = readFileSync(new URL(`js/${script}`, PUBLIC), "utf8");
    const ids = idsLookedUp(js);
    expect(ids.length).toBeGreaterThan(10);
    for (const sha of BUILDS) {
      const html = old(sha, pageName);
      const missing = ids.filter((id) => !html.includes(`id="${id}"`));
      expect(missing, `${script} on ${sha}'s page`).toEqual(MADE_BY_THE_SCRIPT[script].filter((id) => !html.includes(`id="${id}"`)));
    }
    // and today's page has all of them
    const today = readFileSync(new URL(`${pageName}.html`, PUBLIC), "utf8");
    expect(ids.filter((id) => !today.includes(`id="${id}"`) && !MADE_BY_THE_SCRIPT[script].includes(id))).toEqual([]);
  });

  it("the line under the ask box is made by the script where the page has none", () => {
    const js = readFileSync(new URL("js/app.js", PUBLIC), "utf8");
    expect(js).toMatch(/const hintLine = \$\("#hint"\) \|\| \(\(\) => \{/);
    expect(old("1aa3d3f", "index")).not.toContain('id="hint"');
    expect(old("d3e16c0", "index")).toContain('id="hint"');
  });

  it("the old pages are the ones those builds served", () => {
    expect(old("1aa3d3f", "index")).toContain('src="/js/app.js?v=2"');
    expect(old("d3e16c0", "index")).toContain('src="/js/app.js?v=3"');
    expect(old("1aa3d3f", "study")).toContain('src="/js/study.js?v=1"');
    expect(old("d3e16c0", "study")).toContain('src="/js/study.js?v=2"');
  });

  it("the disc of 1aa3d3f's page, inside the fixed sky, is not drawn by today's stylesheet", () => {
    expect(old("1aa3d3f", "index")).toMatch(/<div class="sky"[\s\S]*?<div class="horizon"><\/div>[\s\S]*?<header/);
    expect(readFileSync(new URL("css/domi.css", PUBLIC), "utf8")).toContain(".sky .horizon{display:none}");
  });
});

describe("/favicon.ico", () => {
  const file = () => readFileSync(new URL("favicon.ico", PUBLIC));
  const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

  /** The pictures an .ico holds, from its directory: [{ width, height, bits, at, bytes }]. */
  function pictures(buf) {
    return Array.from({ length: buf.readUInt16LE(4) }, (_, i) => {
      const e = 6 + 16 * i;
      const at = buf.readUInt32LE(e + 12);
      return { width: buf.readUInt8(e), height: buf.readUInt8(e + 1), bits: buf.readUInt16LE(e + 6), at, bytes: buf.subarray(at, at + buf.readUInt32LE(e + 8)) };
    });
  }

  it("is a real icon file: the mark at 16, 32 and 48 px, each a whole PNG", () => {
    const ico = file();
    expect([ico.readUInt16LE(0), ico.readUInt16LE(2)]).toEqual([0, 1]); // reserved, 1 = icon
    const pics = pictures(ico);
    expect(pics.map((p) => [p.width, p.height, p.bits])).toEqual([[16, 16, 32], [32, 32, 32], [48, 48, 32]]);
    let next = 6 + 16 * pics.length;
    for (const p of pics) {
      expect(p.at).toBe(next); // one after the other, nothing between
      next += p.bytes.length;
      expect([...p.bytes.subarray(0, 8)]).toEqual(PNG);
      expect(p.bytes.subarray(12, 16).toString("latin1")).toBe("IHDR");
      expect([p.bytes.readUInt32BE(16), p.bytes.readUInt32BE(20)]).toEqual([p.width, p.height]);
      expect(p.bytes.subarray(-8, -4).toString("latin1")).toBe("IEND");
    }
    expect(next).toBe(ico.length);
  });

  it("is served as that image, not as the not-found page", async () => {
    const ico = file();
    for (const method of ["GET", "HEAD"]) {
      const res = await ask("/favicon.ico", { method });
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toMatch(/^image\//);
      expect(res.headers.get("cache-control")).toBe("public, max-age=0, must-revalidate");
      if (method === "GET") expect(Buffer.from(await res.arrayBuffer()).equals(ico)).toBe(true);
    }
  });
});

describe("the pages as written", () => {
  const source = (path) => readFileSync(new URL(PAGES.find((p) => p.path === path).file, PUBLIC), "utf8");

  it.each(PAGES)("$path keeps the policy: no inline style or script, nothing loaded from another site", ({ path }) => {
    const html = source(path);
    expect(html).not.toMatch(/<style[\s>]/i);
    expect(html).not.toMatch(/\sstyle\s*=/i);
    expect(html).not.toMatch(/\son[a-z]+\s*=/i);
    expect(html).not.toMatch(/javascript:/i);
    for (const [, attrs, body] of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
      if (attrs.includes('type="application/ld+json"')) {
        expect(() => JSON.parse(body)).not.toThrow(); // data for search engines, never run
        continue;
      }
      expect(attrs).toMatch(/\ssrc="\/[^/"]/);
      expect(body.trim()).toBe("");
    }
    // Everything a page fetches by itself comes from Domi: scripts, pictures, stylesheets, fonts, icons.
    const fetched = [
      ...[...html.matchAll(/\ssrc="([^"]*)"/g)].map((m) => m[1]),
      ...[...html.matchAll(/<link\b[^>]*>/g)].filter(([tag]) => !tag.includes('rel="canonical"')).map(([tag]) => tag.match(/\shref="([^"]*)"/)[1]),
    ];
    expect(fetched.length).toBeGreaterThan(2);
    for (const address of fetched) expect(address).toMatch(/^\/[^/]/);
  });

  /** The declarations of every rule in a stylesheet with exactly this selector, and one length of theirs in px. */
  const rules = (css, selector) => [...css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) => m[1].trim() === selector).map((m) => m[2]);
  const px = (declarations, property) => Number(declarations.match(new RegExp(`(?:^|;)\\s*${property}:(-?\\d+)px`))?.[1]);

  it("the planet's rim is the top edge of the chat page's footer, and the footer's words keep clear of its curve", () => {
    // Fixed to the screen (inside .sky) the rim ran through whatever words were near the bottom of the screen.
    const html = source("/");
    expect(html.match(/class="horizon"/g)).toHaveLength(1);
    expect(html.slice(html.indexOf('<div class="sky"'), html.indexOf("<header"))).not.toContain("horizon");
    expect(html).toMatch(/<footer class="foot planet">\s*<div class="limb" aria-hidden="true"><div class="horizon"><\/div><\/div>/);
    for (const other of PAGES.filter((p) => p.path !== "/")) expect(source(other.path)).not.toContain("horizon");

    const css = readFileSync(new URL("css/domi.css", PUBLIC), "utf8");
    const [disc] = rules(css, ".horizon");
    const [limb] = rules(css, ".limb");
    expect(rules(css, ".horizon")).toHaveLength(1);
    expect(px(disc, "top")).toBe(-px(limb, "top")); // the disc's top is exactly the footer's top edge
    const radius = px(disc, "width") / 2;
    // The footer's bar is at most `max-width` wide, in the middle, and its words start `padding-top` down. The rim
    // has dipped by less than that at the bar's edge, with 10 px to spare, on the wide layout and on the phone's.
    const bars = rules(css, ".planet .fbar");
    expect(bars).toHaveLength(2);
    for (const bar of bars) {
      const dip = radius - Math.sqrt(radius ** 2 - (px(bar, "max-width") / 2) ** 2);
      expect(px(bar, "padding-top") - dip).toBeGreaterThanOrEqual(10);
    }
  });

  it("on a short screen only the chat page before the first message stands closer together (so the planet's rim is on the first screen)", () => {
    const css = readFileSync(new URL("css/domi.css", PUBLIC), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    const blocks = [...css.matchAll(/@media ([^{]*max-height:(\d+)px[^{]*)\{((?:[^{}]*\{[^{}]*\})+)\s*\}/g)];
    expect(blocks.map((b) => b[1].trim())).toEqual(["(min-width:761px) and (max-height:840px)", "(max-width:760px) and (max-height:740px)"]);
    for (const [, , , body] of blocks) {
      const selectors = [...body.matchAll(/([^{}]+)\{[^{}]*\}/g)].map((m) => m[1].trim());
      expect(selectors.length).toBeGreaterThan(8);
      // every rule is for body.empty: Study, Privacy, Terms and a chat with messages are not touched
      for (const sel of selectors) expect(sel).toMatch(/^body\.empty /);
    }
    // the footer's links share the rows of "Made by Dominares" on a phone, so four links do not make a third row
    expect(css).toContain(".planet .flinks{display:contents}");
    expect(source("/")).toContain('Domi can be wrong. Check what matters. <a href="/privacy">Privacy</a> · <a href="/terms">Terms</a>');
  });

  it("every page is drawn edge to edge, from the same stylesheet, and loads the script that knows the iPhone app", () => {
    const sheets = new Set();
    for (const { path } of PAGES) {
      const html = source(path);
      expect(html, path).toContain('<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">');
      expect(html, path).toMatch(/<script type="module" src="\/js\/inapp\.js\?v=1" integrity="sha384-[A-Za-z0-9+/=]{64}"><\/script>/);
      sheets.add(html.match(/<link rel="stylesheet" href="(\/css\/domi\.css[^"]*)" integrity="sha384-[^"]+">/)[1]);
    }
    expect([...sheets]).toHaveLength(1); // one address for all four: no page is left on an older copy
  });

  /** Every declaration in a stylesheet that uses a safe-area inset: ["selector | property: top bottom", ...]. */
  const insetUses = (css) => [...css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)].flatMap(([, selector, declarations]) =>
    declarations.split(";").filter((d) => d.includes("safe-area-inset-")).map((d) => {
      const sides = [...new Set([...d.matchAll(/env\(safe-area-inset-(top|right|bottom|left)\)/g)].map((m) => m[1]))];
      expect(d.match(/safe-area-inset-/g)).toHaveLength(d.match(/env\(safe-area-inset-(top|right|bottom|left)\)/g)?.length ?? 0); // always env(safe-area-inset-x), nothing else
      return `${selector.trim()} | ${d.slice(0, d.indexOf(":")).trim()}: ${sides.join(" ")}`;
    }));

  it("the safe-area insets are used in the places this test knows, and the top bar and footer are padded where the iPhone app pads them", () => {
    const css = readFileSync(new URL("css/domi.css", PUBLIC), "utf8");
    // Domi's iPhone app pads header.top (padding-top) and footer.foot (padding-bottom) itself and takes its own
    // stylesheet away once it finds "safe-area-inset-top" in a rule of the page's. While both are there, the two
    // must say the same thing about the same property, or the padding doubles; so these two stay exactly so.
    expect(rules(css, ".top")).toContain("padding-top:env(safe-area-inset-top)");
    expect(rules(css, ".foot")).toContain("padding-bottom:env(safe-area-inset-bottom)");
    expect(insetUses(css).sort()).toEqual([
      // the two sides: the body gives them away, the top bar and the footer reach back out and pad their words
      "body | padding-left: left",
      "body | padding-right: right",
      ".top,.foot | margin-left: left",
      ".top,.foot | margin-right: right",
      ".top,.foot | padding-left: left",
      ".top,.foot | padding-right: right",
      // the status bar and the home indicator
      ".top | padding-top: top",
      ".foot | padding-bottom: bottom",
      "body.chatting .dock | padding: bottom",
      "body.empty .menu::after | height: bottom",
      // what is placed by the screen, not by the page
      ".horizon | left: left right",
      ".toast | left: left right",
      ".toast | bottom: bottom",
      ".toast | max-width: left right",
      ".sheet | inset: top right bottom left",
      ".sheet | max-width: left right",
      ".sheet | max-height: top bottom",
      ".voice | padding: top right bottom left",
      // the canvas, where it covers the screen (a phone, a tablet upright)
      ".canvas | padding: top right bottom left",
    ].sort());
    expect(insetUses(readFileSync(new URL("css/study.css", PUBLIC), "utf8"))).toEqual([]); // Study adds nothing of its own
  });

  it("inside the iPhone app a tap still shows no grey flash: the pages say so for the app, and only for the app", () => {
    // The app's own stylesheet said it, and that one goes away (above). js/inapp.js knows the app by the name it
    // puts in its user agent, and does nothing else.
    const js = readFileSync(new URL("js/inapp.js", PUBLIC), "utf8").replace(/^\/\/.*$/gm, "").trim();
    expect(js).toBe('if (/\\bDomiApp\\//.test(navigator.userAgent)) document.documentElement.classList.add("in-app");');
    const css = readFileSync(new URL("css/domi.css", PUBLIC), "utf8");
    expect(rules(css, ".in-app")).toEqual(["-webkit-tap-highlight-color:rgba(0,0,0,0)"]);
    expect(css.match(/tap-highlight/g)).toHaveLength(1); // a browser keeps its own
    for (const [ua, inApp] of [
      ["Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 DomiApp/1.0.0", true],
      ["Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.7 Mobile/15E148 Safari/604.1", false],
      ["Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/151.0.0.0 Safari/537.36", false],
      ["NotDomiApp/1.0", false],
    ]) expect(/\bDomiApp\//.test(ua), ua).toBe(inApp);
  });

  it("the two boxes that send on Enter tell a phone's keyboard so: its key reads \"send\", in the chat and in Study", () => {
    expect(source("/")).toMatch(/<textarea id="q"[^>]* enterkeyhint="send"/);
    expect(source("/study")).toMatch(/<textarea id="sq"[^>]* enterkeyhint="send"/);
    // Study's other boxes are fields of a form: their return key submits by itself and is left alone.
    expect(source("/study").match(/enterkeyhint=/g)).toHaveLength(1);
    expect(readFileSync(new URL("js/study.js", PUBLIC), "utf8")).toContain('sq.enterKeyHint = "send"');
  });

  it("the Study tabs' grid holds every tool in even rows", () => {
    const tools = [...source("/study").matchAll(/<button role="tab"[^>]*data-tab="([a-z]+)"/g)].map((m) => m[1]);
    expect(tools).toEqual(["tutor", "explain", "quiz", "cards", "essay", "math", "cite", "timer"]);
    const css = readFileSync(new URL("css/study.css", PUBLIC), "utf8");
    const columns = rules(css, ".tabs").map((r) => r.match(/grid-template-columns:repeat\((\d+),/)?.[1]).filter(Boolean).map(Number);
    expect(columns.sort((a, b) => a - b)).toEqual([4, 8]); // four over four, or all in one row
    for (const n of columns) expect(tools.length % n).toBe(0);
  });
});

describe("a question in the address is moved behind the #", () => {
  const go = (path, init) => worker.fetch(new Request(`https://domi.dominares.org${path}`, init), fakeEnv({ ASSETS: publicAssets() }), { waitUntil() {}, passThroughOnException() {} });

  it("/?q= answers 302 to /#q= with the value exactly as it came, never kept, and no referrer", async () => {
    const res = await go("/?q=tell%20me%20about%20tacos");
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/#q=tell%20me%20about%20tacos");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    expect(await res.text()).toBe("");
    expect((await go("/?q=x", { method: "HEAD" })).status).toBe(302);
    expect((await go("/index.html?q=x")).headers.get("location")).toBe("/#q=x");
  });

  it("the page reads the same text the query carried: + & # % = and emoji, as the iPhone app 1.1.0 sends them", async () => {
    const text = "a+b & c#d 100% = ¿qué? 🌮 `x` {y} [z] line\ntwo";
    // The app's form: everything outside letters and digits percent-encoded.
    const app = encodeURIComponent(text).replace(/[!'()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
    // A browser form's: spaces as "+".
    const form = new URLSearchParams({ q: text }).toString().slice(2);
    for (const raw of [app, form]) {
      const loc = (await go(`/?q=${raw}`)).headers.get("location");
      expect(loc.startsWith("/#q=")).toBe(true);
      // what the page does: new URLSearchParams(location.hash.slice(1)).get("q")
      const hash = new URL(loc, "https://domi.dominares.org").hash;
      expect(new URLSearchParams(hash.slice(1)).get("q")).toBe(text);
    }
  });

  it("8,000 characters arrive whole; other parameters are dropped; nothing else is redirected", async () => {
    const long = "ñ".repeat(8000);
    const loc = (await go(`/?q=${encodeURIComponent(long)}`)).headers.get("location");
    expect(new URLSearchParams(loc.slice(2)).get("q")).toBe(long);
    expect(MAX_Q_ENCODED).toBeGreaterThanOrEqual(8000 * 6);
    // a cut never lands inside an escape
    const cut = (await go(`/?q=${"%F0%9F%8C%AE".repeat(6000)}`)).headers.get("location");
    expect(cut.length).toBeLessThanOrEqual(MAX_Q_ENCODED + 4);
    expect(cut).not.toMatch(/%[0-9A-F]?$/);
    expect((await go("/?utm_source=x&q=hi&ref=y")).headers.get("location")).toBe("/#q=hi");
    expect((await go("/?q=")).headers.get("location")).toBe("/");
    expect((await go("/?utm_source=x")).status).toBe(200);
    expect((await go("/")).status).toBe(200);
    expect((await go("/study?q=hi")).status).toBe(200);
    expect((await go("/?q=hi", { method: "POST" })).status).toBe(405);
  });
});

describe("typing in Domi's own box never puts the words in an address", () => {
  it("no field a person types in has a name: a Send before the script has run (or with scripts off) submits nothing", () => {
    for (const page of ["index.html", "study.html", "private.html"]) {
      const html = readFileSync(new URL(page, PUBLIC), "utf8");
      const typed = html.match(/<(?:textarea|input|select)\b[^>]*>/g) || [];
      if (page !== "private.html") expect(typed.length, page).toBeGreaterThan(0);
      for (const tag of typed) expect(tag, `${page}: ${tag}`).not.toMatch(/\sname\s*=/);
    }
    // the ask box is still found by its id, which is what the script and the iPhone app use
    expect(readFileSync(new URL("index.html", PUBLIC), "utf8")).toMatch(/<textarea id="q" rows=/);
  });
});

describe("no page Domi links to is told where the visitor came from", () => {
  it("every response says Referrer-Policy: no-referrer", async () => {
    const e = fakeEnv({ ASSETS: publicAssets() });
    for (const path of ["/", "/study", "/privacy", "/terms", "/nope", "/health", "/api/budget", "/api/nope", "/?q=x"]) {
      const res = await worker.fetch(new Request(`https://domi.dominares.org${path}`), e, { waitUntil() {}, passThroughOnException() {} });
      expect(res.headers.get("referrer-policy"), path).toBe("no-referrer");
    }
  });
  it("every link that leaves the site, in every page and script, has rel noreferrer", () => {
    for (const name of readdirSync(PUBLIC).filter((n) => n.endsWith(".html"))) {
      const html = readFileSync(new URL(name, PUBLIC), "utf8");
      for (const [tag] of html.matchAll(/<a\b[^>]*href="https?:\/\/[^>]*>/g)) expect(tag, `${name}: ${tag}`).toMatch(/rel="[^"]*\bnoreferrer\b/);
    }
    for (const name of readdirSync(new URL("js/", PUBLIC))) {
      const js = readFileSync(new URL(`js/${name}`, PUBLIC), "utf8");
      for (const [rel] of js.matchAll(/\brel(?: = |=\\?)"[^"]*"/g)) expect(rel, `${name}: ${rel}`).toContain("noreferrer");
    }
  });
});

describe("/private and GET /api/seen: the receipt of what the server sees and keeps", () => {
  const UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) TestBrowser/1";
  const seen = async (e, headers = {}, cf) => {
    const req = new Request("https://domi.dominares.org/api/seen", { headers: { "cf-connecting-ip": "203.0.113.9", "user-agent": UA, "accept-language": "es-MX", ...headers } });
    if (cf) Object.defineProperty(req, "cf", { value: cf });
    return worker.fetch(req, e, { waitUntil() {}, passThroughOnException() {} });
  };
  const env = (o = {}) => fakeEnv({ ASSETS: publicAssets(), AI: createMockAI(), ...o });

  it("is never kept by anything, costs no AI, and has its own rate-limit bucket", async () => {
    const e = env({ RL_CHAT: fakeLimiter(2) });
    const res = await seen(e);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(e.AI.calls).toHaveLength(0);
    await seen(e);
    expect((await seen(e)).status).toBe(429);
    // another person, and the chat itself, are not held up by it
    expect((await seen(e, { "cf-connecting-ip": "198.51.100.7" })).status).toBe(200);
    expect((await worker.fetch(new Request("https://domi.dominares.org/api/seen", { method: "POST" }), e, {})).status).toBe(404);
  });

  it("shows the caller their own address, today's id for it and their own counts; never anybody else's or the day's totals", async () => {
    const e = env({ REPORTS: fakeKv() });
    const first = await (await seen(e)).json();
    const salt = await saltOf(e);
    expect(first.you).toMatchObject({ address: "203.0.113.9", countedAs: "203.0.113.9", idToday: await personId(salt, "203.0.113.9"), today: { usd: 0, voiceChars: 0, reports: 0 }, limits: { usd: 0.05, voiceChars: 1500, reports: 10 } });
    // this person asks something; somebody else asks more
    const ask = (ip, text) => worker.fetch(new Request("https://domi.dominares.org/api/chat", { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": ip }, body: JSON.stringify({ messages: [{ role: "user", content: text }] }) }), e, { waitUntil() {} }).then((r) => r.text());
    await ask("203.0.113.9", "hey there");
    for (let i = 0; i < 3; i++) await ask("198.51.100.7", `hello ${i}`);
    const mine = await (await seen(e)).json();
    const theirs = await (await seen(e, { "cf-connecting-ip": "198.51.100.7" })).json();
    expect(mine.you.today.usd).toBeGreaterThan(0);
    expect(theirs.you.today.usd).toBeGreaterThan(mine.you.today.usd);
    expect(theirs.you.idToday).not.toBe(mine.you.idToday);
    const day = await e.BUDGET.get(pacificDate()).status();
    expect(mine.you.today.usd).toBeLessThan(day.spent);
    // no budget oracle: nothing of the day's totals, the cap or what is left
    const all = JSON.stringify(mine);
    for (const word of ['"spent"', '"left"', '"cap"', '"reserved"', "byFeature", '"calls"', String(day.spent)]) expect(all, word).not.toContain(word);
    expect(all).not.toContain("198.51.100.7");
    expect(all).not.toContain(theirs.you.idToday);
    expect(all).not.toContain(salt);
    // IPv6 is counted by its /64
    const v6 = await (await seen(e, { "cf-connecting-ip": "2001:db8:abcd:12::7" })).json();
    expect(v6.you).toMatchObject({ address: "2001:db8:abcd:12::7", countedAs: "2001:db8:abcd:12::/64", networks: 2 });
  });

  it("says which request fields were read and which were only present: the browser's details are never in the answer", async () => {
    const e = env();
    const j = await (await seen(e, { referer: "https://example.com/secret-page", cookie: "session=abc123" }, { latitude: "36.7378", longitude: "-119.7871", city: "Fresno", regionCode: "CA", country: "US", timezone: "America/Los_Angeles" })).json();
    expect(j.request.ignored).toEqual([{ name: "user-agent", sent: true }, { name: "accept-language", sent: true }, { name: "referer", sent: true }, { name: "cookie", sent: true }]);
    expect(j.request.queryString).toBe(false);
    expect(j.place).toMatchObject({ attached: true, used: false });
    const all = JSON.stringify(j);
    for (const secret of ["TestBrowser", "iPhone", "es-MX", "secret-page", "abc123", "Fresno", "36.7", "119.7"]) expect(all, secret).not.toContain(secret);
    const bare = await (await worker.fetch(new Request("https://domi.dominares.org/api/seen?x=1"), e, {})).json();
    expect(bare.request.ignored.every((h) => h.sent === false)).toBe(true);
    expect(bare.request.queryString).toBe(true);
    expect(bare.place.attached).toBe(false);
    // no line of the Worker reads those headers' values: the only mention of each is the list of ignored ones
    const dir = new URL("../../src/", import.meta.url);
    const files = [...readdirSync(dir), ...readdirSync(new URL("tools/", dir)).map((n) => `tools/${n}`)].filter((n) => n.endsWith(".js"));
    for (const name of files) {
      const src = readFileSync(new URL(name, dir), "utf8");
      expect(src, name).not.toMatch(/headers\.get\(\s*["'](user-agent|accept-language|referer|cookie)["']/i);
    }
    expect(IGNORED_HEADERS).toEqual(["user-agent", "accept-language", "referer", "cookie"]);
  });

  it("the headers it reports are the ones every response really carries", async () => {
    const e = env();
    const res = await seen(e);
    const j = await res.json();
    for (const [name, value] of Object.entries(j.headers)) expect(res.headers.get(name), name).toBe(value);
    expect(j.headers["referrer-policy"]).toBe("no-referrer");
    expect(j.headers["permissions-policy"]).toContain("geolocation=()");
    expect(j.headers["content-security-policy"]).toContain("default-src 'self'");
    expect(j.headers["content-security-policy"]).not.toMatch(/https?:/);
  });

  it("every lifetime in the kept list is the constant the code runs on", async () => {
    const kept = keptList();
    const secs = (re) => kept.find((k) => re.test(k.what)).seconds;
    expect(secs(/today's share/)).toBe(PERSON_KEEP_MS / 1000);
    expect(secs(/random salt/)).toBe(PERSON_KEEP_MS / 1000);
    expect(PERSON_KEEP_MS).toBe(30 * 3600 * 1000);
    expect(secs(/crashed/)).toBe(RESERVATION_KEEP_MS / 1000);
    expect(secs(/Fingerprints/)).toBe(PROOF_TTL_MS / 1000);
    expect(secs(/A report/)).toBe(REPORT_KEEP_S);
    expect(secs(/daily brief/)).toBe(BRIEF_TTL_MS / 1000);
    expect(secs(/rate limits/)).toBe(LIMITER_WINDOW_S);
    expect(secs(/Your messages/)).toBe(0);
    expect(secs(/chat history/)).toBe(0);
    // the rate limiters' window in wrangler.jsonc, in every environment
    const wrangler = readFileSync(new URL("../../wrangler.jsonc", import.meta.url), "utf8");
    const periods = [...wrangler.matchAll(/"period":\s*(\d+)/g)].map((m) => Number(m[1]));
    expect(periods.length).toBe(12);
    expect(new Set(periods)).toEqual(new Set([LIMITER_WINDOW_S]));
    // nothing in src/ keeps a fetched page in the edge cache longer than the list says, and no request that
    // carries a person's words is kept at all. Every call that asks a public source is read here, in every
    // file of src/ (the Study page's Cite tool lives outside src/tools and was once missed).
    const root = new URL("../../src/", import.meta.url);
    const files = (dir = "") => readdirSync(new URL(dir, root), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(`${dir}${e.name}/`) : e.name.endsWith(".js") ? [`${dir}${e.name}`] : []));
    // The only cached requests whose address is built from a variable: each names a public page or feed, never a person's words.
    const PUBLIC_NAMES = ["encodeURIComponent(top.key)", "encodeURIComponent(portalTitle(d))", "encodeURIComponent(h.title)"];
    let ttls = 0;
    let asks = 0;
    for (const name of files()) {
      const src = readFileSync(new URL(name, root), "utf8");
      for (const m of src.matchAll(/\bttl(?::| =)\s*(\d+)/g)) { ttls++; expect(Number(m[1]), `${name}: ${m[0]}`).toBeLessThanOrEqual(EDGE_CACHE_MAX_S); }
      if (name === "tools/fetch.js") continue; // the helpers themselves
      for (const line of src.split("\n").filter((l) => /\bget(Json|Text|Source)\(/.test(l))) {
        asks++;
        const where = `${name}: ${line.trim().slice(0, 90)}`;
        expect(line, where).toMatch(/\bttl: /); // every call says how long, on its own line
        const typed = /encodeURIComponent\(/.test(line) && !PUBLIC_NAMES.some((n) => line.includes(n));
        if (typed || !name.startsWith("tools/")) expect(line, where).toMatch(/\bttl: (0\b|q \? 0 :)/);
      }
    }
    expect(asks).toBeGreaterThan(18);
    const study = readFileSync(new URL("study.js", root), "utf8");
    expect(study.match(/\bget(Json|Text|Source)\(/g)).toHaveLength(2);
    expect(study).not.toMatch(/ttl: [1-9]/);
    expect(ttls).toBeGreaterThan(8);
    // (The backup engine's rows are there only where there is one: home.test.js.)
    expect((await (await seen(env())).json()).kept).toEqual(keptList({ backup: false }));
  });

  it("the page is served like the others, loads only its own script, and has a box for every part of the answer", async () => {
    const e = env();
    const res = await worker.fetch(new Request("https://domi.dominares.org/private", { headers: { accept: "text/html" } }), e, {});
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toMatch(/<script type="module" src="\/js\/private\.js\?v=2" integrity="sha384-[A-Za-z0-9+/=]{64}"><\/script>/);
    expect(html).toContain('<link rel="canonical" href="https://domi.dominares.org/private">');
    const js = readFileSync(new URL("js/private.js", PUBLIC), "utf8");
    for (const id of ["you", "read", "ignored", "place", "query", "headers", "kept"]) {
      expect(html, id).toContain(`id="${id}"`);
      expect(js, id).toContain(`$("${id}")`);
    }
    expect(js).not.toMatch(/innerHTML|insertAdjacentHTML|document\.write/);
    expect(js).toContain('fetch("/api/seen"');
    expect(readFileSync(new URL("privacy.html", PUBLIC), "utf8")).toContain('href="/private"');
    // what it must not promise
    const t = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    expect(t).toMatch(/Cloudflare sees the address you connect from/);
    expect(t).toMatch(/the ask box on dominares\.org and version 1\.1\.0 of the iPhone app/);
  });

  it("howLong says the lifetimes the way people do", async () => {
    const { howLong } = await import("../../public/js/private.js");
    expect([0, -1, 60, 120, 300, 7200, 108000, 86400, 2592000].map(howLong)).toEqual(["Not kept", "Kept (no person in it)", "1 minute", "2 minutes", "5 minutes", "2 hours", "30 hours", "1 day", "30 days"]);
  });
});

describe("the Worker's entry module", () => {
  it("exports only its handler and its Durable Object class (anything else stops the Worker from starting)", () => {
    expect(Object.keys(entry).sort()).toEqual(["Budget", "default"]);
    expect(typeof entry.default.fetch).toBe("function");
  });
});

describe("/privacy says what this build does, and no more", () => {
  const text = (name) => readFileSync(new URL(`${name}.html`, PUBLIC), "utf8").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

  it("each promise is the one the code keeps", () => {
    const t = text("privacy");
    // location only on a tap (src/tools/weather.js, src/brief.js)
    expect(t).toMatch(/Domi does not use where you are unless you tap Use my rough area/);
    expect(t).toMatch(/the daily brief shows the weather for San Diego/);
    // the question behind the # (src/question.js, public/js/app.js), with the two doors that are not clean yet
    expect(t).toMatch(/carry a question behind the #/);
    expect(t).toMatch(/the ask box on dominares\.org, and version 1\.1\.0 of the iPhone app/);
    // ids (src/budget.js)
    expect(t).toMatch(/never under the address itself/);
    expect(t).toMatch(/made new for each day, kept only with that day's counts and deleted with them/);
    expect(t).toMatch(/During the day itself, the salt sits next to the counts/);
    // what can't be promised
    expect(t).toMatch(/Cloudflare sees the address you connect from/);
    // sources (src/tools/caroads.js, src/tools/lookup.js)
    expect(t).toMatch(/Caltrans \(highway conditions and chain controls\) and the California Highway Patrol \(traffic incidents\)/);
    expect(t).toMatch(/the search words go to Wikipedia/);
    expect(t).toMatch(/no referrer/);
    expect(t).toContain("What Domi sees");
  });

  it("it does not claim more than is true: no 'anonymous', no 'cannot be traced', no 'we never see your address'", () => {
    for (const name of ["privacy", "private", "index", "terms", "study"]) {
      const t = text(name);
      expect(t, name).not.toMatch(/\banonymous\b|untraceable|can(no|')t be traced|never sees? your (IP )?address|zero[- ]knowledge|end[- ]to[- ]end/i);
    }
    // web search is said only the way it is built (through our own search server, which asks Brave): see
    // test/integration/search.test.js. Nothing promises more than that.
    for (const name of ["index", "private", "privacy", "terms"]) expect(text(name), name).not.toMatch(/searches the whole web|Brave never|never (?:sees|gets) your (?:search|words)/i);
  });

  it("the home page says what is new, and only what is built", () => {
    const t = text("index");
    expect(t).toMatch(/Live answers with their sources shown\. See what Domi sees ?\. Free, no account/);
    const html = readFileSync(new URL("index.html", PUBLIC), "utf8");
    expect(html).toContain('<a href="/private">See what Domi sees</a>');
    expect(html).toContain("Answers checked against live news, weather and every California highway");
    expect(text("terms")).toMatch(/when it says nothing live was checked, the answer is from the AI model's memory/);
  });
});
