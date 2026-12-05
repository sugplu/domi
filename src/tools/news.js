// News headlines from newsroom RSS/Atom feeds. Headline + source + link only, never article text.

import { getText, ago, decodeEntities, stripTags, chip } from "./fetch.js";

const NPR = (id) => ({ name: "NPR", url: `https://feeds.npr.org/${id}/rss.xml` });
const BBC = (p) => ({ name: "BBC", url: `https://feeds.bbci.co.uk/news/${p}rss.xml` });

export const FEEDS = {
  top: [NPR(1001), BBC("")],
  world: [BBC("world/"), NPR(1004)],
  us: [NPR(1003), BBC("world/us_and_canada/")],
  business: [NPR(1006), BBC("business/")],
  tech: [{ name: "The Verge", url: "https://www.theverge.com/rss/index.xml" }, { name: "TechCrunch", url: "https://techcrunch.com/feed/" }, BBC("technology/")],
  science: [NPR(1007), BBC("science_and_environment/")],
  health: [NPR(1128), BBC("health/")],
  entertainment: [NPR(1008), BBC("entertainment_and_arts/")],
  sports: [{ name: "ESPN", url: "https://www.espn.com/espn/rss/news" }],
  local: [{ name: "KPBS", url: "https://www.kpbs.org/index.rss" }],
};

export const TOPICS = Object.keys(FEEDS);

function tag(block, name) {
  const m = block.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, "i"));
  if (!m) return "";
  return m[1].replace(/^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/, "$1").trim();
}

/** Parses RSS <item> or Atom <entry> blocks into { title, link, date, source }. */
export function parseFeed(xml, source) {
  const out = [];
  const blocks = xml.match(/<item[\s>][\s\S]*?<\/item>/gi) || xml.match(/<entry[\s>][\s\S]*?<\/entry>/gi) || [];
  for (const b of blocks) {
    const title = stripTags(decodeEntities(tag(b, "title")));
    let link = decodeEntities(tag(b, "link")).trim();
    if (!link) {
      const alt = b.match(/<link[^>]*rel=["']alternate["'][^>]*href=["']([^"']+)["']/i) || b.match(/<link[^>]*href=["']([^"']+)["']/i);
      if (alt) link = decodeEntities(alt[1]);
    }
    if (!link) {
      const guid = tag(b, "guid");
      if (/^https?:\/\//.test(guid)) link = guid;
    }
    const dateStr = tag(b, "pubDate") || tag(b, "published") || tag(b, "updated") || tag(b, "dc:date");
    const t = Date.parse(dateStr);
    if (!title || !/^https?:\/\//.test(link)) continue;
    out.push({ title, link, date: Number.isFinite(t) ? new Date(t) : null, source });
  }
  return out;
}

/** The words of a query that say what it is about (short and filler words dropped). */
export function headlineWords(q) {
  return words(q);
}

function words(q) {
  return String(q || "").toLowerCase().split(/[^a-z0-9áéíóúñü]+/).filter((w) => w.length > 2 && !STOP.has(w));
}
const STOP = new Set(["the", "and", "for", "what", "whats", "news", "today", "latest", "about", "with", "from", "any", "are", "happening", "headlines", "this", "that", "week"]);

/** Merge feeds, filter by query words (falls back to all when nothing matches), newest first. */
export function pickHeadlines(lists, query, limit = 8) {
  const seen = new Set();
  let all = [];
  for (const list of lists) {
    for (const it of list) {
      const k = it.title.toLowerCase().slice(0, 60);
      if (seen.has(k)) continue;
      seen.add(k);
      all.push(it);
    }
  }
  const ws = words(query);
  let matched = false;
  if (ws.length) {
    const scored = all
      .map((it) => ({ it, s: ws.filter((w) => it.title.toLowerCase().includes(w)).length }))
      .filter((x) => x.s > 0);
    if (scored.length) {
      matched = true;
      all = scored.sort((a, b) => b.s - a.s || (b.it.date?.getTime() || 0) - (a.it.date?.getTime() || 0)).map((x) => x.it);
    }
  }
  if (!matched) all.sort((a, b) => (b.date?.getTime() || 0) - (a.date?.getTime() || 0));
  return { items: all.slice(0, limit), matched };
}

export async function news({ topic = "top", query = "" } = {}, ctx = {}) {
  const t = FEEDS[String(topic).toLowerCase()] ? String(topic).toLowerCase() : "top";
  const feeds = FEEDS[t];
  const results = await Promise.allSettled(
    feeds.map(async (f) => parseFeed(await getText(f.url, { ttl: 300, accept: "application/rss+xml, application/atom+xml, application/xml, text/xml" }), f.name)),
  );
  const lists = results.filter((r) => r.status === "fulfilled").map((r) => r.value);
  if (!lists.length || lists.every((l) => !l.length)) {
    return { text: "The news feeds didn't answer just now. Say so plainly and suggest trying again in a minute.", sources: [] };
  }
  const now = ctx.now || new Date();
  const { items, matched } = pickHeadlines(lists, query, 8);
  const names = [...new Set(feeds.map((f) => f.name))].join(", ");
  const lines = items.map((it, i) => `${i + 1}. [${it.source}] ${it.title}${it.date ? ` (${ago(it.date, now)})` : ""}`);
  const note = query && !matched ? `\n(No headline matched "${query}"; these are the latest ${t} headlines instead.)` : "";
  return {
    text: `Live ${t} headlines from ${names}, newest first:\n${lines.join("\n")}${note}\nOnly headlines are available, not full articles.`,
    sources: items.slice(0, 5).map((it) => chip(it.title, it.link, it.source)).filter(Boolean),
  };
}
