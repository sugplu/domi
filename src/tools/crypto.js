// Crypto spot prices from Coinbase's public price API (no key).

import { getJson, chip, SourceError } from "./fetch.js";

const NAMES = {
  bitcoin: "BTC", btc: "BTC", ethereum: "ETH", ether: "ETH", eth: "ETH", solana: "SOL", sol: "SOL",
  dogecoin: "DOGE", doge: "DOGE", litecoin: "LTC", ltc: "LTC", cardano: "ADA", ada: "ADA", ripple: "XRP", xrp: "XRP",
  usdc: "USDC", tether: "USDT", usdt: "USDT", polkadot: "DOT", dot: "DOT", avalanche: "AVAX", avax: "AVAX",
  chainlink: "LINK", link: "LINK", shiba: "SHIB", "shiba inu": "SHIB", shib: "SHIB", polygon: "POL", matic: "POL",
};
const SLUG = { BTC: "bitcoin", ETH: "ethereum", SOL: "solana", DOGE: "dogecoin", LTC: "litecoin", ADA: "cardano", XRP: "xrp", DOT: "polkadot", AVAX: "avalanche", LINK: "chainlink", SHIB: "shiba-inu" };

export function normalizeSymbol(s) {
  const k = String(s || "").trim().toLowerCase();
  if (NAMES[k]) return NAMES[k];
  const up = k.toUpperCase();
  return /^[A-Z0-9]{2,10}$/.test(up) ? up : null;
}

export function parseSpot(json) {
  const d = json?.data;
  const amount = Number(d?.amount);
  if (!d || !Number.isFinite(amount)) return null;
  return { base: d.base, currency: d.currency, amount };
}

export function formatUsd(n) {
  const digits = n >= 1 ? 2 : n >= 0.01 ? 4 : 8;
  return n.toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: digits, maximumFractionDigits: digits });
}

export async function cryptoPrice({ symbol = "BTC" } = {}) {
  const sym = normalizeSymbol(symbol);
  if (!sym) return { text: `"${symbol}" doesn't look like a crypto ticker.`, sources: [] };
  let spot;
  try {
    spot = parseSpot(await getJson(`https://api.coinbase.com/v2/prices/${sym}-USD/spot`, { ttl: 30 }));
  } catch (e) {
    if (e instanceof SourceError && (e.status === 404 || e.status === 400)) return { text: `Coinbase doesn't list ${sym} against USD.`, sources: [] };
    throw e;
  }
  if (!spot) return { text: `Coinbase returned no price for ${sym}.`, sources: [] };
  const page = SLUG[sym] ? `https://www.coinbase.com/price/${SLUG[sym]}` : "https://www.coinbase.com/explore";
  return {
    text: `${spot.base} spot price: ${formatUsd(spot.amount)} USD (Coinbase, live, cached up to 30 s). Prices move fast; this is not financial advice.`,
    sources: [chip(`${spot.base} price`, page, "Coinbase")].filter(Boolean),
  };
}
