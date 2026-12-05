// GET /api/brief: "What's up today?" in one card. Weather + top headlines + I-5 and I-15 status, straight
// from the live sources (no AI call, so it costs nothing). The weather is for Domi's home town (San Diego)
// unless the person tapped "Use my rough area" (?area=1): only then is the request's city-level location used.

import { json, isOnion } from "./http.js";
import { weather, weatherAt, HOME } from "./tools/weather.js";
import { news } from "./tools/news.js";
import { roads } from "./tools/roads.js";

/** "Tonight: A chance of rain showers after 5am. Mostly cloudy. Low around 46, ..." -> first two sentences. */
export function shortForecast(line) {
  const parts = String(line || "").split(/(?<=\.)\s+/);
  let out = parts[0] || "";
  if (parts[1] && (out + " " + parts[1]).length <= 120) out += " " + parts[1];
  return out.length > 140 ? out.slice(0, 137) + "…" : out;
}

export function briefFrom({ w, n, i5, i15, home = false }) {
  const out = { weather: null, headlines: [], roads: [] };
  if (w?.text && /^Weather for /.test(w.text)) {
    const lines = w.text.split("\n");
    const label = lines[0].replace(/^Weather for /, "").replace(/ from the US National Weather Service.*$/, "");
    const nowLine = lines.find((l) => l.startsWith("Right now:")) || "";
    const next = lines.find((l) => /^[A-Z][\w ]+: /.test(l) && !l.startsWith("Right now") && !l.startsWith("Active alerts") && !l.startsWith("No active")) || "";
    const alerts = lines.find((l) => l.startsWith("Active alerts:")) || "";
    out.weather = {
      place: label,
      now: nowLine.replace(/^Right now:\s*/, "").replace(/\.$/, ""),
      next: shortForecast(next),
      alert: alerts ? alerts.replace(/^Active alerts:\s*/, "").split(" | ")[0].slice(0, 160) : "",
      url: w.sources?.[0]?.url || "https://www.weather.gov/",
      // true: Domi's home town, not the visitor's. The page offers "Use my rough area" beside it.
      home,
    };
  } else if (w?.text) {
    out.weather = { place: "", now: "", next: "", alert: "", note: "Weather is only available for US locations.", url: "https://www.weather.gov/", home };
  }
  out.headlines = (n?.sources || []).slice(0, 5).map((s) => ({ title: s.title, url: s.url, source: s.source }));
  for (const [route, r, app] of [["I-5", i5, "I-5 Buddy"], ["I-15", i15, "Vegas Buddy"]]) {
    if (!r?.text) continue;
    const lines = r.text.split("\n");
    const inc = (lines.find((l) => l.startsWith("Incidents")) || "").replace(/^Incidents[^:]*:\s*/, "");
    const chains = (lines.find((l) => l.startsWith("Chain controls")) || "").replace(/^Chain controls:\s*/, "");
    const count = Number((inc.match(/^(\d+)/) || [])[1] || 0);
    const crashes = Number((inc.match(/(\d+) crash/) || [])[1] || 0);
    out.roads.push({ route, app, incidents: inc.replace(/\.$/, ""), count, crashes, chains: chains.replace(/\.$/, "").replace(/ \(.*$/, ""), url: r.sources?.[0]?.url || (route === "I-5" ? "https://i5.dominares.org/" : "https://vegas.dominares.org/"), ok: !!inc });
  }
  return out;
}

// The brief's parts are the same for everyone (headlines, roads) or for everyone nearby (weather),
// so they are kept in the isolate for a couple of minutes: a flood of requests can't multiply calls
// to the I-5 and Vegas Buddy Workers or the news and weather sources. A failure is kept briefly too.
export const BRIEF_TTL_MS = 2 * 60 * 1000;
const FAIL_TTL_MS = 20 * 1000;
const MAX_KEPT = 200;
const kept = new Map(); // key -> { t, ttl, value: Promise }

function cached(key, make, now = Date.now()) {
  const hit = kept.get(key);
  if (hit && now - hit.t < hit.ttl) return hit.value;
  const entry = { t: now, ttl: BRIEF_TTL_MS, value: null };
  entry.value = make().catch(() => null).then((v) => {
    if (v == null) entry.ttl = FAIL_TTL_MS;
    return v;
  });
  kept.delete(key);
  kept.set(key, entry);
  while (kept.size > MAX_KEPT) kept.delete(kept.keys().next().value);
  return entry.value;
}

/** Tests only: forget the kept brief parts. */
export function resetBriefCache() {
  kept.clear();
}

/** Weather is kept per rough area (about 10 km), never per person. */
function weatherKey(cf) {
  const lat = Number(cf?.latitude);
  const lon = Number(cf?.longitude);
  return Number.isFinite(lat) && Number.isFinite(lon) ? `weather:${lat.toFixed(1)},${lon.toFixed(1)}` : "weather:unknown";
}

export async function handleBrief(request, env, ctx = {}) {
  // The visitor's area is used only when the page says the person tapped "Use my rough area", and never through the
  // onion mirror (the only place the network could guess there is the mirror's).
  const area = !isOnion(request) && new URL(request.url).searchParams.get("area") === "1";
  // buddyOnly: the card shows counts from our own apps; it doesn't need Caltrans' and CHP's reports too.
  const tctx = { env, cf: area ? request.cf || {} : {}, area, buddyOnly: true, now: ctx.now || new Date() };
  const [w, n, i5, i15] = await Promise.all([
    area
      ? cached(weatherKey(tctx.cf), () => weather({ place: "here" }, tctx))
      : cached("weather:home", () => weatherAt(HOME.lat, HOME.lon, HOME.label, tctx)),
    cached("news:top", () => news({ topic: "top" }, tctx)),
    cached("roads:I-5", () => roads({ route: "I-5" }, tctx)),
    cached("roads:I-15", () => roads({ route: "I-15" }, tctx)),
  ]);
  return json({ ok: true, ...briefFrom({ w, n, i5, i15, home: !area }) }, 200, { "cache-control": "no-store" });
}
