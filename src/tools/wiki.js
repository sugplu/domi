// Wikipedia: search + summary, today's Current events portal, "on this day", and place coordinates.

import { getJson, getText, decodeEntities, stripTags, chip, SourceError } from "./fetch.js";

const LANGS = new Set(["en", "es", "fr", "de", "pt", "it"]);
const lang = (l) => (LANGS.has(String(l || "").toLowerCase()) ? String(l).toLowerCase() : "en");

export function parseSearch(json) {
  return (json?.pages || []).map((p) => ({ key: p.key, title: p.title, description: p.description || "" }));
}

export function parseSummary(json) {
  if (!json || !json.title) return null;
  return {
    title: json.title,
    description: json.description || "",
    extract: json.extract || "",
    url: json.content_urls?.desktop?.page || "",
    type: json.type || "standard",
  };
}

export async function wikipedia({ query, lang: l = "en" } = {}) {
  const q = String(query || "").trim().slice(0, 200);
  if (!q) return { text: "No search words were given.", sources: [] };
  const L = lang(l);
  // Search words come from what a person typed: an address that holds them is never kept in the edge cache (ttl 0).
  const hits = parseSearch(await getJson(`https://${L}.wikipedia.org/w/rest.php/v1/search/page?q=${encodeURIComponent(q)}&limit=3`, { ttl: 0 }));
  if (!hits.length) return { text: `Wikipedia has no article matching "${q}".`, sources: [] };
  const top = hits[0];
  let sum = null;
  try {
    sum = parseSummary(await getJson(`https://${L}.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(top.key)}`, { ttl: 3600 }));
  } catch { /* fall back to the search hit */ }
  const url = sum?.url || `https://${L}.wikipedia.org/wiki/${encodeURIComponent(top.key)}`;
  const others = hits.slice(1).map((h) => `${h.title}${h.description ? ` (${h.description})` : ""}`).join("; ");
  const text = `Wikipedia (${L}): ${sum?.title || top.title}${sum?.description ? `, ${sum.description}` : ""}.\n${(sum?.extract || top.description).slice(0, 1800)}${others ? `\nOther matches: ${others}` : ""}`;
  return { text, sources: [chip(sum?.title || top.title, url, "Wikipedia")].filter(Boolean) };
}

/** Strips wiki markup from one line: links, bold/italic, templates, refs. Returns { text, links:[{url,name}] }. */
export function cleanWikiLine(line) {
  const links = [];
  let s = line.replace(/^\*+\s*/, "");
  s = s.replace(/\[(https?:\/\/[^\s\]]+)\s+([^\]]*)\]/g, (_, url, name) => {
    links.push({ url, name: name.replace(/''+/g, "").replace(/[()]/g, "").trim() });
    return "";
  });
  s = s.replace(/\[\[(?:[^\]|]*\|)?([^\]]+)\]\]/g, "$1");
  s = s.replace(/\{\{[^}]*\}\}/g, "").replace(/<ref[\s\S]*?<\/ref>/g, "").replace(/'''?/g, "");
  return { text: decodeEntities(stripTags(s)).replace(/\s+([,.;:])/g, "$1").trim(), links };
}

/** Parses Portal:Current_events/<date> wikitext into [{ topic, text, links }] (deepest bullets are the news). */
export function parseCurrentEvents(raw) {
  const items = [];
  let category = "";
  const stack = [];
  for (const line of String(raw).split("\n")) {
    const cat = line.match(/^'''(.+?)'''\s*$/);
    if (cat) { category = cat[1]; stack.length = 0; continue; }
    const m = line.match(/^(\*+)/);
    if (!m) continue;
    const depth = m[1].length;
    const { text, links } = cleanWikiLine(line);
    stack[depth - 1] = text;
    stack.length = depth;
    if (!links.length || text.length < 25) continue; // headers like "*[[Mexican drug war]]" have no source link
    const topic = stack.slice(0, depth - 1).filter(Boolean).join(" / ") || category;
    items.push({ category, topic, text, links });
  }
  return items;
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

function portalTitle(d) {
  return `Portal:Current_events/${d.getUTCFullYear()}_${MONTHS[d.getUTCMonth()]}_${d.getUTCDate()}`;
}

export async function currentEvents(_args = {}, ctx = {}) {
  const now = ctx.now || new Date();
  const days = [now, new Date(now.getTime() - 86400000)];
  const pages = await Promise.allSettled(
    days.map((d) => getText(`https://en.wikipedia.org/w/index.php?title=${encodeURIComponent(portalTitle(d))}&action=raw`, { ttl: 600, accept: "text/plain" })),
  );
  const out = [];
  const sources = [];
  pages.forEach((p, i) => {
    if (p.status !== "fulfilled") return;
    const items = parseCurrentEvents(p.value);
    if (!items.length) return;
    const label = days[i].toISOString().slice(0, 10);
    out.push(`${i === 0 ? "Today" : "Yesterday"} (${label}, UTC):`);
    for (const it of items.slice(0, i === 0 ? 12 : 6)) {
      const pubs = it.links.map((l) => l.name).filter(Boolean).slice(0, 2).join(", ");
      out.push(`- ${it.topic ? `${it.topic}: ` : ""}${it.text}${pubs ? ` (${pubs})` : ""}`);
    }
    sources.push(chip(`Current events, ${label}`, `https://en.wikipedia.org/wiki/${portalTitle(days[i])}`, "Wikipedia"));
  });
  if (!out.length) return { text: "Wikipedia's Current events page had nothing yet. Try the news tool instead.", sources: [] };
  return { text: `World news summary from Wikipedia's Current events portal (each item cites news outlets):\n${out.join("\n")}`, sources: sources.filter(Boolean) };
}

export function parseOnThisDay(json, limit = 8) {
  const list = json?.selected || json?.events || [];
  return list.slice(0, limit).map((e) => {
    const p = (e.pages || [])[0];
    return { year: e.year, text: e.text, title: p?.normalizedtitle || p?.title?.replace(/_/g, " ") || "", url: p?.content_urls?.desktop?.page || "" };
  });
}

export async function onThisDay({ month, day } = {}, ctx = {}) {
  const now = ctx.now || new Date();
  // Default to today's date in the user's time zone (or Pacific).
  const tz = ctx.timezone || "America/Los_Angeles";
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: tz, month: "numeric", day: "numeric" }).formatToParts(now);
  const m = Number(month) || Number(parts.find((p) => p.type === "month").value);
  const d = Number(day) || Number(parts.find((p) => p.type === "day").value);
  if (!(m >= 1 && m <= 12 && d >= 1 && d <= 31)) return { text: "That is not a real date.", sources: [] };
  const mm = String(m).padStart(2, "0");
  const dd = String(d).padStart(2, "0");
  const events = parseOnThisDay(await getJson(`https://en.wikipedia.org/api/rest_v1/feed/onthisday/selected/${mm}/${dd}`, { ttl: 21600 }));
  if (!events.length) return { text: "Wikipedia had no 'on this day' list for that date.", sources: [] };
  return {
    text: `On ${MONTHS[m - 1]} ${d} (Wikipedia, selected events):\n${events.map((e) => `- ${e.year}: ${e.text}`).join("\n")}`,
    sources: [chip(`On this day: ${MONTHS[m - 1]} ${d}`, `https://en.wikipedia.org/wiki/${MONTHS[m - 1]}_${d}`, "Wikipedia"), ...events.slice(0, 3).map((e) => chip(e.title, e.url, "Wikipedia"))].filter(Boolean),
  };
}

/** Place name -> { name, lat, lon, description } via Wikipedia coordinates (no key, allowed use). */
export function parseGeo(json) {
  const pages = json?.query?.pages || [];
  const sorted = [...pages].sort((a, b) => (a.index || 0) - (b.index || 0));
  const p = sorted.find((x) => Array.isArray(x.coordinates) && x.coordinates.length);
  if (!p) return null;
  const c = p.coordinates.find((x) => x.primary) || p.coordinates[0];
  return { name: p.title, lat: c.lat, lon: c.lon, description: p.description || "" };
}

export async function geocode(place) {
  const q = String(place || "").trim().slice(0, 120);
  if (!q) throw new SourceError("no place");
  const url = `https://en.wikipedia.org/w/api.php?action=query&generator=search&gsrsearch=${encodeURIComponent(q)}&gsrlimit=3&prop=coordinates%7Cdescription&format=json&formatversion=2`;
  // Search words come from what a person typed: an address that holds them is never kept in the edge cache.
  return parseGeo(await getJson(url, { ttl: 0 }));
}
