// Live California road status for ANY state highway.
// - I-5 and I-15 first come from our own apps (I-5 Buddy, Vegas Buddy: CHP incidents, chain controls and
//   message signs along the whole route). Production uses service bindings I5 / VEGAS; local dev and tests
//   fall back to the public https://i5.dominares.org / https://vegas.dominares.org APIs.
// - Every highway gets Caltrans' own highway conditions, and every highway but those two gets CHP's
//   traffic incidents (src/tools/caroads.js). Up to three highways in one call.
// - No highway named (or "chains", "snow", "passes"): the statewide chain control list.
// Each source is asked on its own: one that doesn't answer is named in a plain line and the rest still answer.

import { getJson, ago, chip, UA, pacificClock } from "./fetch.js";
import { geocode } from "./wiki.js";
import {
  parseHighways, routeLabel, fetchConditions, conditionLines, fetchChp, chpIsStale, chpOnRoute, fetchChains, chainLines,
  CHAIN_LEVELS, CONDITIONS_PAGE, CHP_PAGE, CHAINS_PAGE, QUICKMAP_PAGE,
} from "./caroads.js";

export const ROUTES = {
  "I-5": { binding: "I5", origin: "https://i5.dominares.org", app: "I-5 Buddy", stretch: "I-5 across California (Mexico border to Oregon)" },
  "I-15": { binding: "VEGAS", origin: "https://vegas.dominares.org", app: "Vegas Buddy", stretch: "I-15 from San Diego/LA to the Nevada line" },
};
/** The highways our own apps cover, by number. */
const BUDDY = { 5: "I-5", 15: "I-15" };

/**
 * The one highway a string names, as our own apps know it: "I-5", "I-15", or "" for every other road.
 * (It used to answer "I-5" for anything that was not 15, so a question about US-101 got I-5's incidents.)
 */
export function normalizeRoute(r) {
  const [n] = parseHighways(r, 1);
  return BUDDY[n] || "";
}

async function fetchRoad(env, route, path) {
  const cfg = ROUTES[route];
  const svc = env?.[cfg.binding];
  if (svc && typeof svc.fetch === "function") {
    try {
      const res = await svc.fetch(new Request(cfg.origin + path, { headers: { "user-agent": UA, accept: "application/json" } }));
      if (res.ok) return await res.json();
    } catch { /* not connected (local dev): fall back below */ }
  }
  return getJson(cfg.origin + path, { ttl: 60 });
}

function signText(cms) {
  const m = cms?.message || {};
  const lines = [m.phase1?.phase1Line1, m.phase1?.phase1Line2, m.phase1?.phase1Line3, m.phase2?.phase2Line1, m.phase2?.phase2Line2, m.phase2?.phase2Line3]
    .map((x) => String(x || "").trim()).filter(Boolean);
  return lines.join(" ");
}

/** Summarizes /api/traffic + /api/chains into short facts the model can read. */
export function summarizeRoad(route, traffic, chains, { near = "", now = new Date() } = {}) {
  const cfg = ROUTES[route];
  let incidents = Array.isArray(traffic?.incidents) ? traffic.incidents : [];
  const n = String(near || "").trim().toLowerCase();
  let nearNote = "";
  if (n) {
    const f = incidents.filter((i) => `${i.detail} ${i.title}`.toLowerCase().includes(n));
    nearNote = f.length ? ` (filtered to "${near}")` : ` (nothing reported mentioning "${near}"; showing the whole route)`;
    if (f.length) incidents = f;
  }
  const kinds = {};
  for (const i of incidents) kinds[i.kind] = (kinds[i.kind] || 0) + 1;
  const kindWords = { crash: "crashes", hazard: "hazards", lane: "roadwork/lane closures", other: "closures/other" };
  const counts = Object.entries(kinds).map(([k, v]) => `${v} ${kindWords[k] || k}`).join(", ") || "nothing";
  const lines = [
    `${route} live status from our own ${cfg.app} app (CHP incidents + Caltrans), ${cfg.stretch}. Updated ${ago(traffic?.updated, now) || "recently"}.`,
    `Incidents${nearNote}: ${incidents.length} (${counts}).`,
  ];
  const sorted = [...incidents].sort((a, b) => (Date.parse(b.started) || 0) - (Date.parse(a.started) || 0));
  for (const i of sorted.slice(0, 8)) {
    const dir = i.dir ? ` ${i.dir}B` : "";
    lines.push(`- ${i.title}${dir}: ${i.detail}${i.started ? ` (${ago(i.started, now)})` : ""}${i.until ? ` until ${i.until}` : ""}`);
  }
  // Chain controls by Caltrans district.
  let chainCount = 0;
  const chainSpots = [];
  for (const d of Object.values(chains?.cc || {})) {
    for (const c of d.data || []) {
      chainCount += 1;
      const loc = c?.cc?.location || c?.location || {};
      const where = loc.nearbyPlace || loc.locationName || "";
      const status = c?.cc?.statusDescription || c?.statusDescription || c?.cc?.status || "";
      if (where || status) chainSpots.push(`${where}${status ? `: ${status}` : ""}`);
    }
  }
  lines.push(chainCount ? `Chain controls: ${chainCount} active${chainSpots.length ? ` (${chainSpots.slice(0, 5).join("; ")})` : ""}.` : "Chain controls: none reported.");
  // Message signs (unique messages, a few).
  const signs = new Map();
  for (const d of Object.values(chains?.cms || {})) {
    for (const s of d.data || []) {
      const msg = signText(s.cms);
      if (!msg || signs.has(msg)) continue;
      signs.set(msg, s.cms?.location?.nearbyPlace || "");
    }
  }
  if (signs.size) lines.push(`Overhead message signs say: ${[...signs].slice(0, 6).map(([m, p]) => `"${m}"${p ? ` near ${p}` : ""}`).join("; ")}.`);
  lines.push(`For a live map and turn-by-turn road stories, point the user to ${cfg.app} at ${cfg.origin}/ (free).`);
  return lines.join("\n");
}

const WANTS_CHAINS = /chain|snow|\bpass(es)?\b|sierra|cadenas|nieve/i;

/** The statewide chain control list (Caltrans QuickMap); when that file fails, Caltrans' conditions for the main mountain routes. */
async function chainReport(now) {
  try {
    const c = await fetchChains();
    const { lines, count } = chainLines(c.spots);
    const head = `Chain controls in California right now, from Caltrans${c.updated ? ` (updated ${pacificClock(c.updated)}, ${ago(c.updated, now)})` : ""}: ${count ? `${count} spots.` : "none anywhere. No highway has chain controls at the moment."}`;
    return {
      text: [head, ...lines, count ? CHAIN_LEVELS : "", "Conditions in the mountains change fast: tell the user to check again right before they leave."].filter(Boolean).join("\n").slice(0, 3500),
      sources: [chip("Caltrans chain controls and road conditions", CHAINS_PAGE, "Caltrans"), chip("Caltrans QuickMap", QUICKMAP_PAGE, "Caltrans")].filter(Boolean),
      asOf: c.updated || undefined,
      source: "Caltrans chain controls",
      live: true,
    };
  } catch {
    // The statewide file didn't answer: the conditions reports for the main mountain routes say the same things.
    const passes = [80, 50, 88];
    try {
      const cond = await fetchConditions(passes);
      const lines = [`Caltrans' statewide chain control list didn't answer just now. Caltrans highway conditions for the main Sierra routes instead${cond.asOf ? ` (as of ${pacificClock(cond.asOf)})` : ""}:`];
      for (const r of cond.routes) lines.push(`${routeLabel(r.label, r.number)}:`, ...conditionLines(r, 700).lines);
      return {
        text: lines.join("\n").slice(0, 3500),
        sources: passes.map((n) => chip(`Caltrans highway conditions: Highway ${n}`, CONDITIONS_PAGE + n, "Caltrans")).filter(Boolean),
        asOf: cond.asOf || undefined,
        source: "Caltrans highway conditions",
        live: true,
      };
    } catch {
      return { text: `Caltrans' chain control list and highway conditions didn't answer just now. Say so plainly and point the user to ${CHAINS_PAGE} or the Caltrans line, 1-800-427-7623.`, sources: [chip("Caltrans road conditions", CHAINS_PAGE, "Caltrans")].filter(Boolean), live: false };
    }
  }
}

const settled = (p) => p.then((value) => ({ ok: true, value }), () => ({ ok: false, value: null }));

/**
 * `route`: any California highway, or up to three ("I-80", "US-101 and SR-99", "the 405", "Donner"); empty or
 * "chains" for the statewide chain control list. `near`: a town to focus on. ctx.buddyOnly (the daily brief):
 * only our own apps' data for I-5 / I-15.
 */
export async function roads({ route = "", near = "" } = {}, ctx = {}) {
  const now = ctx.now || new Date();
  const asked = String(route || "").slice(0, 200);
  const numbers = parseHighways(asked);
  if (!numbers.length) {
    if (!asked.trim() || WANTS_CHAINS.test(asked)) return chainReport(now);
    return { text: `"${asked.slice(0, 60)}" doesn't name a California highway I can check. Ask the user for the highway number (for example I-80, US-101 or SR-99).`, sources: [], live: false };
  }
  const town = String(near || "").trim().slice(0, 80);
  const buddyRoutes = numbers.filter((n) => BUDDY[n]);
  // CHP's statewide file is asked for when a highway other than I-5 / I-15 is named (our apps already carry
  // CHP's incidents for those two), and below when one of our own apps did not answer.
  const needChp = !ctx.buddyOnly;
  let [cond, chp, ...buddies] = await Promise.all([
    ctx.buddyOnly ? { ok: false, value: null, skipped: true } : settled(fetchConditions(numbers)),
    needChp && numbers.some((n) => !BUDDY[n]) ? settled(fetchChp()) : null,
    ...buddyRoutes.map((n) => settled(Promise.allSettled([fetchRoad(ctx.env, BUDDY[n], "/api/traffic"), fetchRoad(ctx.env, BUDDY[n], "/api/chains")]))),
  ]);
  let point = null; // the town's coordinates, looked up only if CHP's own place names don't mention it
  let pointTried = false;
  const many = numbers.length > 1;
  const sections = [];
  const sources = [];
  const answered = new Set();
  let asOf = "";
  for (const n of numbers) {
    const lines = [];
    const cRoute = cond.ok ? cond.value.routes.find((r) => r.number === n) : null;
    const notAHighway = cond.ok && !cRoute && cond.value.unknown.includes(n);
    const label = BUDDY[n] || (cRoute ? routeLabel(cRoute.label, n) : `Highway ${n}`);
    if (notAHighway) {
      sections.push(`Highway ${n}: Caltrans has no state highway with that number in California. Say so and ask the user which highway they mean.`);
      continue;
    }
    // Our own apps, for I-5 and I-15.
    let buddyOk = false;
    if (BUDDY[n]) {
      const cfg = ROUTES[BUDDY[n]];
      const b = buddies[buddyRoutes.indexOf(n)];
      const [traffic, chains] = b.ok ? b.value : [];
      if (traffic?.status === "fulfilled") {
        buddyOk = true;
        lines.push(summarizeRoad(BUDDY[n], traffic.value, chains.status === "fulfilled" ? chains.value : null, { near: town, now }));
        sources.push(chip(`Live ${BUDDY[n]} status`, cfg.origin + "/", cfg.app));
        answered.add(cfg.app);
        if (!asOf && Number.isFinite(Date.parse(traffic.value?.updated))) asOf = new Date(Date.parse(traffic.value.updated)).toISOString();
      } else {
        lines.push(`${cfg.app}'s live road feed didn't answer just now${ctx.buddyOnly ? `. Say so and suggest opening ${cfg.origin}/.` : "."}`);
      }
    } else {
      lines.push(`${label} in California, live from Caltrans highway conditions and CHP traffic incidents.`);
    }
    // Caltrans highway conditions.
    if (cond.ok && cRoute) {
      const c = conditionLines(cRoute, many ? 700 : 1400);
      lines.push(c.quiet
        ? `Caltrans highway conditions${cond.value.asOf ? ` (as of ${pacificClock(cond.value.asOf)})` : ""}: no traffic restrictions reported on ${label}.`
        : `Caltrans highway conditions for ${label}${cond.value.asOf ? ` (as of ${pacificClock(cond.value.asOf)})` : ""}:`);
      if (!c.quiet) lines.push(...c.lines);
      sources.push(chip(`Caltrans highway conditions: ${label}`, CONDITIONS_PAGE + n, "Caltrans"));
      answered.add("Caltrans");
      if (cond.value.asOf) asOf = cond.value.asOf;
    } else if (!cond.skipped) {
      lines.push(`Caltrans highway conditions didn't answer just now (the report is at ${CONDITIONS_PAGE}${n}).`);
      sources.push(chip(`Caltrans highway conditions: ${label}`, CONDITIONS_PAGE + n, "Caltrans"));
    }
    // CHP traffic incidents (our own apps already carry them for I-5 and I-15).
    if (!buddyOk && needChp) {
      chp ||= await settled(fetchChp());
      if (chp.ok && chpIsStale(chp.value.at, now)) {
        // CHP's file is behind (or carries no time): an old list must never be counted as "right now".
        const t = pacificClock(chp.value.at);
        lines.push(`CHP's traffic incident feed is behind just now${t ? ` (its file was last updated at ${t}, ${ago(chp.value.at, now)})` : ""}, so its incidents are NOT counted here. Say that CHP's incidents could not be checked and point the user to ${CHP_PAGE}.`);
      } else if (chp.ok) {
        let r = chpOnRoute(chp.value.logs, n, { near: town });
        if (r.filtered === "none" && town) {
          if (!pointTried) { pointTried = true; try { point = await geocode(town); } catch { point = null; } }
          if (point) r = chpOnRoute(chp.value.logs, n, { near: town, point: { lat: point.lat, lon: point.lon } });
        }
        const note = r.filtered === "near" ? ` near ${town}` : r.filtered === "none" ? ` (none reported near "${town}"; showing the whole highway)` : "";
        const kinds = {};
        for (const l of r.list) kinds[l.kind] = (kinds[l.kind] || 0) + 1;
        const counts = Object.entries(kinds).map(([k, v]) => `${v} ${k.toLowerCase()}`).join(", ");
        lines.push(`CHP incidents on ${label}${note} right now: ${r.list.length}${counts ? ` (${counts})` : ""}.`);
        for (const l of r.list.slice(0, many ? 4 : 7)) {
          lines.push(`- ${l.kind}: ${[l.loc, l.desc].filter(Boolean).join(", ")}${l.area ? ` (${l.area} area)` : ""}${l.t ? `, reported ${ago(l.t, now)}` : ""}`);
        }
        if (r.list.length > (many ? 4 : 7)) lines.push("- (more on the CHP page)");
        sources.push(chip("CHP traffic incidents", CHP_PAGE, "CHP"));
        answered.add("CHP");
        if (!asOf) asOf = chp.value.at || "";
      } else {
        lines.push(`CHP's traffic incident feed didn't answer just now (it is at ${CHP_PAGE}).`);
      }
    }
    sections.push(lines.join("\n"));
  }
  const seen = new Set();
  const chips = sources.filter(Boolean).filter((s) => (seen.has(s.url) ? false : (seen.add(s.url), true)));
  const names = [...answered];
  return {
    text: sections.join("\n\n").slice(0, 4200),
    sources: answered.size ? chips : chips.slice(0, 0),
    asOf: asOf || undefined,
    source: names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0] || "",
    live: answered.size > 0,
  };
}
