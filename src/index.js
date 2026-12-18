// Domi: Dominares' own AI. One Worker: static UI (public/) + API.
// Never logs conversation text. Observability is off in wrangler.jsonc.

import { withSecurityHeaders, json, jsonError, sameOrigin, personKey, clientIp, isOnion, isHtml } from "./http.js";
import { wideKey, ONION_POOL } from "./ip.js";
import { handleChat, canvasRuns } from "./chat.js";
import { budgetOpen, limitKey } from "./budget.js";
import { handleImage, handleSpeak, handleListen, handleRead } from "./media.js";
import { handleStudy, handleCite } from "./study.js";
import { handleBrief } from "./brief.js";
import { handleReport } from "./report.js";
import { handleSearch } from "./search.js";
import { handleSeen } from "./seen.js";
import { questionRedirect } from "./question.js";
import { FRAME_PATH, frameResponse } from "./canvas.js";
import { SECURITY_TXT_PATH, securityTxtResponse } from "./securitytxt.js";
import { admitOnion, onionAddress, withOnionLocation } from "./onion.js";
import { BUDDY_PATH, buddyResponse } from "./buddy.js";
import { HOME_PATH, homeDoor, homeOpen } from "./home.js";

export { Budget } from "./budget.js";

const POSTS = {
  "/api/chat": handleChat,
  "/api/image": handleImage,
  "/api/speak": handleSpeak,
  "/api/listen": handleListen,
  "/api/read": handleRead,
  "/api/study": handleStudy,
  "/api/cite": handleCite,
  "/api/report": handleReport,
  // The Search page: the web through our own search server (src/search.js).
  "/api/search": handleSearch,
};

async function route(request, env, ctx) {
  const url = new URL(request.url);
  const path = url.pathname;

  if (path === "/health") {
    // `onion`: Domi's onion address, only when ONION_ADDRESS holds a valid one (/anonymous and /privacy show it from here).
    return json({ ok: true, name: "domi", sha: env.BUILD_SHA || "dev", canvas: canvasRuns(env) ? "on" : "resting", onion: onionAddress(env) || undefined, mock: env.MOCK_AI === "1" || undefined });
  }

  if (path === SECURITY_TXT_PATH && (request.method === "GET" || request.method === "HEAD")) return securityTxtResponse();

  if (path.startsWith("/api/")) {
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: { allow: "POST" } });
    const get = request.method === "GET" && (path === "/api/budget" || path === "/api/brief" || path === "/api/seen");
    if (!get) {
      if (request.method !== "POST") return jsonError(405, "method", "Use POST.", { allow: "POST" });
      if (!sameOrigin(request)) return jsonError(403, "cross_origin", "Domi only answers its own page.");
    }
    // One limit for a whole IPv6 /48 across every API route, before anything else runs: rotating
    // /64s inside one network doesn't buy more requests. (The per-person limits follow per route.)
    // Everyone who comes through the onion mirror together is held the same way, as one network: the onion
    // pool's own bucket instead of the per-address limits, which don't apply to them (src/onion.js).
    const onion = isOnion(request);
    const wide = !env.RL_WIDE ? null : onion ? ONION_POOL : wideKey(clientIp(request));
    if (wide) {
      const { success } = await env.RL_WIDE.limit({ key: await limitKey(env, wide) });
      if (!success) return jsonError(429, "slow_down", onion ? "Lots of requests through the onion address right now. Give me a minute and try again." : "Lots of requests from your network right now. Give me a minute and try again.", { "retry-after": "30" });
    }
    if (path === "/api/budget" && get) {
      // Coarse, public: lets the page say "tapped out" before you type, and whether Canvas is resting (CANVAS_RUN is
      // not "on": nothing Domi builds opens or runs). No per-user data.
      // Rate limited per person (its own bucket) and cached for 30 s, so it can't hammer the ledger.
      if (env.RL_CHAT && !onion) {
        const { success } = await env.RL_CHAT.limit({ key: `budget:${await limitKey(env, personKey(request))}` });
        if (!success) return jsonError(429, "slow_down", "Easy there. Try again in a few seconds.", { "retry-after": "10" });
      }
      // `backup`: the day's budget is used up, but the home engine is on the line and answers plain questions.
      const open = await budgetOpen(env);
      return json({ ok: true, open, canvas: canvasRuns(env) ? "on" : "resting", backup: (!open && (await homeOpen(env))) || undefined }, 200, { "cache-control": "public, max-age=30" });
    }
    if (path === "/api/brief" && get) {
      // Its own bucket per person; the parts are kept for a couple of minutes (brief.js).
      if (env.RL_CHAT && !onion) {
        const { success } = await env.RL_CHAT.limit({ key: `brief:${await limitKey(env, personKey(request))}` });
        if (!success) return jsonError(429, "slow_down", "Easy there. Try again in a few seconds.", { "retry-after": "10" });
      }
      return handleBrief(request, env, ctx);
    }
    if (path === "/api/seen" && get) {
      // The receipt behind /private: its own bucket per person, no AI, nothing stored.
      if (env.RL_CHAT && !onion) {
        const { success } = await env.RL_CHAT.limit({ key: `seen:${await limitKey(env, personKey(request))}` });
        if (!success) return jsonError(429, "slow_down", "Easy there. Try again in a few seconds.", { "retry-after": "10" });
      }
      return handleSeen(request, env, ctx);
    }
    if (Object.hasOwn(POSTS, path)) return POSTS[path](request, env, ctx);
    return jsonError(404, "not_found", "No such API.");
  }

  if (request.method !== "GET" && request.method !== "HEAD") return jsonError(405, "method", "Method not allowed.", { allow: "GET, HEAD" });
  // A question that arrives in the address (/?q=..., from the iPhone app 1.1.0 and the dominares.org ask box) is
  // moved behind the "#", which a browser never sends to any server: /#q=.... The page reads it there.
  const moved = questionRedirect(url);
  if (moved) return moved;
  // A page is asked for again on every visit, like its scripts and stylesheets (the assets binding sends
  // "public, max-age=0, must-revalidate" and an ETag, so an unchanged page costs a 304). It used to be kept for
  // five minutes, and for those minutes after a deploy a browser could show the old page with the new scripts.
  // Every HTML response (this one, the not-found page, a 304) also gets no-transform on the way out, in
  // withSecurityHeaders.
  return env.ASSETS.fetch(request);
}

export default {
  async fetch(incoming, env, ctx) {
    // The onion mirror's door (src/onion.js): its key header comes off every request here, whatever it held, and
    // only a request that carried the right key is an onion request. Nothing after this line sees the header.
    const door = await admitOnion(incoming, env);
    if (door.refused) return withSecurityHeaders(door.refused);
    const request = door.request;
    // The sealed box for what Domi wrote (src/canvas.js) is the one response with a policy of its own: stricter
    // about loading and connecting (nothing at all), and it may run inline script, inside a sandbox.
    if ((request.method === "GET" || request.method === "HEAD") && new URL(request.url).pathname === FRAME_PATH) return withOnionLocation(frameResponse(request), request, env);
    // The home engine's line (src/home.js): a WebSocket, so it goes back as it is (a 101 can't be rewritten).
    if (request.method === "GET" && new URL(request.url).pathname === HOME_PATH) {
      const line = await homeDoor(request, env).catch(() => jsonError(500, "oops", "Something broke on my end."));
      return line.status === 101 ? line : withSecurityHeaders(line);
    }
    let res;
    try {
      res = await route(request, env, ctx);
    } catch {
      res = jsonError(500, "oops", "Something broke on my end. Try again in a moment.");
    }
    let out = withSecurityHeaders(res);
    // Domi Buddy's page is the one page a Dominares app may put in a frame (src/buddy.js): its own frame rule.
    if ((request.method === "GET" || request.method === "HEAD") && new URL(request.url).pathname === BUDDY_PATH && isHtml(out)) out = buddyResponse(out, env);
    return withOnionLocation(out, request, env);
  },
};
