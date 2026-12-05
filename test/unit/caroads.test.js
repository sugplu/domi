// California roads from Caltrans and CHP: the parsers against saved copies of the real feeds (cut down; every
// dispatch note and the one person's name in them replaced by a marker), the size limits, and what the roads
// tool answers when a source is down. No live feed is ever asked here: fetch is a fake in every test.
import { describe, it, expect, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import {
  parseHighways, routeLabel, parseConditions, parseCaltransTime, conditionLines, parseChp, parseChpTime, chpKind, chpOnRoute,
  readChpFile, chpNewestTime, chpIsStale, CHP_STALE_MS,
  parseChains, chainLines, kmBetween, CONDITIONS_MAX_BYTES, CHP_MAX_BYTES, CHAINS_MAX_BYTES, CHAIN_LEVELS,
} from "../../src/tools/caroads.js";
import { roads, normalizeRoute } from "../../src/tools/roads.js";
import { getText, getSource, SourceError, MAX_SOURCE_BYTES, pacificToDate } from "../../src/tools/fetch.js";
import { TOOL_DEFS, runTool } from "../../src/tools/index.js";
import { fakeFetch, fx, fxJson } from "../helpers.js";

const NOW = new Date("2026-12-05T00:10:00Z"); // 4:10 PM Pacific, Dec 4: minutes after the copies were saved
const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

const html = (name) => () => new Response(fx(name), { headers: { "content-type": "text/html" } });
// CHP's server stamps its file with the time it was written: four minutes before NOW in the saved copy.
const CHP_STAMP = "Sat, 05 Dec 2026 00:06:00 GMT";
const xml = (name, stamp = CHP_STAMP) => () => new Response(fx(name), { headers: { "content-type": "text/xml", ...(stamp ? { "last-modified": stamp } : {}) } });
const feeds = (extra = []) => fakeFetch([
  ...extra,
  [/roadscell\.php\?roadnumber=80$/, html("caltrans-80.html")],
  [/roadscell\.php\?roadnumber=5,99,395$/, html("caltrans-5-99-395.html")],
  [/roadscell\.php\?roadnumber=9999$/, html("caltrans-9999.html")],
  ["media.chp.ca.gov/sa_xml/sa.xml", xml("chp-sa.xml")],
  ["quickmap.dot.ca.gov/data/cc.kml", xml("quickmap-cc.kml")],
  ["i5.dominares.org/api/traffic", () => fxJson("i5-traffic.json")],
  ["i5.dominares.org/api/chains", () => fxJson("i5-chains.json")],
]);

describe("which highway a question names", () => {
  it("reads the ways people write a California highway", () => {
    const cases = {
      "US-101": [101], "the 405": [405], "hwy 99": [99], "SR 1": [1], "I80": [80], "I-5": [5], "i 15": [15], "Interstate 8": [8],
      "Highway 395": [395], "CA-78": [78], "route 66": [66], "101": [101], "5, 99 and 395": [5, 99, 395], "I-80 and US-50": [80, 50],
      "PCH": [1], "Pacific Coast Highway": [1], "the Grapevine": [5], "Donner Pass": [80], "Cajon Pass": [15], "Echo Summit": [50],
      "vegas": [15], "la 101": [101], "carretera 94": [94],
    };
    for (const [text, want] of Object.entries(cases)) expect(parseHighways(text), text).toEqual(want);
  });
  it("takes at most three, never a number that can't be a highway, and nothing from words alone", () => {
    expect(parseHighways("I-5, I-80, US-50, SR-99, US-101")).toEqual([5, 80, 50]);
    expect(parseHighways("I-5 and I-5 and the 5")).toEqual([5]);
    for (const none of ["", "chains", "how are the roads", "highway to hell", "I-0", "route 1000", "3235 Arden Way", "about 20 minutes"]) expect(parseHighways(none), none).toEqual([]);
  });
  it("the old bug: a road that is not I-15 is no longer I-5", () => {
    expect(normalizeRoute("US-101")).toBe("");
    expect(normalizeRoute("I-805")).toBe("");
    expect(normalizeRoute("SR-99")).toBe("");
    expect(normalizeRoute("")).toBe("");
    expect(normalizeRoute("I-5")).toBe("I-5");
    expect(normalizeRoute("15")).toBe("I-15");
  });
  it("labels a route the way its signs do", () => {
    expect([routeLabel("I 5", 5), routeLabel("SR 99", 99), routeLabel("US 395", 395), routeLabel("", 12)]).toEqual(["I-5", "SR-99", "US-395", "Highway 12"]);
  });
});

describe("Caltrans highway conditions (a saved copy of roads.dot.ca.gov)", () => {
  it("reads the report time, each highway, each area and each restriction", () => {
    const c = parseConditions(fx("caltrans-5-99-395.html"));
    expect(c.asOf).toBe("2026-12-05T00:06:00.000Z"); // Friday, December 4th, 2026 at 04:06 PM Pacific
    expect(c.unknown).toEqual([]);
    expect(c.routes.map((r) => [r.label, r.number])).toEqual([["I 5", 5], ["SR 99", 99], ["US 395", 395]]);
    const i5 = c.routes[0];
    expect(i5.areas.map((a) => a.area)).toEqual(["SOUTHERN CALIFORNIA", "CENTRAL CALIFORNIA", "NORTHERN CALIFORNIA"]);
    expect(i5.areas[0].items).toHaveLength(2);
    expect(i5.areas[0].items[1]).toBe("Southbound traffic is reduced to 2 lanes at Harbor Blvd /in Anaheim/ at 1527 hrs on 12/4/26 - Due to a traffic collision");
    expect(i5.areas[1].items).toEqual(["No traffic restrictions are reported for this area."]);
    expect(c.routes[1].areas[0].items[0]).toMatch(/connector to eastbound SR 204 \(Kern Co\) is closed - Due to flooding/);
    const i80 = parseConditions(fx("caltrans-80.html")).routes[0];
    expect(i80.areas.map((a) => a.area)).toEqual(["SAN FRANCISCO BAY - SOLANO CO", "NORTHERN CALIFORNIA & SIERRA NEVADA", "BUSINESS 80 - CAPITAL CITY FREEWAY"]);
  });
  it("a number Caltrans has no highway for is told apart from a page it can't read", () => {
    expect(parseConditions(fx("caltrans-9999.html"))).toEqual({ asOf: "", routes: [], unknown: [9999] });
    for (const broken of ["", "<html><body>Service unavailable</body></html>", "<h3>Road Information</h3>", "{}"]) {
      expect(() => parseConditions(broken), broken).toThrow(SourceError);
    }
  });
  it("no markup, script or entity of the page reaches the text", () => {
    const page = fx("caltrans-80.html").replace("dense fog advisory", 'dense <script>alert(1)</script><b onclick="x">fog</b> &amp; smoke advisory');
    const text = JSON.stringify(parseConditions(page));
    expect(text).not.toMatch(/<|>|onclick|&amp;/);
    expect(text).toContain("fog & smoke advisory");
  });
  it("conditionLines keeps to its size and says when a highway is clear", () => {
    const c = parseConditions(fx("caltrans-5-99-395.html"));
    const all = conditionLines(c.routes[0]);
    expect(all.quiet).toBe(false);
    expect(all.lines[0]).toMatch(/^- \[SOUTHERN CALIFORNIA\] The northbound connector/);
    const short = conditionLines(c.routes[0], 300);
    expect(short.lines.join("").length).toBeLessThan(360);
    expect(short.lines.at(-1)).toBe("- (more on the Caltrans page)");
    expect(conditionLines({ areas: [{ area: "X", items: ["No traffic restrictions are reported for this area."] }] }).quiet).toBe(true);
  });
  it("reads Caltrans' and CHP's clock as California time, winter and summer", () => {
    expect(parseCaltransTime("Friday, December 4th, 2026 at 04:06 PM").toISOString()).toBe("2026-12-05T00:06:00.000Z");
    expect(parseCaltransTime("Wednesday, July 1st, 2026 at 12:30 AM").toISOString()).toBe("2026-07-01T07:30:00.000Z");
    expect(parseChpTime("Dec  4 2026  4:01PM").toISOString()).toBe("2026-12-05T00:01:00.000Z");
    expect(parseChpTime("Jul  1 2026 12:05PM").toISOString()).toBe("2026-07-01T19:05:00.000Z");
    expect(parseCaltransTime("soon")).toBeNull();
    expect(parseChpTime("")).toBeNull();
    expect(pacificToDate(2026, 12, 4, 16, 6).toISOString()).toBe("2026-12-05T00:06:00.000Z");
  });
});

describe("CHP traffic incidents (a saved copy of the statewide file)", () => {
  const logs = parseChp(fx("chp-sa.xml"));

  it("keeps the traffic logs: type in plain words, place, area, time and position", () => {
    expect(fx("chp-sa.xml").match(/<Log ID/g)).toHaveLength(18);
    expect(logs).toHaveLength(15);
    expect(logs[1]).toEqual({ t: "2026-12-04T23:48:00.000Z", kind: "Collision", loc: "I80 W / Red Top Rd Ofr", desc: "WB 80 just east of RED TOP", area: "Solano FSP", lat: 38.20397, lon: -122.155046, routes: [80] });
    expect(logs[5]).toMatchObject({ kind: "Collision (ambulance called)", loc: "0 Sr99", desc: "NB 99 just south of FEATHER RIVER BRIDGE", routes: [99] });
    expect(logs.find((l) => l.loc.startsWith("I805")).routes).toEqual([805]);
    expect(logs.find((l) => l.loc.startsWith("Sr131")).routes).toEqual([131, 101]);
  });
  it("never reads a dispatch note, a log that is not about the road, or a name", () => {
    const raw = fx("chp-sa.xml");
    for (const there of ["DISPATCH-NOTE-MUST-NOT-APPEAR", "PERSON NAME MUST NOT APPEAR", "SILVER-Missing Elderly", "JUMPER", "Homeless Detail", "Unit Enroute"]) expect(raw, there).toContain(there);
    const all = JSON.stringify(logs);
    // (the two non-traffic logs in the saved copy are made up: their places and areas must not reach the list either)
    for (const gone of ["DISPATCH", "SEDAN", "PERSON NAME", "Madeupville", "Made-up", "Missing", "SILVER", "JUMPER", "Homeless", "Unit ", "Sr999", "MADEUP"]) expect(all, gone).not.toContain(gone);
    // a place description that is not a plain "direction + place" is dropped, whatever it says
    expect(logs.find((l) => l.loc === "2063 Hopi Ave").desc).toBe("");
    expect(logs.find((l) => l.loc.startsWith("Sr131")).desc).toBe("");
    expect(chpKind("SILVER-Missing Elderly") + chpKind("JUMPER") + chpKind("MZP-Assist CT with Maintenance") + chpKind("1144-Fatality") + chpKind("")).toBe("");
    expect([chpKind("1125-Traffic Hazard"), chpKind("WW-Wrong Way Driver"), chpKind("CFIRE-Car Fire"), chpKind("SLIDE-Mud/Dirt/Rock"), chpKind("1182-Trfc Collision-No Inj")]).toEqual(["Traffic hazard", "Wrong-way driver", "Vehicle fire", "Mud, dirt or rock slide", "Collision (no injuries)"]);
  });
  it("a street address is not a highway: '3235 Arden Way' matches no route, and '0:0' is no position", () => {
    expect(logs.find((l) => l.loc === "3235 Arden Way").routes).toEqual([]);
    expect(logs.find((l) => l.loc === "Green Chains")).toMatchObject({ lat: 0, lon: 0, routes: [] });
    for (const n of [3235, 32, 35, 0]) expect(chpOnRoute(logs, n).list).toEqual([]);
  });
  it("a distance in CHP's place note is not a highway number", () => {
    const log = (loc, desc) => `<Log ID = "x"><LogTime>"Dec  4 2026  3:51PM"</LogTime><LogType>"1125-Traffic Hazard"</LogType><Location>"${loc}"</Location><LocationDesc>"${desc}"</LocationDesc><Area>"Somewhere"</Area><LATLON>"38575281:121571400"</LATLON><LogDetails></LogDetails></Log>`;
    const routes = (loc, desc) => parseChp(`<State>${log(loc, desc)}</State>`)[0].routes;
    // the three lines seen in the live file, filed under Highway 1, 50 and 2 before
    expect(routes("Pioneer Rd / Amesti Rd", "EB 1/4 MI JEO")).toEqual([]);
    expect(routes("Lincoln Newcastle Hwy / Sierra College Blvd", "EB 1/2 MILE JWO")).toEqual([]);
    expect(routes("Oak St / Main St", "NB 50 FT NORTH OF OAK")).toEqual([]);
    expect(routes("Town Rd", "SB 2 MILES S OF TOWN")).toEqual([]);
    for (const d of ["WB 1 MI JWO ELM", "EB 100 YDS E OF X", "NB 1.5 MILES JNO Y", "SB 3 CARS", "EB APPROX 1/2 MILE JEO DINO", "NB 200 FEET", "SB SR 2 MILES S", "WB 5/8 MI"]) expect(routes("Elm St", d), d).toEqual([]);
    // and none of those incidents shows up on Highway 1, 2 or 50
    const all = parseChp(`<State>${log("Pioneer Rd / Amesti Rd", "EB 1/4 MI JEO")}${log("A St", "NB 50 FT NORTH OF OAK")}${log("B St", "SB 2 MILES S OF TOWN")}</State>`);
    for (const n of [1, 2, 50]) expect(chpOnRoute(all, n).list).toEqual([]);
    // the real shapes still count
    expect(routes("Mingo Rd", "NB 99 JSO MINGO")).toEqual([99]);
    expect(routes("Shaw Ave", "SB 99 AT SHAW")).toEqual([99]);
    expect(routes("Stonehill Dr", "NB 5 ON STONEHILL OFR")).toEqual([5]);
    expect(routes("Lassen", "SB 139 MPM 49.12 LASSEN")).toEqual([139]);
    expect(routes("Pch", "NB 1")).toEqual([1]);
    expect(routes("Fletcher Dr", "NB I5 JNO FLETCHER")).toEqual([5]);
    expect(routes("Herndon Ave", "WB SR168 //HERNDON AND BULLARD")).toEqual([168]);
    // the Location field still names the highway whatever the note says
    expect(routes("Sr1 N / Amesti Rd", "NB 1/4 MI JNO AMESTI")).toEqual([1]);
  });
  it("finds a highway's logs, newest first, and narrows to a town by name or by distance", () => {
    expect(chpOnRoute(logs, 80).list.map((l) => l.loc)).toEqual(["I80 W / Enterprise Blvd Ofr", "I80 W / Red Top Rd Ofr", "I80 E / Redwood St W Ofr"]);
    expect(chpOnRoute(logs, 101).list).toHaveLength(2);
    expect(chpOnRoute(logs, 10).list.map((l) => l.area)).toEqual(["Baldwin Park"]); // matched by "WB 10 AT ..." too
    expect(chpOnRoute(logs, 5).list).toHaveLength(2);
    expect(chpOnRoute(logs, 80, { near: "solano" })).toMatchObject({ filtered: "near", list: [{ area: "Solano FSP" }, { area: "Solano FSP" }] });
    expect(chpOnRoute(logs, 80, { near: "Fresno" })).toMatchObject({ filtered: "none" });
    // Vallejo is in no log's words, but two logs are within 50 km of it
    const vallejo = { lat: 38.1041, lon: -122.2566 };
    expect(chpOnRoute(logs, 80, { near: "Vallejo", point: vallejo }).list.map((l) => l.loc)).toEqual(["I80 W / Red Top Rd Ofr", "I80 E / Redwood St W Ofr"]);
    expect(Math.round(kmBetween(32.7157, -117.1611, 34.0522, -118.2437))).toBe(179); // San Diego to Los Angeles
  });
  it("a file that is far too long is read only so far", () => {
    const many = "<State>" + '<Log ID = "x"><LogTime>"Dec  4 2026  4:01PM"</LogTime><LogType>"1125-Traffic Hazard"</LogType><Location>"I80 W"</Location></Log>'.repeat(5000) + "</State>";
    expect(parseChp(many).length).toBe(600);
  });
});

describe("chain controls statewide (a saved copy of Caltrans QuickMap's file)", () => {
  it("reads each spot: highway, direction, level, place, since when; and closures", () => {
    const c = parseChains(fx("quickmap-cc.kml"));
    expect(c.updated).toBe("2026-12-05T00:05:00.000Z");
    expect(c.spots).toHaveLength(8);
    expect(c.spots[0]).toEqual({ highway: "Highway 49", number: 49, dir: "", level: "R-2", closed: false, where: "6 1/2 MI N/O OAKHURST", since: "12/01/2026 01:18" });
    expect(c.spots.filter((s) => s.closed).length).toBe(2);
    expect(JSON.stringify(c)).not.toMatch(/<|iw-|quickmap\.dot/);
    const { lines, count } = chainLines(c.spots);
    expect(count).toBe(8);
    expect(lines[0]).toBe("- Highway 49: R-2 at 6 1/2 MI N/O OAKHURST (since 12/01/2026 01:18)");
    expect(lines.join("\n")).toMatch(/Highway 88: R-[12] (east|west)bound at /);
    expect(chainLines(c.spots, [203]).count).toBe(2);
    expect(chainLines(c.spots, [5]).lines).toEqual([]);
    expect(CHAIN_LEVELS).toMatch(/R-1: .* R-2: .* R-3: /);
  });
  it("an empty list is an answer (summer); a file that is not the list is an error", () => {
    expect(parseChains(fx("quickmap-cc-empty.kml"))).toEqual({ updated: "", spots: [] });
    expect(() => parseChains("<html>Not found</html>")).toThrow(SourceError);
  });
});

describe("hard limits on what is read from a source", () => {
  it("a body over the cap is refused, with or without an honest Content-Length", async () => {
    const big = "x".repeat(CONDITIONS_MAX_BYTES + 1);
    globalThis.fetch = async () => new Response(big, { headers: { "content-length": String(big.length) } });
    await expect(getText("https://roads.dot.ca.gov/x", { ttl: 0, maxBytes: CONDITIONS_MAX_BYTES })).rejects.toThrow(/too big/);
    // no Content-Length, sent in pieces without end: reading stops at the cap
    let sent = 0;
    globalThis.fetch = async () => new Response(new ReadableStream({ pull(c) { sent += 65536; c.enqueue(new Uint8Array(65536)); } }));
    await expect(getSource("https://media.chp.ca.gov/x", { ttl: 0, maxBytes: CHP_MAX_BYTES })).rejects.toThrow(/too big/);
    expect(sent).toBeLessThanOrEqual(CHP_MAX_BYTES + 3 * 65536);
    // a lying Content-Length (small) doesn't get more through
    globalThis.fetch = async () => new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(big)); c.close(); } }), { headers: { "content-length": "10" } });
    await expect(getText("https://roads.dot.ca.gov/x", { ttl: 0, maxBytes: CONDITIONS_MAX_BYTES })).rejects.toThrow(/too big/);
    // exactly at the cap is fine
    globalThis.fetch = async () => new Response("y".repeat(1000));
    expect((await getText("https://roads.dot.ca.gov/x", { ttl: 0, maxBytes: 1000 })).length).toBe(1000);
  });
  it("every source has a cap, and the road feeds have their own", () => {
    expect(MAX_SOURCE_BYTES).toBe(4 * 1024 * 1024);
    expect([CONDITIONS_MAX_BYTES, CHP_MAX_BYTES, CHAINS_MAX_BYTES]).toEqual([96 * 1024, 1536 * 1024, 400 * 1024]);
    const src = readFileSync(new URL("../../src/tools/caroads.js", import.meta.url), "utf8");
    // the files that must never be fetched: lane closures (16.8 MB for one district) and the statewide sign file
    expect(src).not.toMatch(/lcsStatus|cms\.kml|lcs2way/);
    const calls = src.match(/get(?:Text|Source)\([^;]*;/g);
    expect(calls).toHaveLength(3);
    for (const call of calls) expect(call).toMatch(/maxBytes: (CONDITIONS|CHP|CHAINS)_MAX_BYTES/);
  });
  it("an oversize feed is one source that did not answer, not a broken answer", async () => {
    globalThis.fetch = feeds([["media.chp.ca.gov", () => new Response("z".repeat(CHP_MAX_BYTES + 10))]]);
    const out = await roads({ route: "I-80" }, { now: NOW });
    expect(out.text).toMatch(/CHP's traffic incident feed didn't answer just now/);
    expect(out.text).toMatch(/Caltrans highway conditions for I-80/);
    expect(out.text).not.toContain("zzzz");
  });
});

describe("a CHP file that was cut off, or is old, is never counted as 'right now'", () => {
  // Seen on the real feed on 2026-12-04: for 24 minutes the file arrived cut at 98,304 bytes (56 of 212 logs)
  // with a Last-Modified that stood still, and every highway it had lost read "0 incidents".
  const whole = fx("chp-sa.xml");
  it("a file that does not run to its closing </State> is refused whole", () => {
    expect(() => readChpFile(whole.slice(0, 6000))).toThrow(SourceError);
    expect(() => readChpFile(whole.slice(0, 6000))).toThrow(/cut off/);
    expect(() => readChpFile(whole.slice(0, whole.lastIndexOf("</Center>")))).toThrow(/cut off/);
    expect(() => readChpFile(whole.replace(/<\/State>\s*$/, ""))).toThrow(/cut off/);
    expect(() => readChpFile("<html>busy</html>")).toThrow(/unexpected file/);
    expect(readChpFile(whole + "\n\n").logs.length).toBe(parseChp(whole).length);
  });
  it("the file's time is the server's stamp, else the newest time written in it; never the fetch time", () => {
    expect(readChpFile(whole, CHP_STAMP).at).toBe("2026-12-05T00:06:00.000Z");
    expect(chpNewestTime(whole).toISOString()).toBe("2026-12-05T00:03:00.000Z"); // an update time, 4:03 PM Pacific
    expect(readChpFile(whole, "").at).toBe("2026-12-05T00:03:00.000Z");
    expect(readChpFile(whole, "not a date").at).toBe("2026-12-05T00:03:00.000Z");
    expect(readChpFile("<State><Center ID = \"X\"></Center></State>", "").at).toBe("");
    expect(chpNewestTime("")).toBeNull();
  });
  it("older than ten minutes, or with no time at all, is stale", () => {
    expect(CHP_STALE_MS).toBe(600000);
    expect(chpIsStale("2026-12-05T00:06:00.000Z", NOW)).toBe(false);
    expect(chpIsStale("2026-12-05T00:00:00.000Z", NOW)).toBe(false); // ten minutes exactly
    expect(chpIsStale("2026-12-04T23:59:59.000Z", NOW)).toBe(true);
    expect(chpIsStale("", NOW)).toBe(true);
    expect(chpIsStale(undefined, NOW)).toBe(true);
  });
  it("a cut-off file: the roads tool says CHP didn't answer, gives no count, and is not 'live' on CHP's word", async () => {
    const cut = () => new Response(whole.slice(0, 6000), { headers: { "content-type": "text/xml", "last-modified": CHP_STAMP } });
    globalThis.fetch = feeds([["media.chp.ca.gov", cut]]);
    const out = await roads({ route: "I-80" }, { now: NOW });
    expect(out.text).toMatch(/CHP's traffic incident feed didn't answer just now/);
    expect(out.text).not.toMatch(/CHP incidents on/);
    expect(out.text).not.toMatch(/right now: \d/);
    expect(out).toMatchObject({ live: true, source: "Caltrans" });
    expect(out.sources.map((s) => s.source)).toEqual(["Caltrans"]);
    // with Caltrans down too there is nothing live at all
    globalThis.fetch = fakeFetch([["media.chp.ca.gov", cut]]);
    const none = await roads({ route: "I-405" }, { now: NOW });
    expect(none.live).toBe(false);
    expect(none.asOf).toBeUndefined();
    expect(none.text).not.toMatch(/right now: \d/);
  });
  it("a whole but old file: no count, the file's own time is said, and it is not 'live' on CHP's word", async () => {
    globalThis.fetch = feeds([["media.chp.ca.gov", xml("chp-sa.xml", "Fri, 04 Dec 2026 23:46:00 GMT")]]);
    const out = await roads({ route: "I-80" }, { now: NOW });
    expect(out.text).toMatch(/CHP's traffic incident feed is behind just now \(its file was last updated at 3:46 PM Pacific, 24 min ago\), so its incidents are NOT counted here\./);
    expect(out.text).not.toMatch(/right now: \d/);
    expect(out.text).not.toMatch(/Red Top/);
    expect(out).toMatchObject({ live: true, source: "Caltrans", asOf: "2026-12-05T00:05:00.000Z" });
    // no stamp from the server: the newest time in the file decides (4:03 PM is 7 minutes before NOW: fresh)
    globalThis.fetch = feeds([["media.chp.ca.gov", xml("chp-sa.xml", "")]]);
    expect((await roads({ route: "I-80" }, { now: NOW })).text).toMatch(/CHP incidents on I-80 right now: 3/);
    // the same file half an hour later is old
    globalThis.fetch = fakeFetch([["media.chp.ca.gov", xml("chp-sa.xml", "")]]);
    const later = await roads({ route: "US-101" }, { now: new Date(NOW.getTime() + 30 * 60000) });
    expect(later.text).toMatch(/is behind just now \(its file was last updated at 4:03 PM Pacific, 37 min ago\)/);
    expect(later.live).toBe(false);
    expect(later.sources).toEqual([]);
  });
  it("CHP alone answering: the answer's time is the file's own, not the clock's", async () => {
    globalThis.fetch = fakeFetch([["media.chp.ca.gov", xml("chp-sa.xml")]]);
    const out = await roads({ route: "US-101" }, { now: NOW });
    expect(out).toMatchObject({ live: true, source: "CHP", asOf: "2026-12-05T00:06:00.000Z" });
  });
});

describe("the roads tool: any California highway", () => {
  it("I-80: Caltrans' conditions and CHP's incidents, each with its time, and both linked", async () => {
    globalThis.fetch = feeds();
    const out = await roads({ route: "I-80" }, { now: NOW });
    expect(out.text).toMatch(/^I-80 in California, live from Caltrans highway conditions and CHP traffic incidents\./);
    expect(out.text).toMatch(/Caltrans highway conditions for I-80 \(as of 4:05 PM Pacific\):/);
    expect(out.text).toMatch(/- \[NORTHERN CALIFORNIA & SIERRA NEVADA\] All westbound trucks are required to stop at the brake check area/);
    expect(out.text).toMatch(/CHP incidents on I-80 right now: 3 \(1 traffic hazard, 1 collision, 1 collision \(ambulance called\)\)\./);
    expect(out.text).toMatch(/- Collision: I80 W \/ Red Top Rd Ofr, WB 80 just east of RED TOP \(Solano FSP area\), reported 22 min ago/);
    expect(out.sources).toEqual([
      { title: "Caltrans highway conditions: I-80", url: "https://roads.dot.ca.gov/?roadnumber=80", source: "Caltrans" },
      { title: "CHP traffic incidents", url: "https://cad.chp.ca.gov/Traffic.aspx", source: "CHP" },
    ]);
    expect(out).toMatchObject({ live: true, source: "Caltrans and CHP", asOf: "2026-12-05T00:05:00.000Z" });
    expect(out.text.length).toBeLessThan(2500);
    // two requests in all, each to the agency's own public file, with Domi's name and nothing of a visitor
    expect(globalThis.fetch.seen).toEqual(["https://roads.dot.ca.gov/roadscell.php?roadnumber=80", "https://media.chp.ca.gov/sa_xml/sa.xml"]);
  });
  it("US-101, I-805 and SR-99 never get I-5's data (the old bug)", async () => {
    for (const route of ["US-101", "I-805", "SR-99", "the 405", "Highway 1"]) {
      const f = fakeFetch([["media.chp.ca.gov", xml("chp-sa.xml")], ["i5.dominares.org", () => { throw new Error("must not be asked"); }]]);
      globalThis.fetch = f;
      const out = await roads({ route }, { now: NOW });
      expect(f.seen.some((u) => u.includes("dominares.org")), route).toBe(false);
      expect(out.text, route).not.toMatch(/I-5\b|I-5 Buddy/);
      expect(out.sources.map((s) => s.source), route).not.toContain("I-5 Buddy");
    }
    globalThis.fetch = fakeFetch([["media.chp.ca.gov", xml("chp-sa.xml")]]);
    const out = await roads({ route: "US-101" }, { now: NOW });
    expect(out.text).toMatch(/CHP incidents on Highway 101 right now: 2 \(2 collision \(no injuries\)\)/);
    expect(out.text).toMatch(/Caltrans highway conditions didn't answer just now \(the report is at https:\/\/roads\.dot\.ca\.gov\/\?roadnumber=101\)/);
  });
  it("up to three highways in one call: one Caltrans request for all of them", async () => {
    globalThis.fetch = feeds();
    const out = await roads({ route: "I-5, SR-99 and US-395" }, { now: NOW });
    expect(globalThis.fetch.seen.filter((u) => u.includes("roadscell"))).toEqual(["https://roads.dot.ca.gov/roadscell.php?roadnumber=5,99,395"]);
    expect(out.text).toMatch(/^I-5 live status from our own I-5 Buddy app/);
    expect(out.text).toMatch(/\nIncidents: 21 \(/); // the lines the daily brief reads are as they were
    expect(out.text).toMatch(/\nChain controls: none reported\./);
    expect(out.text).toMatch(/Caltrans highway conditions for I-5 \(as of 4:06 PM Pacific\):/);
    expect(out.text).toMatch(/SR-99 in California, live from Caltrans/);
    expect(out.text).toMatch(/CHP incidents on SR-99 right now: 2/);
    expect(out.text).toMatch(/US-395 in California/);
    expect(out.sources.map((s) => s.source)).toEqual(["I-5 Buddy", "Caltrans", "Caltrans", "CHP", "Caltrans"]);
    expect(out.source).toBe("I-5 Buddy, Caltrans and CHP");
    expect(out.text.length).toBeLessThanOrEqual(4200);
  });
  it("a number that is no highway: Caltrans says so, and Domi passes that on", async () => {
    globalThis.fetch = feeds();
    const out = await roads({ route: "Highway 9999".replace("9999", "999") }, { now: NOW }).catch((e) => e);
    expect(out.text).toMatch(/Caltrans highway conditions didn't answer/); // 999 is not in the fake: a failed source
    globalThis.fetch = fakeFetch([[/roadnumber=999$/, html("caltrans-9999.html".replace("9999", "9999"))], ["media.chp.ca.gov", xml("chp-sa.xml")]]);
    const none = parseConditions(fx("caltrans-9999.html").replaceAll("9999", "999"));
    expect(none.unknown).toEqual([999]);
    globalThis.fetch = fakeFetch([[/roadnumber=999$/, () => new Response(fx("caltrans-9999.html").replaceAll("9999", "999"))], ["media.chp.ca.gov", xml("chp-sa.xml")]]);
    const said = await roads({ route: "route 999" }, { now: NOW });
    expect(said.text).toBe("Highway 999: Caltrans has no state highway with that number in California. Say so and ask the user which highway they mean.");
    expect(said.sources).toEqual([]);
    expect(said.live).toBe(false);
  });
  it("one source down still answers and names the one that didn't; both down says so and is not 'live'", async () => {
    globalThis.fetch = feeds([["roads.dot.ca.gov", () => new Response("busy", { status: 503 })]]);
    const noCaltrans = await roads({ route: "I-80" }, { now: NOW });
    expect(noCaltrans.text).toMatch(/Caltrans highway conditions didn't answer just now/);
    expect(noCaltrans.text).toMatch(/CHP incidents on Highway 80 right now: 3/);
    expect(noCaltrans).toMatchObject({ live: true, source: "CHP" });
    // Caltrans changed its page: the parser refuses it, and the answer gives the link and CHP's part
    globalThis.fetch = feeds([["roads.dot.ca.gov", () => new Response("<html><body><div class='new-layout'>I 80: all clear</div></body></html>")]]);
    const changed = await roads({ route: "I-80" }, { now: NOW });
    expect(changed.text).toMatch(/Caltrans highway conditions didn't answer just now \(the report is at https:\/\/roads\.dot\.ca\.gov\/\?roadnumber=80\)/);
    expect(changed.text).toMatch(/CHP incidents on Highway 80 right now: 3/);
    expect(changed.text).not.toContain("all clear");
    globalThis.fetch = fakeFetch([]);
    const nothing = await roads({ route: "I-80" }, { now: NOW });
    expect(nothing.live).toBe(false);
    expect(nothing.sources).toEqual([]);
    expect(nothing.text).toMatch(/Caltrans highway conditions didn't answer[\s\S]*CHP's traffic incident feed didn't answer/);
  });
  it("our own app down on I-5: Caltrans and CHP still answer for it", async () => {
    globalThis.fetch = fakeFetch([[/roadnumber=5$/, () => new Response(fx("caltrans-5-99-395.html"))], ["media.chp.ca.gov", xml("chp-sa.xml")]]);
    const out = await roads({ route: "I-5" }, { now: NOW });
    expect(out.text).toMatch(/^I-5 Buddy's live road feed didn't answer just now\./);
    expect(out.text).toMatch(/Caltrans highway conditions for I-5/);
    expect(out.text).toMatch(/CHP incidents on I-5 right now: 2 \(2 animal on the road\)/);
    expect(out.source).toBe("Caltrans and CHP");
  });
  it("near a town: CHP's own place names first, then the map", async () => {
    globalThis.fetch = feeds();
    expect((await roads({ route: "I-80", near: "Solano" }, { now: NOW })).text).toMatch(/CHP incidents on I-80 near Solano right now: 2/);
    globalThis.fetch = feeds([["wikipedia.org/w/api.php", () => ({ query: { pages: [{ index: 1, title: "Vallejo, California", coordinates: [{ lat: 38.1041, lon: -122.2566, primary: true }] }] } })]]);
    expect((await roads({ route: "I-80", near: "Vallejo" }, { now: NOW })).text).toMatch(/CHP incidents on I-80 near Vallejo right now: 2/);
    globalThis.fetch = feeds();
    expect((await roads({ route: "I-80", near: "Fresno" }, { now: NOW })).text).toMatch(/\(none reported near "Fresno"; showing the whole highway\) right now: 3/);
  });
  it("no highway named, or 'chains': the statewide chain control list, with the levels explained by Domi's own words", async () => {
    for (const route of ["chains", "", "snow in the Sierra", "mountain passes"]) {
      globalThis.fetch = feeds();
      const out = await roads({ route }, { now: NOW });
      expect(out.text, route).toMatch(/^Chain controls in California right now, from Caltrans \(updated 4:05 PM Pacific, 5 min ago\): 8 spots\./);
      expect(out.text).toContain("- Highway 49: R-2 at 6 1/2 MI N/O OAKHURST");
      expect(out.text).toContain("CLOSED");
      expect(out.text).toContain(CHAIN_LEVELS);
      expect(out.sources[0]).toMatchObject({ source: "Caltrans", url: "https://roads.dot.ca.gov/" });
      expect(globalThis.fetch.seen).toEqual(["https://quickmap.dot.ca.gov/data/cc.kml"]);
    }
    globalThis.fetch = fakeFetch([["cc.kml", xml("quickmap-cc-empty.kml")]]);
    expect((await roads({ route: "chains" }, { now: NOW })).text).toMatch(/none anywhere\. No highway has chain controls at the moment\./);
  });
  it("the chain list down: Caltrans' conditions for the main Sierra routes instead; everything down: the phone line", async () => {
    globalThis.fetch = fakeFetch([[/roadnumber=80,50,88$/, () => new Response(fx("caltrans-80.html"))]]);
    const out = await roads({ route: "chains" }, { now: NOW });
    expect(out.text).toMatch(/statewide chain control list didn't answer just now\. Caltrans highway conditions for the main Sierra routes instead \(as of 4:05 PM Pacific\):\nI-80:/);
    globalThis.fetch = fakeFetch([]);
    const none = await roads({ route: "chains" }, { now: NOW });
    expect(none.text).toMatch(/1-800-427-7623/);
    expect(none.live).toBe(false);
  });
  it("words that name no highway ask which one, and ask no source", async () => {
    globalThis.fetch = feeds();
    const out = await roads({ route: "downtown" }, { now: NOW });
    expect(out.text).toMatch(/doesn't name a California highway I can check/);
    expect(globalThis.fetch.seen).toEqual([]);
  });
  it("the model is offered any highway (no list of two), and the tool runner marks a real answer live", async () => {
    const def = TOOL_DEFS.find((t) => t.function.name === "roads").function;
    expect(def.parameters.properties.route.enum).toBeUndefined();
    expect(def.description).toMatch(/ANY California highway/);
    globalThis.fetch = feeds();
    const r = await runTool("roads", { route: "I-80" }, { now: NOW });
    expect(r).toMatchObject({ live: true, source: "Caltrans and CHP", asOf: "2026-12-05T00:05:00.000Z" });
    globalThis.fetch = fakeFetch([]);
    expect((await runTool("roads", { route: "I-80" }, { now: NOW })).live).toBe(false);
  });
});
