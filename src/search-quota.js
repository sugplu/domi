// Fair shares of web search. Our search server makes at most about 100 searches a day for all of Domi (its own cap,
// DOMI_SEARCH_USD $0.50 at about $0.005 a search), so a few people must not be able to use them up for everyone.
// Each search is counted in the day's ledger (src/budget.js), under the same scrambled one-day ids as the dollar
// shares (never an address), and the counts are deleted with them:
//   - a person (one IPv4 address, or one IPv6 /64): SEARCH_PERSON_DAILY, 5 a day
//   - an IPv6 /56 (one home): SEARCH_NET56_DAILY, 10; an IPv6 /48 (one site, or one tunnel-broker block): 15
//   - once SEARCH_RESERVE (40) or fewer of the day's searches are left, only someone whose address and networks haven't
//     searched yet today may search: the last ones go one each to people who come later
//   - SEARCH_DAY_MAX: the most this Worker makes in a day (preview: 10, so the preview address can't spend
//     production's searches; unset in production, where the search server's own cap is the limit)
//
// SEARCHES IN FLIGHT COUNT. A search takes its place in the ledger BEFORE the search server is asked, in one call to
// the day's Durable Object (which runs one call at a time), so a burst of searches that all arrive before any of them
// is answered is held to the same numbers as searches made one after another (the fifth review: 20 addresses x 5 at
// once at the start of the day used to drain all 100). What is left is worked out from:
//   - this Worker's own count (`srch:day`): every search it has counted today, in flight or answered, less the ones the
//     search server said it didn't make. Each search is in it once, from the moment it is counted.
//   - the search server's own word, with every search it counted and with its "out for today": `used` (Domi's
//     searches it has counted today, this one included; the preview Worker's too, if it searched) and `limit` (the
//     day's most). Domi keeps the highest `used` it has heard (searches answer out of order; the count never goes down
//     during the day) and the `limit` that came with it, plus the searches in flight that were counted here after the
//     one that brought that number (those can't be in it). Until the server has said anything today, `used` is 0 and
//     `limit` is SEARCH_POOL (100, the server's cap).
//   left = limit - the larger of (this Worker's count) and (the server's `used` + the searches counted here since)
// So a search is never counted twice, what is left is never more than this ledger can know, and with only this Worker
// on the search server it is exact (less any search the server may still give back). Each search in flight is a
// ticket in the ledger until it is settled; a ticket not settled within SEARCH_FLY_MS (a Worker that died mid-search)
// stops counting as in flight, and its search stays in this Worker's count.
// A person's and a network's counts go up when the search is counted and down only when the search server says the
// search was not made (`counted: false`), so they hold under any concurrency too. Someone who hasn't searched today
// (nor anyone on their networks) may always try, even when nothing seems left: a cap the owner raised during the day
// is found that way (their search brings the new numbers), and each newcomer is still one search.
// What this can't stop: someone with dozens of addresses (VPN or Tor exits, many /48s) can still use the day's searches
// up, with 52 IPv4 addresses or 44 IPv6 /48s, at once or one at a time (README "Web search"). That costs nothing more
// (the search server's cap holds), but web search is off for everyone until midnight.
//
// This file is only the counting, over the day's Durable Object storage; the Budget object calls it
// (Budget.searchSlot, searchDone, searches) and src/tools/websearch.js decides when.

/** Every key this file writes starts with this (the day's cleanup deletes them with the per-person counts). */
export const SEARCH_PREFIX = "srch:";
const DAY = "srch:day"; // searches this Worker counted today and didn't give back (made, maybe made, or in flight)
const USED = "srch:used"; // the highest count of Domi's searches today that the search server has said
const USED_AT = "srch:usedAt"; // when the search that brought that count was counted here
const LIMIT = "srch:limit"; // the day's most, as the search server said it with that count
const FLY = "srch:fly:"; // one key per search in flight: the time it was counted
const countKey = (id) => `srch:n:${id}`;
/** A search not settled after this long (the Worker that made it died) no longer counts as in flight. Its count stays. */
export const SEARCH_FLY_MS = 2 * 60 * 1000;

const whole = (v, fallback) => {
  if (v === undefined || v === null || v === "") return fallback;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback;
};

/** The limits (production's numbers are the defaults; wrangler.jsonc says the same, and a test holds them together). */
export function searchLimits(env = {}) {
  return {
    person: whole(env.SEARCH_PERSON_DAILY, 5),
    net56: whole(env.SEARCH_NET56_DAILY, 10),
    net48: whole(env.SEARCH_NET48_DAILY, 15),
    reserve: whole(env.SEARCH_RESERVE, 40),
    dayMax: whole(env.SEARCH_DAY_MAX, Infinity),
    // The search server's cap for Domi (its DOMI_SEARCH_USD over $0.005): what is assumed until it says its own numbers.
    pool: whole(env.SEARCH_POOL, 100),
  };
}

/**
 * The ids one search counts under: the person, and up to two IPv6 networks ([{ id, tier: "56" | "48" }], as Budget.reserve
 * takes them). With `pool` "onion", `who` is the onion pool's id (everyone who came through the onion mirror): it makes
 * as many searches as one IPv6 /48, and has no networks.
 */
function groupsOf(who, nets, lim, pool = "") {
  const groups = [];
  if (typeof who === "string" && who && pool === "onion") return [{ id: who, max: lim.net48, reason: "search_onion" }];
  if (typeof who === "string" && who) groups.push({ id: who, max: lim.person, reason: "search_person" });
  for (const n of Array.isArray(nets) ? nets.slice(0, 2) : []) {
    if (!n || typeof n.id !== "string" || !n.id || groups.some((g) => g.id === n.id)) continue;
    groups.push({ id: n.id, max: n.tier === "48" ? lim.net48 : lim.net56, reason: "search_net" });
  }
  return groups;
}

/** How many searches are in flight now (tickets younger than SEARCH_FLY_MS) that were counted here after `since`. */
async function inFlightSince(storage, since, now) {
  let n = 0;
  for (const t of (await storage.list({ prefix: FLY })).values()) if (now - Number(t) < SEARCH_FLY_MS && Number(t) > since) n++;
  return n;
}

/**
 * What is left of the day's searches for anyone, the searches in flight taken off: the limit less the larger of this
 * Worker's own count and the search server's last count with the searches counted here since.
 */
export async function searchRoom(storage, env, now = Date.now()) {
  const lim = searchLimits(env);
  const mine = whole(await storage.get(DAY), 0);
  const used = whole(await storage.get(USED), 0);
  const since = whole(await storage.get(USED_AT), -1);
  const limit = whole(await storage.get(LIMIT), lim.pool);
  return limit - Math.max(mine, used + (await inFlightSince(storage, since, now)));
}

/**
 * Counts one search before it is made, and holds it as in flight. Answers { ok: true, ticket } or { ok: false, reason }:
 * search_person (this address has made its searches today), search_net (its IPv6 network has), search_onion (the onion
 * pool has: everyone who came through the onion mirror together), search_saved (the
 * day's last searches are kept for people who haven't searched yet), search_day (the day's are used: this Worker's
 * own most, or nothing is left and this person has searched today). The ticket goes back with doneSearch().
 */
export async function takeSearch(storage, env, { who = "", nets = [], pool = "" } = {}, now = Date.now()) {
  const lim = searchLimits(env);
  const day = whole(await storage.get(DAY), 0);
  if (day + 1 > lim.dayMax) return { ok: false, reason: "search_day" };
  const groups = groupsOf(who, nets, lim, pool);
  for (const g of groups) {
    g.n = whole(await storage.get(countKey(g.id)), 0);
    if (g.n + 1 > g.max) return { ok: false, reason: g.reason };
  }
  // Someone who hasn't searched today (nor anyone on their networks) may always try: one search each.
  const room = await searchRoom(storage, env, now);
  if (room <= lim.reserve && groups.some((g) => g.n > 0)) return { ok: false, reason: room <= 0 ? "search_day" : "search_saved" };
  for (const g of groups) await storage.put(countKey(g.id), g.n + 1);
  await storage.put(DAY, day + 1);
  const ticket = crypto.randomUUID();
  await storage.put(FLY + ticket, now);
  return { ok: true, ticket };
}

/**
 * A search is over: its ticket is no longer in flight. `counted: false` (the search server says it wasn't made: refused
 * before it was counted, or given back) gives the person's, the networks' and the day's count back; anything else
 * keeps them (made, may have been paid for, or nobody knows). `used` and `limit`: the search server's numbers, when it
 * said them (a server that says only `left` is read as limit - left, with the limit Domi already knows). A ticket
 * settles once: a second doneSearch with it changes nothing.
 */
export async function doneSearch(storage, env, { who = "", nets = [], pool = "", ticket = "", counted, used, limit, left } = {}) {
  const key = typeof ticket === "string" && /^[0-9a-f-]{36}$/.test(ticket) ? FLY + ticket : "";
  const takenAt = key ? await storage.get(key) : undefined;
  if (takenAt === undefined) return { ok: false };
  await storage.delete(key);
  if (counted === false) {
    for (const g of groupsOf(who, nets, searchLimits({}), pool)) {
      const n = whole(await storage.get(countKey(g.id)), 0);
      if (n > 0) await storage.put(countKey(g.id), n - 1);
    }
    const day = whole(await storage.get(DAY), 0);
    if (day > 0) await storage.put(DAY, day - 1);
  }
  if (!Number.isInteger(used) && Number.isInteger(left) && left >= 0) {
    limit = whole(await storage.get(LIMIT), searchLimits(env).pool);
    used = Math.max(0, limit - left);
  }
  // The search server's newest word. Searches answer out of order, so only a count at least as high as the last one
  // heard is newer (the count never goes down during the day), and the limit that came with it is the one that holds.
  // A higher count also moves the line after which searches counted here can't be in it: this search's own start.
  if (Number.isInteger(used) && used >= 0) {
    const had = await storage.get(USED);
    if (!Number.isInteger(had) || used >= had) {
      if (!Number.isInteger(had) || used > had) {
        await storage.put(USED, used);
        await storage.put(USED_AT, whole(takenAt, 0));
      }
      if (Number.isInteger(limit) && limit >= 0) await storage.put(LIMIT, limit);
    }
  }
  return { ok: true };
}

/** How many searches one id made today (the /private receipt shows a caller their own). */
export async function searchesOf(storage, { who = "" } = {}) {
  if (!/^[0-9a-f]{32}$/.test(String(who))) return 0;
  return whole(await storage.get(countKey(who)), 0);
}
