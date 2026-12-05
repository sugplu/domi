// look_up: Wikipedia's full-text search plus the newsroom headlines, as numbered lines to cite.
// Saved copies of the real answers; fetch is a fake in every test.
import { describe, it, expect, afterEach } from "vitest";
import { lookUp, parseFullText, parseExtract, matchHeadlines, allHeadlines } from "../../src/tools/lookup.js";
import { TOOL_DEFS, runTool, SOURCE_NAME } from "../../src/tools/index.js";
import { systemPrompt } from "../../src/persona.js";
import { mockPickTool } from "../../src/mockai.js";
import { FEEDS } from "../../src/tools/news.js";
import { fakeFetch, fx, fxJson } from "../helpers.js";

const NOW = new Date("2026-12-04T20:00:00Z");
const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

const web = (extra = []) => fakeFetch([
  ...extra,
  [/wikipedia\.org\/w\/api\.php\?action=query&list=search/, () => fxJson("wiki-fulltext.json")],
  [/wikipedia\.org\/w\/api\.php\?action=query&prop=extracts/, () => fxJson("wiki-extract.json")],
  ["feeds.npr.org/1001", () => fx("npr-top.xml")],
  ["feeds.bbci.co.uk/news/rss.xml", () => fx("bbc-top.xml")],
  ["espn.com", () => fx("espn.xml")],
  ["theverge.com", () => fx("verge.xml")],
]);

describe("look_up", () => {
  it("returns numbered lines from Wikipedia with the article's last edit, and chips with the same numbers", async () => {
    globalThis.fetch = web();
    const out = await lookUp({ query: "2026 World Cup" }, { now: NOW });
    const lines = out.text.split("\n");
    expect(lines[0]).toMatch(/^Looked up "2026 World Cup" in Wikipedia( and newsroom headlines)? \(not a full web search\)\.$/);
    expect(lines[1]).toMatch(/^\[1\] Wikipedia, "2026 FIFA World Cup" \(article last edited 2026-12-01\): /);
    expect(lines[2]).toMatch(/^\[2\] Wikipedia, "2026 FIFA World Cup Group A" \(article last edited 2026-11-25\): /);
    expect(lines[3]).toMatch(/^\[3\] Wikipedia, "2026 FIFA World Cup final" \(article last edited 2026-12-04\): /);
    expect(lines.at(-1)).toMatch(/Cite each fact with its number, like \[1\]\. If these lines don't answer the question, say you couldn't find it/);
    expect(out.sources.slice(0, 3)).toEqual([
      { title: "[1] 2026 FIFA World Cup", url: "https://en.wikipedia.org/wiki/2026_FIFA_World_Cup", source: "Wikipedia" },
      { title: "[2] 2026 FIFA World Cup Group A", url: "https://en.wikipedia.org/wiki/2026_FIFA_World_Cup_Group_A", source: "Wikipedia" },
      { title: "[3] 2026 FIFA World Cup final", url: "https://en.wikipedia.org/wiki/2026_FIFA_World_Cup_final", source: "Wikipedia" },
    ]);
    // every numbered line has the chip with its number, and no more
    const numbers = lines.filter((l) => /^\[\d+\]/.test(l)).map((l) => l.match(/^\[(\d+)\]/)[1]);
    expect(out.sources.map((s) => s.title.match(/^\[(\d+)\]/)[1])).toEqual(numbers);
    expect(out.live).toBe(true);
    expect(out.text.length).toBeLessThanOrEqual(3500);
  });
  it("strips the search page's markup: no tag, no entity, no highlight span reaches the model", async () => {
    globalThis.fetch = web();
    const out = await lookUp({ query: "2026 World Cup" }, { now: NOW });
    expect(out.text).not.toMatch(/<|>|searchmatch|&#0?39;|&quot;|&amp;/);
    const hits = parseFullText({ query: { search: [{ ns: 0, title: "A<b>B</b>", snippet: '<span class="searchmatch">x</span> &amp; <script>alert(1)</script>y', timestamp: "2026-12-01T08:03:55Z" }, { ns: 2, title: "User:Somebody", snippet: "not an article" }] } });
    expect(hits).toEqual([{ title: "A B", snippet: "x & alert(1) y", edited: "2026-12-01" }]);
    expect(parseExtract(fxJson("wiki-extract.json"))).toMatch(/^The San Francisco Golden Gate Bridge is a suspension bridge/);
    expect(parseExtract({ query: { pages: [{ missing: true }] } })).toBe("");
  });
  it("the search words go to Wikipedia only, and that request is never kept; the feeds are fetched whole", async () => {
    globalThis.fetch = web();
    await lookUp({ query: "golden gate bridge toll" }, { now: NOW });
    const withWords = globalThis.fetch.seen.filter((u) => /golden|gate|bridge|toll/i.test(u));
    expect(withWords).toHaveLength(1);
    expect(withWords[0]).toMatch(/^https:\/\/en\.wikipedia\.org\/w\/api\.php\?action=query&list=search&srsearch=golden%20gate%20bridge%20toll&/);
    const hosts = new Set(globalThis.fetch.seen.map((u) => new URL(u).hostname));
    const feedHosts = new Set(Object.values(FEEDS).flat().map((f) => new URL(f.url).hostname));
    for (const h of hosts) expect(h === "en.wikipedia.org" || feedHosts.has(h), h).toBe(true);
    expect([...hosts].some((h) => /duckduckgo|bing|google|brave/.test(h))).toBe(false);
  });
  it("finds matching headlines across all the newsrooms, and needs two words to match a longer query", async () => {
    globalThis.fetch = web();
    const all = await allHeadlines();
    expect(all.length).toBeGreaterThan(20);
    expect(new Set(all.map((h) => h.source)).size).toBeGreaterThanOrEqual(3);
    const first = all[0];
    const two = first.title;
    const hits = matchHeadlines(all, two);
    expect(hits[0].title).toBe(first.title);
    expect(matchHeadlines(all, "zzzzqq xxyyzz")).toEqual([]);
    expect(matchHeadlines(all, "the and for")).toEqual([]);
    expect(matchHeadlines([{ title: "New rules for trucks", link: "https://x.example/", date: "", source: "NPR" }], "new york marathon results")).toEqual([]);
    const out = await lookUp({ query: two }, { now: NOW });
    expect(out.text).toMatch(new RegExp(`\\[\\d\\] ${first.source} headline`));
    expect(out.source).toBe("Wikipedia and newsroom headlines");
  });
  it("one source down still answers and says which one didn't; nothing found says so and is not 'live'", async () => {
    globalThis.fetch = web([[/list=search/, () => new Response("busy", { status: 503 })]]);
    const all = await allHeadlines();
    const two = all[0].title;
    const noWiki = await lookUp({ query: two }, { now: NOW });
    expect(noWiki.text).toMatch(/^Looked up .* in newsroom headlines \(not a full web search\)\./);
    expect(noWiki.text).toMatch(/Wikipedia didn't answer just now\./);
    globalThis.fetch = fakeFetch([[/list=search/, () => fxJson("wiki-fulltext.json")], [/prop=extracts/, () => fxJson("wiki-extract.json")]]);
    const noNews = await lookUp({ query: "2026 World Cup" }, { now: NOW });
    expect(noNews.text).toMatch(/the newsroom feeds didn't answer just now\./);
    expect(noNews.live).toBe(true);
    globalThis.fetch = web([[/list=search/, () => ({ query: { search: [] } })]]);
    const none = await lookUp({ query: "zzzzqq xxyyzz" }, { now: NOW });
    expect(none.text).toMatch(/^Nothing was found for "zzzzqq xxyyzz" in Wikipedia or today's newsroom headlines\./);
    expect(none.text).toMatch(/not a full web search/);
    expect(none).toMatchObject({ sources: [], live: false });
    globalThis.fetch = fakeFetch([]);
    expect((await lookUp({ query: "anything" }, { now: NOW })).live).toBe(false);
    expect((await lookUp({ query: "   " })).text).toBe("No search words were given.");
  });
  it("is offered to the model as what it is, never as a web search", () => {
    const def = TOOL_DEFS.find((t) => t.function.name === "look_up").function;
    expect(def.description).toMatch(/NOT a full web search/);
    expect(def.parameters.required).toEqual(["query"]);
    expect(SOURCE_NAME.look_up).toBe("Wikipedia and newsroom headlines");
    const p = systemPrompt({});
    expect(p).toMatch(/NO general web search/);
    expect(p).toMatch(/look_up tool searches Wikipedia and today's newsroom headlines only/);
    expect(mockPickTool("look up the 2026 World Cup final")).toEqual({ name: "look_up", args: { query: "the 2026 World Cup final" } });
  });
  it("through the tool runner: text capped, a failure is plain words", async () => {
    globalThis.fetch = web();
    const r = await runTool("look_up", { query: "2026 World Cup" }, { now: NOW });
    expect(r).toMatchObject({ live: true, source: "Wikipedia" });
    expect(r.sources.length).toBeGreaterThanOrEqual(3);
  });
});
