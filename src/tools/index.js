// Domi's live tools: the definitions the model sees and the dispatcher that runs them.

import { news, TOPICS } from "./news.js";
import { wikipedia, currentEvents, onThisDay } from "./wiki.js";
import { weather } from "./weather.js";
import { roads } from "./roads.js";
import { hackerNews } from "./hn.js";
import { cryptoPrice } from "./crypto.js";
import { readLink } from "./readlink.js";
import { calculate, convert } from "./calc.js";
import { dateTime } from "./datetime.js";
import { lookUp } from "./lookup.js";
// web_search is offered only where the search server is there (withWebSearch in ./websearch.js), so it is not in TOOL_DEFS.
import { webSearch, WEB_SOURCE } from "./websearch.js";

const fn = (name, description, properties = {}, required = []) => ({
  type: "function",
  function: { name, description, parameters: { type: "object", properties, required } },
});
const str = (description, extra = {}) => ({ type: "string", description, ...extra });

export const TOOL_DEFS = [
  fn("news", "Latest news headlines from newsroom RSS feeds (NPR, BBC, ESPN, The Verge, TechCrunch, KPBS San Diego). Use for any question about current news.", {
    topic: str("Section", { enum: TOPICS }),
    query: str("Optional words to filter headlines, e.g. 'Chargers' or 'election'"),
  }),
  fn("current_events", "Wikipedia's Current events portal: a sourced summary of today's and yesterday's world news. Good for 'what happened today in the world'."),
  fn("wikipedia", "Look up a person, place, thing or idea on Wikipedia and get its summary.", {
    query: str("What to look up"),
    lang: str("Wikipedia language code, e.g. en or es", { enum: ["en", "es", "fr", "de", "pt", "it"] }),
  }, ["query"]),
  fn("look_up", "Look something up and get numbered lines to cite: a full-text search of Wikipedia (article text, with the date each article was last edited) plus a search of today's newsroom headlines. Use it for facts you are not sure of, recent events, people, places, companies, 'who won', 'when did', 'is it true that'. It is NOT a full web search: it will not find shops, reviews, prices or small websites.", {
    query: str("A few plain search words, e.g. '2026 World Cup final' (not a whole sentence)"),
    lang: str("Wikipedia language code, e.g. en or es", { enum: ["en", "es", "fr", "de", "pt", "it"] }),
  }, ["query"]),
  fn("on_this_day", "Historical events that happened on a calendar date (defaults to today).", {
    month: { type: "integer", description: "1-12" },
    day: { type: "integer", description: "1-31" },
  }),
  fn("weather", "Current weather, forecast and alerts for a US place from the National Weather Service. Pass the city the user named. Pass 'here' ONLY when the user asks about their own location and names no place; never guess where they are.", {
    place: str("City and state, e.g. 'Barstow, CA'; or 'here' only when the user asks about their own location"),
  }, ["place"]),
  fn("roads", "Live road status for ANY California highway, from Caltrans highway conditions and CHP traffic incidents (plus our own I-5 Buddy and Vegas Buddy apps for I-5 and I-15): closures, crashes, hazards, lane reductions, chain controls, fog and wind advisories. Use it for every question about traffic, closures or driving conditions on a California road; never answer those from memory. Not for roads outside California or for city streets.", {
    route: str("The highway, or up to three: 'I-80', 'US-101 and SR-99', 'the 405', 'PCH', 'Donner'. Use 'chains' for the statewide chain control list"),
    near: str("Optional city to focus on, e.g. 'Oceanside' or 'Truckee'"),
  }, ["route"]),
  fn("hacker_news", "Hacker News front page, or stories about a tech topic.", {
    query: str("Optional topic; leave empty for the front page"),
  }),
  fn("crypto_price", "Live crypto spot price in USD from Coinbase.", {
    symbol: str("Ticker or name, e.g. BTC, ETH, solana"),
  }, ["symbol"]),
  fn("read_link", "Open a web page link the user gave and read its text (for summaries, questions or critiques of that page).", {
    url: str("The full http(s) link"),
  }, ["url"]),
  fn("calculate", "Exact math: arithmetic, percentages (15% of 80), powers, roots, trig, factorials. Use for any number crunching, tips, splits.", {
    expression: str("The math expression, e.g. '(84.50*1.2)/3' or 'sqrt(2)'"),
  }, ["expression"]),
  fn("convert_units", "Convert between units: length, weight, volume, temperature, speed, time, data, area.", {
    value: { type: "number", description: "The amount" },
    from: str("Unit to convert from, e.g. mi, kg, F, cups"),
    to: str("Unit to convert to, e.g. km, lb, C, ml"),
  }, ["value", "from", "to"]),
  fn("date_time", "Current date and time, here or in other cities/time zones.", {
    timezone: str("City or IANA time zone, e.g. 'Tokyo' or 'Europe/Paris'; empty for the user's local time"),
  }),
];

const RUN = {
  news, current_events: currentEvents, wikipedia, look_up: lookUp, on_this_day: onThisDay, weather, roads,
  hacker_news: hackerNews, crypto_price: cryptoPrice, read_link: readLink, calculate, convert_units: convert, date_time: dateTime,
  web_search: webSearch,
};

export const STATUS = {
  news: "Checking the headlines", current_events: "Reading today's world news", wikipedia: "Looking it up on Wikipedia",
  look_up: "Looking it up",
  on_this_day: "Flipping through history", weather: "Checking the weather", roads: "Checking the road",
  hacker_news: "Reading Hacker News", crypto_price: "Checking prices", read_link: "Reading that page",
  calculate: "Doing the math", convert_units: "Converting", date_time: "Checking the clock",
  web_search: "Searching the web privately",
};

/** The name the "checked" line under an answer gives a tool's source when the tool does not name one itself. */
export const SOURCE_NAME = {
  news: "newsroom feeds", current_events: "Wikipedia's Current events", wikipedia: "Wikipedia", on_this_day: "Wikipedia",
  weather: "National Weather Service", roads: "live road feeds", hacker_news: "Hacker News", crypto_price: "Coinbase",
  read_link: "the page you linked", look_up: "Wikipedia and newsroom headlines", web_search: WEB_SOURCE,
};

/** Tools that work an answer out in code (no source to be out of date). */
export const EXACT_TOOLS = new Set(["calculate", "convert_units", "date_time"]);

export function parseArgs(raw) {
  if (raw && typeof raw === "object") return raw;
  try {
    const v = JSON.parse(raw || "{}");
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
}

/**
 * Runs one tool call. Always resolves to { text, sources } (errors become plain text for the model), plus what
 * the code knows about the result and the model never writes:
 * - live: true when a source really answered (false for a failure, and for a tool that needs no source)
 * - source: the source's name for the "checked" line under the answer; asOf: the source's own time (ISO) if it gave one
 * - needArea: true when the tool wanted the visitor's area and the person has not shared it
 * - exact: true when the calculator, the converter or the clock worked the answer out (never on their error text, and
 *   never when a tool failed)
 * - shown, missed: the clock's places, the zones it gave a time for and the places it was asked for and gave none, by
 *   the zone's canonical name (src/tools/datetime.js, zoneKey), for the answer's "worked out exactly" (src/chat.js)
 */
export async function runTool(name, args, ctx) {
  const f = Object.hasOwn(RUN, name) ? RUN[name] : null;
  if (!f) return { text: `There is no tool called ${name}.`, sources: [], live: false };
  try {
    const out = await f(args || {}, ctx);
    const sources = (out?.sources || []).filter(Boolean);
    const asOf = typeof out?.asOf === "string" && Number.isFinite(Date.parse(out.asOf)) ? out.asOf : "";
    return {
      text: String(out?.text || "").slice(0, 16000),
      sources,
      live: out?.live === true || (out?.live !== false && sources.length > 0),
      source: String(out?.source || "").slice(0, 60),
      asOf,
      ...(out?.needArea === true ? { needArea: true } : {}),
      ...(out?.exact === true ? { exact: true } : {}),
      ...(Array.isArray(out?.shown) ? { shown: out.shown.map(String) } : {}),
      ...(Array.isArray(out?.missed) ? { missed: out.missed.map(String) } : {}),
    };
  } catch (e) {
    return { text: `The ${name} source failed just now (${e?.message || "error"}). Tell the user plainly and answer with what you know, marked as possibly out of date.`, sources: [], live: false };
  }
}
