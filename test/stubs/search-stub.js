// A stand-in for our Private Search server's DomiSearch entrypoint (env.SEARCH), from the contract in that
// repository's README ("Domi entrypoint"): search({ query, kind, count }) and picture({ link }). It records every
// call exactly as it arrived, so a test can see what Domi sent (and that it sent nothing else).
//
//   const SEARCH = searchStub();                                  // answers like the real one
//   const SEARCH = searchStub({ search: () => ({ ok: false, reason: "budget" }) });   // or as told

export const STUB_LINK = (n) => `https://search.dominares.org/api/v1/img?u=${encodeURIComponent(`https://imgs.search.brave.com/t/${n}.jpg`)}&s=sig${n}`;

/** The bytes of a tiny real PNG (1 x 1), the shape picture() answers. */
export const PNG_BYTES = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYPjPAAACAgEAqtVwXwAAAABJRU5ErkJggg=="), (c) => c.charCodeAt(0));

/** Results the way the real server shapes them: plain text, the real host, `image` only ever a link to its own relay. */
export function stubResults(query, kind = "web", count = 5) {
  return Array.from({ length: Math.min(count, 8) }, (_, i) => {
    const r = {
      title: `${query} result ${i + 1}`,
      url: `https://site${i + 1}.example.com/page/${i + 1}`,
      host: `site${i + 1}.example.com`,
      snippet: `What site ${i + 1} says about ${query}.`,
      date: i % 2 ? "2 days ago" : "",
      image: kind === "images" || kind === "videos" ? STUB_LINK(i + 1) : "",
    };
    if (kind === "images") { r.width = 1200; r.height = 800; }
    if (kind === "videos") r.duration = `0${i + 1}:30`;
    return r;
  });
}

/** The real server's day for Domi: 100 searches (its DOMI_SEARCH_USD $0.50). */
export const STUB_LIMIT = 100;

export function searchStub({ search, picture } = {}) {
  const calls = [];
  const pictures = [];
  let used = 0;
  return {
    calls,
    pictures,
    async search(input) {
      calls.push(input);
      if (search) return search(input);
      const { query, kind = "web", count = 5 } = input;
      if (used + 1 > STUB_LIMIT) return { ok: false, reason: "budget", counted: false, used, limit: STUB_LIMIT, left: 0 };
      used++;
      return { ok: true, kind, query, counted: true, used, limit: STUB_LIMIT, left: STUB_LIMIT - used, results: stubResults(query, kind, count) };
    },
    async picture(input) {
      pictures.push(input);
      if (picture) return picture(input);
      return { ok: true, type: "image/png", bytes: PNG_BYTES.slice() };
    },
  };
}
