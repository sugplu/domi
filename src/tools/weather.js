// Weather from the US National Weather Service (api.weather.gov). Named places are looked up with
// Wikipedia coordinates. "here" uses the approximate location Cloudflare attaches to the request
// (city level, never stored), and ONLY when the person has tapped "Use my rough area" (ctx.area):
// without that tap Domi never uses where a visitor is. Outside the US we say so plainly.

import { getJson, chip, SourceError } from "./fetch.js";
import { geocode } from "./wiki.js";

const HERE = /^(here|me|my (location|area|city)|near me|current location|aqu[ií]|local|nearby|)$/i;

export function parseForecast(json, count = 4) {
  return (json?.properties?.periods || []).slice(0, count).map((p) => ({
    name: p.name,
    temp: p.temperature,
    unit: p.temperatureUnit,
    wind: `${p.windSpeed || ""} ${p.windDirection || ""}`.trim(),
    short: p.shortForecast,
    detail: p.detailedForecast,
    rain: p.probabilityOfPrecipitation?.value ?? null,
  }));
}

export function parseAlerts(json) {
  return (json?.features || []).map((f) => ({ event: f.properties?.event, headline: f.properties?.headline })).filter((a) => a.event);
}

/** Where the daily brief's weather is for when the person has not shared their area: Domi's home town. */
export const HOME = { lat: 32.7157, lon: -117.1611, label: "San Diego, CA" };

/** What the weather tool says when "here" is asked for and the person has not tapped "Use my rough area". */
export const AREA_OFF = "Location is off: Domi does not use where a visitor is unless they choose to share it. Ask the user which city they mean. Also tell them they can tap \"Use my rough area\" under this answer to share their city-level area for this chat.";

export async function weather({ place = "here" } = {}, ctx = {}) {
  const cf = ctx.cf || {};
  if (HERE.test(String(place).trim())) {
    if (ctx.area !== true) return { text: AREA_OFF, sources: [], needArea: true };
    if (cf.latitude == null || cf.longitude == null) {
      return { text: "I couldn't tell the user's location from the connection. Ask them which city they mean.", sources: [] };
    }
    if (cf.country && cf.country !== "US") {
      return { text: `The user seems to be outside the US (country code ${cf.country}). The weather source (US National Weather Service) only covers the US. Say so plainly and suggest a local weather service.`, sources: [] };
    }
    return weatherAt(Number(cf.latitude), Number(cf.longitude), [cf.city, cf.regionCode || cf.region].filter(Boolean).join(", ") || "your area", ctx);
  }
  let g = null;
  try {
    g = await geocode(place);
  } catch { /* handled below */ }
  if (!g) return { text: `I couldn't find a place called "${place}". Ask the user to be more specific (city and state).`, sources: [] };
  return weatherAt(g.lat, g.lon, g.name, ctx);
}

/** The forecast for a point. `label` is the place's name as the answer will say it. */
export async function weatherAt(lat, lon, label, ctx = {}) {
  const la = lat.toFixed(4);
  const lo = lon.toFixed(4);
  let points;
  try {
    points = await getJson(`https://api.weather.gov/points/${la},${lo}`, { ttl: 86400, accept: "application/geo+json" });
  } catch (e) {
    if (e instanceof SourceError && e.status === 404) {
      return { text: `${label} is outside the United States. The weather source (US National Weather Service) only covers the US, so there's no forecast for it here. Say so plainly.`, sources: [] };
    }
    throw e;
  }
  const props = points?.properties || {};
  const rel = props.relativeLocation?.properties;
  if (rel?.city && label === "your area") label = `${rel.city}, ${rel.state}`;
  const [fc, hourly, alerts] = await Promise.allSettled([
    getJson(props.forecast, { ttl: 900, accept: "application/geo+json" }),
    getJson(props.forecastHourly, { ttl: 900, accept: "application/geo+json" }),
    getJson(`https://api.weather.gov/alerts/active?point=${la},${lo}`, { ttl: 300, accept: "application/geo+json" }),
  ]);
  if (fc.status !== "fulfilled") throw new SourceError("forecast unavailable");
  const periods = parseForecast(fc.value, 4);
  const now = hourly.status === "fulfilled" ? parseForecast(hourly.value, 1)[0] : null;
  const al = alerts.status === "fulfilled" ? parseAlerts(alerts.value) : [];
  const lines = [`Weather for ${label} from the US National Weather Service${props.timeZone ? ` (local time zone ${props.timeZone})` : ""}:`];
  if (now) lines.push(`Right now: ${now.temp}°${now.unit}, ${now.short}${now.rain != null ? `, ${now.rain}% chance of rain` : ""}.`);
  for (const p of periods) lines.push(`${p.name}: ${p.detail}`);
  lines.push(al.length ? `Active alerts: ${al.map((a) => a.headline || a.event).join(" | ")}` : "No active weather alerts.");
  const page = `https://forecast.weather.gov/MapClick.php?lat=${la}&lon=${lo}`;
  // The forecast's own time when the service gives one.
  const updated = Date.parse(fc.value?.properties?.updateTime || fc.value?.properties?.updated || "");
  return { text: lines.join("\n"), sources: [chip(`Forecast for ${label}`, page, "weather.gov")].filter(Boolean), asOf: Number.isFinite(updated) ? new Date(updated).toISOString() : undefined, source: "National Weather Service" };
}
