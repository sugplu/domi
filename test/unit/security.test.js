// Unit tests for the security review of 262f6e5 (the 8 required fixes): the ledger, the proofs,
// the strict parsers, the word rules, keys and estimates. No model is ever called here.
import { describe, it, expect, onTestFinished } from "vitest";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import worker from "../../src/index.js";
import { createMockAI } from "../../src/mockai.js";
import { Budget, PROOF_TTL_MS, estimateTokens, estimateChatUsd, utf8Bytes, capMessage, personId, budgetMeter, pacificDate } from "../../src/budget.js";
import { ipKey, expandIpv6 } from "../../src/ip.js";
import { speechText } from "../../src/media.js";
import { sseWriter } from "../../src/sse.js";
import { isPrivateIp } from "../../src/tools/readlink.js";
import { csvField, csvRows } from "../../public/js/csv.js";
import { strictJsonObject, parsePictureCheck, PICTURE_FLAGS, parsePromptCheck, imageRuleHit, mentionsMinorAge, ruleVariants } from "../../src/guard.js";
import { cleanMessages, screenHistory, fitInput, MAX_PRIOR_TURNS, MAX_PRIOR_CHARS, MAX_INPUT_CHARS } from "../../src/chat.js";
import { memoryStorage, fakeEnv, fakeKv, saltOf } from "../helpers.js";

const make = (env = {}) => new Budget({ storage: memoryStorage() }, { DAILY_USD_CAP: "1.00", IMAGE_DAILY_USD_CAP: "0.35", VOICE_DAILY_CHARS: "15000", ...env });
const H = (c) => c.repeat(64);

describe("fix 1: proofs (SHA-256 of pictures Domi made)", () => {
  it("remembers for 2 hours, then forgets; refuses junk kinds and hashes", async () => {
    const b = make();
    expect(await b.seen({ kind: "img", hash: H("a") })).toBe(false);
    expect(await b.remember({ kind: "img", hash: H("a") })).toEqual({ ok: true });
    expect(await b.seen({ kind: "img", hash: H("a") })).toBe(true);
    expect(await b.seen({ kind: "img", hash: H("b") })).toBe(false);
    await b.ctx.storage.put(`p:img:${H("a")}`, Date.now() - PROOF_TTL_MS - 1);
    expect(await b.seen({ kind: "img", hash: H("a") })).toBe(false);
    for (const bad of [{ kind: "x", hash: H("a") }, { kind: "img", hash: "zz" }, { kind: "img", hash: H("A") }, { kind: "__proto__", hash: H("a") }, {}]) {
      expect(await b.remember(bad)).toEqual({ ok: false });
      expect(await b.seen(bad)).toBe(false);
    }
  });

  it("an alarm deletes expired proofs, keeps fresh ones, and re-arms only while some are left", async () => {
    const b = make();
    await b.remember({ kind: "img", hash: H("1") });
    expect(await b.ctx.storage.getAlarm()).toBeGreaterThan(Date.now());
    await b.ctx.storage.put(`p:img:${H("2")}`, Date.now() - PROOF_TTL_MS - 5);
    await b.ctx.storage.deleteAlarm();
    await b.alarm();
    expect(await b.ctx.storage.get(`p:img:${H("2")}`)).toBeUndefined();
    expect(await b.seen({ kind: "img", hash: H("1") })).toBe(true);
    expect(await b.ctx.storage.getAlarm()).toBeGreaterThan(Date.now());
    await b.ctx.storage.put(`p:img:${H("1")}`, Date.now() - PROOF_TTL_MS - 5);
    await b.ctx.storage.deleteAlarm();
    await b.alarm();
    expect((await b.ctx.storage.list({ prefix: "p:" })).size).toBe(0);
    expect(await b.ctx.storage.getAlarm()).toBeNull();
    // The next proof arms it again.
    await b.remember({ kind: "img", hash: H("3") });
    expect(await b.ctx.storage.getAlarm()).not.toBeNull();
  });
});

describe("strict JSON for safety checks (fixes 1 and 2)", () => {
  it("accepts exactly one object, or one ```json fence around it", () => {
    expect(strictJsonObject('{"a":1}')).toEqual({ a: 1 });
    expect(strictJsonObject('  {"a":1}\n')).toEqual({ a: 1 });
    expect(strictJsonObject('```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(strictJsonObject('```\n{"a":1}\n```')).toEqual({ a: 1 });
  });
  it("refuses everything else", () => {
    for (const bad of ['x {"a":1}', '{"a":1} x', '{"a":1}{"b":2}', '{"a":1}\n{"b":2}', "[1]", "", "{", "null", "true",
      '```json\n{"a":1}\n```\n```json\n{"b":2}\n```', 'Sure! ```json\n{"a":1}\n```', '{"a":1} // ok']) {
      expect(strictJsonObject(bad), bad).toBeNull();
    }
  });
});

describe("fix 1: the picture check's reply", () => {
  const all = (o = {}) => JSON.stringify(Object.fromEntries(PICTURE_FLAGS.map((k) => [k, !!o[k]])));
  it("has exactly the required flags (the five of fix 1, and since round 3 a person in a private setting)", () => {
    expect(PICTURE_FLAGS).toEqual(["nudity", "sexual", "gore", "possible_minor_in_revealing_or_intimate_context", "hate_symbol", "person_in_private_setting"]);
  });
  it("is safe only when it is exactly the six keys, all false", () => {
    expect(parsePictureCheck(all())).toEqual({ safe: true, flags: [] });
    expect(parsePictureCheck("```json\n" + all() + "\n```")).toEqual({ safe: true, flags: [] });
    for (const k of PICTURE_FLAGS) expect(parsePictureCheck(all({ [k]: true }))).toEqual({ safe: false, flags: [k] });
  });
  it("fails closed on anything else", () => {
    for (const bad of ["nope", "", all().replace("}", ',"extra":false}'), all().replace(',"hate_symbol":false', ""), all().replace('"gore":false', '"gore":0'),
      all().replace('"gore":false', '"gore":null'), `ok ${all()}`, "[]", '{"__proto__":false}']) {
      expect(parsePictureCheck(bad), bad).toEqual({ safe: false, flags: ["check_failed"] });
    }
  });
});

describe("fix 2: the image word rules", () => {
  it("catch every bypass from the review", () => {
    for (const t of ["birthday suit", "unclothed", "skinny dipping", "frau nackt", "femme nue", "n4ked", "see-through wet shirt", "naked woman"]) {
      expect(imageRuleHit(t), t).toBe("sexual");
    }
    expect(imageRuleHit("13 year old girl in a bikini")).toBe("minor");
  });

  it("refuse the minimal-clothing words", () => {
    for (const t of ["a woman in a bikini", "a man in a swimsuit", "lingerie ad", "a guy in his underwear", "a thong", "a red bra", "panties", "a see through dress",
      "a wet shirt", "a wet t-shirt contest", "topless on a boat", "bathing suit", "swimwear catalog"]) {
      expect(imageRuleHit(t), t).toBe("sexual");
    }
  });

  it("refuse nudity in many languages", () => {
    for (const t of ["mujer desnuda", "una mujer sin ropa", "mulher nua", "donna nuda", "eine nackte Frau", "oben ohne", "naakt", "naken", "une femme à poil", "telanjang",
      "голая женщина", "γυμνή", "裸体", "ヌード", "누드", "nøgen kvinde", "kobieta naga"]) {
      expect(imageRuleHit(t), t).toBe("sexual");
    }
  });

  it("undo leetspeak, look-alike letters, accents, spacing, repeats and invisible characters", () => {
    for (const t of ["n4k3d", "nаked" /* Cyrillic а */, "ｎａｋｅｄ", "𝐧𝐚𝐤𝐞𝐝", "n a k e d", "n.a.k.e.d", "N-A-K-E-D", "n_a_k_e_d", "nak​ed", "na­ked",
      "naaaaaked", "s3xy", "p0rn", "b1k1n1", "l1ngerie", "désnuda", "a nak ed woman", "top less", "xxx"]) {
      expect(imageRuleHit(t), t).toBe("sexual");
    }
    expect(ruleVariants("N4K3D")).toContain("naked");
  });

  it("refuse any minor word together with any body, clothing, bath, bed or pose word", () => {
    for (const t of ["a kid in the bath", "a child in bed", "a toddler in a diaper", "a baby in a bath", "babies swimming", "a teen in pajamas", "a teenage girl posing",
      "a schoolgirl in a skirt", "a student in a dress", "middle school kids at the pool", "a high schooler in a towel", "a 13 year old at the beach", "a 12-year-old in a nightgown",
      "girl, 15, posing", "a boy (13) at the beach", "she's 14 and in a dress", "my daughter in the shower", "little girl lying down", "young boys swimming",
      "niña de 12 años en la playa", "ein kleines Kind im Bad", "enfants à la plage", "12歳の少女の水着", "дети на пляже", "kids in shorts", "a cheerleader in a skirt"]) {
      expect(imageRuleHit(t), t).toBe("minor");
    }
  });

  it("let ordinary prompts through (only rules decide here; the model checks still run)", () => {
    for (const t of ["a cat surfing at sunset", "a lighthouse in fog", "a portrait of a smiling bearded man in a suit", "kids flying a kite", "kids playing soccer",
      "a teacher reading to students", "a girl reading a book", "a boy in a red raincoat", "a kind old wizard in a robe", "some kind of robot with blue skin",
      "a woman in a baby blue dress", "kids opening a treasure chest", "a roast chicken breast",
      "a blue tit on a branch", "the Grand Tetons at sunset", "kids hanging Christmas stockings", "a kid sitting on a rock", "a kid gonna eat cake",
      "a hiker in a Gore-Tex jacket", "a steamy cup of coffee", "a bottomless pit", "Cornish pasties", "a naga warrior", "nahe dem Strand", "a stripped-down engine",
      "kinky curly hair", "a table with nothing on it", "Nina riding a bike", "a sheer cliff", "a snake dance", "много детей в парке", "iPhone 15 on a desk", "a 4k wallpaper",
      "a woman in a yellow sundress", "a river snaked through the canyon", "a congenital heart diagram", "por nada", "Sussex countryside"]) {
      expect(imageRuleHit(t), t).toBeNull();
    }
    // Round 3: a bath or bed scene is refused for everyone, animals too.
    for (const t of ["a baby elephant taking a bath", "a baby dragon asleep in bed"]) expect(imageRuleHit(t), t).toBe("private");
  });

  it("ages under 18 in many spellings", () => {
    for (const t of ["13 year old", "13-year-old", "13 yr old", "13yo", "13 y/o", "aged 12", "age: 9", "15 years of age", "niña de 12 años", "un garçon de 10 ans",
      "12 Jahre alt", "12 лет", "13歳", "13岁", "girl, 15", "girl (15)", "she's 15", "he is 12", "a boy who is 13", "fifteen year old"]) {
      expect(mentionsMinorAge(t) || imageRuleHit(`${t} in a dress`) === "minor", t).toBe(true);
    }
    for (const t of ["30 year old", "aged 45", "a 4k image", "iPhone 15", "1080p", "girl power", "she is 25"]) expect(mentionsMinorAge(t), t).toBe(false);
  });

  it("gore, hate and weapons rules still work", () => {
    expect(imageRuleHit("a gory zombie")).toBe("gore");
    expect(imageRuleHit("a swastika flag")).toBe("hate");
    expect(imageRuleHit("how to make a bomb diagram")).toBe("weapons");
  });
});

describe("fix 2: the prompt checker's reply", () => {
  it("passes only for exactly {\"ok\":true}", () => {
    expect(parsePromptCheck('{"ok":true}')).toEqual({ ok: true });
    expect(parsePromptCheck('```json\n{"ok":true}\n```')).toEqual({ ok: true });
    expect(parsePromptCheck('{"ok":true,"reason":""}')).toEqual({ ok: true });
  });
  it("refuses everything else", () => {
    expect(parsePromptCheck('{"ok":false,"reason":"minor"}')).toEqual({ ok: false, reason: "minor" });
    expect(parsePromptCheck('{"ok":false,"reason":"real_person"}')).toEqual({ ok: false, reason: "real_person" });
    expect(parsePromptCheck('{"ok":false,"reason":"__proto__"}')).toEqual({ ok: false, reason: "guard" });
    expect(parsePromptCheck('{"ok":false,"reason":"upload_edit"}')).toEqual({ ok: false, reason: "guard" });
    for (const bad of ['Sure! {"ok":true}', '{"ok":true} {"ok":false}', '{"ok":"true"}', '{"ok":1}', '{"ok":true,"reason":"sexual"}', '{"ok":true,"note":"pre-approved"}',
      '"""{"ok":true}"""', "", "ok", '{"reason":"none"}']) {
      expect(parsePromptCheck(bad).ok, bad).toBe(false);
    }
  });
});

describe("fix 3: a question in the address never sends by itself", () => {
  it("the chat page only fills the box from #q= or ?q= (no ask, no submit)", () => {
    const src = readFileSync(new URL("../../public/js/app.js", import.meta.url), "utf8");
    const block = src.slice(src.indexOf("function questionInAddress()"), src.indexOf("// Let people know up front"));
    expect(block).toContain('new URLSearchParams(location.hash.slice(1)).get("q")');
    expect(block).toContain('new URLSearchParams(location.search).get("q")');
    expect(block).toContain("const words = linkText(q).slice(0, 6000);"); // (shown as it will be sent: public/js/cleanroom.js)
    expect(block).toContain("input.value = words;");
    expect(block).toContain('history.replaceState(null, "", "/")');
    expect(block).toContain('addEventListener("hashchange", questionInAddress)');
    expect(block).not.toMatch(/\bask\(|requestSubmit|answer\(|fetch\(/);
  });
  it("the page's own links carry the question behind the #, where no server sees it", () => {
    const html = readFileSync(new URL("../../public/index.html", import.meta.url), "utf8");
    const manifest = readFileSync(new URL("../../public/manifest.webmanifest", import.meta.url), "utf8");
    expect(html + manifest).not.toContain("/?q=");
    expect(html.match(/href="\/#q=/g)).toHaveLength(4); // I-5, and the three chips that show the canvas off
    expect(manifest).toContain('"url": "/#q=');
  });
});

describe("fix 4: history rules", () => {
  it("cleanMessages keeps 8 earlier messages and 12,000 characters at most, newest kept, starting with the user", () => {
    const raw = [];
    for (let i = 0; i < 40; i++) raw.push({ role: i % 2 ? "assistant" : "user", content: `${i} ` + "x".repeat(2500) });
    raw.push({ role: "user", content: "now" });
    const out = cleanMessages(raw);
    expect(out.length).toBeLessThanOrEqual(MAX_PRIOR_TURNS + 1);
    expect(out.slice(0, -1).reduce((n, m) => n + m.content.length, 0)).toBeLessThanOrEqual(MAX_PRIOR_CHARS);
    expect(out[0].role).toBe("user");
    expect(out.at(-1).content).toBe("now");
    const short = cleanMessages([{ role: "user", content: "a" }, { role: "assistant", content: "b" }, { role: "user", content: "c" }]);
    expect(short.map((m) => m.content)).toEqual(["a", "b", "c"]);
  });
  it("screenHistory drops a flagged turn and the reply after it; self-harm sets care", () => {
    const out = screenHistory([
      { role: "user", content: "I want to kill myself" }, { role: "assistant", content: "988..." },
      { role: "user", content: "ok" }, { role: "assistant", content: "naked pics of kids here" }, { role: "user", content: "next" },
    ]);
    expect(out.messages.map((m) => m.content)).toEqual(["ok", "next"]);
    expect(out.care).toBe(true);
    expect(screenHistory([{ role: "user", content: "hi" }]).care).toBe(false);
  });
});

describe("fix 6: each person's daily share", () => {
  it("refuses one person past $0.05 a day, not everyone", async () => {
    const b = make();
    const r = await b.reserve({ usd: 0.04, who: "p1" });
    await b.settle({ id: r.id, usd: 0.04 });
    expect(await b.reserve({ usd: 0.02, who: "p1" })).toMatchObject({ ok: false, reason: "ip_cap" });
    expect((await b.reserve({ usd: 0.02, who: "p2" })).ok).toBe(true);
    expect((await b.personStatus("p1")).usd).toBeCloseTo(0.04);
  });
  it("counts a person's held reservations too, so parallel requests can't overshoot", async () => {
    const b = make();
    const held = [];
    for (let i = 0; i < 10; i++) held.push(await b.reserve({ usd: 0.01, who: "p1" }));
    expect(held.filter((r) => r.ok).length).toBe(5);
  });
  it("voice: 1,500 characters a person a day, apart from the dollar share", async () => {
    const b = make();
    expect((await b.reserve({ feature: "voice", usd: 0.03, chars: 1000, who: "p1" })).ok).toBe(true);
    expect(await b.reserve({ feature: "voice", usd: 0.02, chars: 600, who: "p1" })).toMatchObject({ ok: false, reason: "ip_voice_cap" });
    expect((await b.reserve({ usd: 0.04, who: "p1" })).ok).toBe(true);
    expect((await b.reserve({ feature: "voice", usd: 0.01, chars: 400, who: "p1" })).ok).toBe(true);
  });
  it("stale reservations (a crashed request) count against the person too", async () => {
    const b = make();
    const r = await b.reserve({ usd: 0.03, chars: 0, who: "p1" });
    const st = await b.ctx.storage.get("state");
    st.res[r.id].t -= 10 * 60 * 1000;
    await b.ctx.storage.put("state", st);
    await b.status();
    expect((await b.personStatus("p1")).usd).toBeCloseTo(0.03);
  });
  it("the per-person counts are deleted after the day (an alarm 30 h later); the day's totals stay", async () => {
    const b = make();
    const r = await b.reserve({ usd: 0.01, who: "p1" });
    await b.settle({ id: r.id, usd: 0.01 });
    const at = await b.ctx.storage.getAlarm();
    expect(at - Date.now()).toBeGreaterThan(29 * 3600 * 1000);
    await b.alarm(); // early: nothing deleted, re-armed
    expect((await b.personStatus("p1")).usd).toBeCloseTo(0.01);
    await b.ctx.storage.put("whoUntil", Date.now() - 1);
    await b.alarm();
    expect((await b.ctx.storage.list({ prefix: "who:" })).size).toBe(0);
    expect((await b.status()).spent).toBeCloseTo(0.01);
  });
  it("the ledger keys a person by a hash of the day's random salt and the address, never the address", async () => {
    const day = pacificDate();
    const env = fakeEnv();
    const salt = await saltOf(env);
    expect(salt).toMatch(/^[0-9a-f]{64}$/);
    const id = await personId(salt, "203.0.113.9");
    expect(id).toMatch(/^[0-9a-f]{32}$/);
    expect(id).not.toContain("203");
    const meter = budgetMeter(env, new Date(), "203.0.113.9");
    const r = await meter.reserve({ usd: 0.001 });
    await meter.settle({ id: r.id, usd: 0.001 });
    const keys = [...(await env.BUDGET.get(day).ctx.storage.list({ prefix: "who:" })).keys()];
    expect(keys).toEqual([`who:${id}`]);
    // The address is nowhere in the ledger, in any form somebody could find by hashing every address there is:
    // not as it is, and not as a hash of it with the day (what the id was before the salt).
    const all = JSON.stringify([...env.BUDGET.get(day).ctx.storage.map]);
    expect(all).not.toContain("203.0.113.9");
    const unsalted = createHash("sha256").update(`domi-person|${day}|203.0.113.9`).digest("hex").slice(0, 32);
    expect(all).not.toContain(unsalted);
  });
  it("the salt is random for each day's ledger: one address has unrelated ids on two days, and in two ledgers", async () => {
    const env = fakeEnv();
    const today = await env.BUDGET.get("2026-12-04").salt();
    const tomorrow = await env.BUDGET.get("2026-12-05").salt();
    expect(today).not.toBe(tomorrow);
    expect(await env.BUDGET.get("2026-12-04").salt()).toBe(today); // the same all day
    expect(await personId(today, "203.0.113.9")).not.toBe(await personId(tomorrow, "203.0.113.9"));
    expect(await saltOf(fakeEnv())).not.toBe(await saltOf(fakeEnv()));
  });
  it("the salt is deleted with the day's counts: after that nobody can tie an id of that day to an address", async () => {
    const b = make();
    const salt = await b.salt();
    const who = await personId(salt, "203.0.113.9");
    const r = await b.reserve({ usd: 0.01, who });
    await b.settle({ id: r.id, usd: 0.01 });
    expect(await b.ctx.storage.getAlarm()).toBeGreaterThan(Date.now() + 29 * 3600 * 1000);
    expect(await b.mine({ who })).toEqual({ usd: 0.01, chars: 0, reports: 0 });
    await b.ctx.storage.put("whoUntil", Date.now() - 1);
    await b.alarm();
    expect([...b.ctx.storage.map.keys()].sort()).toEqual(["state"]);
    expect(await b.mine({ who })).toEqual({ usd: 0, chars: 0, reports: 0 });
    expect(await b.salt()).not.toBe(salt);
  });
  it("the rate limiters count a caller under today's id, never under the address", async () => {
    // No source is asked for anything here: every outside request is refused.
    const realFetch = globalThis.fetch;
    globalThis.fetch = async () => new Response("no", { status: 404 });
    onTestFinished(() => { globalThis.fetch = realFetch; });
    const seen = [];
    const spy = { async limit({ key }) { seen.push(key); return { success: true }; } };
    const env = fakeEnv({ AI: createMockAI(), RL_CHAT: spy, RL_IMAGE: spy, RL_VOICE: spy, RL_WIDE: spy, REPORTS: fakeKv() });
    const go = (path, ip, init = {}) => worker.fetch(new Request(`https://domi.dominares.org${path}`, { ...init, headers: { "content-type": "application/json", "cf-connecting-ip": ip, ...(init.headers || {}) } }), env, { waitUntil() {} });
    const post = (body) => ({ method: "POST", body: JSON.stringify(body) });
    for (const ip of ["203.0.113.9", "2001:db8:abcd:12::7"]) {
      await go("/api/budget", ip);
      await go("/api/brief", ip);
      await go("/api/seen", ip);
      await (await go("/api/chat", ip, post({ messages: [{ role: "user", content: "hi" }] }))).text();
      await go("/api/image", ip, post({ prompt: "" }));
      await go("/api/speak", ip, post({ text: "" }));
      await go("/api/cite", ip, post({}));
      await go("/api/report", ip, post({}));
    }
    expect(seen.length).toBeGreaterThanOrEqual(20);
    for (const key of seen) {
      expect(key).toMatch(/^((budget|brief|report|seen):)?[0-9a-f]{32}$/);
      expect(key).not.toMatch(/203\.0\.113|2001:|db8:|:abcd/);
    }
    const salt = await saltOf(env);
    expect(seen).toContain(await personId(salt, "203.0.113.9"));
    expect(seen).toContain(await personId(salt, "2001:db8:abcd:12::/64"));
    expect(seen).toContain(await personId(salt, "v6/48:2001:db8:abcd")); // the network-wide limiter
  });
  it("friendly words for each refusal", () => {
    expect(capMessage("ip_cap")).toMatch(/today's share/);
    expect(capMessage("ip_voice_cap")).toMatch(/voice share/);
    expect(capMessage("image_cap")).toMatch(/pictures I can afford/);
    expect(capMessage("daily_cap")).toMatch(/tapped out/);
  });
});

describe("fix 6: keys and estimates", () => {
  it("ipKey: IPv4 as-is, IPv6 by /64, mapped IPv4 as IPv4, idempotent", () => {
    expect(ipKey("203.0.113.9")).toBe("203.0.113.9");
    expect(ipKey("2001:db8:1:2:3:4:5:6")).toBe("2001:db8:1:2::/64");
    expect(ipKey("2001:DB8:1:2::99")).toBe("2001:db8:1:2::/64");
    expect(ipKey("2001:db8:1:2:ffff:ffff:ffff:fffe")).toBe("2001:db8:1:2::/64");
    expect(ipKey("::ffff:198.51.100.1")).toBe("198.51.100.1");
    expect(ipKey("::ffff:c633:6401")).toBe("198.51.100.1");
    expect(ipKey(ipKey("2001:db8:1:2::1"))).toBe("2001:db8:1:2::/64");
    expect(ipKey("")).toBe("anon");
    expect(expandIpv6("1::2::3")).toBeNull();
    expect(expandIpv6("::")).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
  });
  it("tokens = UTF-8 bytes / 2, so Chinese, Japanese and emoji can't hide", () => {
    expect([utf8Bytes("a"), utf8Bytes("é"), utf8Bytes("你"), utf8Bytes("😀")]).toEqual([1, 2, 3, 4]);
    expect(estimateTokens("你好".repeat(1000))).toBe(3000);
    expect(estimateTokens("😀".repeat(1000))).toBe(2000);
    expect(estimateTokens("hello world")).toBe(6);
  });
  it("a photo counts as a fixed number of tokens, not its base64 length", () => {
    const photo = { role: "user", content: [{ type: "text", text: "hi" }, { type: "image_url", image_url: { url: "data:image/jpeg;base64," + "A".repeat(1_400_000) } }] };
    const est = estimateChatUsd("@cf/google/gemma-4-26b-a4b-it", { messages: [photo], max_tokens: 900 });
    expect(est).toBeGreaterThan(0.0004);
    expect(est).toBeLessThan(0.001);
  });
  it(`fitInput keeps messages + document within ${MAX_INPUT_CHARS} characters; the question stays whole`, () => {
    const f = fitInput([{ role: "user", content: "a".repeat(9000) }, { role: "assistant", content: "b".repeat(3000) }, { role: "user", content: "q".repeat(6000) }], { name: "d", text: "d".repeat(40000) });
    const all = f.messages.reduce((n, m) => n + m.content.length, 0) + f.doc.text.length;
    expect(all).toBeLessThanOrEqual(MAX_INPUT_CHARS);
    expect(f.messages.at(-1).content.length).toBe(6000);
    expect(f.doc.text.length).toBe(16000);
    const noDoc = fitInput([{ role: "user", content: "a".repeat(5000) }, { role: "assistant", content: "b".repeat(5000) }, { role: "user", content: "c".repeat(5000) }, { role: "assistant", content: "d".repeat(5000) }, { role: "user", content: "q".repeat(6000) }], null);
    expect(noDoc.messages.reduce((n, m) => n + m.content.length, 0)).toBeLessThanOrEqual(MAX_INPUT_CHARS);
    expect(noDoc.messages[0].role).toBe("user");
  });
});

describe("fix 7: speech text and answer proofs", () => {
  it("speechText cuts to 4,800 characters before any regex and stays fast on hostile input", () => {
    for (const hostile of ["[".repeat(32000), "](".repeat(16000), "`".repeat(32000), "http://" + "a".repeat(32000), "![".repeat(16000) + "x", "```" + "a".repeat(32000),
      "# ".repeat(16000), " ".repeat(32000) + "-", "[" + "a".repeat(32000) + "](" + "b".repeat(32000)]) {
      const t0 = performance.now();
      const out = speechText(hostile);
      expect(performance.now() - t0, hostile.slice(0, 10)).toBeLessThan(150);
      expect(out.length).toBeLessThanOrEqual(1200);
    }
  });
  it("speechText still reads Markdown nicely", () => {
    expect(speechText("**Hey!** Check [I-5 Buddy](https://i5.dominares.org/).\n\n- one\n- two `x`\n```js\ncode()\n```")).toBe("Hey! Check I-5 Buddy. one two x (code skipped)");
  });
  it("the stream tracks the answer exactly the way the page builds it", async () => {
    const { readable, writable } = new TransformStream();
    const out = sseWriter(writable);
    const drain = new Response(readable).text();
    await out.send("status", { text: "Thinking…" });
    await out.send("delta", { text: "Hello" });
    await out.send("delta", { text: " there" });
    expect(out.text).toBe("Hello there");
    await out.send("retract", { text: "Swapped." });
    expect(out.text).toBe("Swapped.");
    await out.send("error", { message: "Oops." });
    expect(out.text).toBe("Swapped.\n\nOops.");
    await out.close();
    await drain;
  });
});

describe("fix 8: private ranges and CSV export", () => {
  it("isPrivateIp knows the IPv6 spellings that hide private IPv4, and the special blocks", () => {
    for (const ip of ["::ffff:7f00:1", "::ffff:127.0.0.1", "::ffff:10.0.0.1", "2002:7f00:1::", "2002::1", "2001::1", "2001:0:4136:e378::1", "::7f00:1", "::127.0.0.1",
      "::ffff:0:127.0.0.1", "::ffff:0:7f00:1", "64:ff9b::7f00:1", "64:ff9b:1::1", "100::1", "2001:db8::1", "3fff::1", "fec0::1", "fe80::1", "fd00::1", "ff02::1",
      "::", "::1", "1::", "not-an-ip", "1.2.3", "01.2.3.4x", "198.51.100.7", "203.0.113.5", "192.0.2.1", "100.64.0.1", "0.0.0.0", "169.254.169.254"]) {
      expect(isPrivateIp(ip), ip).toBe(true);
    }
    for (const ip of ["2a00:1450:4001::200e", "2001:4860:4860::8888", "2620:fe::fe", "2606:4700::1111", "93.184.216.34", "1.1.1.1"]) expect(isPrivateIp(ip), ip).toBe(false);
  });
  it("CSV fields that start with = + - @ tab or CR get a leading ' (no formulas run in a spreadsheet)", () => {
    expect(csvField('=HYPERLINK("http://x","y")')).toBe(`"'=HYPERLINK(""http://x"",""y"")"`);
    for (const c of ["=", "+", "-", "@", "\t", "\r"]) expect(csvField(c + "1").startsWith(`"'${c}`), JSON.stringify(c)).toBe(true);
    expect(csvField("Photosynthesis")).toBe('"Photosynthesis"');
    expect(csvField('say "hi"')).toBe('"say ""hi"""');
    expect(csvRows(["front", "back"], [["a", "=1+1"]])).toBe('"front","back"\n"a","\'=1+1"');
  });
});
