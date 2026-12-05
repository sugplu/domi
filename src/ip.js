// IP helpers shared by the rate limits, the budget and the link reader.

/**
 * The key every request that came through Domi's onion mirror is counted under (src/onion.js): one pool for all
 * of them, never the mirror's own address. No address can be read as this key (ipKey makes a key with a colon
 * only as "v6:..." or "<prefix>::/64"), so the pool never shares a count with an address, and no address ever
 * shares the pool's.
 */
export const ONION_POOL = "onion:pool";

/**
 * The key a person is counted under: an IPv4 address as-is, an IPv6 address by its /64 (one home
 * or phone gets a whole /64 and can rotate inside it). IPv4-mapped IPv6 counts as the IPv4
 * address. Idempotent: a key that is already "<prefix>::/64" maps to itself.
 */
export function ipKey(ip) {
  const s = String(ip || "").trim().toLowerCase().replace(/^\[|\]$/g, "").replace(/%.*$/, "").replace(/\/64$/, "");
  if (!s) return "anon";
  if (!s.includes(":")) return s.slice(0, 64);
  const h = expandIpv6(s);
  if (!h) return "v6:" + s.slice(0, 64);
  if (h.slice(0, 5).every((x) => x === 0) && h[5] === 0xffff) return [h[6] >> 8, h[6] & 255, h[7] >> 8, h[7] & 255].join(".");
  return h.slice(0, 4).map((x) => x.toString(16)).join(":") + "::/64";
}

/** "2001:db8::1" -> [0x2001, 0xdb8, 0, 0, 0, 0, 0, 1]; null when it isn't IPv6. Handles a dotted IPv4 tail. */
export function expandIpv6(input) {
  let s = String(input || "").toLowerCase().replace(/^\[|\]$/g, "").replace(/%.*$/, "");
  if (!s.includes(":") || !/^[0-9a-f:.]+$/.test(s)) return null;
  const v4 = s.match(/^(.*:)(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const b = v4.slice(2).map(Number);
    if (b.some((x) => !(x >= 0 && x <= 255))) return null;
    s = v4[1] + ((b[0] << 8) | b[1]).toString(16) + ":" + ((b[2] << 8) | b[3]).toString(16);
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const part = (x) => (x ? x.split(":") : []);
  const head = part(halves[0]);
  const tail = halves.length === 2 ? part(halves[1]) : [];
  const fill = halves.length === 2 ? 8 - head.length - tail.length : 0;
  if (halves.length === 1 && head.length !== 8) return null;
  if (halves.length === 2 && fill < 1) return null;
  const all = [...head, ...Array(fill).fill("0"), ...tail];
  if (all.length !== 8 || all.some((x) => !/^[0-9a-f]{1,4}$/.test(x))) return null;
  return all.map((x) => parseInt(x, 16));
}

/** The 16-bit groups of an IPv6 address (or of an ipKey "<prefix>::/64"), or null for IPv4 and IPv4-mapped IPv6. */
function v6Groups(ip) {
  const s = String(ip || "").trim().toLowerCase().replace(/^\[|\]$/g, "").replace(/%.*$/, "").replace(/\/64$/, "");
  if (!s.includes(":")) return null;
  const h = expandIpv6(s);
  if (!h || (h.slice(0, 5).every((x) => x === 0) && h[5] === 0xffff)) return null;
  return h;
}

/**
 * The wider IPv6 networks an address belongs to: its /56 (usually one home: ISPs hand out a /56 or
 * a /60) and its /48 (one site, or one free tunnel-broker allocation of 65,536 /64s). The daily
 * budget gives each network a share too, so rotating /64s inside one doesn't buy more. IPv4 has none.
 */
export function netKeys(ip) {
  const h = v6Groups(ip);
  if (!h) return [];
  const hex = (x) => x.toString(16);
  return [
    { tier: "56", key: `v6/56:${hex(h[0])}:${hex(h[1])}:${hex(h[2])}:${hex(h[3] >> 8)}` },
    { tier: "48", key: `v6/48:${hex(h[0])}:${hex(h[1])}:${hex(h[2])}` },
  ];
}

/** The key for the network-wide rate limit: an IPv6 address's /48, or null for IPv4. */
export function wideKey(ip) {
  const n = netKeys(ip);
  return n.length ? n[1].key : null;
}
