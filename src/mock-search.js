// A built-in stand-in for our Private Search server's DomiSearch entrypoint (search.dominares.org), used ONLY where
// wrangler.jsonc's mock environment sets MOCK_SEARCH ("npm run dev:mock", the browser test): no second Worker, no
// network, no Brave, no bill. It keeps the real contract (src/tools/websearch.js): search({ query, kind, count })
// answers { ok: true, kind, query, counted, used, limit, left, results } or { ok: false, reason, counted }, and
// picture({ link }) answers the bytes of a result's picture. The results are deterministic samples on
// example.com/.org/.net addresses and the pictures are drawn here. It counts its searches like the real one, in a day
// of MOCK_POOL (the browser test's one address makes every search of a run). Marker words make it refuse, for the
// tests: MOCK_BUDGET (out for today, without changing its count), MOCK_DOWN (no answer in time: it stays counted),
// MOCK_BRAVE_429 (Brave said no: given back).

const KINDS = ["web", "news", "images", "videos"];
const FIELDS = new Set(["query", "kind", "count"]);
const PIC_PREFIX = "https://search.dominares.org/api/v1/img?u=https%3A%2F%2Fimgs.search.brave.com%2Fmock%2F";

const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

/** The samples: a title, a host, a line of text and a date per result, made from the words. */
function samples(q, kind) {
  const Q = cap(q.slice(0, 60));
  if (kind === "news") {
    return [
      [`${Q}: what changed this week`, "news.example.com", `Reporters looked at ${q} and what it means for San Diego, with numbers from the county.`, "1 hour ago"],
      [`Why everyone is talking about ${q}`, "daily.example.org", `A short explainer: where ${q} came from, who it affects, and what happens next.`, "3 hours ago"],
      [`${Q}, by the numbers`, "data.example.net", `Five charts on ${q}, from public records released this morning.`, "5 hours ago"],
      [`Opinion: the trouble with ${q}`, "voices.example.com", `A columnist argues the coverage of ${q} misses the people it touches.`, "Yesterday"],
      [`${Q} update from city hall`, "civic.example.org", `The council heard an hour of public comment on ${q} on Tuesday.`, "2 days ago"],
      [`${Q}: a timeline`, "archive.example.net", `How ${q} got here, from the first report to this week.`, "3 days ago"],
    ];
  }
  if (kind === "images") {
    return Array.from({ length: 10 }, (_, i) => [`${Q}, photo ${i + 1}`, ["photos.example.com", "gallery.example.org", "pics.example.net"][i % 3], "", ""]);
  }
  if (kind === "videos") {
    return [
      [`${Q} explained in four minutes`, "video.example.com", `A quick, clear walk through ${q}.`, "2 days ago", "4:12"],
      [`I tried ${q} for a week`, "clips.example.org", `What worked, what didn't, and what it cost.`, "1 week ago", "11:47"],
      [`${Q}: the beginner's guide`, "learn.example.net", `Everything you need to start with ${q}, step by step.`, "3 weeks ago", "18:05"],
      [`${Q} in 60 seconds`, "video.example.com", `The short version of ${q}.`, "1 month ago", "1:00"],
      [`Ask an expert: ${q}`, "talks.example.org", `Questions from viewers about ${q}, answered.`, "2 months ago", "26:30"],
      [`${Q}, live`, "stream.example.net", `A recorded live stream about ${q}.`, "3 months ago", "58:12"],
    ];
  }
  return [
    [`${Q}: a local's guide`, "guide.example.com", `Where to go for ${q}, what to order, and when to skip the line. Updated this week.`, "2 days ago"],
    [`The 10 best picks for ${q}`, "example.org", `We tried them all so you don't have to. Prices, hours and what makes each one worth the trip.`, "Nov 28, 2026"],
    [`What people say about ${q}`, "forum.example.net", `A long thread of first-hand tips on ${q}, newest replies first.`, "5 days ago"],
    [`${Q} | Official site`, "example.com", `Hours, location and contact details. Open daily from 9 a.m.`, ""],
    [`A short history of ${q}`, "wiki.example.org", `How ${q} began, how it changed, and why it matters today.`, "Oct 2, 2026"],
    [`${Q} near you: hours and prices`, "maps.example.com", `Compare places for ${q} by distance, price and rating.`, "1 week ago"],
    [`How to choose: ${q}`, "howto.example.net", `A plain guide with a checklist and the mistakes to avoid.`, "3 weeks ago"],
    [`${Q}: questions and answers`, "answers.example.com", `Short answers to the questions people ask most about ${q}.`, "1 month ago"],
  ];
}

function results(q, kind, count) {
  return samples(q, kind).slice(0, count).map(([title, host, snippet, date, duration], i) => {
    const out = { title, url: `https://${host}/${kind}/${i + 1}`, host, snippet, date, image: kind === "images" || kind === "videos" ? `${PIC_PREFIX}${kind}-${i + 1}.jpg&s=mock` : "" };
    if (kind === "images") { out.width = 1200; out.height = i % 3 === 1 ? 1200 : 800; }
    if (kind === "videos") out.duration = duration;
    return out;
  });
}

// ---------- pictures, drawn here (a small PNG encoder) ----------

const CRC = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(bytes) {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
const be32 = (n) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
function join(parts) {
  const out = new Uint8Array(parts.reduce((n, x) => n + x.length, 0));
  let at = 0;
  for (const x of parts) { out.set(x, at); at += x.length; }
  return out;
}
function chunk(type, data) {
  const body = join([Uint8Array.from(type, (c) => c.charCodeAt(0)), data]);
  return join([Uint8Array.from(be32(data.length)), body, Uint8Array.from(be32(crc32(body)))]);
}
/** The picture's rows as a zlib stream: deflated where the runtime can (Workers, Node), else stored as they are. */
async function zlib(raw) {
  if (typeof CompressionStream === "function") {
    try {
      return new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream("deflate"))).arrayBuffer());
    } catch { /* stored below */ }
  }
  return zlibStored(raw);
}
/** zlib "stored" blocks (no compression): what a PNG reader needs, with nothing to depend on. */
function zlibStored(raw) {
  const parts = [Uint8Array.of(0x78, 0x01)];
  for (let i = 0; i < raw.length; i += 65535) {
    const part = raw.subarray(i, i + 65535);
    const len = part.length;
    parts.push(Uint8Array.of(i + 65535 >= raw.length ? 1 : 0, len & 255, len >>> 8, ~len & 255, (~len >>> 8) & 255), part);
  }
  let a = 1;
  let b = 0;
  for (const x of raw) { a = (a + x) % 65521; b = (b + a) % 65521; }
  parts.push(Uint8Array.from(be32(((b << 16) | a) >>> 0)));
  return join(parts);
}

const W = 160;
const H = 120;
const drawn = new Map();

/** A soft aurora picture (a glow on a dark sky, in a colour of its own for each `n`), as PNG bytes. */
export async function mockPicture(n) {
  if (drawn.has(n)) return drawn.get(n);
  const hue = (n * 47 + 150) % 360;
  const rgb = (h, s, l) => {
    const k = (m) => (m + h / 30) % 12;
    const a = s * Math.min(l, 1 - l);
    return [0, 8, 4].map((m) => Math.round(255 * (l - a * Math.max(-1, Math.min(k(m) - 3, 9 - k(m), 1)))));
  };
  const glow = rgb(hue, 0.75, 0.55);
  const sky = rgb((hue + 200) % 360, 0.5, 0.08);
  const cx = W * (0.3 + ((n * 13) % 40) / 100);
  const cy = H * (0.35 + ((n * 7) % 30) / 100);
  const raw = new Uint8Array(H * (1 + W * 3));
  let p = 0;
  for (let y = 0; y < H; y++) {
    raw[p++] = 0;
    for (let x = 0; x < W; x++) {
      const d = Math.hypot((x - cx) / W, (y - cy) / H);
      const t = Math.max(0, 1 - d * 1.9) ** 1.6;
      const ridge = y > H * 0.78 - Math.sin((x / W) * Math.PI * 2 + n) * H * 0.06 ? 0.55 : 1;
      for (let c = 0; c < 3; c++) raw[p++] = Math.round((sky[c] + (glow[c] - sky[c]) * t) * ridge);
    }
  }
  const png = join([
    Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a),
    chunk("IHDR", Uint8Array.from([...be32(W), ...be32(H), 8, 2, 0, 0, 0])),
    chunk("IDAT", await zlib(raw)),
    chunk("IEND", new Uint8Array(0)),
  ]);
  drawn.set(n, png);
  return png;
}

/** The fake answer the mock AI gives over web results (src/mockai.js): it cites the first three, like a real one. */
export function mockWebAnswer(toolText) {
  const lines = String(toolText).split("\n").filter((l) => /^\[\d+\] /.test(l)).slice(0, 3);
  const said = lines.map((l) => {
    const n = l.match(/^\[(\d+)\]/)[1];
    const title = l.replace(/^\[\d+\] /, "").replace(/ \([^)]*\)(: .*)?$/, "");
    return `**${title}** [${n}]`;
  });
  if (!said.length) return "The results don't answer that one. Try other words?\n\n_Test mode: a canned answer, no AI was called._";
  return `Here's the short version from the web: ${said.join(", ")}.\n\n_Test mode: a canned answer, no AI was called._`;
}

/** The stand-in's own day: how many searches it has counted, of how many. */
export const MOCK_POOL = 5000;
const day = { used: 0 };
const standing = () => ({ used: day.used, limit: MOCK_POOL, left: Math.max(0, MOCK_POOL - day.used) });

export const mockSearch = {
  async search(input) {
    if (!input || typeof input !== "object" || Object.keys(input).some((k) => !FIELDS.has(k)) || typeof input.query !== "string") return { ok: false, reason: "bad-query", counted: false };
    const query = input.query.replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
    const kind = input.kind ?? "web";
    const count = input.count ?? 5;
    if (!query || query.length > 400 || !KINDS.includes(kind) || typeof count !== "number" || !Number.isFinite(count)) return { ok: false, reason: "bad-query", counted: false };
    // The real server's rule is in its src/people.js; the stand-in refuses the plain cases.
    if (/\b\d{3}[\s.-]?\d{3}[\s.-]?\d{4}\b/.test(query) || /[\w.+-]+@[\w-]+\.[\w.-]+/.test(query) || /\bwhere does .+ live\b/i.test(query)) return { ok: false, reason: "personal", counted: false };
    if (/\bMOCK_BUDGET\b/.test(query)) return { ok: false, reason: "budget", counted: false };
    if (day.used + 1 > MOCK_POOL) return { ok: false, reason: "budget", counted: false, ...standing() };
    if (/\bMOCK_BRAVE_429\b/.test(query)) return { ok: false, reason: "upstream", status: 429, counted: false };
    day.used++;
    if (/\bMOCK_DOWN\b/.test(query)) return { ok: false, reason: "upstream", status: 0, counted: true, ...standing() };
    return { ok: true, kind, query, counted: true, ...standing(), results: results(query, kind, Math.min(10, Math.max(1, Math.trunc(count)))) };
  },
  async picture(input) {
    const link = input && typeof input === "object" && Object.keys(input).length === 1 ? input.link : null;
    const m = typeof link === "string" && link.startsWith(PIC_PREFIX) ? link.slice(PIC_PREFIX.length).match(/^(?:images|videos)-(\d{1,2})\.jpg&s=mock$/) : null;
    if (!m) return { ok: false, reason: "bad-link" };
    return { ok: true, type: "image/png", bytes: (await mockPicture(Number(m[1]))).slice() };
  },
};
