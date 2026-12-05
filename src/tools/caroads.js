// Any California state highway, from the two public agencies that report on them (no key, no account):
// - Caltrans highway conditions (roads.dot.ca.gov, the same reports as the 1-800-427-7623 line): closures,
//   chain controls, lane reductions, fog and wind advisories, by highway number.
// - CHP traffic incidents (media.chp.ca.gov, one statewide file): collisions, hazards, closures.
// - Caltrans QuickMap chain controls (one statewide file).
// Everything here is parsing and size limits; src/tools/roads.js decides what to ask and writes the answer.
//
// CHP's file also holds dispatchers' free notes (vehicle and people descriptions) and logs that are not
// traffic at all (a missing person, somebody on a bridge). None of that is ever read into what Domi keeps:
// only the type, the place and the time of an allow-listed traffic log.

import { getText, getSource, cachedParsed, decodeEntities, stripTags, pacificToDate, SourceError } from "./fetch.js";

export const CONDITIONS_URL = "https://roads.dot.ca.gov/roadscell.php?roadnumber=";
export const CONDITIONS_PAGE = "https://roads.dot.ca.gov/?roadnumber=";
export const CHP_URL = "https://media.chp.ca.gov/sa_xml/sa.xml";
export const CHP_PAGE = "https://cad.chp.ca.gov/Traffic.aspx";
export const CHAINS_URL = "https://quickmap.dot.ca.gov/data/cc.kml";
export const CHAINS_PAGE = "https://roads.dot.ca.gov/";
export const QUICKMAP_PAGE = "https://quickmap.dot.ca.gov/";

// Hard limits on what is read from each feed (today: 3 to 9 KB, 340 KB and 60 KB).
export const CONDITIONS_MAX_BYTES = 96 * 1024;
export const CHP_MAX_BYTES = 1536 * 1024;
export const CHAINS_MAX_BYTES = 400 * 1024;
export const CONDITIONS_TTL = 120;
export const CHP_TTL = 60;
export const CHAINS_TTL = 300;
const MAX_CHP_LOGS = 600;

// ---------- which highway ----------

// Names people use for a stretch of road, and the highway it is on.
const NAMED = [
  [/\b(pch|pacific coast (hwy|highway))\b/i, 1],
  [/\bbig sur\b/i, 1],
  [/\b(the )?grapevine\b|\btejon pass\b/i, 5],
  [/\bsiskiyou (summit|pass)\b/i, 5],
  [/\bdonner\b/i, 80],
  [/\bbay bridge\b/i, 80],
  [/\bcajon pass\b/i, 15],
  [/\b(las )?vegas\b/i, 15],
  [/\becho summit\b/i, 50],
  [/\btioga\b/i, 120],
  [/\bgolden gate\b/i, 101],
  [/\bcuesta grade\b/i, 101],
  [/\btehachapi\b/i, 58],
  [/\baltamont\b/i, 580],
  [/\bsepulveda pass\b/i, 405],
  [/\bpacheco pass\b/i, 152],
];

const PREFIXED = /\b(?:i|interstate|us|u\.s\.|sr|ca|hwy|hiway|highway|route|rte|ruta|carretera|autopista|freeway|the|la|el)[\s.-]*(\d{1,3})\b/gi;
const BARE_LIST = /^\s*\d{1,3}(\s*(,|and|y|&|\/|\+)\s*\d{1,3})*\s*$/i;

/**
 * The California highway numbers named in a string, in the order named, at most `max`: "US-101", "the 405",
 * "hwy 99", "SR 1", "I80", "5, 99 and 395", "PCH", "Donner". Whether a number is a real state highway is
 * Caltrans' answer to give (its page says so), not a list here.
 */
export function parseHighways(text, max = 3) {
  const s = String(text || "").slice(0, 300);
  const found = [];
  const add = (n, at) => {
    const num = Number(n);
    if (Number.isInteger(num) && num >= 1 && num <= 999 && !found.some((f) => f.n === num)) found.push({ n: num, at });
  };
  for (const m of s.matchAll(PREFIXED)) add(m[1], m.index);
  if (!found.length && BARE_LIST.test(s)) for (const m of s.matchAll(/\d{1,3}/g)) add(m[0], m.index);
  for (const [re, n] of NAMED) {
    const m = re.exec(s);
    if (m) add(n, m.index);
  }
  return found.sort((a, b) => a.at - b.at).slice(0, max).map((f) => f.n);
}

/** "I 5" -> "I-5", "SR 99" -> "SR-99", "US 395" -> "US-395". */
export function routeLabel(label, n) {
  const m = String(label || "").trim().match(/^(I|SR|US)\s*(\d{1,3})$/i);
  return m ? `${m[1].toUpperCase()}-${m[2]}` : `Highway ${n}`;
}

// ---------- Caltrans highway conditions ----------

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

/** "Friday, December 4th, 2026 at 04:06 PM" (California time) -> Date, or null. */
export function parseCaltransTime(s) {
  const m = String(s || "").match(/([A-Za-z]+)\s+(\d{1,2})(?:st|nd|rd|th)?,\s*(\d{4})\s+at\s+(\d{1,2}):(\d{2})\s*([AP]M)/i);
  if (!m) return null;
  const month = MONTHS.indexOf(m[1].toLowerCase()) + 1;
  if (!month) return null;
  const hour = (Number(m[4]) % 12) + (m[6].toUpperCase() === "PM" ? 12 : 0);
  return pacificToDate(Number(m[3]), month, Number(m[2]), hour, Number(m[5]));
}

const tidy = (s, max = 400) => decodeEntities(stripTags(String(s || ""))).replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);

/**
 * The Caltrans conditions page -> { asOf: ISO|"" , routes: [{ label, number, areas: [{ area, items: [text] }] }],
 * unknown: [numbers Caltrans has no highway for] }. It is a web page, not an API: when its shape is not the one
 * known here this throws SourceError("unexpected page"), and the caller says so and gives the link.
 */
export function parseConditions(html) {
  const page = String(html || "");
  const unknown = [...page.matchAll(/no information available for Highway Number\s*([0-9]{1,4})/gi)].map((m) => Number(m[1]));
  const asOfText = (page.match(/latest reported as of\s*([^<]{5,80}?)\.?\s*<\/em>/i) || [])[1] || "";
  const asOf = parseCaltransTime(asOfText);
  const routes = [];
  const heads = [...page.matchAll(/<h3[^>]*>([\s\S]{1,40}?)<\/h3>/gi)];
  heads.forEach((h, i) => {
    const label = tidy(h[1], 20);
    const number = Number((label.match(/(\d{1,3})\s*$/) || [])[1]);
    if (!number) return;
    const block = page.slice(h.index + h[0].length, i + 1 < heads.length ? heads[i + 1].index : page.length);
    const areas = [];
    for (const p of block.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/gi)) {
      const head = p[1].match(/<strong[^>]*>\s*\[([^\]]{1,120})\]\s*<\/strong>/i);
      if (head) areas.push({ area: tidy(head[1], 80).replace(/^IN THE\s+/i, "").replace(/\s+AREA\b/i, ""), items: [] });
      const text = tidy(head ? p[1].replace(head[0], " ") : p[1]);
      if (!text) continue;
      if (!areas.length) areas.push({ area: "", items: [] });
      areas[areas.length - 1].items.push(text);
    }
    routes.push({ label, number, areas });
  });
  if (!routes.length && !unknown.length) throw new SourceError("unexpected page");
  return { asOf: asOf ? asOf.toISOString() : "", routes, unknown };
}

/** Caltrans conditions for up to three highways in one request. */
export async function fetchConditions(numbers) {
  const list = numbers.slice(0, 3).join(",");
  return parseConditions(await getText(CONDITIONS_URL + list, { ttl: CONDITIONS_TTL, timeout: 5000, accept: "text/html", maxBytes: CONDITIONS_MAX_BYTES }));
}

/** One highway's conditions as lines; `quiet` when Caltrans reports nothing on it. */
export function conditionLines(route, maxChars = 1400) {
  const lines = [];
  let quiet = true;
  let used = 0;
  let cut = false;
  for (const a of route.areas) {
    for (const item of a.items) {
      if (!/^No traffic restrictions are reported/i.test(item)) quiet = false;
      const line = `- ${a.area ? `[${a.area}] ` : ""}${item}`;
      if (used + line.length > maxChars) { cut = true; continue; }
      used += line.length;
      lines.push(line);
    }
  }
  if (cut) lines.push("- (more on the Caltrans page)");
  return { lines, quiet };
}

// ---------- CHP traffic incidents ----------

// The log types that are about the road, and the words Domi uses for each. Anything else is dropped unread.
const CHP_TYPES = [
  [/trfc collision.*1141/i, "Collision (ambulance called)"],
  [/trfc collision.*no inj/i, "Collision (no injuries)"],
  [/trfc collision.*minor inj/i, "Collision (minor injuries)"],
  [/trfc collision.*major inj/i, "Collision (major injuries)"],
  [/trfc collision/i, "Collision"],
  [/hit and run/i, "Hit and run collision"],
  [/animal/i, "Animal on the road"],
  [/traffic hazard/i, "Traffic hazard"],
  [/object flying/i, "Object on the road"],
  [/closure/i, "Road closure"],
  [/chains/i, "Chain control"],
  [/\bsnow\b/i, "Snow"],
  [/\bfog\b/i, "Fog"],
  [/\bwind\b/i, "Wind advisory"],
  [/slide/i, "Mud, dirt or rock slide"],
  [/flood/i, "Flooding"],
  [/wrong way/i, "Wrong-way driver"],
  [/car fire|vehicle fire/i, "Vehicle fire"],
  [/\bfire\b/i, "Fire reported"],
  [/road\/weather/i, "Road or weather conditions"],
  [/traffic advisory|sig ?alert/i, "Traffic advisory"],
  [/traffic control/i, "Traffic control"],
];

export function chpKind(logType) {
  const t = String(logType || "");
  for (const [re, words] of CHP_TYPES) if (re.test(t)) return words;
  return "";
}

const MON = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** "Dec  4 2026  4:01PM" (California time) -> Date, or null. */
export function parseChpTime(s) {
  const m = String(s || "").match(/([A-Za-z]{3})\s+(\d{1,2})\s+(\d{4})\s+(\d{1,2}):(\d{2})\s*([AP]M)/i);
  if (!m) return null;
  const month = MON.indexOf(m[1].toLowerCase()) + 1;
  if (!month) return null;
  return pacificToDate(Number(m[3]), month, Number(m[2]), (Number(m[4]) % 12) + (m[6].toUpperCase() === "PM" ? 12 : 0), Number(m[5]));
}

const field = (block, name) => {
  const m = block.match(new RegExp(`<${name}>\\s*"?([^<]*?)"?\\s*</${name}>`));
  return m ? decodeEntities(m[1]).trim() : "";
};
// A place as CHP writes it: letters, digits and a few signs. Anything else is dropped.
const place = (s, max) => String(s || "").replace(/[^A-Za-z0-9 /.,&'()#-]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
const ROUTE_IN_LOCATION = /\b(?:I|SR|US|HWY|CA)[- ]?(\d{1,3})\b/gi;
// "NB 99 JSO MINGO": a direction, a highway number, then where on it. Dispatchers also write distances in
// that spot ("EB 1/4 MI JEO ...", "NB 50 FT NORTH OF OAK", "SB 2 MILES S OF TOWN"), so a bare number counts
// as a highway only when the end of the line or one of CHP's "where on it" words follows it. A number with
// a road prefix ("SB SR41 ...") is a highway unless a distance unit follows.
const ROUTE_IN_DESC = /^\s*[NSEW]B\s+(?:(?:I|SR|US|HWY)[- ]?(\d{1,3})(?![\d/.])(?!\s*(?:MI|MILES?|FT|FEET|FOOT|YDS?|YARDS?|M|KM)\b)|(\d{1,3})(?=\s*$|\s+(?:JSO|JNO|JEO|JWO|AT|ON|ONR|OFR|MPM|MM|PM|TRANS)\b))/i;
// "NB 99 JSO FEATHER RIVER BRIDGE": a direction, then the place. Only this plain shape is ever kept.
const PLAIN_DESC = /^[NSEW]B\b[A-Z0-9 /.,&'-]{0,70}$/;
const JUST = { JSO: "just south of", JNO: "just north of", JEO: "just east of", JWO: "just west of" };

/**
 * CHP's statewide file -> the traffic logs only: [{ t: ISO, kind, loc, desc, area, lat, lon, routes: [n] }].
 * Dispatch notes (IncidentDetail, units) and every log that is not about the road are never read.
 */
export function parseChp(xml) {
  const out = [];
  const blocks = String(xml || "").split(/<Log\s+ID\s*=/).slice(1, MAX_CHP_LOGS + 1);
  for (const raw of blocks) {
    // Everything from the dispatch notes on is cut away before any field is read.
    const block = raw.split("<LogDetails>")[0];
    const kind = chpKind(field(block, "LogType"));
    if (!kind) continue;
    const loc = place(field(block, "Location"), 60);
    const descRaw = field(block, "LocationDesc").toUpperCase().replace(/\s+/g, " ").trim();
    const routes = new Set();
    for (const m of loc.matchAll(ROUTE_IN_LOCATION)) routes.add(Number(m[1]));
    const d = descRaw.match(ROUTE_IN_DESC);
    if (d) routes.add(Number(d[1] || d[2]));
    const desc = PLAIN_DESC.test(descRaw) ? descRaw.replace(/\b(JSO|JNO|JEO|JWO)\b/g, (k) => JUST[k]) : "";
    const t = parseChpTime(field(block, "LogTime"));
    const ll = field(block, "LATLON").match(/^(\d{7,9}):(\d{8,9})$/);
    const lat = ll ? Number(ll[1]) / 1e6 : 0;
    const lon = ll ? -Number(ll[2]) / 1e6 : 0;
    const inCalifornia = lat > 32 && lat < 42.5 && lon < -114 && lon > -125;
    out.push({ t: t ? t.toISOString() : "", kind, loc, desc, area: place(field(block, "Area"), 40), lat: inCalifornia ? lat : 0, lon: inCalifornia ? lon : 0, routes: [...routes].filter((n) => n >= 1 && n <= 999) });
  }
  return out;
}

/** A file whose own time is older than this is behind: CHP rewrites it every few seconds when all is well. */
export const CHP_STALE_MS = 10 * 60 * 1000;

/** The newest time written anywhere in CHP's file (log times and update times only; no note is read). */
export function chpNewestTime(xml) {
  let newest = 0;
  for (const m of String(xml || "").matchAll(/<(?:LogTime|DetailTime)>\s*"?([^<"]{0,40})"?\s*<\//g)) {
    const t = parseChpTime(m[1]);
    if (t && t.getTime() > newest) newest = t.getTime();
  }
  return newest ? new Date(newest) : null;
}

/**
 * CHP's file as text -> { at, logs }. `at` is the FILE's own time (the server's Last-Modified; without one,
 * the newest time written in the file), never the time Domi fetched it, so an old file can't pass for a
 * fresh one. A file that doesn't run to its closing </State> was cut off on the way and is refused whole:
 * half a file would count "0 incidents" on every highway it lost.
 */
export function readChpFile(xml, lastModified = "") {
  const file = String(xml || "");
  if (!/<State>|<Center\b/.test(file)) throw new SourceError("unexpected file");
  if (!/<\/State>\s*$/.test(file)) throw new SourceError("cut off");
  const stamped = Date.parse(String(lastModified || ""));
  const at = Number.isFinite(stamped) ? new Date(stamped) : chpNewestTime(file);
  return { at: at ? at.toISOString() : "", logs: parseChp(file) };
}

/** Is a file with this time too old to call "right now"? A file with no time at all is. */
export function chpIsStale(at, now = new Date()) {
  const t = Date.parse(String(at || ""));
  return !Number.isFinite(t) || now.getTime() - t > CHP_STALE_MS;
}

/** The statewide traffic logs, fetched and parsed about once a minute per Cloudflare location. */
export async function fetchChp() {
  return cachedParsed("chp-traffic-v2", CHP_TTL, async () => {
    const res = await getSource(CHP_URL, { ttl: 0, timeout: 6000, accept: "application/xml, text/xml", maxBytes: CHP_MAX_BYTES });
    return readChpFile(await res.text(), res.headers.get("last-modified") || "");
  });
}

export function kmBetween(lat1, lon1, lat2, lon2) {
  const r = Math.PI / 180;
  const a = Math.sin(((lat2 - lat1) * r) / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(((lon2 - lon1) * r) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(a));
}

/**
 * The logs on one highway, newest first. `near` (a town) keeps the ones whose CHP area or place names it; when
 * none does and `point` ({ lat, lon }) is given, the ones within `km` of it. `filtered` says whether it narrowed.
 */
export function chpOnRoute(logs, number, { near = "", point = null, km = 50 } = {}) {
  let list = (logs || []).filter((l) => l.routes.includes(number));
  const n = String(near || "").trim().toLowerCase();
  let filtered = "";
  if (n && list.length) {
    let f = list.filter((l) => `${l.area} ${l.loc} ${l.desc}`.toLowerCase().includes(n));
    if (!f.length && point) f = list.filter((l) => l.lat && kmBetween(point.lat, point.lon, l.lat, l.lon) <= km);
    if (f.length) { list = f; filtered = "near"; } else filtered = "none";
  }
  return { list: [...list].sort((a, b) => (Date.parse(b.t) || 0) - (Date.parse(a.t) || 0)), filtered };
}

// ---------- chain controls, statewide ----------

/** What each chain control level means (Caltrans' own definitions, in short). Written here, never by a feed. */
export const CHAIN_LEVELS = "R-1: chains or snow tires required. R-2: chains required on everything except four-wheel drives with snow tires on all four wheels. R-3: chains required on every vehicle, no exceptions.";

/**
 * QuickMap's chain control file -> { updated: ISO|"", spots: [{ highway, number, dir, level, closed, where, since }] }.
 * An empty list is a real answer (summer): no chain controls anywhere.
 */
export function parseChains(kml) {
  const file = String(kml || "");
  if (!/<kml\b/i.test(file)) throw new SourceError("unexpected file");
  const spots = [];
  let updated = null;
  for (const m of file.matchAll(/<Placemark>([\s\S]*?)<\/Placemark>/g)) {
    const p = m[1];
    const title = tidy((p.match(/class="iw-title">([^<]{1,80})</) || [])[1], 60);
    const number = Number((title.match(/Highway\s+(\d{1,3})/i) || [])[1]);
    if (!number) continue;
    const dir = (title.match(/^(North|South|East|West)bound/i) || [])[1] || "";
    const level = (p.match(/Chain Control level\s*(R-?[123])/i) || [])[1] || "";
    const closed = /#full-closure|Road Closed|Closed to traffic/i.test(p);
    const where = tidy((p.match(/<strong>Location:\s*<\/strong>([^<]{0,160})</i) || [])[1], 120);
    const since = tidy((p.match(/<strong>Effective from:\s*<\/strong>([^<]{0,40})</i) || [])[1], 30);
    const u = p.match(/Last updated:\s*<strong>(\d{2})\/(\d{2})\/(\d{4})<\/strong>\s*(\d{1,2}):(\d{2})\s*([ap]m)/i);
    if (u && !updated) updated = pacificToDate(Number(u[3]), Number(u[1]), Number(u[2]), (Number(u[4]) % 12) + (u[6].toLowerCase() === "pm" ? 12 : 0), Number(u[5]));
    if (!level && !closed) continue;
    spots.push({ highway: `Highway ${number}`, number, dir: dir ? `${dir.toLowerCase()}bound` : "", level: level.replace(/^R(\d)$/, "R-$1").toUpperCase(), closed, where, since });
    if (spots.length >= 200) break;
  }
  return { updated: updated ? updated.toISOString() : "", spots };
}

export async function fetchChains() {
  return cachedParsed("caltrans-chains-v1", CHAINS_TTL, async () => parseChains(await getText(CHAINS_URL, { ttl: 0, timeout: 6000, accept: "application/vnd.google-earth.kml+xml, application/xml, text/xml", maxBytes: CHAINS_MAX_BYTES })));
}

/** The chain controls as lines, grouped by highway; `numbers` keeps only those highways. */
export function chainLines(spots, numbers = null, max = 24) {
  const list = numbers ? spots.filter((s) => numbers.includes(s.number)) : spots;
  const by = new Map();
  for (const s of list) {
    if (!by.has(s.number)) by.set(s.number, []);
    by.get(s.number).push(s);
  }
  const lines = [];
  let shown = 0;
  for (const [n, group] of [...by].sort((a, b) => a[0] - b[0])) {
    const parts = [];
    for (const s of group) {
      if (shown >= max) break;
      shown++;
      parts.push(`${s.closed ? "CLOSED" : s.level}${s.dir ? ` ${s.dir}` : ""} at ${s.where || "an unnamed spot"}${s.since ? ` (since ${s.since})` : ""}`);
    }
    if (parts.length) lines.push(`- Highway ${n}: ${parts.join("; ")}`);
  }
  if (list.length > shown) lines.push(`- (${list.length - shown} more on the Caltrans page)`);
  return { lines, count: list.length };
}
