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

export function formatIn(zone, now = new Date()) {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: zone, weekday: "long", year: "numeric", month: "long", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short",
  }).format(now);
}

export async function dateTime({ timezone = "" } = {}, ctx = {}) {
  const fallback = ctx.timezone || "America/Los_Angeles";
  const zones = String(timezone || "").split(/\s*(?:,|\band\b)\s*/).filter(Boolean).slice(0, 4);
  if (!zones.length) zones.push("");
  const now = ctx.now || new Date();
  const out = [];
  for (const z of zones) {
    const zone = resolveZone(z, fallback);
    out.push(zone ? `${z || "User's local time"} (${zone}): ${formatIn(zone, now)}` : `"${z}": unknown time zone (ask for a city or an IANA zone like Europe/Paris)`);
  }
  return { text: out.join("\n"), sources: [] };
}
