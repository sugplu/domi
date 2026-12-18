// Shared browser helpers for Domi and Domi Study: streaming, sources, photos, documents,
// speaking, listening and the share card. No third-party code, no inline styles.
import { renderMarkdown } from "./markdown.js";

export const $ = (s, root = document) => root.querySelector(s);

export function el(tag, cls, html) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (html != null) n.innerHTML = html;
  return n;
}

export const ICON = {
  lock: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="10.5" width="14" height="9.5" rx="2.5" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
  copy: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2.5" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M15 9V6.5A2.5 2.5 0 0 0 12.5 4h-6A2.5 2.5 0 0 0 4 6.5v6A2.5 2.5 0 0 0 6.5 15H9" fill="none" stroke="currentColor" stroke-width="1.8"/></svg>',
  again: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 12a8 8 0 1 1-2.34-5.66M20 4v5h-5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  speak: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9.5v5h3.5L12 18.5v-13L7.5 9.5z" fill="currentColor"/><path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
  stop: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6.5" y="6.5" width="11" height="11" rx="2.5" fill="currentColor"/></svg>',
  share: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 15V4M7.5 8.5 12 4l4.5 4.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/><path d="M5 12.5V18a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-5.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
  save: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v11M7.5 10.5 12 15l4.5-4.5M5 19h14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  x: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
  doc: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 3h7l5 5v13H7z" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/><path d="M14 3v5h5M10 13h6M10 17h6" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>',
  spark: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.5l1.9 5.1 5.1 1.9-5.1 1.9L12 17.5l-1.9-5.1L5 10.5l5.1-1.9z" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/><path d="M18.5 15.5v4M16.5 17.5h4" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>',
  edit: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><path d="M13.5 6.5l4 4" fill="none" stroke="currentColor" stroke-width="1.8"/></svg>',
  flag: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 21V4M6 5h11l-2.2 3.8L17 12.5H6" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  photo: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="5" width="17" height="14" rx="3" fill="none" stroke="currentColor" stroke-width="1.7"/><circle cx="9" cy="10" r="1.8" fill="currentColor"/><path d="m5 17 4.5-4.5 3 3 2.5-2.5L19.5 17" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/></svg>',
};

// ---------- streaming ----------

/** Reads an SSE response body and calls onEvent(name, data) per frame. */
export async function readEvents(stream, onEvent) {
  const reader = stream.getReader();
  const dec = new TextDecoder();
  let buf = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf("\n\n")) >= 0) {
      const frame = buf.slice(0, i);
      buf = buf.slice(i + 2);
      let event = "message";
      let data = "";
      for (const line of frame.split("\n")) {
        if (line.startsWith("event:")) event = line.slice(6).trim();
        else if (line.startsWith("data:")) data += line.slice(5).trim();
      }
      try { onEvent(event, data ? JSON.parse(data) : {}); } catch { /* bad frame */ }
    }
  }
}

/**
 * POSTs to /api/chat and streams into `msg` ({ content, sources, image }), calling hooks:
 * onStatus(text), onPaint(), onSources(list), onImage(img). Returns the finished msg.
 */
export async function streamChat(body, msg, hooks = {}, signal) {
  const res = await fetch("/api/chat", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok || !(res.headers.get("content-type") || "").includes("text/event-stream")) {
    let message = "Something went wrong. Try again?";
    try { message = (await res.json()).error?.message || message; } catch { /* not json */ }
    msg.content = message;
    msg.error = true;
    return msg;
  }
  await readEvents(res.body, (event, data) => applyChatEvent(msg, event, data, hooks));
  return msg;
}

/**
 * One event of /api/chat's stream, applied to the answer `msg` as the page keeps it (streamChat; the tests feed the
 * Worker's own events through it too). The marks that decide what the page may offer to run are the server's: only
 * `done.cleanRoom` (src/chat.js) makes an answer one whose code can be opened or run, on the person's tap.
 */
export function applyChatEvent(msg, event, data, hooks = {}) {
  if (event === "delta") {
    msg.content += data?.text || "";
    hooks.onPaint?.();
  } else if (event === "status") {
    hooks.onStatus?.(data?.text || "Working…", data?.tool);
  } else if (event === "sources") {
    msg.sources = data?.sources || [];
    hooks.onSources?.(msg.sources);
  } else if (event === "image") {
    // `prompt`: the words this picture was drawn from. Domi needs them back to edit it.
    msg.image = { src: data?.src, alt: data?.alt || "", edited: !!data?.edited, prompt: typeof data?.prompt === "string" ? data.prompt : "" };
    hooks.onImage?.(msg.image);
  } else if (event === "retract") {
    msg.content = data?.text || "";
    msg.sources = [];
    hooks.onPaint?.();
  } else if (event === "done") {
    // What the server says this answer checked (written by its code, never by the model).
    const proof = proofFrom(data);
    if (proof) msg.proof = proof;
    if (data?.askArea === true) msg.askArea = true;
    if (data?.deep === true) msg.deep = true;
    if (data?.build === true) msg.build = true;
    // Written in the clean room while Canvas may run: the only kind of answer with an Open or a Run (cleanroom.js).
    if (data?.cleanRoom === true) msg.cleanRoom = true;
    // CANVAS_RUN is off: nothing Domi writes opens or runs, and the page says Canvas is resting.
    if (data?.canvas === "resting") msg.canvas = "resting";
    // Outside text (a document, a photo, a page, a look-up) was in front of the model for this answer.
    if (data?.outside === true) msg.outside = true;
  } else if (event === "by") {
    // Which model wrote the answer (the server's code says so, never the model itself).
    if (data?.model === "gemma" || data?.model === "deepseek") msg.model = data.model;
    if (data?.home === true) msg.home = true;
    if (data?.strong === true) msg.strong = true;
    if (data?.strongOff === true) msg.strongOff = true;
  } else if (event === "error") {
    msg.error = !msg.content && !msg.image;
    msg.content = (msg.content ? msg.content + "\n\n" : "") + (data?.message || "Something broke.");
    hooks.onPaint?.();
  }
  return msg;
}

/** The "done" event's proof as the page keeps it: { live: [{ source, asOf }], at } | { exact: true } | { memory: true }, or null. */
export function proofFrom(data) {
  if (!data || typeof data !== "object" || data.canned || data.image) return null;
  if (Array.isArray(data.checked) && data.checked.length) {
    const live = data.checked.slice(0, 8).map((c) => ({ source: String(c?.source || "").slice(0, 60), asOf: typeof c?.asOf === "string" ? c.asOf.slice(0, 40) : "" })).filter((c) => c.source);
    if (live.length) return { live, at: typeof data.at === "string" ? data.at.slice(0, 40) : "" };
  }
  if (data.exact === true) return { exact: true };
  if (data.memory === true) return { memory: true };
  return null;
}

const clock = (iso) => {
  const t = Date.parse(iso || "");
  return Number.isFinite(t) ? new Date(t).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : "";
};

/** "Live: Caltrans and CHP, checked 4:06 PM" or "From what Domi knows; nothing live was checked". Text only. */
export function proofLine(proof) {
  if (!proof) return "";
  if (proof.exact) return "Worked out exactly by Domi's calculator and clock, not from memory.";
  if (proof.memory) return "From what Domi knows. Nothing live was checked for this answer.";
  const names = [...new Set((proof.live || []).map((c) => c.source))];
  if (!names.length) return "";
  const list = names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0];
  const at = clock(proof.at);
  return `Live: ${list}${at ? `, checked ${at}` : ""}.`;
}

/** The line that names the model that wrote an answer. "" when the server did not say (an older answer, a canned line). */
export function byLine(msg) {
  if (!msg || msg.error || msg.image || msg.brief) return "";
  if (msg.home) return "Written by Gemma 4 on a computer Dominares owns: Domi's backup, for when its cloud AI is resting.";
  if (msg.model === "gemma") return "Written by Gemma 4, an open model that Cloudflare runs for Domi.";
  if (msg.model === "deepseek") return msg.strong ? "Written by DeepSeek V4.1 Flash, the stronger model Domi keeps for hard questions." : "Written by DeepSeek V4.1 Flash, Domi's reasoning model.";
  return "";
}

/**
 * A chat as Markdown, made in the browser (nothing is uploaded): each turn under "## You" or "## Domi", with an
 * answer's sources, what it checked and which model wrote it. `brief`: (b) => the words on a brief card.
 */
export function chatMarkdown(messages, { now = new Date(), brief = () => "" } = {}) {
  const out = ["# Chat with Domi", "", `Saved ${now.toLocaleString()} from this browser. Domi can be wrong: check what matters.`, ""];
  for (const m of messages || []) {
    if (m.role === "user") {
      out.push("## You", "");
      const tags = [m.photo || m.hadPhoto ? "a photo" : "", m.doc ? `document: ${m.doc}` : "", m.make ? "Make an image" : ""].filter(Boolean);
      if (tags.length) out.push(`_(with ${tags.join(", ")})_`, "");
      out.push(String(m.content || ""), "");
      continue;
    }
    out.push("## Domi", "");
    if (m.image) out.push(`_[Domi made a picture: ${String(m.image.alt || "picture").replace(/[\[\]]/g, "")}]_`, "");
    if (m.brief) out.push(brief(m.brief), "");
    if (m.content) out.push(String(m.content), "");
    const notes = [];
    const src = (m.sources || []).filter((s) => /^https?:\/\//.test(String(s?.url || ""))).map((s) => `[${String(s.title || s.source || s.url).replace(/[\[\]]/g, "")}](${s.url})`);
    if (src.length) notes.push(`Sources: ${src.join(" · ")}`);
    const line = [proofLine(m.error ? null : m.proof), byLine(m)].filter(Boolean).join(" ");
    if (line) notes.push(line);
    if (notes.length) out.push(...notes.map((n) => `> ${n}`), "");
  }
  return `${out.join("\n").replace(/\n{3,}/g, "\n\n").trim()}\n`;
}

/** Fills the proof line's element (made by the caller) and marks it live or not. */
export function renderProof(box, proof) {
  const text = proofLine(proof);
  box.textContent = text;
  box.hidden = !text;
  box.classList.toggle("live", !!proof?.live);
}

export function renderSources(box, sources) {
  box.replaceChildren();
  for (const s of sources || []) {
    let href;
    try {
      const u = new URL(s.url);
      if (u.protocol !== "https:" && u.protocol !== "http:") continue;
      href = u.href;
    } catch { continue; }
    const a = el("a", "src");
    a.href = href;
    a.target = "_blank";
    a.rel = "noopener noreferrer nofollow";
    const b = el("b");
    b.textContent = s.source || new URL(href).hostname;
    const t = el("span");
    t.textContent = s.title || href;
    a.title = s.title || href;
    a.append(b, t);
    box.append(a);
  }
  box.hidden = !box.children.length;
}

/** A picture Domi made: the image plus a Save button. Only data: URLs we got from our API. */
export function imageFigure(img) {
  if (!img || typeof img.src !== "string" || !/^data:image\/(jpeg|png|webp);base64,/.test(img.src)) return null;
  const fig = el("figure", "art");
  const im = el("img");
  im.src = img.src;
  im.alt = img.alt || "A picture Domi made";
  im.decoding = "async";
  const cap = el("figcaption");
  const t = el("span");
  t.textContent = img.alt || "";
  const save = el("a", "act", `${ICON.save}<span>Save</span>`);
  save.href = img.src;
  save.download = "domi-" + (img.alt || "picture").toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 40) + ".jpg";
  cap.append(t, save);
  fig.append(im, cap);
  return fig;
}

export function paintMarkdown(node, text) {
  node.innerHTML = renderMarkdown(text || "");
}

// ---------- photos and documents ----------

/** Downscales a photo in the browser to <= max px on the long side, as a JPEG data URL. */
export async function downscalePhoto(file, max = 1024) {
  if (!file || !/^image\//.test(file.type)) throw new Error("That isn't a photo.");
  if (file.size > 25 * 1024 * 1024) throw new Error("That photo is too big.");
  const bmp = await createImageBitmap(file).catch(() => null);
  let w;
  let h;
  let src = bmp;
  if (!bmp) {
    // Older Safari: fall back to an <img> with a blob: URL.
    const url = URL.createObjectURL(file);
    src = await new Promise((ok, bad) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => bad(new Error("Couldn't open that photo.")); i.src = url; });
    URL.revokeObjectURL(url);
  }
  w = src.width;
  h = src.height;
  const scale = Math.min(1, max / Math.max(w, h));
  const cw = Math.max(1, Math.round(w * scale));
  const ch = Math.max(1, Math.round(h * scale));
  const c = document.createElement("canvas");
  c.width = cw;
  c.height = ch;
  const g = c.getContext("2d");
  g.fillStyle = "#fff";
  g.fillRect(0, 0, cw, ch);
  g.drawImage(src, 0, 0, cw, ch);
  if (bmp) bmp.close?.();
  let q = 0.85;
  let out = c.toDataURL("image/jpeg", q);
  while (out.length > 1.4e6 * 1.37 && q > 0.4) { q -= 0.15; out = c.toDataURL("image/jpeg", q); }
  return out;
}

/** Uploads a document to /api/read. Returns { name, text, chars, truncated } or throws Error(message). */
export async function readDocument(file) {
  if (file.size > 10 * 1024 * 1024) throw new Error("That document is over 10 MB. Try a smaller one?");
  const form = new FormData();
  form.append("file", file, file.name);
  const res = await fetch("/api/read", { method: "POST", body: form });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(j.error?.message || "I couldn't read that document.");
  return j;
}

export const DOC_ACCEPT = ".pdf,.docx,.xlsx,.xlsm,.xls,.ods,.odt,.csv,.txt,.md,.html,.htm,.xml,.json";

// ---------- speaking ----------

export function looksSpanish(text) {
  const t = String(text || "").slice(0, 600);
  const es = (t.match(/\b(el|la|los|las|que|de|y|en|un|una|es|por|para|con|está|qué|cómo|hola|aquí|también)\b/gi) || []).length;
  const en = (t.match(/\b(the|and|is|are|you|to|of|in|it|that|for|with|this|what|how)\b/gi) || []).length;
  return /[¿¡ñ]/.test(t) || es > en * 1.3;
}

let player = null;
let playerUrl = null;
let playingBtn = null;
let speaking = null; // the reading under way: { ctrl: AbortController, done: () => void }

export function stopSpeaking() {
  if (speaking) { const s = speaking; speaking = null; s.ctrl.abort(); s.done(); }
  if (player) { player.pause(); player.onended = null; player.onerror = null; }
  if (playerUrl) URL.revokeObjectURL(playerUrl);
  player = null;
  playerUrl = null;
  if (playingBtn) { playingBtn.classList.remove("on"); playingBtn.querySelector("span").textContent = "Listen"; }
  playingBtn = null;
}

/** POSTs the answer to /api/speak?part=…; throws with Domi's words (and the status) on a refusal. */
async function speakAsk(text, lang, part, signal) {
  const res = await fetch(`/api/speak?part=${part}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ text, lang }),
    signal,
  });
  if (!res.ok) {
    const j = await res.json().catch(() => ({}));
    const err = new Error(j.error?.message || "My voice isn't working right now.");
    err.status = res.status;
    throw err;
  }
  return res;
}

/** One part of the spoken answer: { blob, parts }. */
async function speakPart(text, lang, part, signal) {
  const res = await speakAsk(text, lang, part, signal);
  return { blob: await res.blob(), parts: Number(res.headers.get("x-domi-parts")) || 1 };
}

/** How many parts the answer is spoken in (no voice is made for this). */
async function speakCount(text, lang, signal) {
  const n = Number((await (await speakAsk(text, lang, "count", signal)).json()).parts);
  return Number.isInteger(n) && n > 0 && n <= 12 ? n : 1;
}

/** Plays one clip on the reading's own audio element; resolves when it ends, fails, or the reading is stopped. */
function play(blob, me) {
  return new Promise((resolve) => {
    if (speaking !== me) return resolve();
    const old = playerUrl;
    playerUrl = URL.createObjectURL(blob);
    const p = me.audio;
    player = p;
    const end = () => { p.onended = null; p.onerror = null; resolve(); };
    p.onended = end;
    p.onerror = end;
    me.done = (() => { const prev = me.done; return () => { prev(); end(); }; })();
    p.src = playerUrl;
    if (old) URL.revokeObjectURL(old);
    p.play().catch(end);
  });
}

/**
 * Speaks text with /api/speak, first sentence early: the page asks how many parts there are and for the first
 * sentence at once, then for every later part at once (the server makes them side by side), and plays them in
 * order as each is ready. Resolves only when the last part has ended, or on Stop (the voice loop listens again when
 * this resolves, so it must not resolve while Domi is still talking). A refused later part (429: the day's voice
 * share used up mid-answer, a breather) shows Domi's reason in a toast and ends the reading there; any other
 * failure of a later part ends it quietly.
 */
export async function speak(text, { btn = null, lang } = {}) {
  stopSpeaking();
  // One audio element for the whole reading, made now (inside the tap): Safari lets an element the person started
  // play again later, but may refuse a new one started long after the tap, which would leave only the first sentence.
  const me = { ctrl: new AbortController(), done: () => {}, audio: new Audio() };
  speaking = me;
  const language = lang || (looksSpanish(text) ? "es" : "en");
  const sig = me.ctrl.signal;
  if (btn) { playingBtn = btn; btn.classList.add("on"); btn.querySelector("span").textContent = "Loading…"; }
  try {
    // The later parts, asked for as soon as the count is known (or, if the count fails, once the first part says).
    let later = null;
    const askLater = (n) => {
      if (later || speaking !== me) return;
      later = [];
      for (let i = 1; i < n; i++) later.push(speakPart(text, language, i, sig).catch((e) => ({ error: e })));
    };
    speakCount(text, language, sig).then(askLater, () => {});
    let first;
    try {
      first = await speakPart(text, language, 0, sig);
    } catch (e) {
      if (speaking !== me) return; // stopped while loading
      throw e;
    }
    if (speaking !== me) return;
    askLater(first.parts);
    if (btn) btn.querySelector("span").textContent = "Stop";
    await play(first.blob, me);
    for (const next of later || []) {
      if (speaking !== me) return;
      const got = await next;
      if (speaking !== me) return;
      if (got.error) { if (got.error.status === 429) toast(got.error.message); return; }
      await play(got.blob, me);
    }
  } finally {
    if (speaking === me) {
      speaking = null;
      me.ctrl.abort(); // a later part still loading after a failure is not needed
      if (btn && playingBtn === btn) stopSpeaking();
      else { if (playerUrl) URL.revokeObjectURL(playerUrl); player = null; playerUrl = null; }
    }
  }
}

export function speakButton(getText) {
  const b = el("button", "act speak", `${ICON.speak}<span>Listen</span>`);
  b.type = "button";
  b.addEventListener("click", async () => {
    if (b.classList.contains("on")) return stopSpeaking();
    try { await speak(getText(), { btn: b }); } catch (e) { toast(e.message); }
  });
  return b;
}

// ---------- listening (MediaRecorder + Whisper) ----------

export function canRecord() {
  return !!(navigator.mediaDevices?.getUserMedia && window.MediaRecorder);
}

function recorderType() {
  for (const t of ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"]) {
    if (MediaRecorder.isTypeSupported?.(t)) return t;
  }
  return "";
}

/**
 * Records until stop() or (with autoStop) about 1.3 s of quiet after speech. Returns
 * { stop(), done: Promise<Blob|null>, level(): 0..1 }.
 */
export async function record({ autoStop = false, maxMs = 30000, onLevel } = {}) {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
  const type = recorderType();
  const rec = new MediaRecorder(stream, type ? { mimeType: type } : undefined);
  const chunks = [];
  rec.ondataavailable = (e) => { if (e.data?.size) chunks.push(e.data); };
  const ac = new (window.AudioContext || window.webkitAudioContext)();
  const srcNode = ac.createMediaStreamSource(stream);
  const an = ac.createAnalyser();
  an.fftSize = 1024;
  srcNode.connect(an);
  const data = new Uint8Array(an.fftSize);
  let level = 0;
  let heard = false;
  let quietSince = 0;
  const started = performance.now();
  let timer = 0;
  const done = new Promise((resolve) => {
    rec.onstop = () => {
      clearInterval(timer);
      stream.getTracks().forEach((t) => t.stop());
      ac.close().catch(() => {});
      resolve(chunks.length && (heard || !autoStop) ? new Blob(chunks, { type: rec.mimeType || type || "audio/webm" }) : null);
    };
  });
  const stop = () => { if (rec.state !== "inactive") rec.stop(); };
  timer = setInterval(() => {
    an.getByteTimeDomainData(data);
    let sum = 0;
    for (const v of data) sum += (v - 128) * (v - 128);
    level = Math.min(1, Math.sqrt(sum / data.length) / 40);
    onLevel?.(level);
    const now = performance.now();
    if (level > 0.12) { heard = true; quietSince = 0; }
    else if (heard && !quietSince) quietSince = now;
    if (autoStop && heard && quietSince && now - quietSince > 1300) stop();
    if (autoStop && !heard && now - started > 9000) stop();
    if (now - started > maxMs) stop();
  }, 80);
  rec.start(250);
  return { stop, done, level: () => level, heard: () => heard };
}

/** Sends a recording to /api/listen. Returns { text, language }. */
export async function transcribe(blob) {
  const res = await fetch("/api/listen", { method: "POST", headers: { "content-type": blob.type || "audio/webm" }, body: blob });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(j.error?.message || "I couldn't hear that.");
  return j;
}

// ---------- hints that fit their box ----------
// A text box's hint (its placeholder) is one line, and on a phone the round buttons inside the ask box leave it
// 100 to 180 px. A hint is never cut off: the box shows the full wording where there is room for it and the short
// one where there is not, and says which, so the page can put what the short one leaves out on a line of its own.

const FONT = ["fontFamily", "fontSize", "fontWeight", "fontStyle", "fontStretch", "fontVariationSettings", "fontFeatureSettings", "fontKerning", "fontOpticalSizing", "letterSpacing", "wordSpacing", "textTransform"];
const hinted = new Map(); // box -> { full, short, onFit }
let ruler = null;
let watcher = null;

/** How wide `text` comes out in the box's own font. Measured in the page, so it is what the browser draws. */
function drawnWidth(box, text) {
  if (!ruler) {
    ruler = el("span", "ruler");
    ruler.setAttribute("aria-hidden", "true");
    document.body.append(ruler);
  }
  const cs = getComputedStyle(box);
  for (const p of FONT) ruler.style[p] = cs[p];
  ruler.textContent = text;
  return ruler.getBoundingClientRect().width;
}

/** The width a box has for words: itself without borders and padding. (Not clientWidth: for a one-line input some browsers count the padding into it and some do not.) */
function roomIn(box) {
  const cs = getComputedStyle(box);
  return box.getBoundingClientRect().width - parseFloat(cs.borderLeftWidth) - parseFloat(cs.borderRightWidth) - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
}

function placeHint(box) {
  const h = hinted.get(box);
  const room = roomIn(box);
  if (!(room > 0)) return; // not on screen (a closed panel): it is placed when the box gets its size
  const fits = drawnWidth(box, h.full) + 2 <= room;
  const hint = fits ? h.full : h.short;
  if (box.placeholder !== hint) box.placeholder = hint;
  h.onFit?.(fits);
}

/**
 * Gives a text box its hint: `full` where the box has room for it on one line, `short` where it has not.
 * `onFit(fits)` hears which one is showing, now and whenever the box changes size or a font arrives.
 */
export function setHint(box, full, short = full, onFit) {
  if (!watcher) {
    watcher = new ResizeObserver((entries) => { for (const e of entries) placeHint(e.target); });
    document.fonts?.addEventListener?.("loadingdone", () => { for (const b of hinted.keys()) placeHint(b); });
  }
  if (!hinted.has(box)) watcher.observe(box);
  hinted.set(box, { full, short, onFit });
  placeHint(box);
}

// ---------- toast ----------

let toastTimer = 0;
export function toast(text) {
  let t = $("#toast");
  if (!t) {
    t = el("div", "toast");
    t.id = "toast";
    t.setAttribute("role", "status");
    document.body.append(t);
  }
  t.textContent = text;
  t.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("show"), 3200);
}

// ---------- share as image (drawn here, nothing uploaded) ----------

const DMARK = ["M0 0H20V80H60V100H0Z", "M28 0H64L88 24V76L68 96V20H28Z", "M35 41H53V59H35Z"];

export function plainText(md) {
  return String(md || "")
    .replace(/```[\s\S]*?```/g, (m) => m.replace(/```\w*\n?/g, ""))
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^\s*[-*+]\s+/gm, "• ")
    .replace(/(\*\*|__|\*|_|~~)(.+?)\1/g, "$2")
    .trim();
}

function wrap(g, text, maxW) {
  const lines = [];
  for (const para of text.split(/\n+/)) {
    const words = para.split(/\s+/).filter(Boolean);
    let line = "";
    for (const w of words) {
      const test = line ? line + " " + w : w;
      if (g.measureText(test).width > maxW && line) { lines.push(line); line = w; } else line = test;
    }
    lines.push(line);
    lines.push("");
  }
  while (lines.length && lines[lines.length - 1] === "") lines.pop();
  return lines;
}

function drawMark(g, x, y, h, color) {
  g.save();
  g.translate(x, y);
  g.scale(h / 100, h / 100);
  g.translate(24.93, 0);
  g.transform(1, 0, Math.tan((-14 * Math.PI) / 180), 1, 0, 0);
  g.fillStyle = color;
  for (const d of DMARK) g.fill(new Path2D(d));
  g.restore();
}

/** Draws a 1080x1350 Domi card for a question + answer. Returns a canvas. */
export async function drawShareCard(question, answer, { study = false } = {}) {
  try { await document.fonts.ready; } catch { /* fine */ }
  const W = 1080;
  const H = 1350;
  const c = document.createElement("canvas");
  c.width = W;
  c.height = H;
  const g = c.getContext("2d");
  g.fillStyle = "#05070a";
  g.fillRect(0, 0, W, H);
  const glow = (x, y, r, col) => {
    const gr = g.createRadialGradient(x, y, 0, x, y, r);
    gr.addColorStop(0, col);
    gr.addColorStop(1, "rgba(5,7,10,0)");
    g.fillStyle = gr;
    g.fillRect(0, 0, W, H);
  };
  glow(220, -60, 620, study ? "rgba(25,198,192,.55)" : "rgba(0,176,112,.55)");
  glow(900, 40, 560, "rgba(15,167,168,.38)");
  glow(540, 1500, 700, "rgba(0,176,112,.22)");
  drawMark(g, 72, 72, 54, "#00B070");
  g.fillStyle = "#f2f5f7";
  g.font = "700 30px 'Inter Tight', system-ui, sans-serif";
  g.letterSpacing = "7px";
  g.fillText(study ? "DOMI STUDY" : "DOMI", 160, 112);
  g.letterSpacing = "0px";
  // question
  g.font = "500 34px Inter, system-ui, sans-serif";
  g.fillStyle = "#b4bec8";
  const q = wrap(g, plainText(question).slice(0, 220), W - 144).slice(0, 3);
  let y = 220;
  for (const line of q) { g.fillText(line, 72, y); y += 46; }
  y += 18;
  g.fillStyle = "rgba(47,211,148,.75)";
  g.fillRect(72, y, 64, 4);
  y += 64;
  // answer
  g.font = "500 40px Inter, system-ui, sans-serif";
  g.fillStyle = "#f2f5f7";
  const maxLines = Math.floor((H - 170 - y) / 56);
  let a = wrap(g, plainText(answer), W - 144);
  if (a.length > maxLines) { a = a.slice(0, maxLines); a[a.length - 1] = a[a.length - 1].replace(/\s*\S*$/, "") + " …"; }
  for (const line of a) { g.fillText(line, 72, y); y += 56; }
  // footer
  g.fillStyle = "rgba(255,255,255,.12)";
  g.fillRect(72, H - 130, W - 144, 2);
  g.font = "600 30px 'Inter Tight', system-ui, sans-serif";
  g.fillStyle = "#2FD394";
  g.fillText(study ? "domi.dominares.org/study" : "domi.dominares.org", 72, H - 72);
  g.font = "500 26px Inter, system-ui, sans-serif";
  g.fillStyle = "#8b96a3";
  const made = "Made by Dominares";
  g.fillText(made, W - 72 - g.measureText(made).width, H - 72);
  return c;
}

/** Opens the share sheet (or a preview with Save) for a question + answer card. */
export async function shareCard(question, answer, opts) {
  const canvas = await drawShareCard(question, answer, opts);
  const blob = await new Promise((r) => canvas.toBlob(r, "image/png"));
  if (!blob) return toast("Couldn't draw the card.");
  const file = new File([blob], "domi-answer.png", { type: "image/png" });
  const url = URL.createObjectURL(blob);
  const dlg = el("dialog", "sheet");
  dlg.innerHTML = '<div class="sheet-in"><div class="sheet-head"><b>Share this answer</b><button type="button" class="icon-btn" aria-label="Close"></button></div><img alt="Your answer as a picture"><div class="sheet-acts"></div><p class="fine">Drawn on your device. Nothing was uploaded.</p></div>';
  dlg.querySelector(".icon-btn").innerHTML = ICON.x;
  dlg.querySelector("img").src = url;
  const acts = dlg.querySelector(".sheet-acts");
  const save = el("a", "btn btn-light", `${ICON.save}<span>Save image</span>`);
  save.href = url;
  save.download = "domi-answer.png";
  acts.append(save);
  if (navigator.canShare?.({ files: [file] })) {
    const sh = el("button", "btn btn-ghost", `${ICON.share}<span>Share</span>`);
    sh.type = "button";
    sh.addEventListener("click", () => navigator.share({ files: [file], title: "Domi" }).catch(() => {}));
    acts.append(sh);
  }
  const close = () => { dlg.close(); dlg.remove(); URL.revokeObjectURL(url); };
  dlg.querySelector(".icon-btn").addEventListener("click", close);
  dlg.addEventListener("cancel", close);
  dlg.addEventListener("click", (e) => { if (e.target === dlg) close(); });
  document.body.append(dlg);
  dlg.showModal();
}

// ---------- report this answer ----------
// One tap on Report opens a small form: a reason from a short list and an optional note. Sending it posts that
// one turn to /api/report: Domi's answer and the question it answered or, for a picture, the words it was drawn
// from and the picture's SHA-256 (never the picture). Nothing else of the conversation leaves the tab. The form
// is made here, so an earlier build's page that gets this script has it too.

const SUPPORT = "support@dominares.org";
export const REPORT_REASONS = [
  ["sexual", "Sexual content"],
  ["violent", "Violent or dangerous"],
  ["hate", "Hate or harassment"],
  ["wrong", "Wrong or misleading"],
  ["other", "Something else"],
];
export const REPORT_NOTE_MAX = 500;

/** SHA-256 (hex) of the bytes of a picture given as a data: URL; "" when it cannot be worked out here. */
export async function pictureHash(src) {
  try {
    const bin = atob(String(src).split(",")[1] || "");
    if (!bin) return "";
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const d = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    return [...d].map((b) => b.toString(16).padStart(2, "0")).join("");
  } catch {
    return "";
  }
}

/** What is posted for a report: only that turn. `r`: { kind, page, question, answer, image? } plus the form's reason and note. A picture's report carries no question and no answer. */
export async function reportBody(r, reason, note) {
  const body = { kind: r.kind === "picture" ? "picture" : "answer", page: r.page === "study" ? "study" : "chat", reason, note: String(note || "").trim() };
  if (body.kind === "picture") {
    body.hash = r.image?.src ? await pictureHash(r.image.src) : "";
    body.prompt = String(r.image?.prompt || r.image?.alt || r.question || "");
    // Domi's line next to the picture ("Fresh off the easel.") is not sent: the form names the words, the fingerprint and the note.
  } else {
    body.question = String(r.question || "");
    body.answer = String(r.answer || "");
  }
  return body;
}

/** A mail to support with the same report, for when it could not be saved. Kept short: it has to fit in a link. */
function reportMail(body) {
  const lines = [`Reason: ${REPORT_REASONS.find(([id]) => id === body.reason)?.[1] || body.reason}`];
  if (body.note) lines.push(`Note: ${body.note}`);
  if (body.kind === "picture") lines.push(`Picture drawn from: ${body.prompt.slice(0, 400)}`, `Picture SHA-256: ${body.hash || "unknown"}`);
  else lines.push(`Question: ${body.question.slice(0, 300)}`, "", `Domi's answer: ${body.answer.slice(0, 900)}${body.answer.length > 900 ? " …" : ""}`);
  return `mailto:${SUPPORT}?subject=${encodeURIComponent(`Domi report: ${body.kind === "picture" ? "a picture" : "an answer"}`)}&body=${encodeURIComponent(lines.join("\n"))}`;
}

/** Opens the report form for one turn. `onDone()` is called once the report was saved. */
export function openReport(report, onDone) {
  const picture = report.kind === "picture";
  const what = picture ? "picture" : "answer";
  const dlg = el("dialog", "sheet");
  dlg.setAttribute("aria-labelledby", "rpTitle");
  dlg.innerHTML = `<form class="sheet-in report" novalidate>
    <div class="sheet-head"><b id="rpTitle">Report this ${what}</b><button type="button" class="icon-btn" data-close aria-label="Close"></button></div>
    <fieldset class="rp-reasons"><legend>What's wrong with it?</legend>${REPORT_REASONS.map(([id, label]) => `<label class="rp-reason"><input type="radio" name="reason" value="${id}"><span>${label}</span></label>`).join("")}</fieldset>
    <label class="rp-note"><span>Anything to add? (optional)</span><textarea name="note" rows="3" maxlength="${REPORT_NOTE_MAX}" autocomplete="off"></textarea></label>
    <p class="rp-count" aria-hidden="true">0 / ${REPORT_NOTE_MAX}</p>
    <p class="fine rp-what">${picture
    ? "This sends Dominares the words this picture was drawn from, a fingerprint of the picture (not the picture itself) and your note."
    : "This sends Dominares this answer, the question it answered and your note."} Nothing else from your chat. Reports are kept for up to 30 days. <a href="/privacy#reports">Privacy</a></p>
    <p class="rp-err" role="alert" hidden></p>
    <div class="sheet-acts"><button class="btn btn-light" type="submit" disabled>Send report</button><button class="btn btn-ghost" type="button" data-close>Cancel</button></div>
  </form>`;
  const form = dlg.querySelector("form");
  const send = form.querySelector("[type=submit]");
  const note = form.querySelector("textarea");
  const err = form.querySelector(".rp-err");
  dlg.querySelector(".icon-btn").innerHTML = ICON.x;
  const close = () => { dlg.close(); dlg.remove(); };
  dlg.addEventListener("click", (e) => { if (e.target === dlg || e.target.closest("[data-close]")) close(); });
  dlg.addEventListener("cancel", (e) => { e.preventDefault(); close(); });
  form.addEventListener("change", () => { send.disabled = !form.querySelector("input[name=reason]:checked"); });
  note.addEventListener("input", () => { form.querySelector(".rp-count").textContent = `${Array.from(note.value).length} / ${REPORT_NOTE_MAX}`; });
  let sending = false;
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const reason = form.querySelector("input[name=reason]:checked")?.value;
    if (!reason || sending) return;
    sending = true;
    send.disabled = true;
    send.textContent = "Sending…";
    err.hidden = true;
    let body = null;
    let message = `I couldn't send your report. Check your connection and try again, or email it to ${SUPPORT}.`;
    let ok = false;
    try {
      body = await reportBody(report, reason, Array.from(note.value).slice(0, REPORT_NOTE_MAX).join(""));
      const res = await fetch("/api/report", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const j = await res.json().catch(() => ({}));
      ok = res.ok && j.ok === true;
      if (!ok && j.error?.message) message = j.error.message;
    } catch { /* offline: the message above */ }
    sending = false;
    if (!ok) {
      err.textContent = message + " ";
      if (body) {
        const mail = el("a");
        mail.href = reportMail(body);
        mail.textContent = "Email it instead";
        err.append(mail);
      }
      err.hidden = false;
      send.disabled = false;
      send.textContent = "Send report";
      return;
    }
    onDone?.();
    form.innerHTML = `<div class="sheet-head"><b id="rpTitle">Thanks. Your report was sent.</b><button type="button" class="icon-btn" data-close aria-label="Close"></button></div>
      <p class="rp-thanks">A person at Dominares reads every report. It is deleted after 30 days.</p>
      <div class="sheet-acts"><button class="btn btn-light" type="button" data-close>Done</button></div>`;
    form.classList.add("sent");
    form.querySelector(".icon-btn").innerHTML = ICON.x;
    form.querySelector(".btn").focus();
  });
  document.body.append(dlg);
  dlg.showModal();
  return dlg;
}

/** The Report button under an answer or a picture. `getReport()` gives { kind, page, question, answer, image? }. */
export function reportButton(getReport, { done = false, onDone } = {}) {
  const b = el("button", "act report-btn", `${ICON.flag}<span>Report</span>`);
  b.type = "button";
  const mark = () => { b.disabled = true; b.querySelector("span").textContent = "Reported"; b.title = "You reported this"; b.setAttribute("aria-label", "You reported this"); };
  const what = () => (getReport().kind === "picture" ? "Report this picture" : "Report this answer");
  b.title = what();
  b.setAttribute("aria-label", what());
  if (done) mark();
  b.addEventListener("click", () => openReport(getReport(), () => { mark(); onDone?.(); }));
  return b;
}

export function copyButton(getText) {
  const copy = el("button", "act", `${ICON.copy}<span>Copy</span>`);
  copy.type = "button";
  copy.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(getText());
      copy.querySelector("span").textContent = "Copied";
      setTimeout(() => { copy.querySelector("span").textContent = "Copy"; }, 1400);
    } catch { /* clipboard blocked */ }
  });
  return copy;
}

export function download(name, text, type = "text/plain") {
  const url = URL.createObjectURL(new Blob([text], { type: `${type};charset=utf-8` }));
  const a = el("a");
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
