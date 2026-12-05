// Hacker News via the Algolia API (front page, or a search).

import { getJson, ago, chip } from "./fetch.js";

export function parseHn(json, limit = 8) {
  return (json?.hits || []).filter((h) => h.title).slice(0, limit).map((h) => ({
    title: h.title,
    url: h.url || `https://news.ycombinator.com/item?id=${h.objectID}`,
    discuss: `https://news.ycombinator.com/item?id=${h.objectID}`,
    points: h.points ?? 0,
    comments: h.num_comments ?? 0,
    created: h.created_at,
  }));
}

export async function hackerNews({ query = "" } = {}, ctx = {}) {
  const q = String(query || "").trim().slice(0, 100);
  const url = q
    ? `https://hn.algolia.com/api/v1/search?query=${encodeURIComponent(q)}&tags=story&hitsPerPage=8`
    : "https://hn.algolia.com/api/v1/search?tags=front_page&hitsPerPage=10";
  // The front page is kept for five minutes; a search (the person's words are in its address) is never kept.
  const items = parseHn(await getJson(url, { ttl: q ? 0 : 300 }));
  if (!items.length) return { text: `Hacker News has no stories for "${q}".`, sources: [] };
  const now = ctx.now || new Date();
  return {
    text: `${q ? `Hacker News stories about "${q}"` : "Hacker News front page right now"}:\n${items.map((h, i) => `${i + 1}. ${h.title} (${h.points} points, ${h.comments} comments, ${ago(h.created, now)})`).join("\n")}`,
    sources: items.slice(0, 4).map((h) => chip(h.title, h.discuss, "Hacker News")).filter(Boolean),
  };
}
