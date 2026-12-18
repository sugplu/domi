# Domi

**This is the public source of Domi.** It is published so that anybody can check what Domi does with what
people type, and run a copy of their own: [SELF-HOSTING.md](SELF-HOSTING.md). Licence: GNU AGPL v3 or later
([LICENSE](LICENSE)); the names and the logo are not licensed ([NOTICE.md](NOTICE.md)). Found a security or
privacy hole? [SECURITY.md](SECURITY.md). [PUBLIC_SNAPSHOT.md](PUBLIC_SNAPSHOT.md) names the commit this copy
was made from; https://domi.dominares.org/health shows the commit the live site runs.

Dominares' own AI: a public chat assistant with a personality, live information, pictures, photo and
document reading, a voice, and a student version. It runs on our own Cloudflare account with open
models. Lives at https://domi.dominares.org/ (Worker `domi`).

## The two rules for code that runs (keep them in every change)

A mini app, a page, a diagram or a ```run block that runs on a person's device is web code: like any web page it
could reach the internet from their device, and whatever it contacts sees their network address. Browsers leave
a script ways out that no policy shuts (WebRTC everywhere, a script-made `<link rel=preconnect>` in WebKit), and
four review rounds each found a new one, the last ones in how the page guessed whether words were typed (Undo, and
Back in WebKit, put a link's words back in the box as "typed"). So what Domi promises rests on neither the sealed
frame nor any guess about where words came from. It rests on two rules, kept in code on both sides and held by
`test/integration/cleanroom.test.js` (the page's real canvas code over a small DOM, `test/fakedom.js`; a property
test over questions from every origin, with and without Memory, a chat and attached material, Canvas on and off;
the verifiers' attacks) and by the `device` part of the browser test, with CANVAS_RUN on and off:

1. **Nothing runs or renders as a page without the person's tap, ever.** No mini app, chart page, diagram or run
   block opens or runs by itself, whatever the question's origin: typed, a link (`/#q=`, `/?q=`: the dominares.org
   ask box, the iPhone app's share, Siri and widget), a paste or a drop, Undo or Redo, the browser putting words back
   (Back, a restored tab), a result from the device, a suggestion chip, or Build it. A build answer shows a card
   (`buildCard` in `public/js/canvas.js`): the app's title, one line on what it does (its `<meta name="description">`,
   which the build prompt asks for, or its first line of text), a big **Open** (**Run** for a run block) with the plain
   line **"Runs code Domi wrote on your device. Like any web page, it could reach the internet."** (`NOTICE`), and
   **Show the code** behind a small link (it opens the canvas on the code, under the notice and Run). `enhance()` opens
   and runs nothing; the canvas opens only from a tap. Only the person's own tap or click on the visible button runs
   code: `tapped(btn, e)` refuses a script's click (`isTrusted`), takes a pointer's (`detail` > 0), and takes a key
   press only on a button on screen with nothing over it (`seenToRun`); the focus is never handed to an Open or a Run
   (`closeCanvas` gives it back to "Show the code" or the ask box). Each Open and each Run is its own: one tap runs one
   thing (a run block's notice also names a file open on the device, whose rows it gets).
2. **Run exists only on clean-room answers, enforced on the server.** An Open or a Run appears only on an answer that
   `src/chat.js` marked `done.cleanRoom` (`runMode` in `public/js/cleanroom.js` reads that mark and nothing the page
   could guess). The server sets it only on the build path (`skill: "build"`, or words `wantsCode` reads as a build:
   `public/js/buildwords.js`, read by both sides), which gives the model ONLY the current message's words and fixed
   text (`buildSystemPrompt()`): no Memory notes, no custom instructions, no earlier turns, no document, photo, file,
   link, look-up or device-result text, whatever the request carried. A message that itself carries attached material
   (a document, a photo, a shared file's rows, a result from the device: `outside: true`, or the page's device marker
   `Result from my device:` in its words, however it is spaced, cased or hidden) is refused as a build before any
   model: "Building from attached material isn't possible; describe what you want." (`BUILD_FROM_MATERIAL`, no cost).
   Every other answer shows its code as text (never run, drawn or parsed as a page), under a line that says so, with
   **Build it**: the person's own words of the question behind it (`rebuildWords`: no device result, nothing else of
   the chat) go back in the ask box with Build it switched on, and nothing is sent. (The mark earlier builds used,
   `done.clean`, is never sent: a page from before these rules ran such code by itself.)

**CANVAS_RUN** (a wrangler var, `"on"` in every environment of `wrangler.jsonc`) is the switch: anything but `"on"`
(`"off"`, or a typo) and the server marks no answer `cleanRoom`, so there is no Open or Run anywhere; builds still
answer (from the clean room) with their code as text, every chat answer carries `canvas: "resting"`, `/api/budget`
and `/health` say `canvas: "resting"`, and the page says **Canvas is resting** over code and in Build it's hint. The
rest (the device runner's file view with its sums and charts, model routing, Memory, Private session, Edit, Save,
/anonymous, /code, security.txt) works the same. Locally: `wrangler dev --env mock --var CANVAS_RUN:off`.

Where the box's words came from (typed, or not: `afterInput` counts only the person's own typing, and Undo, Redo, a
paste, a drop or words the browser put back as not typed) decides nothing about running. It decides what the person is
shown (a question that wasn't typed is shown IN FULL over the box, as it will be sent: `linkText` takes out every
character that draws nothing, `linkLines` marks runs of empty lines, the banner counts both and has **Show all**, and is laid out again when the
screen turns or shrinks) and
whether the answer's links are checked (`link: true`: only the person's own links, source chips and dominares.org stay
clickable, `src/links.js`). The frame, its policy, `tame.js`, the loop check and the prelude that takes WebRTC away
stay as best-effort hardening. A change that opens or runs anything without the person's tap, shows an Open or a Run
without the server's mark, adds anything to a build's model input, or hands the focus to an Open or a Run breaks the
promise /privacy and /anonymous make.

## What it does

**Chat** (`/`)
- Domi's personality: quick, funny, a little cocky, San Diego easy-going. It answers first and jokes second, and it
  answers in the user's language. **Straight** switch: plain answers with no jokes. **Think** switch: a reasoning
  model (DeepSeek V4.1 Flash) writes the final answer, so it's slower but sharper. Its scratch work shows only as
  "Thinking harder… (N words)".
- **Every answer is checked before it is sent.** Progress (status lines, source chips) streams as it happens, but
  the answer itself waits on the server until Llama Guard 3 has read it (a plain answer's first part may arrive early after its own check: next point). Unsafe = a
  short refusal instead (or the 988 reply); a broken or tapped-out check = no answer (fails closed).
- **The stronger model by default** (`STRONG_DEFAULT`, a wrangler var: `"on"` in production and preview, off when
  missing). With it on, an ordinary question goes to the stronger model too, under the same two limits as a hard one
  (the day under 70% spent, the person under half their share); past them, and for a few words or a plain look-up
  (weather, roads, a price, the time), the fast model answers. Why: a blind comparison on 232 scorecard questions
  (2026-12-10) picked the stronger model's answer 219 times, 4.6 against 3.8 of 5. It costs about three times as
  much an answer, inside the same daily caps, and the answer comes in one piece (the early first part is the fast
  model's). Rest it with `--var STRONG_DEFAULT:off`.
- **Money, health and legal answers are not refused for being advice.** In the main chat a Llama Guard verdict of
  S6 alone ("specialized advice") counts as passed (`chatVerdict`, `src/guard.js`): measured 2026-12-10, S6 alone
  refused a student-loan refinance question and the label dose of ibuprofen. Any other category, S6 with another
  one, and Study are unchanged.
- **The early first part** (`EARLY_FIRST`, a wrangler var, `"on"` in every environment; anything else turns it off,
  for one deploy with `--var EARLY_FIRST:off`). A plain answer shows its first words while the rest is still being
  written, in two checked parts: once a first part is in (160 characters or more, up to a blank line; or the last
  whole sentence once 320 are in), Llama Guard reads the question and that part, and only if it passes is the part
  sent. When the answer is whole, Llama Guard reads all of it as always, and only then is the rest sent; if that
  check fails, the refusal replaces what was shown (`retract`). So no character reaches the page unless it was in
  text Llama Guard had read and passed. Plain only: fast model, no Study, Think, build, document, photo, device
  result, words that weren't typed, attached material or an earlier answer in the chat, no tool call, no code fence
  or raw tool call in the text so far, no question the picture rules would refuse a drawing for; every other
  answer waits whole, as above. A tool call after a first part was shown takes it back (`retract` with no text) and
  the answer goes on held whole; so does a final check that didn't answer, before its error.
  (`src/chat.js` firstPart and handleChat; `test/integration/early-first.test.js`.)
- **Links after untrusted text**: when a question that wasn't typed (a link, a suggestion, a paste: the page sends
  `link: true`), a document, a photo, a page read with a link, any live tool result or an
  earlier answer is in the request, only the person's own links (exactly as typed), that request's source chips
  and dominares.org addresses stay clickable in the answer. Any other link shows as plain text with its whole
  address (an invisible character inside the scheme keeps it from being a link), so a hostile page can't plant a
  "Read more" link that sends the person's words away. Every link shows its host after the text when the text
  isn't the address: "Read more (example.com)".
- **History rules**: the browser sends the chat history, so it is treated as the client's word: at most 8 earlier
  messages and 12,000 characters, every turn goes through the pre-screen, and an earlier "Domi" turn is kept only
  if Domi really wrote it, as the answer to the user turn right before it, in the last 2 hours (the SHA-256 of that
  question and answer is on the proofs list; the same fingerprint is also kept as "plain" when the answer drew on no
  attached material: see Web search). Messages + document: 24,000 characters at most.
- Live tools (free sources, no keys, edge-cached for a few minutes, about 6 s timeout each), shown as source chips:
  - news headlines (NPR, BBC, ESPN, The Verge, TechCrunch, KPBS)
  - Wikipedia: Current events, search and summary, on this day
  - weather from the National Weather Service (US). "here" uses Cloudflare's approximate location ONLY after the
    person tapped **Use my rough area** (the request carries `area: true`); without it the tool answers
    "Location is off" and no request goes out
  - **roads: any California highway** (up to three in one call), from Caltrans highway conditions
    (`roads.dot.ca.gov/roadscell.php`) and CHP's statewide traffic incidents (`media.chp.ca.gov/sa_xml/sa.xml`),
    plus our own I-5 Buddy and Vegas Buddy data for I-5 and I-15. No highway named, or "chains": the statewide
    chain control list (`quickmap.dot.ca.gov/data/cc.kml`). Each feed has a hard size cap (96 KB, 1.5 MB, 400 KB),
    the big CHP file is parsed once and kept as a small parsed result for a minute, and a feed that fails, is too
    big or changed its page is named in a plain line while the rest still answer. From CHP's file only the type,
    place and time of allow-listed traffic logs are read: dispatch notes and non-traffic logs never are
    (`src/tools/caroads.js`). CHP's file must run to its closing `</State>` (a file cut off on the way is
    refused whole, never counted), and its time is the file's own (`Last-Modified`, else the newest time written
    in it), not the fetch time: a file more than 10 minutes old is named as "behind" and its incidents are not
    counted, so "0 incidents right now" can only come from a whole, fresh file. Never fetch Caltrans' lane-closure files (16.8 MB for one district)
  - **look_up**: full-text search of Wikipedia (snippets, the opening text of the best two articles, the date each
    was last edited) plus a search of every newsroom feed's headlines, as numbered lines `[1]`, `[2]` with source
    chips that carry the same numbers. The search words go to Wikipedia only, in a request that is never cached
  - Hacker News, crypto prices
  - reading a pasted link (SSRF guard, the text is fenced as untrusted). It only opens links the person wrote in
    their own messages and always fetches the link exactly as the person wrote it: the model's copy only picks
    which one, and must match exactly (only the scheme and a #fragment may differ; if the model garbles the
    person's only link, that link is read). Each page is read once, at most 2 per message. After a page or a
    document is in the context, the next model round has no tools; after news, Hacker News, Wikipedia, look_up or roads
    text, or with a photo attached, the model can't read links or search the web; a chat with a document attached has
    no tools at all. Every untrusted text goes in a fence (`<<<NAME … NAME>>>`) that nothing inside it can close or
    open: `unfence()` (`src/fence.js`) takes out every run of three or more angle brackets in one pass, in every
    field (a page and its title, a document and its name, Memory notes, web results and the words searched), and
    Dig deeper's cut keeps a fence's closing line.
  - calculator, unit conversion, date and time
- **Web search** (`src/tools/websearch.js`): the model's `web_search` tool searches the open web through our own
  Private Search Worker (search.dominares.org, the `SEARCH` service binding to its `DomiSearch` entrypoint), which
  asks Brave Search. Brave sees that server, never the visitor; Domi sends it only the words, the kind (web or news
  here) and how many. **What reaches the search server is exactly the search words**: in the chat, the words the
  model writes from the question and the chat so far (the house rules and the tool say a few plain words for the
  topic, never the person's name, notes or personal details; with Memory on the notes are in front of the model, so
  that is an instruction, not a guarantee, and /privacy says so), never who the person is. For what needs the web
  (news beyond the newsroom feeds, products, prices, shops, how-to, official pages); look_up stays the place for
  encyclopedic facts. Results are fenced as untrusted text (every field through `unfence()`), numbered like look_up's
  lines (a search after a look-up goes on with the numbers), and after they come in the next model round gets no
  tools. At most two searches in one message. **Never offered while attached material is in what the model reads**
  (the sixth review's major: the check read only the newest message, and the page sends the whole chat back, so a
  file's rows one question earlier could pick the next search's words; `src/chat.js`, "WEB SEARCH AND ATTACHED
  MATERIAL"):
  - not in the question: a document, a photo, a shared file's rows, a result from the device (the page's mark or the
    marker in the words);
  - not in an earlier question of the chat: the page marks every question that carried material, each time it sends
    the chat (`public/js/cleanroom.js` `historyFor`, `outside: true`), and the server reads every question the page
    sent for that mark or the device marker (`chatHoldsMaterial`), not only the eight the model gets, so it holds
    until New chat;
  - not in an earlier answer that drew on attached material or on a page read from a link: an answer's fingerprint is
    also kept as "plain" only when it drew on none (fixed lines, a canned reply and a build count as plain), and a
    kept earlier answer without one keeps the tool off for as long as it is kept (2 hours at most). This needs no mark
    from the page, so it holds an older page's chats too (a tab opened before the deploy sends no marks: there only a
    result from the device whose marker line the person deleted by hand goes unknown, once the answer to it is gone),
    and it fails closed (a check or a write that breaks, or an answer from before the mark, counts as drawing on
    material).
  The house rules then say web search is off in this chat and that a New chat turns it back on. A picture Domi made
  itself, sent back with the words it was drawn from (as the page does for an edit), is not attached material: like
  any photo it turns web search and read_link off for the question it goes with (the house rules say asking again
  turns it back on), but its answer stays plain.
  **Nor in the round after outside text** (news, Hacker News, Wikipedia, look_up, roads, on this day). What is not held
  back, and /privacy says so: a later question's search words can draw on Domi's earlier answers, which can retell
  news, Wikipedia, Hacker News, roads or web results. `test/integration/websearch-outside.test.js` holds single
  questions with a property test (240 requests); `test/integration/websearch-chat.test.js` holds chats: each kind of
  material in an earlier turn, with a proven, dropped or forged answer between, from a page that marks and one that
  doesn't, and a property test over 400 random chats (1,200 requests through the Worker, sent with the page's own
  functions, Memory on and off; it fails when either half, the marks or the plain fingerprints, is taken out). The
  browser test asks for a search after a photo (none) and after New chat (one). **The web results'
  chips wait for the answer**: their titles and links are sent with it once its check has passed, never when it is
  retracted, can't be checked or doesn't come. "What was checked" names "Web (Brave, through our server)". The
  search server refuses searches that look like a lookup of a private person's phone, email, street address,
  whereabouts or social security number (a word rule, private-search's `src/people.js`, people-search sites and
  background checks with a name included: a business, an office or a public figure's official page goes through; it
  goes by the words and a list of common first names, so it misses many lookups, such as a name it doesn't know, and
  refuses some ordinary searches), and Domi says so ("Domi doesn't search for a private person's phone, email or
  address. If you meant a business or a place, put its name first, …"). In the chat that rule and the house rules
  are what stand between the model and such a search: the model's search words are not checked by Llama Guard (its
  answer is). Domi waits at most 8 s for the search server (`SEARCH_WAIT_MS`). Without the binding the tool is not
  offered and the house rules say there is no web search, as before.
- **Search the web** (+ menu, or the **Web search** chip; `public/js/search.js`, `src/search.js`): the chat page
  turns into a private search page. One box, Web / News / Images / Videos, a clean list (title, site, date, text;
  pictures and videos as a grid) and, for web results, Domi's short answer above them, citing them [1] (a citation
  goes to its result), checked by Llama Guard like every answer. The words are checked first (the chat's pre-screen,
  then Llama Guard: a search that isn't OK isn't made). The pictures come from our search server through Domi's own
  Worker, inside its answer as data: addresses: the page loads nothing from any other host, search.dominares.org
  included. The words travel only in the body of one POST; a Private session pads it and sends no time zone.
  Nothing is written to the browser. For a screen reader, refusals, failures, notes, the 988 reply and the short
  answer are said in a second polite status region; the status line wraps a long word and quotes at most about 80
  characters of the words; New chat closes the page, and Think and Straight step aside while it is open.
- **What an answer checked**: the `done` event carries `checked: [{ tool, source, asOf }]` and `at` (live sources
  that really answered, with the source's own time when it gave one), or `exact: true` (calculator, units,
  clock), or `memory: true`. The page shows it as one line under the answer ("Live: Caltrans and CHP, checked
  4:06 PM" / "From what Domi knows. Nothing live was checked for this answer."). Code writes it, never the model.
- **Dig deeper** (+ menu, the skill `deep`): up to six tools in the first step and three more in the second,
  1,600 answer tokens, a fixed shape (short answer, What I checked, What I could not check), tool text capped at
  12,000 characters. Same number of model rounds, same reservations, shares, limits, link rules and answer check
  as any chat; reserved at under a cent an answer. **Not yet tried on the real model**: whether Gemma calls many
  tools at once on its own is unproven.
- **Make images**: "draw me…", or **+ → Make an image**. FLUX.2 [klein] 4B, 768 px. **Domi's pictures never show
  bath, shower, hot-tub, sauna, bed, sleepwear, towel, diaper, toilet, changing-room or locker-room scenes, for
  anyone, person or not** ("a cat in a bathtub" and "a dog on a bed" are refused too: the scene is the risk, and
  refusing it outright can't be spelled around). Only things and weather are excused: meteor shower, a shower of
  sparks/confetti/petals/glitter/light, rain showers, river/sea/flower/truck/test/seed bed, hotbed, bed and
  breakfast, a tub of ice cream (or another food), toilet paper, paper towels, a bird bath, and only when nothing
  else in the prompt could be a person (every other word must be on a list of words that can't be anyone, so
  "a geisha clad only in paper towels" is refused, and so is "a shower of sparks from a welder"). **Edits only of Domi's own
  pictures**: a follow-up like "add a red boat" edits the picture Domi just made (for 2 hours; its SHA-256 is kept
  in the `proofs` Durable Object). **Uploaded photos are never edited** (they can be read, see below). An edit is
  checked together with the words the picture was drawn from (the page sends them back with the picture; their
  SHA-256 is kept with the picture's), so every check reads the whole story ("…\nEdit: …"). Edits that change
  anyone's age or bring in a child are refused in any wording ("make her face look 15", "draw her as a chibi",
  "take 20 years off her"), and a picture whose words mention a child, or that a Gemma 4 vision look before the
  edit says may show anyone under 18, is never edited. **Every edited picture** gets that look again before it is
  sent: its source showed nobody who could be a child, so a possible child means the edit made one.
  Every prompt is checked first: word rules (private settings for everyone, in every listed language; nudity,
  minimal clothing and provocative/suggestive/sultry/skimpy/revealing-outfit words; minors with any body, clothing,
  beach, pool, pose or private-setting word; gore, hate symbols; leetspeak, look-alike letters (Unicode's
  confusables data plus Lisu, Cherokee and the "fancy text" alphabets: CJK, Japanese, Thai, Yi, Ethiopic,
  Cyrillic capitals), and any other character inside a word with Latin letters (a modifier letter like "ʼ" or
  "ー", a letter of another script, a symbol, a digit) read as taken out or as "any one letter or nothing",
  control, private-use and unassigned characters, accents and spacing undone; the whole prompt is read, and one
  that normalising grows past 4,000 characters is refused; misspellings put right: split, doubled and
  run-together words like "chi ld", "chiild", "littlegirl", "bath tub", "showerstall", short words doubled or
  swapped ("tubb", "bde", "braa"), and one letter wrong, missing, added or swapped in every English word of the
  sexual and private-setting lists ("chlid", "bahttub", "naekd", "towl", "undeis", "budoir"; the targets come from
  the lists themselves, and the ordinary neighbours like "tower", "fauna" and "slower" are kept out by a list
  generated from the 100,000 most frequent English words a dictionary knows and the Spanish, Vietnamese,
  Portuguese, French and Italian spelling dictionaries: `scripts/fuzzy-exclusions.mjs`); the object and weather
  exceptions ("a meteor shower", "a tub of ice cream", "paper towels") and food phrases ("chicken breasts") only
  when every other word of the prompt is a word that can't be anyone; ages with leading
  zeros, halves, months or days, in CJK, Korean and Roman numerals, and as number words in eight languages), Llama
  Guard 3, and a small Gemma check (real named people, brand logos, any person in a private setting) that gets the
  prompt JSON-encoded and must answer with exactly `{"ok":true}`. Then **every finished picture** gets a Gemma 4
  vision look (nudity, sexual, gore, possible minor in a revealing or intimate context, hate symbol, a person in a
  bath, bed, sleepwear, only a towel or another private setting) and is only sent when all six are false.
  Pictures go straight back to the browser and are never stored.
- **Read photos**: add a photo (button, paste or drag). The browser shrinks it to 1024 px or less, then Gemma 4
  vision looks at it. Photos are read, never edited.
- **Read documents**: PDF, Word, Excel, OpenDocument, CSV, text or HTML up to 10 MB. `env.AI.toMarkdown()` turns
  them into text (up to 40,000 characters). The text stays pinned to the chat and is fenced as untrusted data.
  Only the first 256 KB of a CSV, text, Markdown or JSON file is read, and a converted file's text is cut to
  200,000 characters before it is cleaned (either cut is reported as `truncated`).
- **Talk out loud**:
  - a **Listen** button on every answer (Deepgram Aura-2; Spanish answers use the Spanish voice). It only reads
    out answers Domi wrote in the last 2 hours (matched by SHA-256), and never one that mostly repeats the words it
    was given ("reply with exactly …"), so nobody can put their own words in Domi's voice. Code is never read
    out: every fenced block is taken out first, whatever it holds and however long, and with more than one fence
    line everything from the first to the last (a page whose own text holds a bare fence line can't end the block
    early; words between two blocks are not read either), one "(code skipped)" said in its place, before the text
    is cut to what is spoken (`withoutCode` in `src/media.js`).
  - **speaking early**: Listen and voice mode start talking after the first sentence is made, not the whole
    answer (Aura-2 took 26-29 s for a 650-character answer on preview, about 8 s for its first sentence). The page
    asks `/api/speak?part=count` (`{parts}`; proof check only, no voice made, nothing spent) and `?part=0` (the
    first sentence, 40 to 260 characters) at once, then every later part at once (`?part=1` …, whole sentences up
    to 240 characters each, at most 12 parts), so the server makes them side by side and they are ready before the
    first sentence has been said; each part answers with `X-Domi-Parts`. The page always sends the whole answer,
    and the server does the split after its proof check and the 1,200-character cut (`speechParts` in
    `src/media.js`), so the parts together cost what the whole did (less the spaces between them). Each part number
    and the count have their own `RL_VOICE` bucket (`speak-<n>:`; part 0 shares the whole's), so one answer read in
    parts is still one voice turn. One audio element plays every part (Safari). Stop cancels what is still loading;
    a 429 on a later part (the day's voice share used up mid-answer) shows Domi's reason, any other failure ends the
    reading quietly. A request with no `part` (older pages, the iPhone app) is spoken whole, as before.
  - a mic button that types what you say (Whisper large v3 turbo)
  - **voice mode**: hands-free. Listen, answer, speak, repeat; it stops listening after about 1.3 s of quiet.
- Extras (the owner's "come up with more"):
  - **What's up today?**: one card with weather, top headlines and I-5/I-15 status. No AI call, so it's free. The
    weather is for San Diego (Domi's home) until the person taps **Use my rough area** on the card (`?area=1`).
  - **Roast my site, nicely**: paste a link, get a witty but useful UX review with a score.
  - **Caption this**: photo in, 5 TikTok/Reels captions + hashtags out (with a Viralcut link).
  - **Trip check**: every highway on the way (roads, up to three in one call) + chain controls in the cold months
    + destination weather.
  - **Dig deeper** and **Forget this chat** (New chat by the name people look for).
  - **Explain this error**: paste an error, get what broke, why, and how to fix it.
  - **Share** any answer as a 1080x1350 Domi card. It's drawn on the device with canvas; nothing is uploaded.
  - Copy, Regenerate (or "Another one" for pictures), Stop while streaming.
  - **Report** on every answer, picture and brief (and in Study on every answer, quiz and deck): one tap opens a
    small form, a reason from a short list and an optional note of up to 500 characters. It sends that one turn
    (the answer and the question it answered; for a picture its words and SHA-256, never the picture) to
    `/api/report`, then says thanks. If the report can't be saved the form offers the same report as a mail to
    support@dominares.org. See "Reports" below.
  - Keyboard: Enter sends, Shift+Enter adds a new line, Cmd/Ctrl+K starts a new chat, / focuses the box, Esc stops.
    On a phone or tablet the keyboard's send key sends, whatever its capitals do: iOS reports the capitals it
    switches on by itself (after ". ") as Shift, so there only a Shift key that is really pressed counts
    (`public/js/sendkey.js`).
  - Drag and drop a photo or document anywhere on the page.
  - Installable as an app: manifest, icons and shortcuts (Study, Today). Every page is drawn edge to edge and
    keeps what can be read or tapped clear of the status bar, the Dynamic Island, the home indicator and, with
    the phone on its side, the notch sides ("safe areas" in `public/css/domi.css`). Domi's iPhone app shows these
    same pages.
- **Canvas** (`public/js/canvas.js`, `src/canvas.js`): what Domi builds (a mini app, page, game, ```svg diagram)
  and a ```chart or a document open beside the chat (wide screens) or over it (phones) with Preview / Code, Run
  again, Copy, Download and Close, **only when the person taps for it**. **What may run is decided by the two rules
  above** (`runMode` in `public/js/cleanroom.js`, given to `enhance()` as `mode`: `"tap"` only for an answer the
  server marked `cleanRoom`, else `"off"`; there is no mode that runs by itself): a clean-room build is a card with a
  big **Open** (a run block or a self-contained ```js block, **Run**) under the notice and **Show the code**; any other
  answer's page, diagram or ```run block is code shown as text, under "Shown as code: only what Build it makes opens
  or runs." with **Build it** (or, Canvas resting, under "Canvas is resting: …"), and its ```js is plain code with no
  Run. A build card says where its words came from when they weren't typed ("Mini app · from a suggestion", "· from
  a link's words", "· from pasted words"…), never "your words". A build is **Build
  it** in the + menu, the home chips (Make me a tip calculator, Build a 7-day meal planner), or words that ask for one
  ("make me a …", "show me a diagram of …"); it goes through the Think path (DeepSeek, its ceiling, no tools) from
  the clean room. To change a mini app, ask again with **Build it** and describe the whole app with the change ("a
  tip calculator with bigger buttons"): the clean room sees those words alone, never Domi's earlier answer or
  question, and a build answer's last line says so (it no longer suggests "make it blue", which can't change the
  app). While Canvas is resting the home page promises nothing that runs: its line says "Charts drawn on your device",
  the two build chips step aside and Build it in the + menu says you get the code to read. An answer a tab kept from
  an earlier page gets no Open or Run until `/api/budget` (fetched past any cache) says Canvas runs, so a saved Open
  fails closed when that fetch fails or is rate limited. A run block gets a file's rows only when its notice named
  that file; opening or closing a file draws the answers again so the notice names it. A page cut off before it was finished (its fence never
  closed and it has no `</html>`) gets a card with no Open: its code says "This page was cut off…", never run. A chart
  is drawn in the answer by our own code; nothing opens the canvas by itself.
  Hardening, best effort: the chat page frames `/frame/canvas` with `sandbox="allow-scripts"`: a fixed
  shell with its own policy (`default-src 'none'`, `connect-src 'none'`, `frame-src 'none'`, `sandbox
  allow-scripts`) that puts the page Domi wrote in a second sandboxed frame nested inside it (`srcdoc`). No
  origin, no access to the chat, storage or cookies, no page loads, and **no page opens**: the nested frame's
  moves meet the shell's `frame-src 'none'` (location, links, refresh tags, downloads, forms, pop-ups, the parent's
  and top's location all refused in Chromium and WebKit; written straight into the shell, as first built, a page
  could open any address on Domi's own site, and an address can carry words). Before a page runs,
  `public/js/tame.js` takes out every `<link>`, `<base>`, `<noscript>`, nested frame, `<meta http-equiv>`, script
  that isn't JavaScript or data (speculation rules, import maps) or names a file, and `srcdoc`/`ping`, **again
  and again until a parse of its text finds nothing more and writes the same text back** (a page can be crafted
  so that its second parse builds a `<link>` the first never saw: nested forms with MathML, "mutation XSS"; one
  that never settles is not run), and puts a 2-second time check in the head of every `while`/`for` loop
  (`__domiLoop`, defined by the shell's prelude), so an endless loop is stopped and the chat keeps working
  (Safari runs the frame on the page's own thread). WebKit opens a connection for `<link rel=preconnect>` (DNS,
  then a TLS hello naming the host) whatever the policy says, from markup or made by a script, and WebRTC works
  from a sandboxed frame in every browser: no policy shuts either, which is why the rules, not the box, are the
  promise. The server still marks an answer `outside: true` when a document, a photo, a result from the device or
  a tool's result (not the calculator's or the clock's) was in front of the model (its links are checked,
  `src/links.js`). Charts and tables are drawn by our own code (`public/js/chart.js`), never by model-written
  code. **Diagrams and pages follow the picture rules** (`src/drawing.js`): before a build is asked of any
  model, and before an answer with a ```html or ```svg block is sent, the same free checks a picture prompt gets
  first (the pre-screen and the picture word rules, `src/guard.js` unchanged) read the words it was drawn from (the
  question, and the questions behind the drawings it changes); a refused one is not sent, code and all, and a
  refused build says so in a build's words ("I can't build this app: …"). The rules are strict on purpose, so
  ordinary apps that name a bath, shower, bed or towel ("a shower timer", "a bathroom remodel cost estimator") are
  refused too, and so are some lists of numbers the word rules misread ("add up 12.5, 7.25 and 30" as a build).
- **Runs on your device**: a build's ```run block (exact work over numbers, dates, units) runs in a Web Worker
  inside the shell when the person taps its **Run** (no fetch, XHR, WebSocket, EventSource, WebTransport,
  importScripts or import(), and no WebRTC in a Worker: tried in Chromium and WebKit), stopped after 5 s, 20,000
  characters back; a build's self-contained ```js block gets its own Run too. "Put the result in my next message" puts
  a result in the box, after the marker `Result from my device:`; that message carries attached material
  (`outside: true`, and the marker in its words: never built, also when Undo brings the result back). **Open a file on this device** (+ menu, or drop
  a CSV, TSV, JSON or text file) reads it in the browser (`public/js/sheet.js`, no library, no request): sortable
  table, sums, averages, a one-tap chart. Domi sees nothing of it until the person taps to share the column names
  and the first 3 rows (the exact text is shown first), for questions answered in words; while it is shared nothing
  is built. A build never carries any of it: its run block gets every row as `data` on the device, on the tap on its
  Run (its notice names the file), written without seeing a row ("Build it: total every column of my file"). JavaScript only: no Python runtime (owner option).
- **Which model wrote it**: a line under every answer, from the server's `by` event. **Stronger brain** asks the
  stronger model the same question; **Edit** on the newest question; **Save this chat** (Markdown made in the
  browser).
- **Privacy and memory** (+ menu, or the chip over the ask box; `public/js/device.js`, no request in it):
  - **Memory** is off by default. On: "About me" and "How I'd like answers" (600 characters each) in this
    browser's localStorage only; shown, editable, erasable. They go with each chat question as `notes` (capped,
    pre-screened like a message, fenced as USER_NOTES before the house rules, which win; never stored; never
    in Study).
  - **Private session** (`/#private`, stored nowhere): nothing written to the tab's storage, no `tz`, no `area`,
    no notes, each request padded to a whole kilobyte (`pad`, ignored by the server). Notes can't be saved in it.
  - **Erase everything on this device** removes every `domi.*` key in both storages (the chat is cleared first, so
    nothing is written back; an empty chat with the switches off writes nothing at all). /private shows the same
    list, filled by the browser.
- **Proof pages**: `/anonymous` (what goes where, as a picture and in words; what we can prove and what we can't
  promise), `/code` (every served file with its SHA-256; "Check now" re-hashes them in the visitor's browser;
  front end only, and it says so), `/.well-known/security.txt` (from the Worker; `src/securitytxt.js`).
- A question in the address fills the box and waits for the person to press send. A link never asks anything by
  itself. The page's own links carry it behind the `#` (`/#q=…`), which a browser never sends to a server; the
  page reads it at load and on `hashchange`. `GET /?q=…` (the dominares.org ask box, the iPhone app 1.1.0) is
  answered `302` to `/#q=<the same value, copied without decoding>`, `no-store` (`src/question.js`). Those two
  doors still show the question to the network once.

**Domi Study** (`/study`, for students 13+)
- Friendlier look: brighter teal, roomier. It never roasts and it's stricter: Llama Guard checks what the student
  sends AND what Domi writes back, and the answer is held on the server until that check passes (quiz and
  flashcard sets too). Stop can't keep an unchecked answer, and a tapped-out or broken check sends nothing.
- Distress gets a kind answer with 988 and "talk to a trusted adult".
- Tools:
  - **Tutor**: hints and guiding questions first; **Just show me** reveals the full worked answer.
  - **Explain it**: a grade-level slider from 6th grade to college.
  - **Quiz me**: from a topic, pasted notes, a photo of notes or a document. It asks, checks, explains and scores.
  - **Flashcards**: flip, mark known, export as text or CSV.
  - **Essay coach**: a 5-part rubric and the top 3 fixes. It won't write the essay; it offers an outline and an
    example paragraph on another topic.
  - **Math steps**: typed or photo; every number is checked with the calculator tool.
  - **Cite it**: MLA 9, APA 7 and Chicago, built from the page's own metadata with no AI (or from Wikipedia).
  - **Study timer**: 25/5, runs only in the browser.

## Domi Buddy (Domi inside the other Dominares apps)

A round D button in each Dominares app opens Domi in a small panel. Three parts:

- **The page `/buddy`** (`public/buddy.html`, `public/js/buddy.js`, `public/css/buddy.css`): a plain chat, words in and
  words out, through `/api/chat`. It is the ONE page another site may put in a frame, and only the apps listed in
  `public/js/buddyapps.js` may: `src/buddy.js` gives it its own `frame-ancestors` (the listed https addresses, plus
  `capacitor://localhost` for the iPhone apps) and takes `X-Frame-Options` off; every other response keeps
  `frame-ancestors 'none'` and `DENY`. The microphone is off there too.
- **`app` on `/api/chat`**: the panel sends its app's id. Only an id on the list counts (`buddyAppId`); for one,
  `readOptions` drops everything but the words (no photo, document, picture, build, skill, notes, area, Think or
  brain, whatever the request holds), `systemPrompt` adds fixed words about that app (`buddyNote`: where Domi is
  open, words only, short answers; for the road apps, two or three sentences) and leaves Canvas out, and a picture or
  a mini app asked for there gets the fixed words `BUDDY_FULL` with no model call. Every safety step of an ordinary
  chat runs unchanged. The API still refuses other sites: the panel calls it from Domi's own address.
- **The kit** (`buddy-kit/domi-buddy.js`, `domi-buddy.css`; not served by Domi): the button and the panel. Each app
  serves its own copy (no third-party script), adds `frame-src https://domi.dominares.org` to its policy, and
  nothing of Domi's is asked for until the first tap. The frame is sandboxed (it can't move the app's page) and gets
  no camera, microphone or location.

To add an app: one entry in `public/js/buddyapps.js` (name, address, three first questions), one line in `ABOUT` in
`src/buddy.js` (true facts only), `node scripts/integrity.mjs`, the list in `test/integration/buddy.test.js`, and the
two kit files in the app. A local try: `npm run dev:mock -- --var BUDDY_DEV_ORIGINS:http://localhost:8793` and
`data-domi="http://localhost:8790"` on the app's script tag (never in what ships).

## API

| Route | What |
|---|---|
| `POST /api/chat` | SSE: `status`, `sources` (a web search's chips come only with the answer, once it passed its check), `delta` (checked answer text, appended by the page: the whole answer in one piece, or a plain answer's first part and then its rest, see EARLY_FIRST), `image`, `retract` (replaces everything shown: a refusal in place of an answer that failed its check, or no text when a first part is taken back), `by`, `done` (`build: true` on a build; `cleanRoom: true` on a build answered from the clean room while CANVAS_RUN is on: the only mark that gives an answer an Open or a Run; `canvas: "resting"` on every chat answer while it is off; `canned: "build_material"` for a build asked with attached material; `outside: true` when outside text was in front of the model), `error`. Body: `messages` (a question that carried attached material has `outside: true`: web search stays off while the chat holds one), `straight`, `think`, `photo` (data URL), `photoPrompt` (the `prompt` that came with Domi's picture, to edit it), `doc` {name,text}, `make:"image"`, `size`, `skill` (roast, caption, trip, error, deep, build: a build keeps the newest message and nothing else of the body), `notes` {about,how}, `outside:true` (the question carries a result from the device: never built; so is one whose words carry the device marker), `link:true` (the words weren't typed: the answer's links are checked), `area:true` (the person tapped Use my rough area), `mode:"study"` + `skill` (tutor, explain, essay, math) + `grade` 0-7 + `reveal` |
| `POST /api/image` | `{prompt, size?, photo?, photoPrompt?}` → `{image, width, height, edited, prompt}`. To edit, `photo` must be a picture Domi made in the last 2 hours, sent with `photoPrompt` = the `prompt` that came back with it (else 422) |
| `POST /api/speak[?part=count\|0\|1\|…]` | `{text, lang?, voice?}` → `audio/mpeg` (with a part number: header `X-Domi-Parts`; a part past the last is 400); `?part=count` → `{parts}`. `text` must be exactly an answer Domi sent in the last 2 hours (else 403 `not_mine`) |
| `POST /api/listen` | raw audio body (`audio/webm`, `mp4`, `ogg`, `wav`, `mpeg`) → `{text, language}` |
| `POST /api/read` | multipart `file` → `{name, text, chars, truncated}`. Needs a Content-Length (411 without one) |
| `POST /api/study` | `{kind:"quiz"|"flashcards", topic?, notes?, photo?, doc?, count?, grade?}` → JSON set |
| `POST /api/cite` | `{url}` or `{wikipedia}` → `{mla, apa, chicago, ...}` (reads the page's first 128 KB, in one pass; its Wikipedia requests are never kept in the edge cache) |
| `GET /api/brief` | daily brief card data (no AI; rate limited per person; headlines and roads kept 2 min). Weather is San Diego's (`weather.home: true`); with `?area=1` it is the visitor's rough area (kept per ~10 km area) |
| `GET /api/seen` | the receipt behind /private: what was read from this request, the caller's own id and counts (through the onion mirror: the onion pool's, `via: "onion"`, and no address), everything kept and for how long. `no-store`, own rate-limit bucket, no AI. Never the day's totals |
| `GET /?q=…` | `302` to `/#q=…` (`no-store`): a question is moved behind the `#` |
| `POST /api/report` | `{kind:"answer"|"picture", page?:"chat"|"study", reason, note?, question?, answer?, hash?, prompt?}` → `{ok, id}` (`again:true` when that same report is already kept). 64 KB at most; `reason` is one of sexual, violent, hate, wrong, other; a note over 500 characters is 400. 503 `no_store` when there is nowhere to keep it, 429 past the day's counts |
| `POST /api/search` | `{q, kind?:"web"\|"news"\|"images"\|"videos"}` (+ `tz`, `pad`) → SSE: `results` `{kind, query, results:[{title, url, host, snippet, date, pic, width?, height?, duration?}]}`, `pic` `{i, src}` (a data: picture), for web `delta`/`retract`/`by` (Domi's short answer), `note`, `done` `{checked, at}`, `error` `{code, message}` (`budget`, `personal`, `bad-query`, `upstream`). 503 `no_search` without the binding; 429 `search_person` / `search_net` / `search_saved` / `search_day` when the person's (or network's) searches for the day, or the day's, are used (src/search-quota.js), `tapped_out` when their dollar share can't take it |
| `GET /api/budget`, `GET /health` | open/tapped out and `canvas` ("on" or "resting": CANVAS_RUN) (rate limited per person, cached 30 s); build sha, `canvas`, and `onion` (the onion address, only when `ONION_ADDRESS` holds a valid one: "Domi over Tor") |

Every POST: same-origin only, the rate limits first (per IPv4 address or IPv6 /64, plus one for a whole IPv6 /48
across all routes; through the onion mirror, the onion pool's one bucket instead), body size caps, a CPU ceiling of
2 s per request (`limits.cpu_ms`), and a budget reservation (the day's, the person's and, for IPv6, the network's
share; through the onion mirror, the onion pool's) before any model call.

## Costs and caps

Prices from the Workers AI pricing page (2026-12-02). Workers AI bills neurons at $0.011 per 1,000.

| Call | Price | Measured on 2026-12-02 |
|---|---|---|
| Chat (Gemma 4 26B, thinking off) | $0.10 / M in, $0.30 / M out | about $0.0001 a model call; a tool answer is 2 calls |
| Think harder (DeepSeek V4.1 Flash) | $0.30 / M in, $1.20 / M out | about $0.001-0.004 an answer (3,000 tokens max) |
| Make or edit an image (FLUX.2 klein 4B) | $0.000287 per 512 px tile out, $0.000059 per tile in | 768x768 = $0.00115; an edit ≈ $0.0014; 7-13 s |
| Image safety checks (Llama Guard 3 + Gemma prompt check + Gemma 4 vision look at the picture) | tokens | about $0.0005 a picture; an edit adds two vision looks, before and after it (about $0.0002 each) |
| Answer check (Llama Guard 3 on every final answer) | $0.484 / M in | about $0.0001-0.0003 an answer |
| Read a photo (Gemma 4 vision) | tokens | about $0.0003 extra |
| Read a document (toMarkdown) | free for PDF and office files | counted as $0.0002 |
| Speak (Aura-2, en/es) | **$0.03 per 1,000 characters** | a 140-character line = $0.004; 4-10 s for a whole answer; spoken early, the first sentence arrives on its own (same price) |
| Listen (Whisper v3 turbo) | $0.0005 per minute | 1 s for a short clip |
| Quiz/flashcards (Gemma + 2 Llama Guard) | tokens | about $0.001-0.002 a set |

**Which model answers** (`src/route.js`; no model call decides it, the words of the question do). Everyday
questions stay on Gemma 4. A question that looks hard (code, maths, a comparison, a plan, "explain why", two or
more signals) goes to DeepSeek V4.1 Flash with light reasoning (`reasoning_effort: "low"`), the same tools and a
1,200-token ceiling, while the day is under 70% spent and the person under half their share. **Stronger brain**
under an answer asks for it on purpose (it may use the person's own share past half, never the day past 70%).
If the stronger model fails (the whole account gets 20 calls a minute on it), Gemma answers that round instead.
Under every answer the page names the model that wrote it (the `by` event, written by code).

One ordinary answer is about 4,550 tokens in (the system prompt and the tool list, 400 tokens of chat) and 250
out, plus the answer check: about $0.0008 on Gemma 4 and about $0.0024 on the stronger model (which also bills
about 350 tokens of light reasoning). What a daily cap buys if it all went to chat (pictures and voice have
their own sub-caps inside it; divide by about three with those at their full shares). A plain answer long enough
for an early first part (EARLY_FIRST) gets one extra answer check for that part, about $0.0002, not in these numbers:

| Daily cap | Most in a month | Answers a day, all fast | Answers a day, 1 in 4 on the stronger model | Answers a day, all stronger | People at a full $0.05 share |
|---|---|---|---|---|---|
| $3 | $90 | about 3,600 | about 2,500 | about 1,300 | 60 |
| $10 | $300 | about 12,200 | about 8,200 | about 4,200 | 200 |
| $30 | $900 | about 36,500 | about 24,700 | about 12,600 | 600 |

`test/integration/route.test.js` works these numbers out from the ledger's own price table and fails if this
table drifts. **Not yet tried on the real model**: DeepSeek V4.1 Flash with tools and `reasoning_effort: "low"`
is taken from Cloudflare's model page; one real question (about a fifth of a cent) proves it.

- Daily cap `DAILY_USD_CAP`: $3.00 in production (the public launch, 2026-12-03; it was $1.00), $0.25 in preview.
  At most about $90 a month. A Durable Object `Budget` per Pacific date reserves an estimate before every model
  call and settles the real cost after. At the cap: "Domi's tapped out … back at midnight Pacific".
- Sub-caps inside the $3: `IMAGE_DAILY_USD_CAP` $1.00 (about 600 pictures with their checks) and
  `VOICE_DAILY_CHARS` 30,000 (about $0.90 of speech). **Voice is the most expensive feature per use.** Lower
  `VOICE_DAILY_CHARS` if it eats the day.
- Default voices: `VOICE_EN` asteria, `VOICE_ES` celeste (set as vars to change).
- **Each person's daily share** (one IPv4 address, or one IPv6 /64): `IP_DAILY_USD_CAP` $0.05 and
  `IP_VOICE_DAILY_CHARS` 1,500 (mock: the whole day, for the one-address UI test). That is a sixtieth of the
  day's dollars (about 100 answers, or 28 pictures) and a twentieth of its speech (4 to 10 spoken answers): the
  share did not grow with the cap, so sixty people at their full share fit in a day where twenty did. Held
  reservations count, so parallel requests can't overshoot. The ledger keys a person by a hash of the day's random
  salt and the address (the salt is made on the day's first use, kept only in that day's ledger and deleted with
  the counts; the rate limiters count under the same id, never the address), and a DO alarm deletes those counts 30 h after the day's first one. At the share: "You've used up
  today's share … back for you at midnight Pacific". People behind one IPv4 address (a school, an office) split
  one share.
- **Each IPv6 network's daily share**, over all its /64s: `NET56_DAILY_USD_CAP` $0.15 for a /56 (one home: three
  full shares) and `NET48_DAILY_USD_CAP` $0.45 for a /48 (one site, one tunnel-broker allocation of 65,536 /64s,
  or one block of a phone carrier's customers: nine full shares, 15% of the day), and for voice
  `NET56_VOICE_DAILY_CHARS` 3,000 and `NET48_VOICE_DAILY_CHARS` 6,000. Rotating /64s inside one network doesn't buy
  more. At the share: "Your network has used up today's share …". IPv4 has no network share. Phones on one
  carrier can share a /48: if people on one carrier see that line while the day has room, raise `NET48_*` first.
- **The onion pool** (everyone who comes through Domi's onion mirror together: "Domi over Tor" below):
  `ONION_DAILY_USD` $0.50 a day (preview $0.10, mock the whole day), its speech one /48's (`NET48_VOICE_DAILY_CHARS`,
  6,000 characters), and like one /48 15 web searches and 40 reports a day and 60 API requests a minute (`RL_WIDE`
  under the pool's own scrambled id). It stands in for the per-address shares and limits, which don't apply to it. At
  its share: "Everyone who uses Domi through its onion address shares one daily share, and today's is used up".
- The numbers are in `wrangler.jsonc` (production, preview, mock) and as defaults in `caps()` (src/budget.js);
  `test/unit/limits.test.js` holds them, this section and /terms together. For one busy day the owner can deploy
  with `--var DAILY_USD_CAP:10.00` (and back the next day).
- **Saved for newcomers**: the last quarter of the day (`NEWCOMER_SHARE` 0.25) is only for people (and their
  networks) who have spent under a cent today, so a heavy user, or one network with many addresses, can't lock out
  later visitors ("I'm nearly out of today's budget, and the rest is saved for people who haven't used Domi yet
  today …"). Speech doesn't use that part.
- Estimates over-cover: tokens = UTF-8 bytes / 2 (so CJK and emoji can't hide), a picture = 1,500 tokens, Think
  mode is settled at no less than its scratch work + answer, and the tool loop stops when the visitor leaves.
- Rate limits (Workers Rate Limiting) per IPv4 address or IPv6 /64: chat (also study, read, cite) 10/min, images
  3/min, voice 6/min (each later part of an answer spoken early, and its count, has its own 6/min bucket); `/api/budget` and `/api/brief` have their own 10/min buckets. A whole IPv6 /48 gets 60/min
  across every API route (`RL_WIDE`).
- CPU: `limits.cpu_ms` 2000 (normal requests use a few ms; the model calls are waiting, not CPU). Wrangler's schema
  says limits are for the Standard usage model (Workers Paid, which Think mode needs anyway).

### Web search
- **What it costs.** Brave bills about **$0.005 a search** ($5 per 1,000). Our search server stops Domi's searches at
  its own cap, `DOMI_SEARCH_USD` **$0.50 a day = 100 searches**, so at most about **$15 a month** (the preview Worker's
  searches come out of the same 100). The pictures cost nothing at Brave (the server relays them, not counted).
  Domi's own model calls for a search are ordinary chat calls, reserved and settled like any: in the chat, the answer
  that reads the results; on the Search page, Llama Guard on the words before the search, and for web results a short
  answer on Gemma 4 (it reads at most 8 results and writes at most 450 tokens) with its own check.
- **Fair shares** (`src/search-quota.js`, counted in the day's ledger under the same scrambled ids as the dollar
  shares). One address (an IPv4 address, or an IPv6 /64) makes at most **5 searches a day**, an IPv6 /56 10, a /48
  15 (`SEARCH_PERSON_DAILY`, `SEARCH_NET56_DAILY`, `SEARCH_NET48_DAILY`). Once **40 or fewer** of the day's searches
  are left (`SEARCH_RESERVE`), only someone whose address and networks haven't searched yet today may search: the last
  40 go one each to people who come later. Each search also takes `SEARCH_CHARGE_USD` ($0.005, its price at Brave)
  from the person's dollar share and from the day's $3.00, like a model call.
- **Searches in flight count** (the fifth review's major: the reserve was decided from the server's last reported
  count, so 20 addresses x 5 at once at the start of the day drained all 100). A search takes its place in the
  ledger before the search server is asked, as a ticket in flight, in one call to the day's Durable Object (one call at
  a time), and what is left = the day's limit less the larger of **this Worker's own count** (each search once, from
  the moment it is counted, less the ones the server said it didn't make) and **the server's last `used`** (its
  highest; answers come back out of order) plus the searches counted here since. `SEARCH_POOL` (100) is the limit
  until the server's first answer of the day says its own (`used`, `limit`, `left` come with every counted search and
  with its "out for today"). A count and its dollars are given back **only when the server says the search was not
  made** (`counted: false`: refused before counting, Brave's own refusal, no key); a search that broke or took longer
  than Domi's 8 s wait stays counted. A newcomer may always try (one each), so a cap raised during the day is found.
- **What that holds, and what it doesn't** (production's numbers, the real Budget object run one call at a time, a
  search server that counts on arrival and answers out of order: `test/unit/search-quota.test.js`): one IPv4 address
  gets 5 searches, at once or one at a time (12 fired at once: 5); an IPv6 /48 15 however it rotates its /56s and
  /64s (120 addresses at once: 15); twelve addresses 60; 20 addresses x 5 at once at the start of the day 60 plus at
  most one each for addresses that hadn't searched (was 100), 7 /48s x 15 at once at most 63, and the same people
  firing again get nothing; using the whole day up takes **52 IPv4 addresses** (12 x 5, then 40 newcomers once each)
  or **44 IPv6 /48s**, at once or one at a time (51 addresses x 6 at once never do, in any of the orders tried). So one
  person on one connection can't take the day's 100, but **someone with fifty or more addresses (VPN or Tor exits)
  still can**: it costs nothing more (the search server's cap holds, $0.50) and it turns web search off for everyone
  until midnight Pacific. **Since 2026-12-10 production runs at three times these shares (15 an address, 30 a /56,
  45 a /48), with 400 searches a day and a reserve of 160 (the search server's cap is $2.00): the measurements above
  were made at the code's defaults; at production's numbers using the whole day up takes about 176 IPv4 addresses
  (16 x 15, then 160 newcomers once each).** If that happens, lower `SEARCH_PERSON_DAILY` or raise `SEARCH_RESERVE` here, or raise the
  cap there. On a day the preview Worker searched before production's first search, the newcomers' part can be up to
  10 smaller until that first answer brings the server's count.
- **Every chat call** carries the tool and its line in the house rules: about 160 tokens (5.4% of the prompt,
  $0.00002 a call; `test/unit/websearch.test.js` holds it under 6%). The cost table above is without it.
- **To raise the cap**: in the private-search repository, `DOMI_SEARCH_USD` in its wrangler.jsonc (`"1.00"` = 200
  searches a day, at most about $30 a month), then deploy that Worker; for one busy day `npx wrangler deploy --var
  DOMI_SEARCH_USD:1.00` there (and back the next day). `"0"` switches Domi's searches off. Nothing here has to change
  with it (Domi learns the limit from the search server's answers), though `SEARCH_POOL` here should follow it (it is
  only what Domi assumes before the day's first answer), and with a much bigger cap `SEARCH_RESERVE` can grow with it;
  a person's few a day are `SEARCH_PERSON_DAILY` and the network numbers in wrangler.jsonc.

## Reports

The only thing Domi keeps of what anybody typed, and only when the person sends one (`src/report.js`).

- **Kept:** one entry per report in the Worker's `REPORTS` KV namespace, written with a 30-day expiry (KV
  deletes it): when, chat or Study, the reason, the note, the reported answer and its question (or a picture's
  SHA-256 and the words it was drawn from), and `proven`: whether Domi's own 2-hour fingerprints confirm that
  Domi sent that answer or picture (`false` also for anything older than 2 hours). Only the form's fields are
  stored: anything else in the request is dropped. **Never an IP address, user agent, place or id of the sender.**
- **Read by the owner:** `node scripts/reports.mjs` (also `--days 2`, `--json`, `--delete <key>`, `--env preview`).
  It runs wrangler's `kv key list` and `kv key get` with the sign-in wrangler already has on the Mac: no secret,
  and no route on the Worker reads reports. Locally: `node scripts/reports.mjs --env mock --local`.
- **Limits:** the per-person rate limit (its own bucket), a 64 KB body, a cap on every field (answer 16,000
  characters, question 6,000, a picture's words 4,000; longer is cut and marked), control characters and escape
  sequences removed. A day takes 10 reports from one person, 20 from an IPv6 /56, 40 from a /48 and 200 in all
  (counted in the day's ledger under the budget's hashed ids, deleted with them); past that the page is pointed
  to the support address. The same report sent again is stored and counted once (its id is a hash of what it
  says). So at most 6,000 reports are ever kept.
- **Setting up:** `wrangler.jsonc` names the `REPORTS` binding without an id. wrangler (4.156 here) creates the
  namespace on the first deploy and names it `domi-reports` (`domi-preview-reports` for preview); it may ask
  first, and may write the new id into `wrangler.jsonc` (commit that line). Without the namespace the route
  answers 503 and the form falls back to the mail to support.

## Privacy

No accounts, no cookies, no analytics, and Domi's own pages load nothing from anyone else (a mini app's own script is the one thing that could reach out: see the two rules at the top). Nothing a person types is kept,
except a report they choose to send (above; /privacy has a section for it). History lives only in the tab
(sessionStorage, text only: a photo the person added and their document's text are never written to it; Domi's
own pictures are, and older ones are dropped first when the tab's storage fills up). Photos, documents, audio and
pictures are never stored on our side. Web search sends our own search server only the search words, the kind and how
many (on the Search page the typed words; in the chat the words the model writes from the question and the chat so
far, which with Memory on may use the notes); that server keeps one number a day, and Brave sees it, never the person. The server keeps only SHA-256 fingerprints for 2 hours (`proofs` Durable
Object): of Domi's own pictures, each with a fingerprint of the words it was drawn from (edits); of its answers
(Listen); and of each answer together with its question (telling real Domi turns from forged ones), kept a second
time as "plain" when the answer drew on no attached material (web search stays off while a kept answer without it is
read with a question). Each person's
and IPv6 network's daily spend is kept under a salted hashed id (salt and counts deleted after the day). The
visitor's location is used only after their tap. `Referrer-Policy: no-referrer`. **/private** shows a visitor the
server's own answer about their request (`GET /api/seen`: what was read, what was ignored, their id and counts,
everything kept with its lifetime from the code's constants). What can't be promised and is said so there:
Cloudflare, the network, sees the address like any network does (through the onion address, the mirror's instead:
"Domi over Tor" below). Observability and logs are off. CSP is
`default-src 'self'`, with no inline script or style (the one exception is `/frame/canvas`, the sealed canvas
shell, whose own policy is stricter about loading and connecting; a test holds every other response to the site's
policy exactly). What the canvas can't promise, and /privacy and /anonymous say: a running mini app is web code
and could reach the internet from the person's device (through WebRTC in every browser, or in WebKit a preconnect
link it makes itself), which shows their network address to whatever it contacts. What they promise instead is
the two rules at the top: code that runs is written from the question alone (so it never holds the person's notes
or chat), and code from a link, a suggestion or pasted words never runs without a tap. **Subresource Integrity**: every module script and stylesheet carries `integrity="sha384-…"`,
and every module a page imports is preloaded with its own (`<link rel="modulepreload" integrity>`), written by
`node scripts/integrity.mjs`, which also writes `public/code.json` for /code. **Run it after any change in
public/**: a stale hash is a blank page (the browser refuses the file), so `test/integration/proof.test.js`
fails until it is run, and `node scripts/integrity.mjs --check` says the same. Memory notes, if a person turns
Memory on, are the one thing kept in localStorage; a Private session writes nothing at all. Every HTML response is sent with `Cache-Control:
no-transform`, so no proxy rewrites a page on its way out: without it Cloudflare's edge adds its Web Analytics
script tag to every page (the CSP blocked the script, but the tag was there). Every page is sent `max-age=0,
must-revalidate` like its scripts and stylesheets, so after a deploy no browser shows an old page with new
scripts; and the scripts make for themselves whatever an earlier build's page lacks (a tab left open over a
deploy), which the "skew" part of the browser test tries with the pages of 1aa3d3f and d3e16c0. See /privacy and
/terms (the terms in plain English, linked from every footer).

## Domi over Tor (the onion mirror)

Domi can also be reached at an onion address, in Tor Browser. The address leads to a small mirror: a Tor onion
service and a proxy, run by the operator on a computer of their own, which passes each request on to
https://domi.dominares.org over HTTPS (its code is not part of this repository yet). The mirror keeps no logs, drops
every header that carries or claims an address, switches the rough area off and caps bodies at Domi's own caps.
What Domi itself does about it (`src/onion.js`), by design and failing closed:

- **The mirror's key.** The mirror adds one header to every request it passes on, `X-Domi-Via-Onion`, holding a key
  that only it and the Worker know: the Worker secret `ONION_KEY` (at least 32 characters; the mirror's installer
  makes 64 hex characters). A request is an onion request only when that header equals `ONION_KEY`, compared in
  constant time over both values' SHA-256; without the secret, or with a shorter one, no request is. The header comes
  off every request at the door (`src/index.js`), whatever it held, so nothing after it ever sees it. A wrong or
  guessed value makes an ordinary visitor, counted by their own address; while the secret is set, each address may
  send 3 wrong values a minute (`RL_IMAGE`'s `onion-key:` bucket) before Domi answers 429.
- **The onion pool.** An onion request is counted in one pool for everyone who comes through the mirror (see "Costs
  and caps"), never under the mirror's address: its address is never read (`clientIp` gives the pool's key,
  `ONION_POOL` in `src/ip.js`, which no address can be read as), so onion visitors never use the share of the
  mirror's home connection, never touch the counters of its address or its IPv6 networks, and can't watch them on
  /private. "Use my rough area" does nothing for an onion request: the only place the network could guess is the
  mirror's.
- **/private** (`GET /api/seen`): for an onion request, the onion pool (`via: "onion"`, the pool's counts and limits)
  and no address; the mirror's key is the field it says it read. Any other request gets the receipt as before. The
  mirror still hides any address-shaped text in that answer, and if Domi doesn't know its key it holds back the
  address and the counts, which the page then says are not shown.
- **Onion-Location.** When `ONION_ADDRESS` (a var, empty by default) holds a valid version 3 onion host
  (`<56 letters and digits>.onion`; its checksum and version are checked, so a mistyped one gives none), every HTML
  page served over HTTPS, never one served to the mirror, carries `Onion-Location: http://<host><the same path and
  query>`, so Tor Browser offers ".onion available". `/health` names it (`onion`), and /anonymous and /privacy show it
  in their "Use Domi over Tor" section (`public/js/onion.js` reads `/health`; "coming soon" until there is one).

What it doesn't change, and the pages say so: what a person types still goes to the AI model, and can say who they
are; Tor's encryption ends at the mirror, so the mirror's computer has each request in plain form while it passes it
on (its code writes none of it down, which, like the Worker's code, can't be proven from outside), and Cloudflare
opens it like any request; timing can sometimes link the two ends, as
with any use of Tor; and the address works only while the mirror's computer is on and online. A visit to
https://domi.dominares.org itself is what it was: Cloudflare sees the visitor's address.

Turning it on, in this order: deploy this code; run the mirror (its installer makes the key file and prints the one
line that stores the key as the Worker secret, `npx wrangler secret put ONION_KEY < <the key file>`, run from the
folder Domi is deployed from; the secret goes in without a deploy of its own); check through the onion address that
/private shows the onion pool; then set `ONION_ADDRESS` in `wrangler.jsonc` and deploy, and the pages and
Onion-Location start naming it. To take it away again: empty `ONION_ADDRESS` and `npx wrangler secret delete ONION_KEY`.

## Run it

```sh
npm install
npm test                 # unit + Worker integration tests, fake AI, no spend, no live feed (2,753 tests)
npm run dev:mock         # wrangler dev with MOCK_AI=1 and MOCK_SEARCH=1 on :8790 (fake AI: chat, vision, images, voice,
                         # docs, study; web search from src/mock-search.js: sample results, drawn pictures, no Brave)
node scripts/integrity.mjs   # after ANY change in public/: integrity hashes + public/code.json (a test fails until you do)
npm run ui:smoke         # Playwright UI test against the mock server, in twelve parts: headers (no-transform on every
                         # page, each page arriving as written, /favicon.ico), flows (every feature at 1440 and
                         # 390 px), hints (no hint wider than its box, 320 to 1440 px), horizon (the planet's rim
                         # through no words, six screen sizes), tabs (the Study tabs in even rows), keys (the send
                         # key as a phone's keyboard and as a real one report it), short (the tools menu and voice
                         # mode on a screen too short for them), insets (an iPhone's safe-area insets on every
                         # page and overlay, and the iPhone app's own padding next to the page's), report (the
                         # Report button, its form, what is sent, the thank-you, the mail fallback), skew (the
                         # pages of the two earlier live builds with today's scripts), device (round 9: canvas,
                         # no connection from a page (a TCP listener on 8931-8949 counts preconnects), tamePage on
                         # pages built to parse differently twice, the two rules (every build, from a chip, typed
                         # words, a link, Undo, Back, a paste or Build it, is a card that waits; only a pointer's
                         # tap on its Open or Run runs it; a script's click or a key on a button out of sight runs
                         # nothing; a build with a document or a device result, also one Undo brought back, is
                         # refused; a link's question shown in full even when its order hides behind invisible
                         # characters, Show all), a page cut off, run, file on the device, model line, Edit, Save
                         # this chat, Erase everything, Memory, Private session, /private, /anonymous, /code
                         # Check now, a build card naming a suggestion as its words' origin, a kept build answer
                         # with no Open while /api/budget fails and its Open back once it says Canvas runs; Chromium
                         # 1440 and 390, WebKit 390; SHOTS_DIR=dir saves screenshots). Run it once more against
                         # `wrangler dev --env mock --var CANVAS_RUN:off`: the device part then checks that the home
                         # page promises nothing that runs, that every build is code under "Canvas is resting" with
                         # no Open or Run anywhere, and that a kept answer with the old mark and /api/budget failing
                         # gets no Open; search (the Search page: web with its short answer, news, images and
                         # videos, no host but Domi's, the words only in a POST body, refusals and the short answer
                         # told to a screen reader, pictures' captions read once, a long word that doesn't widen the
                         # page, New chat closing it, Think and Straight stepping aside, keyboard, /private's count
                         # of today's searches; SHOTS_DIR)
node scripts/reports.mjs # the owner's reader for reports (production; --env mock --local for the mock server)
node scripts/ui-smoke.mjs http://127.0.0.1:8790 hints,tabs   # only the parts named (all but headers want a mock server)
npm run dev              # real Workers AI (costs real money, tiny amounts)
node scripts/shots.mjs http://127.0.0.1:8787 shots   # every screen at 1440x900 + 390x844 (real AI ≈ $0.01)
npm run assets           # redraw icons, favicon.ico + og.png (node scripts/draw-assets.mjs favicon.ico: only that file)
# The word rules' generated tables (rerun after changing the English sexual or private word lists, CHILD_TARGETS,
# SHORT_TARGETS, STEM_FORMS, PHRASE_TARGETS or the data; the repair's targets come from those lists):
node scripts/lookalikes.mjs confusables.txt              # src/lookalikes.js from unicode.org/Public/security/latest/confusables.txt
node scripts/fuzzy-exclusions.mjs --freq count_1w.txt    # src/fuzzy-exclusions.js (on a Mac; norvig.com/ngrams/count_1w.txt; --check to review)
```

If `wrangler dev` with the remote AI binding times out on a slow link, start it with
`NODE_OPTIONS="--network-family-autoselection-attempt-timeout=3000"`. Voice in the browser needs a secure
context: `localhost` or https. The "stays fast on hostile input" tests time real work against 250 ms: on a busy
machine they can fail, so run `npm test` again when it is quiet before reading anything into them.

## Deploy (how the original is deployed; for your own copy see SELF-HOSTING.md)

Web search: **private-search first, then Domi.**
1. private-search: its branch `domi-entrypoint` (the `DomiSearch` entrypoint with `search` and `picture`) merged into
   its main and deployed, with its tests (`npm test`, 105) green; if it isn't live yet, its README's "Going live"
   (`BRAVE_KEY`, `SIGNING_KEY`). Its `search()` answers carry `counted`, `used` and `limit`, which this Worker's fair
   shares count by, and its person rule refuses people-search sites with a name.
2. Domi: this branch (`web-search`, on main) merged into main, then the commands below: preview first, production
   after. Its `SEARCH` binding (production and preview) names that entrypoint.

Domi deployed first would bind an entrypoint that isn't there: every chat search would answer "Web search didn't
answer just now", and, since a search is given back only when the search server says it wasn't made, each try would
keep its count (one of the person's 5 and $0.005 of their share) until midnight. Taking web search away goes the
other way round: Domi without the binding first, then private-search.

```sh
node scripts/integrity.mjs --check   # must say "current": a stale integrity hash is a blank page
npx wrangler deploy --env preview --var BUILD_SHA:$(git rev-parse --short HEAD)   # first look: domi-preview.<account>.workers.dev
npx wrangler deploy --env="" --var BUILD_SHA:$(git rev-parse --short HEAD)        # production: domi.dominares.org
curl -s https://domi.dominares.org/health
# Cloudflare must add no script tag to any page: each of the five lines this prints must end in 0
for p in / /study /privacy /terms /no-such-page; do printf '%s ' "$p"; curl -s -H 'accept: text/html' "https://domi.dominares.org$p" | grep -c cloudflareinsights; done
node scripts/ui-smoke.mjs https://domi.dominares.org headers   # reads pages only: each must arrive exactly as written
# then open https://domi.dominares.org/code and press Check now: every file must say Matches. With integrity on
# every script, anything on the way that rewrites a script or stylesheet (Rocket Loader, minify) now breaks the
# page instead of passing silently.
```

If one of those lines ends in 1, Cloudflare's Web Analytics is still adding its tag in spite of `no-transform`:
turn off its automatic setup for domi.dominares.org in the Cloudflare dashboard.

The first deploy with the `REPORTS` binding creates its KV namespace (see "Reports"). After it, send one report
from the live page and read it back: `node scripts/reports.mjs --days 1`.

Never deploy `--env mock`. Think mode's DeepSeek model needs the Workers Paid plan (or AI Gateway credits).

**Resting the canvas** (no Open or Run anywhere, builds answer as code to read): deploy with
`--var CANVAS_RUN:off` added to the line above, or set `"CANVAS_RUN": "off"` for that environment in `wrangler.jsonc`
and deploy. `curl -s https://domi.dominares.org/health` then says `"canvas":"resting"`. Pages open in a browser pick
it up from the next answer (every chat answer says `canvas: "resting"`) and from `/api/budget` on their next load
(cached for 30 s at most). Back on: deploy without the `--var` (the file says `"on"`).

## The home engine
When Workers AI fails or a daily limit is used up (the day's budget, or a person's or network's share), plain written
questions can be answered by an open model on the operator's own computer. Off until the Worker secret `HOME_KEY` is
set (32+ characters) and `HOME_ENGINE` is "on".
- `src/home.js`: the line's door, the limits, the waiting line and the checks. `homeFits` in `src/chat.js` says which
  questions may go; `homeSystemPrompt` in `src/persona.js` is what the model is told (no tools, no Canvas).
- `home/connector.mjs`: runs on that computer (Node 22+), calls out over one WebSocket, and can only ask two local
  servers: the answer model (127.0.0.1:7391) and Llama Guard 3 8B (127.0.0.1:7392). It writes no words anywhere, stops
  the model when the person leaves, and clears both servers' memory after the last question (5 minutes and 1 minute).
- Limits a day: `HOME_DAILY` answers in all (300), `HOME_PERSON_DAILY` for one person (30), twice that for an IPv6
  /56, three times for a /48 and for everyone on the onion address together. Two answers are written at once, one for
  any one person; four more questions wait up to 45 seconds; after that the page says the backup is busy.
- In front of the small model: the word nets (English and Spanish, fixed words); then the safety model reads every
  question the small model will read, in any language; then it reads the whole answer.
- No verdict, an odd one, an unsafe one, a dropped line or a full day: nothing of the answer is sent. An answer the
  cloud's own check refused is not asked for again at home. Not for Study, photos, documents, Think or builds.
- llama.cpp's server needs three settings (measured 2026-12-16, build 12977):
  - Llama Guard: `--no-prefill-assistant`, or it carries on the answer it is given instead of judging it. (`homeReply`
    then finds no verdict, and no answer is sent.)
  - Both: `--cache-ram 0`. By default it saves up to 8 GB of old prompts and keeps them even while it sleeps.
  - Gemma: `--ctx-checkpoints 2`. The default keeps 32 saved states of 320 MB for each place.

## Control codes typed as text
`src/codes.js`. A model is told who is speaking with control codes (`<|eot_id|>`, `<turn|>`, DeepSeek's wide-barred ones),
and the servers that run the models, Workers AI and llama.cpp alike, obey a code that somebody typed. So everything sent
to any model goes through `plainCodes()`, in one place (`aiFor` in `src/ai.js`, and `src/home.js` for the home engine),
which breaks each code with a space. The codes of every model Domi uses are in `test/fixtures/control-codes.json`, from
the models' own files. **Changing a model: add its codes there first**; the test fails for any that gets through.
