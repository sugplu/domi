// Date and time anywhere, with IANA time zones (and a few common city names).

const CITY_TZ = {
  "san diego": "America/Los_Angeles", "los angeles": "America/Los_Angeles", la: "America/Los_Angeles", "las vegas": "America/Los_Angeles",
  "san francisco": "America/Los_Angeles", seattle: "America/Los_Angeles", pacific: "America/Los_Angeles", tijuana: "America/Tijuana",
  phoenix: "America/Phoenix", denver: "America/Denver", mountain: "America/Denver", chicago: "America/Chicago", central: "America/Chicago",
  "new york": "America/New_York", nyc: "America/New_York", eastern: "America/New_York", miami: "America/New_York",
  honolulu: "Pacific/Honolulu", hawaii: "Pacific/Honolulu", anchorage: "America/Anchorage", "mexico city": "America/Mexico_City",
  london: "Europe/London", paris: "Europe/Paris", madrid: "Europe/Madrid", berlin: "Europe/Berlin", rome: "Europe/Rome",
  tokyo: "Asia/Tokyo", seoul: "Asia/Seoul", beijing: "Asia/Shanghai", shanghai: "Asia/Shanghai", "hong kong": "Asia/Hong_Kong",
  manila: "Asia/Manila", sydney: "Australia/Sydney", dubai: "Asia/Dubai", mumbai: "Asia/Kolkata", delhi: "Asia/Kolkata", india: "Asia/Kolkata",
  "sao paulo": "America/Sao_Paulo", "são paulo": "America/Sao_Paulo", "buenos aires": "America/Argentina/Buenos_Aires", bogota: "America/Bogota",
  toronto: "America/Toronto", vancouver: "America/Vancouver", utc: "UTC", gmt: "UTC",
};

export function resolveZone(z, fallback = "America/Los_Angeles") {
  const k = String(z || "").trim();
  if (!k || /^(here|local|my time)$/i.test(k)) return fallback;
  if (CITY_TZ[k.toLowerCase()]) return CITY_TZ[k.toLowerCase()];
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: k });
    return k;
  } catch {
    return null;
  }
}

/**
 * The name a place is compared by (`shown`, `missed`): the zone's canonical name as the runtime's Intl gives it, so every
 * spelling and alias of one zone is one place ("Buenos Aires" is America/Argentina/Buenos_Aires, the same zone as
 * America/Buenos_Aires; "Mumbai" and Asia/Calcutta, "Seattle" and US/Pacific, "Sydney" and australia/sydney). Two zones
 * that only keep the same time now stay two places. Only for comparing: the answer's text shows the zone as it was.
 */
export function zoneKey(zone) {
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: zone }).resolvedOptions().timeZone || zone;
  } catch {
    return zone;
  }
}

export function formatIn(zone, now = new Date()) {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: zone, weekday: "long", year: "numeric", month: "long", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short",
  }).format(now);
}

export async function dateTime({ timezone = "" } = {}, ctx = {}) {
  const fallback = ctx.timezone || "America/Los_Angeles";
  const asked = String(timezone || "").split(/\s*(?:,|\band\b)\s*/).filter(Boolean);
  const zones = asked.slice(0, 4);
  if (!zones.length) zones.push("");
  const now = ctx.now || new Date();
  const out = [];
  const shown = [];
  for (const z of zones) {
    const zone = resolveZone(z, fallback);
    if (zone) shown.push(zoneKey(zone));
    out.push(zone ? `${z || "User's local time"} (${zone}): ${formatIn(zone, now)}` : `"${z}": unknown time zone (ask for a city or an IANA zone like Europe/Paris)`);
  }
  // `shown` and `missed` name each place by its zone's canonical name (zoneKey), so a later call that names the same
  // zone another way shows that place. `missed`: the places asked for that got no time here, by their zone (by their
  // name when the clock doesn't know it): one the clock didn't know, or one past the first four (it reads no more) whose
  // zone none of the four shows. A time for such a place comes from the model's memory, so exact only when there is
  // none (src/chat.js: the answer is not "worked out exactly" unless a later clock call shows that place). Places past
  // the first 20 are not looked up.
  const placeKey = (z, i) => {
    const zone = i < 20 && resolveZone(z, fallback);
    return zone ? zoneKey(zone) : `?${z.toLowerCase()}`;
  };
  const missed = [...new Set(asked.map(placeKey))].filter((k) => !shown.includes(k));
  return { text: out.join("\n"), sources: [], shown, missed, ...(missed.length ? {} : { exact: true }) };
}
