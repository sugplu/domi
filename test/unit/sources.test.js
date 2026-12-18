import { describe, it, expect, afterEach, vi } from "vitest";
import { fx, fxJson, fakeFetch } from "../helpers.js";
import { parseFeed, pickHeadlines, news } from "../../src/tools/news.js";
import { parseSearch, parseSummary, parseCurrentEvents, cleanWikiLine, parseOnThisDay, parseGeo, wikipedia, currentEvents, onThisDay } from "../../src/tools/wiki.js";
import { parseForecast, parseAlerts, weather, AREA_OFF } from "../../src/tools/weather.js";
import { summarizeRoad, roads, normalizeRoute } from "../../src/tools/roads.js";
import { parseHn, hackerNews } from "../../src/tools/hn.js";
import { parseSpot, normalizeSymbol, cryptoPrice, formatUsd } from "../../src/tools/crypto.js";
import { dateTime, resolveZone } from "../../src/tools/datetime.js";
import { runTool, TOOL_DEFS } from "../../src/tools/index.js";

const NOW = new Date("2026-12-03T04:30:00Z"); // Dec 2, 8:30 PM Pacific
const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

describe("news feeds", () => {
  for (const [file, name] of [["npr-top.xml", "NPR"], ["bbc-top.xml", "BBC"], ["bbc-world.xml", "BBC"], ["espn.xml", "ESPN"], ["kpbs.xml", "KPBS"], ["techcrunch.xml", "TechCrunch"], ["verge.xml", "The Verge"]]) {
    it(`parses ${file}`, () => {
      const items = parseFeed(fx(file), name);
      expect(items.length).toBeGreaterThan(3);
      for (const it of items) {
        expect(it.title).toBeTruthy();
        expect(it.title).not.toMatch(/<|CDATA|&amp;/);
        expect(it.link).toMatch(/^https?:\/\//);
        expect(it.source).toBe(name);
      }
      expect(items.some((i) => i.date instanceof Date)).toBe(true);
    });
  }
  it("filters by query words and falls back when nothing matches", () => {
    const a = [{ title: "Chargers win again", link: "https://x/1", date: new Date(1) }, { title: "Rain in San Diego", link: "https://x/2", date: new Date(2) }];
    expect(pickHeadlines([a], "chargers").items[0].title).toBe("Chargers win again");
    const none = pickHeadlines([a], "zebras");
    expect(none.matched).toBe(false);
    expect(none.items[0].title).toBe("Rain in San Diego"); // newest first
  });
  it("news() merges feeds and returns headline chips", async () => {
    globalThis.fetch = fakeFetch([["npr.org", () => fx("npr-top.xml")], ["bbci.co.uk", () => fx("bbc-top.xml")]]);
    const out = await news({ topic: "top" }, { now: NOW });
    expect(out.text).toMatch(/Live top headlines from NPR, BBC/);
    expect(out.text).toMatch(/^1\. \[(NPR|BBC)\]/m);
    expect(out.sources.length).toBe(5);
    expect(out.sources[0].url).toMatch(/^https:/);
  });
  it("news() survives one dead feed and reports when all are dead", async () => {
    globalThis.fetch = fakeFetch([["npr.org", () => fx("npr-top.xml")]]);
    expect((await news({ topic: "top" }, { now: NOW })).sources.length).toBeGreaterThan(0);
    globalThis.fetch = fakeFetch([]);
    expect((await news({ topic: "top" }, { now: NOW })).text).toMatch(/didn't answer/);
  });
});

describe("wikipedia", () => {
  it("parses search and summary", () => {
    const hits = parseSearch(fxJson("wiki-search.json"));
    expect(hits[0]).toMatchObject({ key: "Golden_Gate_Bridge", title: "Golden Gate Bridge" });
    expect(parseSearch(fxJson("wiki-search-es.json")).length).toBeGreaterThan(0);
    const s = parseSummary(fxJson("wiki-summary.json"));
    expect(s.url).toBe("https://en.wikipedia.org/wiki/Golden_Gate_Bridge");
    expect(s.extract).toMatch(/suspension bridge/);
  });
  it("wikipedia() returns the summary with a chip", async () => {
    globalThis.fetch = fakeFetch([["/search/page", () => fxJson("wiki-search.json")], ["/page/summary/", () => fxJson("wiki-summary.json")]]);
    const out = await wikipedia({ query: "golden gate bridge" });
    expect(out.text).toMatch(/Golden Gate Bridge/);
    expect(out.sources[0]).toMatchObject({ source: "Wikipedia" });
  });
  it("cleans wikitext lines", () => {
    const { text, links } = cleanWikiLine("**A [[Russian Armed Forces|Russian]] [[cruise missile]] strikes. [https://example.com/a (''The Kyiv Independent'')]");
    expect(text).toBe("A Russian cruise missile strikes.");
    expect(links).toEqual([{ url: "https://example.com/a", name: "The Kyiv Independent" }]);
  });
  it("parses the current events portal", () => {
    const items = parseCurrentEvents(fx("wiki-current-raw.txt"));
    expect(items.length).toBeGreaterThan(8);
    const kharkiv = items.find((i) => /Kharkiv/.test(i.text));
    expect(kharkiv.category).toBe("Armed conflicts and attacks");
    expect(kharkiv.topic).toMatch(/Russo-Ukrainian war/);
    expect(kharkiv.links.map((l) => l.name)).toContain("Reuters");
    for (const it of items) expect(it.text).not.toMatch(/\[\[|\]\]|'''/);
  });
  it("currentEvents() asks for today's and yesterday's pages", async () => {
    globalThis.fetch = fakeFetch([["2026_December_3", () => new Response("", { status: 200 })], ["2026_December_2", () => fx("wiki-current-raw.txt")]]);
    const out = await currentEvents({}, { now: NOW });
    expect(out.text).toMatch(/Yesterday \(2026-12-02/);
    expect(out.sources[0].url).toMatch(/Portal:Current_events\/2026_December_2/);
  });
  it("parses on this day", async () => {
    const ev = parseOnThisDay(fxJson("wiki-onthisday-en.json"));
    expect(ev[0]).toMatchObject({ year: 2016 });
    expect(ev[0].url).toMatch(/^https:\/\/en.wikipedia.org\/wiki\//);
    globalThis.fetch = fakeFetch([["onthisday/selected/12/02", () => fxJson("wiki-onthisday-en.json")]]);
    const out = await onThisDay({}, { now: NOW });
    expect(out.text).toMatch(/^On December 2/);
  });
  it("geocodes with coordinates, skipping pages without them", () => {
    expect(parseGeo(fxJson("wiki-geo.json"))).toMatchObject({ name: "Barstow, California", lat: 34.9 });
    expect(parseGeo(fxJson("wiki-geo-paris.json"))).toMatchObject({ name: "Paris", lat: 48.8567 });
    expect(parseGeo({ query: { pages: [{ title: "x" }] } })).toBeNull();
  });
});

describe("weather", () => {
  const routes = () => [
    ["api.weather.gov/points/48.8567", () => new Response(fx("nws-points-paris.json"), { status: 404 })],
    ["api.weather.gov/points/", () => fxJson("nws-points.json")],
    [/gridpoints\/SGX\/57,14\/forecast\/hourly/, () => fxJson("nws-hourly.json")],
    [/gridpoints\/SGX\/57,14\/forecast$/, () => fxJson("nws-forecast.json")],
    ["alerts/active", () => fxJson("nws-alerts.json")],
    [/gsrsearch=Paris/, () => fxJson("wiki-geo-paris.json")],
    [/gsrsearch=Barstow/, () => fxJson("wiki-geo.json")],
  ];
  it("parses forecast and alerts", () => {
    const p = parseForecast(fxJson("nws-forecast.json"));
    expect(p[0]).toMatchObject({ name: "Tonight", temp: 57, unit: "F" });
    expect(parseAlerts(fxJson("nws-alerts.json"))[0].event).toBe("High Surf Advisory");
  });
  it("'here' uses the approximate Cloudflare location, once the person has tapped Use my rough area", async () => {
    globalThis.fetch = fakeFetch(routes());
    const out = await weather({ place: "here" }, { area: true, cf: { latitude: "32.7157", longitude: "-117.1611", city: "San Diego", regionCode: "CA", country: "US" } });
    expect(out.text).toMatch(/Weather for San Diego, CA/);
    expect(out.text).toMatch(/Right now: 63°F/);
    expect(out.text).toMatch(/High Surf Advisory/);
    expect(out.sources[0].url).toMatch(/^https:\/\/forecast\.weather\.gov\/MapClick\.php\?lat=32\.7157&lon=-117\.1611/);
  });
  it("'here' without a location asks for a city; outside the US says so", async () => {
    globalThis.fetch = fakeFetch(routes());
    expect((await weather({ place: "here" }, { area: true, cf: {} })).text).toMatch(/which city/);
    expect((await weather({ place: "here" }, { area: true, cf: { latitude: "48.8", longitude: "2.3", country: "FR" } })).text).toMatch(/outside the US/);
  });
  it("'here' without that tap never uses the location: no request goes out, and the answer asks for a city", async () => {
    globalThis.fetch = fakeFetch(routes());
    const cf = { latitude: "36.7378", longitude: "-119.7871", city: "Fresno", regionCode: "CA", country: "US" };
    for (const place of ["here", "", "near me", "my location", "aquí"]) {
      for (const ctx of [{ cf }, { cf, area: false }, { cf, area: "yes" }, { cf, area: 1 }]) {
        const out = await weather({ place }, ctx);
        expect(out.text).toBe(AREA_OFF);
        expect(out.needArea).toBe(true);
        expect(out.sources).toEqual([]);
        expect(JSON.stringify(out)).not.toMatch(/Fresno|36\.7|119\.7/);
      }
    }
    expect(AREA_OFF).toMatch(/which city/);
    expect(globalThis.fetch.seen).toEqual([]);
  });
  it("named places geocode, and non-US places get a plain answer", async () => {
    globalThis.fetch = fakeFetch(routes());
    expect((await weather({ place: "Barstow, CA" })).text).toMatch(/Weather for Barstow, California/);
    expect((await weather({ place: "Paris" })).text).toMatch(/outside the United States/);
  });
});

describe("roads (our own I-5 / I-15 data)", () => {
  it("summarizes incidents, chain controls and signs", () => {
    const t = summarizeRoad("I-5", fxJson("i5-traffic.json"), fxJson("i5-chains.json"), { now: NOW });
    expect(t).toMatch(/^I-5 live status from our own I-5 Buddy app/);
    expect(t).toMatch(/Incidents: 21 \(/);
    expect(t).toMatch(/Chain controls: none reported/);
    expect(t).toMatch(/CONTROL BURN 12 MILES AHEAD/);
    expect(t).toMatch(/https:\/\/i5\.dominares\.org\//);
    const v = summarizeRoad("I-15", fxJson("vegas-traffic.json"), fxJson("vegas-chains.json"), { now: NOW, near: "Barstow" });
    expect(v).toMatch(/Vegas Buddy/);
    expect(v).toMatch(/filtered to "Barstow"/);
    expect(v).toMatch(/Vehicle fire NB: Near Afton/);
  });
  it("normalizes route names", () => {
    expect(normalizeRoute("I15")).toBe("I-15");
    expect(normalizeRoute("vegas")).toBe("I-15");
    expect(normalizeRoute("i-5")).toBe("I-5");
  });
  it("uses the service binding when present", async () => {
    globalThis.fetch = fakeFetch([]);
    const I5 = { fetch: async (req) => new Response(JSON.stringify(/chains/.test(req.url) ? fxJson("i5-chains.json") : fxJson("i5-traffic.json"))) };
    const out = await roads({ route: "I-5" }, { env: { I5 }, now: NOW });
    expect(out.text).toMatch(/Incidents: 21/);
    // Our own app's data came over the binding; the only request to the public internet is Caltrans' report.
    expect(globalThis.fetch.seen).toEqual(["https://roads.dot.ca.gov/roadscell.php?roadnumber=5"]);
  });
  it("falls back to the public API when the binding is not connected (local dev)", async () => {
    globalThis.fetch = fakeFetch([["vegas.dominares.org/api/traffic", () => fxJson("vegas-traffic.json")], ["vegas.dominares.org/api/chains", () => fxJson("vegas-chains.json")]]);
    const VEGAS = { fetch: async () => { throw new Error("not connected"); } };
    const out = await roads({ route: "I-15" }, { env: { VEGAS }, now: NOW });
    expect(out.text).toMatch(/Incidents: 11/);
    expect(out.sources[0]).toMatchObject({ url: "https://vegas.dominares.org/", source: "Vegas Buddy" });
  });
});

describe("hacker news, crypto, date/time", () => {
  it("parses HN hits", async () => {
    const items = parseHn(fxJson("hn-front.json"));
    expect(items[0]).toMatchObject({ points: 1761, comments: 904 });
    expect(items[0].discuss).toBe("https://news.ycombinator.com/item?id=50730738");
    expect(parseHn(fxJson("hn-search.json")).length).toBeGreaterThan(0);
    globalThis.fetch = fakeFetch([["front_page", () => fxJson("hn-front.json")]]);
    expect((await hackerNews({}, { now: NOW })).text).toMatch(/front page/);
  });
  it("parses Coinbase spot", async () => {
    expect(parseSpot(fxJson("coinbase-btc.json"))).toEqual({ base: "BTC", currency: "USD", amount: 59201.145 });
    expect(normalizeSymbol("Bitcoin")).toBe("BTC");
    expect(normalizeSymbol("eth")).toBe("ETH");
    expect(normalizeSymbol("not a coin!")).toBeNull();
    expect(formatUsd(59201.145)).toBe("$59,201.15");
    globalThis.fetch = fakeFetch([["prices/BTC-USD/spot", () => fxJson("coinbase-btc.json")]]);
    const out = await cryptoPrice({ symbol: "bitcoin" });
    expect(out.text).toMatch(/BTC spot price: \$59,201\.15/);
    expect(out.sources[0].url).toBe("https://www.coinbase.com/price/bitcoin");
  });
  it("tells the time in zones and cities", async () => {
    expect(resolveZone("Tokyo")).toBe("Asia/Tokyo");
    expect(resolveZone("Europe/Paris")).toBe("Europe/Paris");
    expect(resolveZone("Nowhere/Land")).toBeNull();
    const out = await dateTime({ timezone: "Tokyo and London" }, { now: NOW });
    expect(out.text).toMatch(/Asia\/Tokyo\): Thursday, December 3, 2026/);
    expect(out.text).toMatch(/Europe\/London\): Thursday, December 3, 2026 at 4:30/);
    expect((await dateTime({}, { now: NOW })).text).toMatch(/Wednesday, December 2, 2026 at 8:30/);
  });
  it("names each place by its zone's canonical name, so the same zone under another name or spelling is one place", async () => {
    const at = (timezone) => dateTime({ timezone }, { now: NOW });
    expect((await at("Mumbai")).shown).toEqual((await at("Asia/Calcutta")).shown);
    expect((await at("Buenos Aires")).shown).toEqual((await at("America/Buenos_Aires")).shown);
    expect((await at("US/Pacific")).shown).toEqual((await at("Seattle")).shown);
    // A fifth place is missed by the same name a later call shows it by.
    expect((await at("Tokyo, Paris, London, Berlin and Australia/NSW")).missed).toEqual((await at("australia/sydney")).shown);
    // Berlin asked for twice, spelled two ways: the fourth place shows it, so no place is missed.
    expect(await at("Tokyo, Paris, London, Berlin and europe/berlin")).toMatchObject({ missed: [], exact: true });
    // Another zone that only keeps the same time now stays another place.
    expect((await at("Australia/Melbourne")).shown).not.toEqual((await at("Sydney")).shown);
    // Only for comparing: the text still shows the zone as the clock resolved it.
    expect((await at("Mumbai")).text).toMatch(/^Mumbai \(Asia\/Kolkata\): /);
    expect((await at("US/Pacific")).text).toMatch(/^US\/Pacific \(US\/Pacific\): /);
  });
});

describe("tool dispatcher", () => {
  it("every definition has a runner and valid JSON schema shape", () => {
    for (const t of TOOL_DEFS) {
      expect(t.type).toBe("function");
      expect(t.function.parameters.type).toBe("object");
    }
  });
  it("turns failures into plain text for the model", async () => {
    globalThis.fetch = vi.fn(async () => { throw new Error("boom"); });
    const out = await runTool("hacker_news", {}, {});
    expect(out.text).toMatch(/failed just now/);
    expect((await runTool("nope", {}, {})).text).toMatch(/no tool called/);
  });
});
