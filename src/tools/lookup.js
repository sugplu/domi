// look_up: the closest thing to a web search that needs no key and no rented index. It searches the full
// text of Wikipedia (snippets, the opening text of the best two articles, and when each was last edited) and
// the headlines of every newsroom feed Domi reads, and returns numbered lines the answer can cite: [1], [2].
// It is NOT a general web search (no shops, reviews or small sites), and it says so to the model every time.
//
// The search words go to Wikipedia only, in a request that carries Domi's name and nothing of the visitor;
// that request is never kept in the edge cache. The newsroom feeds are fetched whole and searched here.

import { getJson, getText, cachedParsed, decodeEntities, stripTags, ago, chip } from "./fetch.js";
import { FEEDS, parseFeed, headlineWords } from "./news.js";

const LANGS = new Set(["en", "es", "fr", "de", "pt", "it"]);
const MAX_OUT = 3500;
const NEWS_TTL = 300;

const clean = (s, max) => decodeEntities(stripTags(String(s || ""))).replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);

/** Wikipedia's full-text search answer -> [{ title, snippet, edited }] (markup stripped). */
export function parseFullText(json) {
  return (json?.query?.search || []).filter((h) => h && h.ns === 0 && h.title).slice(0, 5).map((h) => ({
    title: clean(h.title, 120),
    snippet: clean(h.snippet, 300),
    edited: /^\d{4}-\d{2}-\d{2}T/.test(String(h.timestamp || "")) ? String(h.timestamp).slice(0, 10) : "",
  }));
}

/** An article's opening text from prop=extracts (plain text), or "". */
export function parseExtract(json) {
  const p = (json?.query?.pages || [])[0];
  return p && !p.missing ? clean(p.extract, 1000) : "";
}

const wikiUrl = (lang, title) => `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(title.replace(/ /g, "_"))}`;

async function searchWikipedia(q, lang) {
  // The person's words are in this address: it is never kept in the edge cache (ttl 0).
  const hits = parseFullText(await getJson(`https://${lang}.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(q)}&srlimit=5&srprop=snippet%7Ctimestamp&format=json&formatversion=2`, { ttl: 0, timeout: 5000, maxBytes: 200 * 1024 }));
  const extracts = await Promise.allSettled(hits.slice(0, 2).map((h) =>
    getJson(`https://${lang}.wikipedia.org/w/api.php?action=query&prop=extracts&explaintext=1&exintro=1&exchars=1200&redirects=1&titles=${encodeURIComponent(h.title)}&format=json&formatversion=2`, { ttl: 600, timeout: 5000, maxBytes: 200 * 1024 }).then(parseExtract)));
  return hits.map((h, i) => ({ ...h, text: (extracts[i]?.status === "fulfilled" && extracts[i].value) || h.snippet, url: wikiUrl(lang, h.title) }));
}

/** Every newsroom headline Domi can read right now (each feed once), kept as one small list for five minutes. */
export async function allHeadlines() {
  return cachedParsed("news-all-v1", NEWS_TTL, async () => {
    const feeds = new Map();
    for (const list of Object.values(FEEDS)) for (const f of list) feeds.set(f.url, f.name);
    const results = await Promise.allSettled([...feeds].map(async ([url, name]) =>
      parseFeed(await getText(url, { ttl: NEWS_TTL, timeout: 5000, accept: "application/rss+xml, application/atom+xml, application/xml, text/xml" }), name)));
    const seen = new Set();
    const all = [];
    for (const r of results) {
      if (r.status !== "fulfilled") continue;
      for (const it of r.value.slice(0, 40)) {
        const k = it.title.toLowerCase().slice(0, 60);
        if (seen.has(k)) continue;
        seen.add(k);
        all.push({ title: it.title.slice(0, 200), link: it.link, date: it.date ? it.date.toISOString() : "", source: it.source });
      }
    }
    if (!all.length) throw new Error("no feeds");
    return all.slice(0, 500);
  });
}

/**
 * The headlines that are about the query: every search word for a one- or two-word query, at least two for a
 * longer one (a single shared word like "new" is not a match). Best first, then newest.
 */
export function matchHeadlines(items, query, limit = 4) {
  const ws = [...new Set(headlineWords(query))];
  if (!ws.length) return [];
  const need = Math.min(ws.length, 2);
  const has = (title, w) => new RegExp(`(^|[^a-z0-9áéíóúñü])${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "i").test(title);
  return items
    .map((it) => ({ it, s: ws.filter((w) => has(it.title, w)).length }))
    .filter((x) => x.s >= need)
    .sort((a, b) => b.s - a.s || (Date.parse(b.it.date) || 0) - (Date.parse(a.it.date) || 0))
    .slice(0, limit)
    .map((x) => x.it);
}

export async function lookUp({ query, lang = "en" } = {}, ctx = {}) {
  const q = String(query || "").replace(/\s+/g, " ").trim().slice(0, 200);
  if (!q) return { text: "No search words were given.", sources: [], live: false };
  const L = LANGS.has(String(lang || "").toLowerCase()) ? String(lang).toLowerCase() : "en";
  const now = ctx.now || new Date();
  const [wiki, news] = await Promise.allSettled([searchWikipedia(q, L), allHeadlines()]);
  const lines = [];
  const sources = [];
  const from = [];
  const add = (line, title, url, source) => {
    const n = sources.length + 1;
    const c = chip(`[${n}] ${title}`, url, source);
    if (!c) return;
    sources.push(c);
    lines.push(`[${n}] ${line}`);
  };
  if (wiki.status === "fulfilled" && wiki.value.length) {
    from.push("Wikipedia");
    wiki.value.slice(0, 4).forEach((h, i) => add(`Wikipedia, "${h.title}"${h.edited ? ` (article last edited ${h.edited})` : ""}: ${(i < 2 ? h.text : h.snippet).slice(0, i < 2 ? 1000 : 300)}`, h.title, h.url, "Wikipedia"));
  }
  if (news.status === "fulfilled") {
    const hits = matchHeadlines(news.value, q);
    if (hits.length) from.push("newsroom headlines");
    for (const it of hits) add(`${it.source} headline${it.date ? ` (${ago(it.date, now)})` : ""}: ${it.title}`, it.title, it.link, it.source);
  }
  const down = [wiki.status !== "fulfilled" ? "Wikipedia" : "", news.status !== "fulfilled" ? "the newsroom feeds" : ""].filter(Boolean);
  const downLine = down.length ? `${down.join(" and ")} didn't answer just now.` : "";
  if (!lines.length) {
    return {
      text: [`Nothing was found for "${q}" in Wikipedia or today's newsroom headlines.`, downLine, "This is not a full web search, so the answer may exist elsewhere. Tell the user plainly that you couldn't find it; do not guess."].filter(Boolean).join(" "),
      sources: [],
      live: false,
    };
  }
  const head = `Looked up "${q}" in ${from.join(" and ")} (not a full web search).`;
  const foot = `${downLine ? downLine + " " : ""}Cite each fact with its number, like [1]. If these lines don't answer the question, say you couldn't find it; do not fill the gap from memory.`;
  let body = lines.join("\n");
  if (head.length + body.length + foot.length + 2 > MAX_OUT) body = body.slice(0, MAX_OUT - head.length - foot.length - 4) + "…";
  return { text: `${head}\n${body}\n${foot}`, sources, source: from.join(" and "), live: true };
}
