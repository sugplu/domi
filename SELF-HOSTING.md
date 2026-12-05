# Run your own Domi

Domi is meant to be run by more than one person. This page is how you run your own copy, on your own
Cloudflare account, with your own money and your own name on it. Nothing in it reaches back to the original
Domi except the road data for I-5 and I-15 (see "What your copy still asks Dominares"), and you can turn that
off.

Be clear about what "your own" means: your copy runs on Cloudflare, like the original. You and Cloudflare can
see what your copy sees, exactly as Dominares and Cloudflare can see what domi.dominares.org sees. The code
is public so that anybody can read what a copy does with what people type. What nobody can do from the
outside is prove which code a server is running: the /code page proves the files a browser was given, not the
Worker behind them. People who use your copy are trusting you, the same way they trust Dominares.

## What you need

- A Cloudflare account. Workers Paid (about $5 a month when this was written) is needed in practice:
  - Workers AI gives a free account 10,000 neurons a day, about $0.11 of AI. After that every model call is
    refused until midnight UTC, and Domi answers nothing (every check fails closed). The original runs with a
    $3.00 day.
  - `limits.cpu_ms` in `wrangler.jsonc` is a Workers Paid setting. On the Free plan, delete that line.
  - "Think harder" and the stronger-model route use DeepSeek V4.1 Flash, which needs Workers Paid (or AI
    Gateway credits). When that model fails on the stronger route, Gemma takes the round over; the Think
    switch itself has no such fallback.
  If you stay on the Free plan anyway: delete `limits`, and set `DAILY_USD_CAP` to `0.10` so Domi says it is
  tapped out before Cloudflare starts refusing calls.
- Node.js, recent (the original is built and tested with Node 26), and git.
- Optional: a domain on the same Cloudflare account. Without one your copy answers at
  `https://<name>.<your-subdomain>.workers.dev`.

There is no API key, token or password to get. Domi needs no secrets: the AI runs through your account's Workers
AI binding, every live source is a free public feed, and reports are read with your own wrangler sign-in.
`.dev.vars.example` says the same. (One secret is optional: `ONION_KEY`, only if you put an onion address in
front of your copy, section 9.)

## 1. Get the code and test it

```sh
git clone <the address of the public repository> domi
cd domi
npm ci          # wrangler, vitest and playwright, at the versions in package-lock.json
npm test        # every unit and Worker test, with a fake AI: no network, no spend
```

All tests should pass. The "stays fast on hostile input" tests time real work against 250 ms; on a busy
machine they can fail, so run `npm test` again when the machine is quiet before reading anything into them.

## 2. Make it yours (do this before anybody else uses it)

The AGPL lets you change anything. It does not let you use the names "Domi", "Domi Study" or "Dominares", or
the Domi logo and icons (see NOTICE.md). Your copy needs its own name, and everything that says who runs it
has to say you.

| What | Where |
|---|---|
| Your Worker's name, your domain | `wrangler.jsonc`: `cp wrangler.example.jsonc wrangler.jsonc`, then the lines marked CHANGE |
| The assistant's name, personality and the facts it may state about its maker | `src/persona.js` (`FAMILY`, `VOICE`), `src/study.js` (`STUDY_VOICE`) |
| Your contact address | `src/report.js` (`SUPPORT`), `src/securitytxt.js` (and its expiry date), `src/tools/fetch.js` (`UA`: news, weather and Wikipedia servers ask for a way to reach the operator) |
| Your home town for the daily brief's weather | `src/tools/weather.js` (`HOME`) |
| Which sites' links stay clickable in answers | `src/links.js` (`ours`: the original allows dominares.org) |
| Every page: privacy, terms, "What Domi sees", "Who can see what", the chat and study pages, 404 | `public/*.html` |
| The app name, icons and share picture | `public/manifest.webmanifest`, `public/icons/`, `public/favicon.*`, `public/og.png`, `public/sitemap.xml`, `public/robots.txt` |

**The privacy pages must stay true.** /privacy, /private and /anonymous describe what the code does and who
runs it ("one person in San Diego", "our Cloudflare account", who reads reports). Make every sentence true for
you. If you turn on anything those pages say is off (Workers observability or Logpush, Web Analytics, a
`console.log` of what people type, a store for chats), the pages become false: change the page in the same
commit, or don't turn it on.

After **any** change in `public/`, run

```sh
node scripts/integrity.mjs   # new integrity hashes for every script and stylesheet, and a new public/code.json
npm test
```

A stale hash is a blank page (the browser refuses the file), and a test fails until you run it. Some tests pin
the original's wording; when you change the wording on purpose, change those tests with it.

## 3. Sign in and deploy

```sh
npx wrangler login                                            # opens a browser: sign in to YOUR account
npx wrangler deploy --env preview --var BUILD_SHA:$(git rev-parse --short HEAD)
```

That is a first look at `https://domi-preview.<your-subdomain>.workers.dev`, with its own small day ($0.25).
Ask it something, make one picture, press Listen once. Then production:

```sh
npx wrangler deploy --env="" --var BUILD_SHA:$(git rev-parse --short HEAD)
curl -s https://<your domain>/health        # {"ok":true,"name":"domi","sha":"<the commit you deployed>"}
```

What the first deploy makes for you, from `wrangler.jsonc`:

- **Workers AI** (`"ai"`): nothing to create. Domi uses `@cf/google/gemma-4-26b-a4b-it` (chat and vision),
  `@cf/deepseek-ai/deepseek-v4.1-flash-1017` (Think), `@cf/meta/llama-guard-3-8b` (safety), FLUX.2 [klein] 4B
  (pictures), Deepgram Aura-2 (speech, a partner model Cloudflare runs) and Whisper large v3 turbo (the mic).
  The exact names are in `src/ai.js`, `src/budget.js` and `src/media.js`. If Cloudflare retires one, change it
  there and in the price table in `src/budget.js`.
- **The Durable Object** `Budget` (the `migrations` entry): the day's spending ledger, one SQLite-backed
  object per Pacific-time date. It also keeps the 2-hour answer and picture fingerprints, the day's random salt
  and the per-person counts, and deletes them on its own. Never remove the migration: that deletes the ledger.
- **KV** `REPORTS`: made on the first deploy (wrangler may ask first, and may write the new id into
  `wrangler.jsonc`; that id is yours and not a secret). If your wrangler does not make it:
  `npx wrangler kv namespace create domi-reports` and put the id it prints into the `REPORTS` binding.
  Without the namespace, "Report this answer" offers an email to your support address instead.
- **Rate limits** (`ratelimits`): made on deploy. The `namespace_id` numbers only need to be unique inside your
  account.

Then, on your domain:

```sh
for p in / /study /privacy /terms /no-such-page; do printf '%s ' "$p"; curl -s -H 'accept: text/html' "https://<your domain>$p" | grep -c cloudflareinsights; done
```

Every line must end in 0. If one ends in 1, Cloudflare's Web Analytics is adding its script to your pages:
turn off its automatic setup for your domain in the Cloudflare dashboard (Domi's pages block the script, but
your privacy page says there are no analytics). Last, open `https://<your domain>/code` and press **Check
now**: every file must say Matches.

Never deploy `--env mock`: it is the fake AI for local tests.

## 4. The daily cap: how your money is protected

Every model call reserves its estimated cost in the day's ledger first and settles the real cost after. When a
reservation would cross a cap, the call is refused and the page says Domi is tapped out until midnight Pacific
time. The numbers are `vars` in `wrangler.jsonc`, with the same numbers as defaults in `caps()` in
`src/budget.js`; a test holds the two, README and the terms page together.

| Setting | Original | What it is |
|---|---|---|
| `DAILY_USD_CAP` | 3.00 | everything, everybody, one day (at most about $90 a month) |
| `IMAGE_DAILY_USD_CAP` | 1.00 | pictures, inside the day |
| `VOICE_DAILY_CHARS` | 30000 | characters of speech, inside the day (speech costs the most per use) |
| `IP_DAILY_USD_CAP`, `IP_VOICE_DAILY_CHARS` | 0.05, 1500 | one person's share: one IPv4 address, or one IPv6 /64 |
| `NET56_*`, `NET48_*` | 0.15 / 0.45 dollars, 3000 / 6000 characters | one IPv6 network's share over all its /64s |
| `NEWCOMER_SHARE` | 0.25 | the last quarter of the day, kept for people who have spent under a cent today |

People are counted under a hash of the day's random salt and their address, never the address itself, and the
salt is deleted with the day's counts. README ("Costs and caps") has what each cap buys. For one busy day you
can deploy with `--var DAILY_USD_CAP:10.00`, and back the next day.

If you put your copy behind a proxy that everybody comes through (a Tor onion service, a VPN exit, a company
gateway), they all arrive from one address and share one person's share and one rate limit. Plan for that
before you advertise such an address.

## 5. The safety parts: do not remove them

Domi talks to the public, students from 13 years old included; it makes pictures, edits its own pictures and
reads photos and links. Without the parts below, a copy can be used to make sexual pictures of real people or
of children, to send people's words to other websites, and to run up its owner's bill. Keep them, and keep
their tests passing.

| Part | Where | What it stops |
|---|---|---|
| Pre-screen | `src/safety.js` | anything sexual about minors gets a fixed refusal; anyone who sounds at risk of hurting themselves gets a kind answer with 988 and 911, without the model |
| Picture rules | `src/guard.js`, with its data in `src/lookalikes.js` and `src/fuzzy-exclusions.js` | word rules for picture prompts and edits (private settings, nudity, minors, gore, hate symbols, look-alike letters, misspellings), then Llama Guard, a Gemma check of the prompt, and a Gemma vision look at every finished picture before it is sent |
| Answer check | `src/chat.js` | every final answer waits on the server until Llama Guard has read it; a broken or tapped-out check sends nothing (fails closed) |
| House rules | `src/persona.js` | the rules in the system prompt that the model follows |
| Study rules | `src/study.js` | the student version checks what students send and what Domi writes back |
| Link rules | `src/links.js` | after a page, document or tool result is in the chat, only the person's own links stay clickable, so hostile text can't plant a link that carries their words away |
| Link reader guard | `src/tools/readlink.js`, `src/tools/fetch.js`, and `global_fetch_strictly_public` in `wrangler.jsonc` | Domi only opens links the person wrote, and never a private or internal address |
| Spending and rate limits | `src/budget.js`, `src/ip.js`, `ratelimits` | one person or one network can't spend the whole day |
| Page rules | `src/http.js`, `src/canvas.js` | the content security policy, same-origin only, and the sealed box that code Domi writes runs in |
| Reports | `src/report.js`, `scripts/reports.mjs` | lets people flag a harmful answer or picture, so you can act on it |
| Their tests | `test/unit/security*.test.js`, `test/integration/security*.test.js`, `test/unit/safety.test.js`, `test/unit/ssrf.test.js` | the record of every attack that has been tried and stopped |

`src/lookalikes.js` and `src/fuzzy-exclusions.js` are generated: rebuild them with the scripts named at the
top of each file, never by hand. README ("Run it") has the commands.

Running a copy for other people makes you its operator: what it says and makes is your responsibility, under
your law and under the terms of Cloudflare and of each model.

## 6. What your copy still asks Dominares

Only one thing. The original reaches its own I-5 Buddy and Vegas Buddy apps through service bindings
(`I5`, `VEGAS`); your copy has none, so for I-5 and I-15 the road tool asks their public APIs,
`https://i5.dominares.org` and `https://vegas.dominares.org`, from your Worker. The request carries the
highway and the path, and your Worker's User-Agent; never the person's words or address. If you would rather
not depend on them, take I-5 and I-15 out of `ROUTES` and `BUDDY` in `src/tools/roads.js` (and update its
tests); every other highway already comes straight from Caltrans and the California Highway Patrol.

Everything else your copy reads comes from public sources directly: NPR, BBC, ESPN, The Verge, TechCrunch and
KPBS feeds, Wikipedia, the US National Weather Service, Caltrans, the California Highway Patrol, Hacker News
and Algolia, and Coinbase prices.

## 7. Reports

`node scripts/reports.mjs` lists the reports people sent your production copy (`--days 2`, `--json`,
`--delete <key>`, `--env preview`). It asks wrangler with your own sign-in; there is no route on the Worker
that reads reports, and no secret. A report never holds an address, a browser's details, a place or an id of
the sender, and KV deletes it 30 days after it was sent.

## 8. Keeping up

Pull new commits from the public repository, run `npm test`, run `node scripts/integrity.mjs --check`, and
deploy preview, then production, the same way. If you changed the wording on your pages, expect to merge
those changes by hand.

## 9. An onion address (optional)

Domi can count visitors who come through an onion mirror of your own (a Tor onion service and a small proxy on a
computer you run, passing requests on to your copy over HTTPS) in one pool of their own, instead of counting them
all as the mirror's address. README.md, "Domi over Tor", says how it works and what it does and doesn't hide. The
original's mirror code is not part of this repository yet; any proxy that adds one header to every request will do:

1. Make a key of at least 32 characters (for example `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`),
   keep it in a file only you can read, and have your mirror send it as `X-Domi-Via-Onion` with every request
   (dropping any copy a visitor sends). It must also drop every header that carries a client's address.
2. Store the same key as your Worker's secret, from your copy's folder:
   `npx wrangler secret put ONION_KEY < <the key file>`. Without it no request is an onion request.
3. Check through your onion address that `/private` says you are counted in "the onion pool".
4. Then set `"ONION_ADDRESS"` in `wrangler.jsonc` to your address (`<56 letters and digits>.onion`) and deploy:
   `/anonymous` and `/privacy` show it, and every page over HTTPS sends `Onion-Location`. A mistyped address
   fails its checksum and is not shown.

The pool's day is `ONION_DAILY_USD` ($0.50 by default) and, like one IPv6 /48, its speech, web searches, reports
and rate limit. Only one key can be your copy's, so only one mirror's visitors share the pool.
