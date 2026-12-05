// Domi over Tor: the onion mirror, its daily pool, and the Onion-Location header.
//
// The onion mirror is a small proxy beside a Tor onion service, run by Domi's operator on a computer of their own. Tor
// hands it each onion visitor's request, and it passes the request on to Domi over HTTPS. Domi's server then sees
// the mirror's own address on every onion request, never the visitor's, so counting onion visitors by address
// would put them all in the share of the mirror's home connection, and /private would show them that connection's
// address and use.
//
// So the mirror adds one header to every request it passes on: ONION_HEADER, holding a key that only it and this
// Worker know (the Worker secret ONION_KEY). By design, and failing closed:
// - A request is an onion request ONLY when that header equals ONION_KEY (compared in constant time, over both
//   values' SHA-256). With ONION_KEY unset, or shorter than ONION_KEY_MIN, no request is an onion request.
// - The header is taken off every request before anything else reads it (src/index.js), whatever it held. A wrong
//   or guessed value makes an ordinary visitor, counted by their address as always; and while ONION_KEY is set,
//   each wrong value counts against that address, a few a minute (RL_IMAGE's bucket "onion-key:", 3 a minute in
//   production), before Domi answers 429.
// - An onion request is counted in the onion pool (ONION_POOL in src/ip.js; src/budget.js): its own daily dollars
//   (ONION_DAILY_USD, $0.50 by default) and, like one IPv6 /48, its own speech, web searches, reports and rate
//   limit (RL_WIDE, 60 API requests a minute), instead of the per-address shares and limits. Its address is never
//   read (clientIp gives the pool's key), so it never touches the counters of the mirror's home connection, and
//   /private shows the pool, never the mirror's address or that connection's use (src/seen.js). Its rough area is
//   never used: the only place the network could guess is the mirror's.
// - Onion-Location: when ONION_ADDRESS holds a valid version 3 onion host (its checksum and version checked), every
//   HTML page served over HTTPS (but never one served to the mirror) tells Tor Browser that the same page is at that
//   host, so it can offer ".onion available". The Tor Project's rules: the value is an http: or https: URL with a
//   .onion host, sent on a page served over HTTPS that is not itself an onion site.

import { isHtml, isOnion, jsonError, markOnion, personKey } from "./http.js";
import { limitKey } from "./budget.js";

/** The header the onion mirror adds to every request it passes on, with its key. Never read anywhere else. */
export const ONION_HEADER = "x-domi-via-onion";
/** The shortest key that counts (the mirror's installer makes 64 hex characters); shorter or unset: nothing is onion. */
export const ONION_KEY_MIN = 32;
/** The longest key that counts. */
export const ONION_KEY_MAX = 256;
/** RL_IMAGE's bucket for wrong keys: per address, the limiter's own rate (3 a minute in production). */
export const WRONG_KEY_BUCKET = "onion-key:";

/** ONION_KEY as it counts: trimmed (a secret stored from a file may end with a new line), or "" when it can't count. */
export function onionKey(env) {
  const k = typeof env?.ONION_KEY === "string" ? env.ONION_KEY.trim() : "";
  return k.length >= ONION_KEY_MIN && k.length <= ONION_KEY_MAX ? k : "";
}

const enc = new TextEncoder();

/**
 * Whether `sent` is the key, in constant time: both are hashed (SHA-256) first, and the two digests are compared
 * byte by byte with no early exit. How long it takes says nothing about where they differ, nor about the key's
 * length.
 */
export async function sameKey(sent, key) {
  const [a, b] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(String(sent))),
    crypto.subtle.digest("SHA-256", enc.encode(String(key))),
  ]);
  const x = new Uint8Array(a);
  const y = new Uint8Array(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

/** A copy of the request without the onion header (the body, method and everything else carried over). */
function withoutHeader(request) {
  const headers = new Headers(request.headers);
  headers.delete(ONION_HEADER);
  return new Request(request, { headers });
}

/**
 * The door every request goes through first (src/index.js). Answers { request }: the request to serve, always
 * without ONION_HEADER, and marked (isOnion) only when the header held the key; or { request, refused }: a 429 for
 * an address that sent too many wrong keys this minute. Never throws: on any error the request goes on as an
 * ordinary visitor (the copy without the header if it was made, else the request as it came: nothing after this
 * reads the header).
 */
export async function admitOnion(request, env) {
  let clean = request;
  try {
    const sent = request.headers.get(ONION_HEADER);
    if (sent === null) return { request };
    clean = withoutHeader(request);
    const key = onionKey(env);
    if (key && (await sameKey(sent.trim(), key))) return { request: markOnion(clean) };
    // A wrong or guessed key: an ordinary visitor. With no key set there is nothing to guess, so nothing is counted.
    if (key && env.RL_IMAGE) {
      const { success } = await env.RL_IMAGE.limit({ key: `${WRONG_KEY_BUCKET}${await limitKey(env, personKey(clean))}` });
      if (!success) return { request: clean, refused: jsonError(429, "slow_down", "Easy there. Give me a minute and try again.", { "retry-after": "60" }) };
    }
    return { request: clean };
  } catch {
    return { request: clean };
  }
}

// ---------- the onion address: a version 3 onion host, checked like Tor checks it ----------

// SHA3-256 (FIPS 202), for the address's checksum. Web Crypto has no SHA-3, and this runs once per isolate for each
// value ONION_ADDRESS takes (onionAddress keeps the answer). Lanes are 64-bit BigInts; the round constants and the
// rotation offsets are worked out as the Keccak reference does, not typed in.
const MASK64 = (1n << 64n) - 1n;
const ROUND_CONSTANTS = (() => {
  const out = [];
  let lfsr = 1; // x^8 + x^6 + x^5 + x^4 + 1
  for (let round = 0; round < 24; round++) {
    let rc = 0n;
    for (let j = 0; j < 7; j++) {
      if (lfsr & 1) rc |= 1n << BigInt((1 << j) - 1);
      lfsr = ((lfsr << 1) ^ (lfsr & 0x80 ? 0x71 : 0)) & 0xff;
    }
    out.push(rc);
  }
  return out;
})();
const ROTATIONS = (() => {
  const r = new Array(25).fill(0);
  let x = 1;
  let y = 0;
  for (let t = 0; t < 24; t++) {
    r[x + 5 * y] = (((t + 1) * (t + 2)) / 2) % 64;
    [x, y] = [y, (2 * x + 3 * y) % 5];
  }
  return r;
})();
const rotl = (v, n) => (n === 0 ? v : ((v << BigInt(n)) | (v >> BigInt(64 - n))) & MASK64);

function keccakF(a) {
  const c = new Array(5);
  const b = new Array(25);
  for (let round = 0; round < 24; round++) {
    for (let x = 0; x < 5; x++) c[x] = a[x] ^ a[x + 5] ^ a[x + 10] ^ a[x + 15] ^ a[x + 20];
    for (let x = 0; x < 5; x++) {
      const d = c[(x + 4) % 5] ^ rotl(c[(x + 1) % 5], 1);
      for (let y = 0; y < 25; y += 5) a[x + y] ^= d;
    }
    for (let x = 0; x < 5; x++) for (let y = 0; y < 5; y++) b[y + 5 * ((2 * x + 3 * y) % 5)] = rotl(a[x + 5 * y], ROTATIONS[x + 5 * y]);
    for (let y = 0; y < 25; y += 5) for (let x = 0; x < 5; x++) a[x + y] = b[x + y] ^ ((b[((x + 1) % 5) + y] ^ MASK64) & b[((x + 2) % 5) + y]);
    a[0] ^= ROUND_CONSTANTS[round];
  }
}

/** SHA3-256 of bytes: a Uint8Array of 32. */
export function sha3_256(bytes) {
  const rate = 136;
  const padded = new Uint8Array(Math.floor(bytes.length / rate + 1) * rate);
  padded.set(bytes);
  padded[bytes.length] ^= 0x06;
  padded[padded.length - 1] ^= 0x80;
  const state = new Array(25).fill(0n);
  for (let off = 0; off < padded.length; off += rate) {
    for (let i = 0; i < rate / 8; i++) {
      let lane = 0n;
      for (let k = 7; k >= 0; k--) lane = (lane << 8n) | BigInt(padded[off + 8 * i + k]);
      state[i] ^= lane;
    }
    keccakF(state);
  }
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i++) out[i] = Number((state[i >> 3] >> BigInt(8 * (i & 7))) & 0xffn);
  return out;
}

const BASE32 = "abcdefghijklmnopqrstuvwxyz234567";
const CHECKSUM_PREFIX = enc.encode(".onion checksum");

/**
 * True for a version 3 onion host, "<56 letters and digits>.onion" (lower case), whose 35 bytes are a public key,
 * a checksum and the version 3, and whose checksum is the first two bytes of SHA3-256(".onion checksum" | key | 3),
 * as Tor's rend-spec-v3 defines it. A mistyped address fails the checksum.
 */
export function isOnionV3(host) {
  const m = /^([a-z2-7]{56})\.onion$/.exec(String(host));
  if (!m) return false;
  const bytes = new Uint8Array(35);
  let acc = 0;
  let bits = 0;
  let n = 0;
  for (const ch of m[1]) {
    acc = ((acc << 5) | BASE32.indexOf(ch)) & 0xffff;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes[n++] = (acc >> bits) & 0xff;
    }
  }
  if (bytes[34] !== 3) return false;
  const input = new Uint8Array(CHECKSUM_PREFIX.length + 33);
  input.set(CHECKSUM_PREFIX);
  input.set(bytes.subarray(0, 32), CHECKSUM_PREFIX.length);
  input[input.length - 1] = 3;
  const sum = sha3_256(input);
  return sum[0] === bytes[32] && sum[1] === bytes[33];
}

let addressSeen = { raw: undefined, host: "" };

/**
 * Domi's onion host from ONION_ADDRESS ("<56>.onion"; an "http://" in front or a "/" after it is taken off), or ""
 * when it is unset or not a valid version 3 onion host. Kept per isolate for each value the setting takes.
 */
export function onionAddress(env) {
  const raw = typeof env?.ONION_ADDRESS === "string" ? env.ONION_ADDRESS : "";
  if (raw === addressSeen.raw) return addressSeen.host;
  const host = raw.trim().toLowerCase().replace(/^http:\/\//, "").replace(/\/$/, "");
  addressSeen = { raw, host: isOnionV3(host) ? host : "" };
  return addressSeen.host;
}

/**
 * Adds Onion-Location to an HTML response served over HTTPS, pointing at the same path (and query) on the onion host,
 * when ONION_ADDRESS holds one. Never on a request that came through the onion mirror (an onion site must not send
 * it), never over plain http, never on anything but HTML. Returns the same response.
 */
export function withOnionLocation(res, request, env) {
  try {
    if (isOnion(request) || !isHtml(res)) return res;
    const url = new URL(request.url);
    if (url.protocol !== "https:") return res;
    const host = onionAddress(env);
    if (host) res.headers.set("onion-location", `http://${host}${url.pathname}${url.search}`);
  } catch { /* the page goes out without it */ }
  return res;
}
