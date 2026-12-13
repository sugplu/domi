// Domi Buddy: Domi in a small panel inside the other Dominares apps.
//
// The page /buddy is the one page of Domi's that another site may put in a frame, and only the Dominares apps on the
// list (public/js/buddyapps.js) may: its Content-Security-Policy names them in frame-ancestors, and every other page
// keeps frame-ancestors 'none' and X-Frame-Options: DENY. The panel is a plain chat: words in, words out. It has no
// photo, document, file, picture, mini app, Memory notes, microphone or location, so there is nothing in it for a
// page around it to trick a tap out of: /api/chat drops all of those for a request that names an app (src/chat.js,
// readOptions), whatever the request holds.
//
// What Domi is told about the app is the fixed text in this file, picked by the app's id. Nothing else about the app,
// its page or the person's data in it reaches Domi: the frame is on Domi's own address, and the app around it can
// neither read it nor write into it.

import { BUDDY_APPS, buddyApp } from "../public/js/buddyapps.js";
import { CSP, SECURITY_HEADERS } from "./http.js";

export const BUDDY_PATH = "/buddy";

// One or two true sentences per app (the same facts as FAMILY in src/persona.js, and no more).
const ABOUT = {
  i5: "a free guide to Interstate 5 in California that tells you about landmarks, stories and live road information as you drive, on the App Store and at https://i5.dominares.org/",
  vegas: "the I-15 road guide from San Diego or Los Angeles to Las Vegas, at https://vegas.dominares.org/",
  viralcut: "it turns photos or clips into a vertical video in this week's TikTok and Reels formats, free at https://viral.dominares.org/",
  register: "a simple point-of-sale register that runs on a phone, at https://simplepos.dominares.org/",
  invoicer: "an invoicing app for route sales: invoices, returns, store prices and statements, with the data kept on the person's own device",
  maproom: "a free finder for public maps and plans: pick a state, county and city and it searches public map layers, open data tables and old Sanborn fire insurance maps, at https://maproom.dominares.org/",
  tools: "the Dominares website, home of the Dominares apps and of developer tools you buy once and keep",
};

/** The id of the app a request names, or "": only an id on the list. */
export function buddyAppId(id) {
  return buddyApp(id) ? id : "";
}

/** What Domi is told when it is open inside an app: fixed text for that app's id, "" for anything else. */
export function buddyNote(id) {
  const app = buddyApp(id);
  if (!app) return "";
  return [
    `Where you are: the person opened you as "Domi Buddy", a small chat panel inside ${app.name} (${ABOUT[id]}). They are using that app right now, so "this app" or "how does this work" means ${app.name}. Answer about it only from the facts in this prompt; you can't see their screen or anything they keep in the app, so when they ask for a detail of the app you don't have, say so plainly and point them to support@dominares.org.`,
    "In this panel you answer in words only. If they ask for a picture, a mini app, a photo or a document to be read, or to talk out loud, tell them in one line that the full Domi does that at https://domi.dominares.org/ and help with what you can here.",
    app.road
      ? "They may be on the road: answer in two or three short sentences, the verdict first, and never ask them to read or type much. If they sound like the driver, one short clause to let a passenger handle the phone, at most once in a chat."
      : "The panel is small: answer in a few short sentences unless they ask for more.",
  ].join("\n");
}

/** The fixed answer to a picture or a mini app asked for in the panel (no model is asked, nothing is spent). */
export const BUDDY_FULL = "I keep it to words in here. The full Domi makes pictures and mini apps: open https://domi.dominares.org/ and ask me there.";

/** Every web address that may put /buddy in a frame, for frame-ancestors. */
export function buddyAncestors(env) {
  // Not 'self': nothing of Domi's own frames the panel.
  const list = new Set();
  for (const app of Object.values(BUDDY_APPS)) for (const o of app.origins) list.add(o);
  // The iPhone apps show their own pages from inside the app, at this address.
  list.add("capacitor://localhost");
  // Local tries only (the mock and a developer's own machine): never set in production or preview.
  for (const o of String(env?.BUDDY_DEV_ORIGINS || "").split(/\s+/)) if (/^http:\/\/(?:localhost|127\.0\.0\.1):\d{2,5}$/.test(o)) list.add(o);
  return [...list];
}

/** The policy of /buddy: Domi's own, with the frame rule opened to the apps on the list. */
export function buddyCsp(env) {
  return CSP.replace("frame-ancestors 'none'", `frame-ancestors ${buddyAncestors(env).join(" ")}`);
}

/**
 * The /buddy page's response with its own headers: every security header of the other pages, but for the two that
 * say who may frame it, and with the microphone off (the panel has none).
 */
export function buddyResponse(res, env) {
  const out = new Response(res.body, res);
  out.headers.set("content-security-policy", buddyCsp(env));
  out.headers.delete("x-frame-options");
  out.headers.set("permissions-policy", SECURITY_HEADERS["permissions-policy"].replace("microphone=(self)", "microphone=()"));
  return out;
}
