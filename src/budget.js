// The daily spending cap. One SQLite-backed Durable Object per Pacific-time date keeps the
// ledger: every model call RESERVES its estimated cost first and SETTLES the real cost after.
// When a reservation would cross the cap, the call is refused ("Domi's tapped out").

import { DurableObject } from "cloudflare:workers";
import { ipKey, netKeys, ONION_POOL } from "./ip.js";
import { HomeLine } from "./home.js";
import { SEARCH_PREFIX, takeSearch, doneSearch, searchesOf } from "./search-quota.js";

// Workers AI bills in neurons: $0.011 per 1,000 (developers.cloudflare.com/workers-ai/platform/pricing).
export const USD_PER_NEURON = 0.011 / 1000;

// Per-model prices (USD per million tokens) from the Workers AI pricing page, 2026-12-02.
export const PRICES = {
  "@cf/google/gemma-4-26b-a4b-it": { in: 0.10, out: 0.30 },
  "@cf/deepseek-ai/deepseek-v4.1-flash-1017": { in: 0.30, out: 1.20 },
  "@cf/meta/llama-guard-3-8b": { in: 0.484, out: 0.03 },
};

// Media prices from the same page.
export const MEDIA_PRICES = {
  imageOutTile: 0.000287, // FLUX.2 klein 4B, per output 512x512 tile
  imageInTile: 0.000059, // per input (reference) 512x512 tile
  ttsPer1kChars: 0.03, // Deepgram Aura-2 (en and es)
  sttPerMinute: 0.0005, // Whisper large v3 turbo
};

/** FLUX.2 klein cost: 512x512 tiles out (and in, for edits). */
export function imageUsd(width, height, inputs = []) {
  const tiles = (w, h) => Math.ceil(w / 512) * Math.ceil(h / 512);
  let usd = tiles(width, height) * MEDIA_PRICES.imageOutTile;
  for (const i of inputs) usd += tiles(i.width || 1024, i.height || 1024) * MEDIA_PRICES.imageInTile;
  return usd;
}

export function speakUsd(chars) {
  return (chars / 1000) * MEDIA_PRICES.ttsPer1kChars;
}

export function listenUsd(seconds) {
  return (Math.max(1, seconds) / 60) * MEDIA_PRICES.sttPerMinute;
}

/** Tokens we assume for one picture a model looks at (the base64 itself is not text the model reads). */
export const IMAGE_INPUT_TOKENS = 1500;

/** Reservations older than this are treated as spent at their estimate (a crashed request). */
const STALE_MS = 5 * 60 * 1000;

/**
 * How long a picture Domi made can be edited, and an answer Domi wrote can be read aloud or kept in
 * the history: their SHA-256 is kept this long, then forgotten.
 * - "img": a picture Domi made, with the SHA-256 of the words it was drawn from (its tag).
 * - "say": an answer's text, for /api/speak (not recorded when the answer just repeats what it was given).
 * - "turn": an answer together with the question it answered, for the chat history.
 * - "plain": the same fingerprint as "turn", kept only for an answer that drew on no attached material (no document,
 *   photo, shared file, result from the device or page read from a link was in front of the model as it wrote it,
 *   nor an earlier answer that drew on one). A kept earlier answer without it keeps web search off (src/chat.js).
 */
export const PROOF_TTL_MS = 2 * 60 * 60 * 1000;
const PROOF_KINDS = new Set(["img", "say", "turn", "plain"]);
const PRUNE_EVERY_MS = 30 * 60 * 1000;
const HEX64 = /^[0-9a-f]{64}$/;
const validProof = (kind, hash) => PROOF_KINDS.has(kind) && HEX64.test(String(hash || ""));
/** When a proof was recorded: a number, or { t, tag } for a picture. */
const proofTime = (v) => (typeof v === "number" ? v : v && typeof v.t === "number" ? v.t : NaN);
const fresh = (v, now = Date.now()) => {
  const t = proofTime(v);
  return Number.isFinite(t) && now - t < PROOF_TTL_MS;
};

/** YYYY-MM-DD in America/Los_Angeles: the budget resets at midnight Pacific. */
export function pacificDate(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(now);
  const get = (t) => parts.find((p) => p.type === t).value;
  return `${get("year")}-${get("month")}-${get("day")}`;
}

/** UTF-8 byte length without allocating (an astral character such as an emoji is 4 bytes). */
export function utf8Bytes(str) {
  const s = String(str ?? "");
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) { n += 4; i++; }
    else n += 3;
  }
  return n;
}

/**
 * Token count, deliberately high so reservations over-cover: UTF-8 bytes / 2. (Characters / 3.2
 * was fooled by Chinese, Japanese and emoji, which cost several times more tokens per character.)
 */
export function estimateTokens(value) {
  const s = typeof value === "string" ? value : JSON.stringify(value ?? "");
  return Math.ceil(utf8Bytes(s) / 2);
}

/** Messages with picture parts swapped for a placeholder, and how many pictures there were. */
function withoutPictures(messages) {
  let pictures = 0;
  const out = (Array.isArray(messages) ? messages : []).map((m) => {
    if (!Array.isArray(m?.content)) return m;
    return { ...m, content: m.content.map((p) => (p?.type === "image_url" ? (pictures++, { type: "image" }) : p)) };
  });
  return { out, pictures };
}

/** Estimated worst-case cost of one chat call before it runs (a picture counts as IMAGE_INPUT_TOKENS). */
export function estimateChatUsd(model, input) {
  const p = PRICES[model] || { in: 0.5, out: 1.5 };
  const { out, pictures } = withoutPictures(input.messages);
  const tin = estimateTokens(out) + estimateTokens(input.tools || []) + pictures * IMAGE_INPUT_TOKENS;
  const tout = input.max_tokens || 1024;
  return Math.max(0.0002, (tin * p.in + tout * p.out) / 1e6);
}

/** Actual cost from the usage block Workers AI returns (neurons preferred, tokens as a fallback). */
export function actualUsd(model, usage, fallbackUsd) {
  if (usage && Number(usage.neurons) > 0) return Number(usage.neurons) * USD_PER_NEURON;
  if (usage && (usage.prompt_tokens || usage.completion_tokens)) {
    const p = PRICES[model] || { in: 0.5, out: 1.5 };
    return ((usage.prompt_tokens || 0) * p.in + (usage.completion_tokens || 0) * p.out) / 1e6;
  }
  return fallbackUsd;
}

/** A dollar amount from a setting: unset, empty, not a number or below zero gives the default (never "no limit"). */
function dollars(value, fallback) {
  const n = value === undefined || value === null || value === "" ? NaN : Number(value);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

/**
 * The day's limits. The defaults are production's (wrangler.jsonc says the same numbers, and a test holds the
 * two together): $3.00 a day in all, pictures $1.00 of it, speech 30,000 characters; one person $0.05 and 1,500
 * characters; an IPv6 /56 $0.15 and 3,000, a /48 $0.45 and 6,000; the onion pool $0.50 and, like one /48, 6,000;
 * the last quarter for newcomers.
 */
export function caps(env) {
  const total = Number(env.DAILY_USD_CAP || "3.00");
  const share = Number(env.NEWCOMER_SHARE);
  const net48VoiceChars = Number(env.NET48_VOICE_DAILY_CHARS || "6000");
  return {
    total,
    image: Number(env.IMAGE_DAILY_USD_CAP || "1.00"),
    voiceChars: Number(env.VOICE_DAILY_CHARS || "30000"),
    // Each person's daily share (one IPv4 address, or one IPv6 /64): nobody can spend the whole day.
    personUsd: Number(env.IP_DAILY_USD_CAP || "0.05"),
    personVoiceChars: Number(env.IP_VOICE_DAILY_CHARS || "1500"),
    // An IPv6 network's daily share, over all its /64s: a /56 (one home) and a /48 (one site, or one
    // tunnel-broker allocation). Without these, one person with a /48 has 65,536 fresh /64 shares.
    net56Usd: Number(env.NET56_DAILY_USD_CAP || "0.15"),
    net48Usd: Number(env.NET48_DAILY_USD_CAP || "0.45"),
    net56VoiceChars: Number(env.NET56_VOICE_DAILY_CHARS || "3000"),
    net48VoiceChars,
    // Everyone who comes through Domi's onion mirror together (src/onion.js): one pool of its own instead of the
    // mirror's address's share, so onion visitors never use, or see, the share of the mirror's home connection.
    // Its speech is one /48's.
    onionUsd: dollars(env.ONION_DAILY_USD, 0.5),
    onionVoiceChars: net48VoiceChars,
    // The last part of the day's budget (a quarter) is kept for people who have barely used Domi
    // today (under a cent), so heavy users, or one network with many addresses, can't lock out
    // everyone who arrives later.
    newcomerUsd: total * (Number.isFinite(share) && share >= 0 && share < 1 ? share : 0.25),
    newcomerSpentUsd: Number(env.NEWCOMER_MAX_SPENT_USD || "0.01"),
  };
}

/** Speech reservations are limited by characters (the voice share), not by the dollar share. */
const isSpeech = (r) => (r.chars || 0) > 0;

/**
 * Per-person counts, and the day's random salt their ids are made with, are deleted this long after the day's
 * first use (the day is over by then).
 */
export const PERSON_KEEP_MS = 30 * 60 * 60 * 1000;
/** How long a reservation that was never settled (a crashed request) keeps the person's id: see STALE_MS. */
export const RESERVATION_KEEP_MS = STALE_MS;

function emptyState() {
  return { spent: 0, byFeature: {}, voiceChars: 0, calls: 0, res: {} };
}

export class Budget extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.ctx = ctx;
    this.env = env;
  }

  // The home engine's line (src/home.js): only the object named HOME_OBJECT is ever asked these.
  #homeLine = null;
  #home() { return (this.#homeLine ||= new HomeLine(this.ctx, this.env)); }
  fetch() { return this.#home().accept(); }
  webSocketMessage(ws, data) { this.#home().message(ws, data); }
  webSocketClose(ws) { this.#home().closed(ws); }
  webSocketError(ws) { this.#home().closed(ws); }
  homeOnline() { return this.#home().online(); }
  homeOpen() { return this.#home().open(); }
  homeRoom(o) { return this.#home().room(o); }
  homeMine(o) { return this.#home().mine(o); }
  homeAsk(o) { return this.#home().ask(o); }
  homeCancel(id) { return this.#home().cancel(id); }

  async #person(who) {
    return (await this.ctx.storage.get(`who:${who}`)) || { usd: 0, chars: 0 };
  }

  /** Adds a settled cost to the person's share of the day, and to their IPv6 networks' shares. */
  async #charge(r, cost) {
    if (!r.who) return;
    for (const id of [r.who, ...(Array.isArray(r.nets) ? r.nets : [])]) {
      const v = await this.#person(id);
      if (!isSpeech(r)) v.usd += cost;
      v.chars += r.chars || 0;
      await this.ctx.storage.put(`who:${id}`, v);
    }
  }

  async #load() {
    const s = (await this.ctx.storage.get("state")) || emptyState();
    // Expire stale reservations: count them at their estimate (never under-count).
    const now = Date.now();
    let changed = false;
    for (const [id, r] of Object.entries(s.res)) {
      if (now - r.t > STALE_MS) {
        s.spent += r.usd;
        s.byFeature[r.feature] = (s.byFeature[r.feature] || 0) + r.usd;
        s.voiceChars += r.chars || 0;
        await this.#charge(r, r.usd);
        delete s.res[id];
        changed = true;
      }
    }
    if (changed) await this.ctx.storage.put("state", s);
    return s;
  }

  #reserved(s, keep = () => true) {
    let usd = 0;
    let chars = 0;
    for (const r of Object.values(s.res)) {
      if (keep(r)) { usd += r.usd; chars += r.chars || 0; }
    }
    return { usd, chars };
  }

  /**
   * Reserve before a model call. `who` is the person's id and `nets` their IPv6 networks' ids
   * ([{ id, tier: "56"|"48" }], see budgetMeter); `pool: "onion"` says `who` is the onion pool's id (everyone
   * who came through the onion mirror: its own share, no networks). Returns { ok, id } or { ok:false, reason }
   * with reason daily_cap | image_cap | voice_cap | ip_cap | ip_voice_cap | net_cap | net_voice_cap |
   * onion_cap | onion_voice_cap | saved_cap. Held reservations count too, so parallel requests can't overshoot a
   * cap. A reservation without `who` (internal use, tests) is held only to the day's caps.
   */
  async reserve({ feature = "chat", usd = 0, chars = 0, who = "", nets = [], pool = "" } = {}) {
    const c = caps(this.env);
    const s = await this.#load();
    const all = this.#reserved(s);
    const room = c.total - s.spent - all.usd;
    if (usd > room) return { ok: false, reason: "daily_cap", left: Math.max(0, room) };
    if (feature === "image") {
      const r = this.#reserved(s, (x) => x.feature === "image");
      if ((s.byFeature.image || 0) + r.usd + usd > c.image) return { ok: false, reason: "image_cap" };
    }
    if (chars && s.voiceChars + all.chars + chars > c.voiceChars) return { ok: false, reason: "voice_cap" };
    const shares = [];
    if (who && pool === "onion") {
      shares.push({ id: who, usd: c.onionUsd, chars: c.onionVoiceChars, reason: "onion" });
    } else if (who) {
      shares.push({ id: who, usd: c.personUsd, chars: c.personVoiceChars, reason: "ip" });
      for (const n of Array.isArray(nets) ? nets.slice(0, 2) : []) {
        if (!n || typeof n.id !== "string" || !n.id || n.id === who || shares.some((x) => x.id === n.id)) continue;
        shares.push(n.tier === "48"
          ? { id: n.id, usd: c.net48Usd, chars: c.net48VoiceChars, reason: "net" }
          : { id: n.id, usd: c.net56Usd, chars: c.net56VoiceChars, reason: "net" });
      }
    }
    // Speech never uses the newcomers' part of the day.
    let newcomer = !!who && !chars;
    for (const g of shares) {
      const mine = await this.#person(g.id);
      const ofShare = (x) => x.who === g.id || (Array.isArray(x.nets) && x.nets.includes(g.id));
      if (chars) {
        const held = this.#reserved(s, ofShare).chars;
        if (mine.chars + held + chars > g.chars) return { ok: false, reason: `${g.reason}_voice_cap` };
      } else {
        const used = mine.usd + this.#reserved(s, (x) => ofShare(x) && !isSpeech(x)).usd;
        if (used + usd > g.usd) return { ok: false, reason: `${g.reason}_cap` };
        if (used + usd > c.newcomerSpentUsd) newcomer = false;
      }
    }
    if (who && usd > room - c.newcomerUsd && !newcomer) return { ok: false, reason: "saved_cap" };
    if (who) await this.#armPersonCleanup();
    const id = crypto.randomUUID();
    const netIds = shares.slice(1).map((g) => g.id);
    s.res[id] = { usd, chars, feature, t: Date.now(), ...(who ? { who } : {}), ...(netIds.length ? { nets: netIds } : {}) };
    s.calls += 1;
    await this.ctx.storage.put("state", s);
    return { ok: true, id };
  }

  /** Settle a reservation with the real cost (or the estimate when the real cost is unknown). */
  async settle({ id, usd } = {}) {
    const s = await this.#load();
    const r = s.res[id];
    if (!r) return { ok: false };
    const cost = Number.isFinite(usd) ? usd : r.usd;
    s.spent += cost;
    s.byFeature[r.feature] = (s.byFeature[r.feature] || 0) + cost;
    s.voiceChars += r.chars || 0;
    delete s.res[id];
    await this.#charge(r, cost);
    await this.ctx.storage.put("state", s);
    return { ok: true, spent: s.spent };
  }

  /** A person's use of the day so far: { usd, chars } (for tests and the owner). */
  async personStatus(who) {
    return this.#person(who);
  }

  /**
   * The day's salt: 32 random bytes (hex) made on the day's first use and kept only in this day's ledger. Every
   * person id of the day is a hash of the salt and the address (personId), so an id can't be worked back to an
   * address by hashing every address there is, and two days' ids for one address have nothing in common. It is
   * deleted with the day's per-person counts (the alarm, 30 h after the day's first use).
   */
  async salt() {
    let salt = await this.ctx.storage.get("salt");
    if (!salt) {
      const bytes = crypto.getRandomValues(new Uint8Array(32));
      salt = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
      await this.ctx.storage.put("salt", salt);
      await this.#armPersonCleanup();
    }
    return salt;
  }

  /** Everything the day's ledger holds under one person id: { usd, chars, reports } (GET /api/seen shows a caller their own). */
  async mine({ who = "" } = {}) {
    if (!/^[0-9a-f]{32}$/.test(String(who))) return { usd: 0, chars: 0, reports: 0 };
    const v = await this.#person(who);
    return { usd: Number(v.usd) || 0, chars: Number(v.chars) || 0, reports: (await this.ctx.storage.get(`rep:who:${who}`)) || 0 };
  }

  // ---------- reports: how many came in today (the reports themselves are in KV, see report.js) ----------

  /**
   * Counts one report against today's limits before it is stored. `id`: the report's own id (32 hex), so the
   * same report sent again is not stored or counted twice. `who`, `nets` and `pool`: the same as reserve().
   * `limits`: { person, net56, net48, day }. Returns { ok } or { ok:false, reason: duplicate | person | net | onion | day }.
   * The counts are deleted with the day's per-person counts.
   */
  async reportSlot({ id, who = "", nets = [], limits = {}, pool = "" } = {}) {
    if (!/^[0-9a-f]{32}$/.test(String(id || ""))) return { ok: false, reason: "bad" };
    const st = this.ctx.storage;
    if (await st.get(`rep:id:${id}`)) return { ok: false, reason: "duplicate" };
    const max = { person: 10, net56: 20, net48: 40, day: 200, ...limits };
    const total = (await st.get("rep:day")) || 0;
    if (total >= max.day) return { ok: false, reason: "day" };
    const groups = [];
    // The onion pool (everyone through the onion mirror) takes as many reports as one IPv6 /48, and has no networks.
    if (who && pool === "onion") groups.push({ id: who, max: max.net48, reason: "onion" });
    else if (who) groups.push({ id: who, max: max.person, reason: "person" });
    for (const n of pool === "onion" ? [] : Array.isArray(nets) ? nets.slice(0, 2) : []) {
      if (!n || typeof n.id !== "string" || !n.id || groups.some((g) => g.id === n.id)) continue;
      groups.push({ id: n.id, max: n.tier === "48" ? max.net48 : max.net56, reason: "net" });
    }
    for (const g of groups) {
      g.n = (await st.get(`rep:who:${g.id}`)) || 0;
      if (g.n >= g.max) return { ok: false, reason: g.reason };
    }
    for (const g of groups) await st.put(`rep:who:${g.id}`, g.n + 1);
    await st.put(`rep:id:${id}`, 1);
    await st.put("rep:day", total + 1);
    await this.#armPersonCleanup();
    return { ok: true, today: total + 1 };
  }

  // ---------- web searches: each person's count today, and the day's last ones kept for newcomers (src/search-quota.js) ----------

  /**
   * Counts one web search before it is made and holds it as in flight: { ok, ticket } or { ok: false, reason }. `who`,
   * `nets` and `pool`: the same as reserve(). One call, so searches that arrive together are counted one after another.
   */
  async searchSlot(o = {}) {
    const r = await takeSearch(this.ctx.storage, this.env, o);
    if (r.ok) await this.#armPersonCleanup();
    return r;
  }
  /** A search is over: { who, nets, ticket, counted, used, limit } (src/search-quota.js doneSearch). */
  async searchDone(o = {}) {
    return doneSearch(this.ctx.storage, this.env, o);
  }
  /** How many searches one id made today. */
  async searches(o = {}) {
    return searchesOf(this.ctx.storage, o);
  }

  /** A counted report could not be stored after all: it may be sent again. */
  async reportForget({ id } = {}) {
    if (!(await this.ctx.storage.get(`rep:id:${id}`))) return { ok: false };
    await this.ctx.storage.delete(`rep:id:${id}`);
    await this.ctx.storage.put("rep:day", Math.max(0, ((await this.ctx.storage.get("rep:day")) || 0) - 1));
    return { ok: true };
  }

  /** The first per-person count of the day schedules their deletion (30 h later). */
  async #armPersonCleanup() {
    if (this.cleanupArmed) return;
    if (!(await this.ctx.storage.get("whoUntil"))) {
      const until = Date.now() + PERSON_KEEP_MS;
      await this.ctx.storage.put("whoUntil", until);
      const a = await this.ctx.storage.getAlarm();
      if (a == null || a > until) await this.ctx.storage.setAlarm(until);
    }
    this.cleanupArmed = true;
  }

  async status() {
    const c = caps(this.env);
    const s = await this.#load();
    const reserved = this.#reserved(s).usd;
    return { spent: s.spent, reserved, cap: c.total, left: Math.max(0, c.total - s.spent - reserved), byFeature: s.byFeature, calls: s.calls };
  }

  // ---------- proofs: SHA-256 hashes of things Domi made (only in the object named "proofs") ----------
  // Only hashes are kept, never the picture itself, and each one is forgotten after PROOF_TTL_MS.

  /**
   * Records the SHA-256 (hex) of something Domi made (see PROOF_KINDS). A picture also keeps `tag`:
   * the SHA-256 of the words it was drawn from, never the words themselves.
   */
  async remember({ kind, hash, tag } = {}) {
    if (!validProof(kind, hash)) return { ok: false };
    const t = Date.now();
    await this.ctx.storage.put(`p:${kind}:${hash}`, kind === "img" ? { t, tag: HEX64.test(String(tag || "")) ? tag : "" } : t);
    await this.#armPrune();
    return { ok: true };
  }

  /** True only when Domi made this (same kind, same hash) within PROOF_TTL_MS. */
  async seen({ kind, hash } = {}) {
    if (!validProof(kind, hash)) return false;
    return fresh(await this.ctx.storage.get(`p:${kind}:${hash}`));
  }

  /** A picture Domi made within PROOF_TTL_MS: { tag } (the fingerprint of its words, "" if unknown), else null. */
  async pictureTag({ hash } = {}) {
    if (!validProof("img", hash)) return null;
    const v = await this.ctx.storage.get(`p:img:${hash}`);
    if (!fresh(v)) return null;
    return { tag: typeof v?.tag === "string" ? v.tag : "" };
  }

  /** The same check for several hashes at once (at most 32): an array of true/false. */
  async seenMany({ kind, hashes } = {}) {
    if (!Array.isArray(hashes) || hashes.length > 32) return [];
    const now = Date.now();
    const out = [];
    for (const hash of hashes) {
      if (!validProof(kind, hash)) { out.push(false); continue; }
      out.push(fresh(await this.ctx.storage.get(`p:${kind}:${hash}`), now));
    }
    return out;
  }

  async #armPrune() {
    if (this.pruneArmed) return;
    if ((await this.ctx.storage.getAlarm()) == null) await this.ctx.storage.setAlarm(Date.now() + PRUNE_EVERY_MS);
    this.pruneArmed = true;
  }

  /**
   * Durable Object alarm. In the proofs object: deletes expired proofs and runs again while any are
   * left. In a day's ledger: deletes the per-person counts, the day's report counts and its web search
   * counts, once the day is over (the day's spending totals stay).
   */
  async alarm() {
    if (await this.#home().alarm()) return;
    this.pruneArmed = false;
    const now = Date.now();
    const old = [];
    let left = 0;
    for (const [k, v] of await this.ctx.storage.list({ prefix: "p:" })) {
      if (fresh(v, now)) left++;
      else old.push(k);
    }
    const until = await this.ctx.storage.get("whoUntil");
    if (until && now >= until) {
      old.push(...(await this.ctx.storage.list({ prefix: "who:" })).keys(), ...(await this.ctx.storage.list({ prefix: "rep:" })).keys(), ...(await this.ctx.storage.list({ prefix: SEARCH_PREFIX })).keys(), "whoUntil", "salt");
      this.cleanupArmed = false;
    }
    for (let i = 0; i < old.length; i += 128) await this.ctx.storage.delete(old.slice(i, i + 128));
    const next = Math.min(left ? now + PRUNE_EVERY_MS : Infinity, until && now < until ? until : Infinity);
    if (next < Infinity) {
      await this.ctx.storage.setAlarm(next);
      if (left) this.pruneArmed = true;
    }
  }
}

/** Today's budget stub. */
export function budgetStub(env, now = new Date()) {
  if (!env.BUDGET) return null;
  return env.BUDGET.get(env.BUDGET.idFromName(pacificDate(now)));
}

// GET /api/budget is public, so its answer is cached in the isolate for 30 seconds (the page only
// uses it for a "tapped out" banner): a flood of requests can't hammer the day's ledger.
const OPEN_TTL_MS = 30 * 1000;
let openCache = null;

/** True while today's budget has room. Cached for 30 s per isolate. */
export async function budgetOpen(env, now = new Date()) {
  if (openCache && Date.now() - openCache.t < OPEN_TTL_MS) return openCache.open;
  const stub = budgetStub(env, now);
  if (!stub) return true;
  const s = await stub.status();
  openCache = { open: s.left > 0.002, t: Date.now() };
  return openCache.open;
}

/** Tests only: forget the cached /api/budget answer. */
export function resetBudgetCache() {
  openCache = null;
}

// The day's salt as this isolate last read it: one read of the ledger per isolate per day.
let saltCache = null;
// When the ledger can't be read (no binding in a test, an outage), ids are made with a salt that lives only in
// this isolate: they are still not reversible, the rate limits still count, and nothing can be spent anyway.
let isolateSalt = "";

function randomSalt() {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Today's salt (see Budget.salt). Never throws. */
export async function daySalt(env, now = new Date()) {
  const day = pacificDate(now || new Date());
  if (saltCache && saltCache.ns === env.BUDGET && saltCache.day === day) return saltCache.salt;
  try {
    const salt = await env.BUDGET.get(env.BUDGET.idFromName(day)).salt();
    if (typeof salt === "string" && salt.length >= 32) {
      saltCache = { ns: env.BUDGET, day, salt };
      return salt;
    }
  } catch { /* fall through */ }
  if (!isolateSalt) isolateSalt = randomSalt();
  return isolateSalt;
}

/** Tests only: forget the salt this isolate read. */
export function resetSaltCache() {
  saltCache = null;
}

/**
 * A person's id for one day: a hash of the day's random salt and their address (or /64, or network), never the
 * address. Without the salt, which only that day's ledger holds and which is deleted with the counts, the id
 * can't be worked back to an address.
 */
export async function personId(salt, key) {
  return (await sha256Hex(`domi-person|${salt}|${key}`)).slice(0, 32);
}

/** The key a rate limiter counts a caller under: today's id for `key` (an address, a /64 or a /48), never the address itself. */
export async function limitKey(env, key, now = new Date()) {
  return personId(await daySalt(env, now), key);
}

/**
 * Today's ids for a caller's key (personKey in src/http.js): { who, nets, pool }. An address gives its own id
 * and, for IPv6, its /56 and /48 networks' ids ([{ id, tier }]); the onion pool's key gives the pool's one id, no
 * networks, and pool "onion" (its own share in the ledger). Every share, search and report count uses these.
 */
export async function idsFor(salt, key) {
  if (key === ONION_POOL) return { who: await personId(salt, ONION_POOL), nets: [], pool: "onion" };
  const nets = await Promise.all(netKeys(key).map(async (n) => ({ id: await personId(salt, n.key), tier: n.tier })));
  return { who: await personId(salt, ipKey(key)), nets, pool: "" };
}

/**
 * Today's budget, bound to one person: the same reserve/settle/status shape as the stub, with the
 * person's id (and, for IPv6, their /56 and /48 networks' ids) added to every reservation so the
 * daily shares are enforced. `ip` is the caller's key (personKey: the address, its /64, or the onion
 * pool's key). Returns null when there is no budget binding.
 */
export function budgetMeter(env, now = new Date(), ip = "") {
  if (!env.BUDGET) return null;
  const day = pacificDate(now || new Date());
  const stub = env.BUDGET.get(env.BUDGET.idFromName(day));
  let ids = null;
  const mine = () => {
    ids ||= ip ? daySalt(env, now).then((salt) => idsFor(salt, ip)) : Promise.resolve({ who: "", nets: [], pool: "" });
    return ids;
  };
  return {
    reserve: async (o = {}) => {
      const { who, nets, pool } = await mine();
      return stub.reserve({ ...o, who, nets, pool });
    },
    settle: (o = {}) => stub.settle(o),
    status: () => stub.status(),
    // Web searches (src/search-quota.js), counted under the same ids as the shares.
    searchSlot: async () => {
      const { who, nets, pool } = await mine();
      return stub.searchSlot({ who, nets, pool });
    },
    // { ticket, counted, used, limit }: the search is over (counted: false gives its count back).
    searchDone: async (o = {}) => {
      const { who, nets, pool } = await mine();
      return stub.searchDone({ ...o, who, nets, pool });
    },
    // How much of the day and of this person's own share is used (0 to 1 each; reservations held count for
    // the day). Read-only: it decides whether a hard question may take the stronger model (src/route.js).
    room: async () => {
      const { who, pool } = await mine();
      const [st, me] = await Promise.all([stub.status(), who ? stub.mine({ who }) : { usd: 0 }]);
      const c = caps(env);
      const share = pool === "onion" ? c.onionUsd : c.personUsd;
      return { day: c.total > 0 ? (st.spent + st.reserved) / c.total : 1, mine: share > 0 ? (Number(me?.usd) || 0) / share : 1 };
    },
  };
}

/** The friendly line for a refused reservation. */
export function capMessage(reason) {
  if (reason === "ip_cap") return PERSON_TAPPED_OUT;
  if (reason === "ip_voice_cap") return "You've used up today's voice share. Reading still works, and my voice is back for you at midnight Pacific.";
  if (reason === "net_cap") return "Your network has used up today's share (everyone on it counts together). I run on a small daily budget so I stay free for everyone. I'm back for you at midnight Pacific.";
  if (reason === "net_voice_cap") return "Your network has used up today's voice share. Reading still works, and my voice is back at midnight Pacific.";
  if (reason === "onion_cap") return "Everyone who uses Domi through its onion address shares one daily share, and today's is used up. I run on a small daily budget so I stay free for everyone. I'm back on the onion address at midnight Pacific.";
  if (reason === "onion_voice_cap") return "The onion address has used up today's voice share (everyone on it counts together). Reading still works, and my voice is back at midnight Pacific.";
  if (reason === "saved_cap") return "I'm nearly out of today's budget, and the rest is saved for people who haven't used Domi yet today. I'm back for you at midnight Pacific.";
  if (reason === "voice_cap") return "I've talked enough for today. Reading still works, and my voice is back at midnight Pacific.";
  if (reason === "image_cap") return "I've drawn all the pictures I can afford today. Chat still works, and images are back at midnight Pacific.";
  return TAPPED_OUT;
}

/** The one object that keeps the proofs (hashes of what Domi made). It spans midnight. */
export function proofStub(env) {
  if (!env.BUDGET) return null;
  return env.BUDGET.get(env.BUDGET.idFromName("proofs"));
}

/** SHA-256 hex of bytes, or of a string's UTF-8. */
export async function sha256Hex(data) {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  let h = "";
  for (const b of d) h += b.toString(16).padStart(2, "0");
  return h;
}

/** Records a proof (`tag`: see Budget.remember). Never throws: a failed write only means that thing can't be edited or read aloud later. */
export async function rememberProof(env, kind, data, tag) {
  const stub = proofStub(env);
  if (!stub || data == null || data.length === 0) return;
  try { await stub.remember({ kind, hash: await sha256Hex(data), ...(tag ? { tag } : {}) }); } catch { /* best effort */ }
}

/** What a "turn" proof covers: the question and the answer Domi gave to it, exactly. */
export const turnText = (question, answer) => `${question}\u0000${answer}`;

/** A picture Domi made in the last 2 hours: { tag }, else null. Fails closed: null on any error. */
export async function pictureProof(env, bytes) {
  const stub = proofStub(env);
  if (!stub || !bytes || !bytes.length) return null;
  try {
    const r = await stub.pictureTag({ hash: await sha256Hex(bytes) });
    return r && typeof r.tag === "string" ? r : null;
  } catch {
    return null;
  }
}

/** For each text: did Domi write exactly this within PROOF_TTL_MS? Fails closed: all false on any error. */
export async function provenProofs(env, kind, texts) {
  const stub = proofStub(env);
  if (!stub || !texts.length) return texts.map(() => false);
  try {
    const hashes = await Promise.all(texts.map((t) => sha256Hex(String(t))));
    const got = await stub.seenMany({ kind, hashes });
    return texts.map((_, i) => got?.[i] === true);
  } catch {
    return texts.map(() => false);
  }
}

/** True when Domi made this within PROOF_TTL_MS. Fails closed: false on any error. */
export async function provenProof(env, kind, data) {
  const stub = proofStub(env);
  if (!stub || data == null || data.length === 0) return false;
  try { return (await stub.seen({ kind, hash: await sha256Hex(data) })) === true; } catch { return false; }
}

export const PERSON_TAPPED_OUT =
  "You've used up today's share. I run on a small daily budget so I stay free for everyone, and each person gets a slice. I'm back for you at midnight Pacific.";

export const TAPPED_OUT =
  "Domi's tapped out for today. I run on a small daily budget so I stay free, and today's is spent. I'm back at midnight Pacific. The page still works for reading.";
