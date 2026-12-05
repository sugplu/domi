// /anonymous and /privacy: Domi's onion address, in place of "coming soon", once the server has one (GET /health
// says it, from ONION_ADDRESS, only when that is a valid version 3 onion host). Written as text and one link,
// never as markup; nothing else on the page changes, and nothing is kept.

/** The onion host in /health's answer, or "" when there is none or it isn't one ("<56 letters and digits>.onion"). */
export function onionFrom(health) {
  const host = health && typeof health.onion === "string" ? health.onion : "";
  return /^[a-z2-7]{56}\.onion$/.test(host) ? host : "";
}

/** Puts the address in each slot: one link that opens it in Tor Browser, its text the whole address. */
export function showOnion(slots, host, doc = document) {
  for (const slot of slots) {
    const a = doc.createElement("a");
    a.href = `http://${host}/`;
    a.rel = "noopener noreferrer";
    a.textContent = `http://${host}/`;
    slot.replaceChildren(a);
  }
}

if (typeof document !== "undefined") {
  const slots = [...document.querySelectorAll("[data-onion]")];
  if (slots.length) {
    fetch("/health", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((health) => {
        const host = onionFrom(health);
        if (host) showOnion(slots, host);
      })
      .catch(() => { /* "coming soon" stays */ });
  }
}
