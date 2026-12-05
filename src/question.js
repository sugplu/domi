// A question that arrives in the address (/?q=...) is moved behind the "#", which a browser never sends to
// any server. (Not in src/index.js: a Worker's entry module may export only its handlers and classes.)

/** The longest question (still percent-encoded) that is carried over to the fragment. */
export const MAX_Q_ENCODED = 60000;

/**
 * "/?q=<question>" -> 302 to "/#q=<the same, still encoded>". The value is copied as it arrived (never decoded
 * and encoded again), so "+", "%26" and the rest mean the same thing to the page as they did in the query. Every
 * other parameter is dropped. The answer is never kept (no-store). Null when the address has no question.
 */
export function questionRedirect(url) {
  if (url.pathname !== "/" && url.pathname !== "/index.html") return null;
  let raw = null;
  for (const part of url.search.slice(1).split("&")) {
    if (part.startsWith("q=")) { raw = part.slice(2); break; }
  }
  if (raw === null) return null;
  // url.search is already printable ASCII with no spaces. A back-tick is the one character a query may hold raw
  // that a fragment may not; a cut never lands inside a %XX.
  raw = raw.replace(/[^\x21-\x7e]/g, "").replace(/`/g, "%60").slice(0, MAX_Q_ENCODED).replace(/%[0-9A-Fa-f]?$/, "");
  return new Response(null, { status: 302, headers: { location: raw ? `/#q=${raw}` : "/", "cache-control": "no-store" } });
}
