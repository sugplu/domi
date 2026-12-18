// GET /api/seen: the receipt behind /private. For the request that asks, it says what Domi's code read, what
// it ignored, what it counted the caller under, and everything that is kept and for how long. Every lifetime
// comes from the constant the code itself uses, so this page can't drift from the code. No AI, nothing stored.
//
// It shows a caller their OWN counts only: never the day's totals, never what is left of the budget.

import { json, personKey, clientIp, isOnion, SECURITY_HEADERS } from "./http.js";
import { netKeys } from "./ip.js";
import { budgetStub, caps, daySalt, personId, PERSON_KEEP_MS, PROOF_TTL_MS, RESERVATION_KEEP_MS } from "./budget.js";
import { ONION_HEADER } from "./onion.js";
import { REPORT_TTL_S, reportLimits } from "./report.js";
import { BRIEF_TTL_MS } from "./brief.js";
import { SEARCH_COUNT_KEEP_S } from "./tools/websearch.js";
import { searchLimits } from "./search-quota.js";
import { homeOn, homeMine, homeLimits, homeShares, HOME_KEEP_MS, HOME_CLEAR_MS } from "./home.js";

/** The rate limiters' window (wrangler.jsonc "period"; a test holds the two together). */
export const LIMITER_WINDOW_S = 60;
/** The longest any public page Domi fetched stays in Cloudflare's edge cache (a test checks every ttl in src/). */
export const EDGE_CACHE_MAX_S = 24 * 60 * 60;

/** Request headers every browser sends that Domi's code never reads. /api/seen looks only at whether each is there. */
export const IGNORED_HEADERS = ["user-agent", "accept-language", "referer", "cookie"];

/** Everything that is kept, anywhere, with its lifetime in seconds (0 = not kept on our side at all). */
export function keptList({ backup = true } = {}) {
  return [
    { what: "Your messages, photos, documents and voice", where: "Nowhere on our side. They go to the AI model to make the answer and are gone.", seconds: 0 },
    ...(!backup ? [] : [{ what: "A question Domi's backup engine answered (only when Cloudflare's AI is down or a daily limit is used up; the line under the answer says so)", where: "The working memory of the AI engine on a computer Dominares owns, until newer questions replace it or it is cleared, this long after the engine's last question. Its code writes no question or answer to a file or a log.", seconds: HOME_CLEAR_MS / 1000 }]),
    { what: "Your chat history", where: "Only in your own browser tab (text only; photos and document text are not kept across a reload). New chat or Forget this chat clears it.", seconds: 0 },
    { what: "Your Memory notes (only if you turn Memory on) and anything else Domi's pages keep in your browser", where: `Only in your own browser, never on our side. Notes go along with a question as its context and are gone with the answer${backup ? " (from the backup engine, 5 minutes after its last question)" : ""}. Privacy and memory (the + menu) shows them and erases them in one tap.`, seconds: 0 },
    { what: "A file you open on this device (CSV, JSON or text) and what Domi's code works out in your browser", where: "Only in that page's memory, never uploaded. Domi gets the column names and first rows only if you tap to share them.", seconds: 0 },
    { what: "How much of today's share your connection has used (dollars of AI time and web searches, number of web searches, voice characters, number of reports), or, through the onion address, the onion pool has", where: "The day's ledger, under a scrambled id, never your address.", seconds: PERSON_KEEP_MS / 1000 },
    { what: "The day's random salt that the scrambled ids are made with", where: "The day's ledger. Once it is deleted, nobody can tie that day's ids to an address.", seconds: PERSON_KEEP_MS / 1000 },
    { what: "A request that crashed before it finished (its cost estimate, under your scrambled id)", where: "The day's ledger.", seconds: RESERVATION_KEEP_MS / 1000 },
    ...(!backup ? [] : [{ what: "How many answers Domi's backup engine wrote today: for everybody together, for your connection and, for IPv6, its networks", where: "One object on our Cloudflare account, under the same scrambled ids, never your address and never the words.", seconds: HOME_KEEP_MS / 1000 }]),
    { what: "Request counts for the rate limits", where: "Cloudflare's rate limiter, under your scrambled id, never your address.", seconds: LIMITER_WINDOW_S },
    { what: "Fingerprints (SHA-256) of answers and pictures Domi made, never the text or the picture", where: "One object on our Cloudflare account. They let Listen read only Domi's own answers, let Domi keep only its real earlier answers in a chat, and say which of those drew on no attached material (web search stays off while Domi still reads one that did).", seconds: PROOF_TTL_MS / 1000 },
    { what: "A report, only if you press Send on a report form", where: "Workers KV on our Cloudflare account. No address, no id.", seconds: REPORT_TTL_S },
    { what: "Copies of public pages Domi fetched (a feed, a forecast, a road report)", where: "Cloudflare's edge cache, under the public page's own address. Nothing in it says who asked, and search words are never cached.", seconds: EDGE_CACHE_MAX_S },
    { what: "The daily brief's parts (headlines, roads, weather by area)", where: "The server's memory.", seconds: BRIEF_TTL_MS / 1000 },
    { what: "How many web searches Domi made today: one number for everybody together, never the words or who searched", where: "Our own search server (search.dominares.org), which asks Brave Search for Domi.", seconds: SEARCH_COUNT_KEEP_S },
    { what: "Domi's own tally of today's web searches, our search server's last count of them and its limit (numbers for everybody together), and each search still under way (only the moment it started)", where: "The day's ledger. No person, no address, no id, never the words.", seconds: PERSON_KEEP_MS / 1000 },
    { what: "The day's spending totals (how much everybody together spent)", where: "The day's ledger. No person, no address, no id.", seconds: -1 },
  ];
}

/** What the code reads from any request, by its address (the onion mirror's requests: below). */
const READ = [
  { name: "cf-connecting-ip", why: "your address as the network reports it: to count requests and today's share, scrambled before anything is kept" },
  { name: "origin", why: "to refuse requests from other websites" },
  { name: "content-type and content-length", why: "to read what you sent and cap its size" },
  { name: "the body you sent", why: "your messages or search words, your browser's time zone (not in a Private session), your Memory notes if you turned Memory on, and the switches you set" },
];

/** The same for a request through the onion mirror: the mirror's key instead of an address, which is never read. */
const READ_ONION = [
  { name: ONION_HEADER, why: "the onion mirror's key: it matched, so this request is counted in the onion pool, and the address the network reported (the mirror's own) is not read at all" },
  ...READ.slice(1),
];

export async function handleSeen(request, env, ctx = {}) {
  const now = ctx.now || new Date();
  const url = new URL(request.url);
  // Through the onion mirror the network reports the mirror's own address: it is never read, shown or counted
  // (src/onion.js). The request is counted in the onion pool, and this receipt shows the pool.
  const onion = isOnion(request);
  const ip = onion ? "" : clientIp(request);
  const counted = personKey(request);
  const salt = await daySalt(env, now);
  const id = await personId(salt, counted);
  let today = { usd: 0, chars: 0, reports: 0 };
  let searches = 0;
  try {
    const ledger = budgetStub(env, now);
    if (ledger) today = await ledger.mine({ who: id });
    if (ledger) searches = Number(await ledger.searches({ who: id })) || 0;
  } catch { /* the counts stay at zero; the rest of the receipt is still true */ }
  // The backup engine's answers, shown where there is one (src/home.js).
  const backup = homeOn(env) ? { used: await homeMine(env, id), limit: homeShares(homeLimits(env), { who: id, pool: onion ? "onion" : "" })[0].day } : null;
  const c = caps(env);
  const cf = onion ? {} : request.cf || {};
  const used = { usd: Math.round(today.usd * 1e6) / 1e6, voiceChars: today.chars, reports: today.reports, searches, ...(backup ? { backup: backup.used } : {}) };
  const you = onion
    ? {
        address: "",
        via: "onion",
        countedAs: "the onion pool",
        countedHow: "one daily share for everyone who comes through Domi's onion address, never the mirror's own address",
        idToday: id,
        networks: 0,
        today: used,
        // The onion pool's day: its own dollars, and one IPv6 /48's speech, reports and web searches.
        limits: { usd: c.onionUsd, voiceChars: c.onionVoiceChars, reports: reportLimits(env).net48, searches: searchLimits(env).net48, ...(backup ? { backup: backup.limit } : {}) },
      }
    : {
        // Shown to the caller only, in this answer only (no-store). It is not written anywhere.
        address: ip === "anon" ? "" : ip,
        countedAs: counted,
        countedHow: counted.endsWith("::/64") ? "your IPv6 /64 network (one home or phone)" : "your IPv4 address",
        idToday: id,
        networks: netKeys(ip).length,
        today: used,
        limits: { usd: c.personUsd, voiceChars: c.personVoiceChars, reports: reportLimits(env).person, searches: searchLimits(env).person, ...(backup ? { backup: backup.limit } : {}) },
      };
  return json({
    ok: true,
    at: now.toISOString(),
    you,
    request: {
      // What the code reads from any request.
      read: onion ? READ_ONION : READ,
      // Sent by every browser; Domi's code has no line that reads their value. Here: only whether each is present.
      ignored: IGNORED_HEADERS.map((name) => ({ name, sent: request.headers.has(name) })),
      queryString: url.search.length > 1,
    },
    place: onion
      ? {
          // Cloudflare's guess would be of the mirror's place, never the visitor's: it is not looked at.
          attached: false,
          used: false,
          mirror: true,
          rule: "Never on the onion address: the only place the network could guess there is the mirror's, not yours. \"Use my rough area\" does nothing there.",
        }
      : {
          // Cloudflare attaches a city-level guess to every request. Domi's code looks at it only after the tap.
          attached: cf.latitude != null || !!cf.city,
          used: false,
          rule: "Used only for a chat or a brief sent after you tap \"Use my rough area\", and only for that request.",
        },
    headers: {
      "referrer-policy": SECURITY_HEADERS["referrer-policy"],
      "content-security-policy": SECURITY_HEADERS["content-security-policy"],
      "permissions-policy": SECURITY_HEADERS["permissions-policy"],
    },
    kept: keptList({ backup: !!backup }),
    network: onion
      ? "This request came through Domi's onion mirror, over Tor. Cloudflare and Domi's server got the mirror's connection, not yours, and Domi's own code never stores an address."
      : "Domi runs on Cloudflare's network. Like any network that carries a web request, Cloudflare sees the address you connect from and the address of the page you ask for. Domi's own code never stores your address.",
  });
}
