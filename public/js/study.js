// Domi Study (/study): tutor, explain it, quiz me, flashcards, essay coach, math steps,
// cite it and a study timer. Everything lives in this tab only.
import { renderMarkdown, escapeHtml } from "./markdown.js";
import {
  $, el, ICON, streamChat, renderSources, downscalePhoto, readDocument, DOC_ACCEPT,
  speakButton, copyButton, canRecord, record, transcribe, toast, shareCard, download, setHint, reportButton,
} from "./ui.js";
import { csvRows } from "./csv.js";
import { sendOnEnter } from "./sendkey.js";

const GRADES = ["6th grade", "7th grade", "8th grade", "9th grade", "10th grade", "11th grade", "12th grade", "College"];
const KEY = "domi.study.v1";

// `hint` is the box's hint where it fits on one line; on a phone the box shows `short` (the intro and the
// starters above it say the rest). Keep every `short` under 100 px in the box's font, the room at 320 px wide.
const MODES = {
  tutor: {
    title: "Tutor",
    intro: "Tell me the problem or topic. I'll guide you with hints and questions so you figure it out. Stuck? Hit Just show me.",
    hint: "What are you working on?",
    short: "Ask away",
    starters: ["Help me understand how to find the slope of a line", "Why did the Roman Empire fall?", "How do I balance a chemical equation?"],
  },
  explain: {
    title: "Explain it",
    intro: "Name anything and pick your level. I'll explain it like a good teacher would, with an everyday example.",
    hint: "What should I explain?",
    short: "Any topic",
    starters: ["Photosynthesis", "How vaccines work", "Supply and demand"],
  },
  essay: {
    title: "Essay coach",
    intro: "Paste your draft (or your thesis). I'll score it on a simple rubric and give you the top fixes. I coach; you write.",
    hint: "Paste your essay or thesis here",
    short: "Paste a draft",
    starters: ["Is this a strong thesis? Social media does more harm than good for teens."],
  },
  math: {
    title: "Math steps",
    intro: "Type a problem or snap a photo of it. I'll solve it step by step and check every number with a calculator.",
    hint: "e.g. Solve 3x + 7 = 22, or add a photo",
    short: "Any problem",
    starters: ["Solve 2x² − 8x + 6 = 0", "A shirt is $24 after a 20% discount. What was the original price?", "What is 15% of 240?"],
  },
};

const s = load();
function load() {
  try {
    const v = JSON.parse(sessionStorage.getItem(KEY) || "null");
    if (v && v.threads) return v;
  } catch { /* fresh */ }
  return { tab: "tutor", grade: 2, threads: { tutor: [], explain: [], essay: [], math: [] } };
}
function save() {
  // The tab's storage keeps the text of the work. A photo the student added stays in this page's memory only,
  // so a reload, or a browser that restores its tabs from disk, can't bring it back.
  const threads = Object.fromEntries(Object.entries(s.threads).map(([k, list]) => [k, (Array.isArray(list) ? list : []).map((m) => (m && m.photo ? { ...m, photo: null, hadPhoto: true } : m))]));
  try { sessionStorage.setItem(KEY, JSON.stringify({ ...s, threads })); } catch { /* full: fine */ }
}

// ---------- tabs ----------

const tabs = [...document.querySelectorAll("#tabs [data-tab]")];
const panels = { chat: $("#p-chat"), make: $("#p-make"), cite: $("#p-cite"), timer: $("#p-timer") };

function showTab(tab) {
  s.tab = tab;
  save();
  for (const t of tabs) t.setAttribute("aria-selected", String(t.dataset.tab === tab));
  const which = MODES[tab] ? "chat" : tab === "quiz" || tab === "cards" ? "make" : tab;
  for (const [k, p] of Object.entries(panels)) p.hidden = k !== which;
  if (which === "chat") setupChat(tab);
  if (which === "make") setupMake(tab);
}
tabs.forEach((t) => t.addEventListener("click", () => showTab(t.dataset.tab)));

// ---------- grade sliders (shared) ----------

const gradeInputs = [$("#grade"), ...document.querySelectorAll(".grade2")];
const gradeOuts = [$("#gradeOut"), ...document.querySelectorAll(".gradeOut2")];
function setGrade(v) {
  s.grade = Math.max(0, Math.min(7, Number(v) || 0));
  for (const i of gradeInputs) i.value = String(s.grade);
  for (const o of gradeOuts) o.textContent = GRADES[s.grade];
  save();
}
gradeInputs.forEach((i) => i.addEventListener("input", () => setGrade(i.value)));
setGrade(s.grade);

// ---------- chat tools ----------

const thread = $("#sThread");
const sForm = $("#sAsk");
const sq = $("#sq");
const sSend = $("#sSend");
const starters = $("#starters");
const showMe = $("#showMe");
const sAttach = $("#sAttach");
let mode = "tutor";
let busy = null;
let pendingPhoto = null;

function setupChat(tab) {
  mode = tab;
  const m = MODES[tab];
  $("#chatTitle").textContent = m.title;
  $("#chatIntro").textContent = m.intro;
  setHint(sq, m.hint, m.short);
  $("#gradeBox").hidden = tab === "essay";
  renderThread();
}

function renderThread() {
  const msgs = s.threads[mode];
  thread.replaceChildren();
  msgs.forEach((m, i) => thread.append(m.role === "user" ? userBubble(m) : botTurn(m, i).turn));
  thread.hidden = !msgs.length;
  starters.replaceChildren();
  if (!msgs.length) {
    for (const t of MODES[mode].starters) {
      const b = el("button", "chip");
      b.type = "button";
      b.textContent = t;
      b.addEventListener("click", () => ask(t));
      starters.append(b);
    }
  }
  starters.hidden = !!msgs.length;
  showMe.hidden = !(mode === "tutor" && msgs.some((m) => m.role === "assistant" && !m.error));
}

function userBubble(m) {
  const w = el("div", "me-wrap");
  if (m.photo) { const im = el("img", "me-photo"); im.src = m.photo; im.alt = "Your photo"; w.append(im); }
  else if (m.hadPhoto) w.append(el("div", "me-tag", "Photo (not kept in this tab)"));
  const n = el("div", "me");
  n.textContent = m.content;
  w.append(n);
  return w;
}

function botTurn(msg, index) {
  const turn = el("article", "turn");
  turn.innerHTML = '<div class="av" aria-hidden="true"><svg viewBox="0 0 113 100"><use href="#dmark"/></svg></div>';
  const b = el("div", "body");
  const who = el("div", "who");
  who.textContent = "Domi Study";
  const status = el("div", "status");
  status.hidden = true;
  status.innerHTML = '<span class="dots"><i></i><i></i><i></i></span><span class="st"></span>';
  const md = el("div", "md");
  const sources = el("div", "sources");
  sources.hidden = true;
  const acts = el("div", "acts");
  acts.hidden = true;
  b.append(who, status, md, sources, acts);
  turn.append(b);
  const v = { turn, status, md, sources, acts };
  if (msg) fill(v, msg, index);
  return v;
}

function fill(v, msg, index) {
  v.md.innerHTML = renderMarkdown(msg.content || "");
  v.md.classList.toggle("err", !!msg.error);
  renderSources(v.sources, msg.sources);
  v.acts.replaceChildren();
  if (!msg.error) {
    v.acts.append(speakButton(() => msg.content), copyButton(() => msg.content));
    const sh = el("button", "act", `${ICON.share}<span>Share</span>`);
    sh.type = "button";
    const q = s.threads[mode][index - 1]?.content || "";
    sh.addEventListener("click", () => shareCard(q, msg.content, { study: true }));
    v.acts.append(sh);
    v.acts.append(reportButton(() => ({ kind: "answer", page: "study", question: q, answer: msg.content }), { done: !!msg.reported, onDone: () => { msg.reported = true; save(); } }));
  }
  v.acts.hidden = !v.acts.children.length;
}

async function ask(text, { reveal = false } = {}) {
  text = String(text || "").trim();
  if (busy || (!text && !pendingPhoto)) return;
  if (!text) text = mode === "math" ? "Solve the problem in this photo." : "Help me with this.";
  const msgs = s.threads[mode];
  const um = { role: "user", content: text };
  if (pendingPhoto) um.photo = pendingPhoto;
  msgs.push(um);
  const photo = pendingPhoto;
  pendingPhoto = null;
  renderAttach();
  save();
  renderThread();
  const msg = { role: "assistant", content: "", sources: [] };
  const v = botTurn(null, msgs.length);
  thread.append(v.turn);
  v.status.hidden = false;
  v.status.querySelector(".st").textContent = "Thinking…";
  v.md.classList.add("cursor");
  v.turn.scrollIntoView({ block: "nearest" });
  busy = new AbortController();
  sSend.classList.add("stop");
  let raf = 0;
  const body = {
    mode: "study",
    skill: mode,
    grade: s.grade,
    reveal,
    messages: msgs.filter((m) => !m.error && m.content).map((m) => ({ role: m.role, content: m.content })),
    tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
  };
  if (photo) body.photo = photo;
  try {
    await streamChat(body, msg, {
      onPaint: () => {
        v.status.hidden = true;
        if (!raf) raf = requestAnimationFrame(() => { raf = 0; v.md.innerHTML = renderMarkdown(msg.content); });
      },
      onStatus: (t) => { v.status.hidden = false; v.status.querySelector(".st").textContent = t; },
      onSources: (x) => renderSources(v.sources, x),
    }, busy.signal);
  } catch (e) {
    if (e?.name !== "AbortError" && !msg.content) { msg.content = "I couldn't connect just now. Try again?"; msg.error = true; }
  } finally {
    if (raf) cancelAnimationFrame(raf);
    busy = null;
    sSend.classList.remove("stop");
  }
  if (!msg.content) { msg.content = "Hmm, I came up empty. Try again?"; msg.error = true; }
  msgs.push(msg);
  save();
  renderThread();
  thread.lastElementChild?.scrollIntoView({ block: "nearest" });
}

function renderAttach() {
  sAttach.replaceChildren();
  if (pendingPhoto) {
    const p = el("span", "pill photo");
    const im = el("img");
    im.src = pendingPhoto;
    im.alt = "Photo to send";
    const x = el("button", "pill-x", ICON.x);
    x.type = "button";
    x.setAttribute("aria-label", "Remove photo");
    x.addEventListener("click", () => { pendingPhoto = null; renderAttach(); });
    p.append(im, el("span", "", "Photo"), x);
    sAttach.append(p);
  }
  sAttach.hidden = !sAttach.children.length;
}

sForm.addEventListener("submit", (e) => {
  e.preventDefault();
  if (busy) { busy.abort(); return; }
  const t = sq.value;
  sq.value = "";
  sq.style.height = "auto";
  ask(t);
});
sendOnEnter(sq, () => { if (!busy) sForm.requestSubmit(); });
sq.enterKeyHint = "send"; // the page says so too; an earlier build's page, still open with this script, did not
sq.addEventListener("input", () => { sq.style.height = "auto"; sq.style.height = Math.min(sq.scrollHeight, 240) + "px"; });
showMe.addEventListener("click", () => ask("Just show me the full worked answer.", { reveal: true }));
$("#sNew").addEventListener("click", () => { s.threads[mode] = []; save(); renderThread(); sq.focus(); });
$("#sPhoto").addEventListener("click", () => $("#sPhotoIn").click());
$("#sPhotoIn").addEventListener("change", async (e) => {
  const f = e.target.files?.[0];
  e.target.value = "";
  if (!f) return;
  try { pendingPhoto = await downscalePhoto(f); renderAttach(); sq.focus(); } catch (err) { toast(err.message); }
});
const sMic = $("#sMic");
let rec = null;
sMic.addEventListener("click", async () => {
  if (rec) return rec.stop();
  if (!canRecord()) return toast("This browser can't record audio.");
  try { rec = await record({ autoStop: true, maxMs: 60000 }); } catch { return toast("I need microphone permission to listen."); }
  sMic.classList.add("rec");
  const blob = await rec.done;
  rec = null;
  sMic.classList.remove("rec");
  if (!blob) return;
  try { const { text } = await transcribe(blob); if (text) { sq.value = (sq.value ? sq.value + " " : "") + text; sq.focus(); } } catch (err) { toast(err.message); }
});
if (!canRecord()) sMic.hidden = true;

// ---------- quiz + flashcards ----------

setHint($("#mTopic"), "e.g. photosynthesis, the French Revolution, quadratic equations", "e.g. photosynthesis");

const mOut = $("#mOut");
const mAttach = $("#mAttach");
const src = { photo: null, doc: null };
let makeKind = "quiz";

function setupMake(tab) {
  makeKind = tab === "cards" ? "flashcards" : "quiz";
  $("#makeTitle").textContent = makeKind === "quiz" ? "Quiz me" : "Flashcards";
  $("#makeIntro").textContent = makeKind === "quiz"
    ? "Give me a topic, paste your notes, or add a photo or document. I'll ask, check your answers, explain, and keep score."
    : "Give me a topic, paste your notes, or add a photo or document. I'll make a deck you can flip, mark and export.";
  $("#mGo").textContent = makeKind === "quiz" ? "Make my quiz" : "Make my deck";
  const count = $("#mCount");
  count.innerHTML = makeKind === "quiz" ? "<option>5</option><option selected>8</option><option>10</option>" : "<option>8</option><option selected>12</option><option>20</option>";
  mOut.replaceChildren();
}

function renderSrc() {
  mAttach.replaceChildren();
  const mk = (label, onX, img) => {
    const p = el("span", "pill" + (img ? " photo" : ""));
    if (img) { const im = el("img"); im.src = img; im.alt = ""; p.append(im); }
    const t = el("span");
    t.textContent = label;
    const x = el("button", "pill-x", ICON.x);
    x.type = "button";
    x.setAttribute("aria-label", "Remove");
    x.addEventListener("click", onX);
    p.append(t, x);
    mAttach.append(p);
  };
  if (src.photo) mk("Photo of notes", () => { src.photo = null; renderSrc(); }, src.photo);
  if (src.doc) mk(src.doc.name, () => { src.doc = null; renderSrc(); });
  mAttach.hidden = !mAttach.children.length;
}

$("#mPhotoBtn").addEventListener("click", () => $("#mPhotoIn").click());
$("#mDocBtn").addEventListener("click", () => $("#mDocIn").click());
$("#mDocIn").accept = DOC_ACCEPT;
$("#mPhotoIn").addEventListener("change", async (e) => {
  const f = e.target.files?.[0];
  e.target.value = "";
  if (!f) return;
  try { src.photo = await downscalePhoto(f); renderSrc(); } catch (err) { toast(err.message); }
});
$("#mDocIn").addEventListener("change", async (e) => {
  const f = e.target.files?.[0];
  e.target.value = "";
  if (!f) return;
  toast(`Reading ${f.name}…`);
  try { const d = await readDocument(f); src.doc = { name: d.name, text: d.text }; renderSrc(); } catch (err) { toast(err.message); }
});

$("#makeForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const topic = $("#mTopic").value.trim();
  const notes = $("#mNotes").value.trim();
  if (!topic && !notes && !src.photo && !src.doc) return toast("Give me a topic, notes, a photo or a document first.");
  const go = $("#mGo");
  go.disabled = true;
  mOut.replaceChildren(loading(makeKind === "quiz" ? "Writing your quiz…" : "Making your deck…"));
  try {
    const res = await fetch("/api/study", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ kind: makeKind, topic, notes, photo: src.photo || undefined, doc: src.doc || undefined, count: Number($("#mCount").value), grade: s.grade }),
    });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(j.error?.message || "Something went wrong. Try again?");
    if (j.kind === "quiz") runQuiz(j);
    else runCards(j);
    mOut.append(setReport(j, topic || (notes ? "my notes" : src.doc ? src.doc.name : "a photo of my notes")));
  } catch (err) {
    const p = el("div", "card-msg");
    p.innerHTML = renderMarkdown(err.message);
    mOut.replaceChildren(p);
  } finally {
    go.disabled = false;
  }
});

/** The Report line under a quiz or a deck Domi wrote: the set as text, and what it was asked for. */
function setReport(set, asked) {
  const text = set.kind === "quiz"
    ? [set.title, ...set.questions.map((q, i) => `${i + 1}. ${q.q}\n${q.choices.map((c, k) => `   ${"ABCD"[k]}. ${c}`).join("\n")}\n   Answer: ${"ABCD"[q.answer]}${q.why ? `. ${q.why}` : ""}`)].join("\n")
    : [set.title, ...set.cards.map((c) => `${c.front}: ${c.back}`)].join("\n");
  const row = el("div", "acts set-report");
  row.append(reportButton(() => ({ kind: "answer", page: "study", question: `${set.kind === "quiz" ? "Quiz" : "Flashcards"} on: ${asked}`, answer: text })));
  return row;
}

function loading(text) {
  const d = el("div", "status");
  d.innerHTML = '<span class="dots"><i></i><i></i><i></i></span><span class="st"></span>';
  d.querySelector(".st").textContent = text;
  return d;
}

function runQuiz(quiz) {
  let i = 0;
  let score = 0;
  const card = el("div", "qz");
  mOut.replaceChildren(card);
  const draw = () => {
    card.replaceChildren();
    if (i >= quiz.questions.length) {
      const pct = Math.round((score / quiz.questions.length) * 100);
      card.innerHTML = `<p class="qz-kick">${escapeHtml(quiz.title)}</p><p class="qz-score">${score} / ${quiz.questions.length}</p><p class="qz-msg">${pct === 100 ? "Perfect score. You've got this one down." : pct >= 70 ? "Nice work! Review the ones you missed and you're set." : "Good start. Go over the explanations, then try again."}</p>`;
      const row = el("div", "m-row center");
      const again = el("button", "btn btn-light", "Try again");
      again.type = "button";
      again.addEventListener("click", () => { i = 0; score = 0; draw(); });
      const fresh = el("button", "btn btn-ghost", "New quiz");
      fresh.type = "button";
      fresh.addEventListener("click", () => { mOut.replaceChildren(); $("#mTopic").focus(); });
      row.append(again, fresh);
      card.append(row);
      return;
    }
    const q = quiz.questions[i];
    const head = el("div", "qz-head");
    head.innerHTML = `<span>${escapeHtml(quiz.title)}</span><span>Question ${i + 1} of ${quiz.questions.length} · Score ${score}</span>`;
    const bar = el("div", "qz-bar");
    const fillBar = el("i");
    fillBar.style.width = `${(i / quiz.questions.length) * 100}%`;
    bar.append(fillBar);
    const qq = el("p", "qz-q");
    qq.textContent = q.q;
    const opts = el("div", "qz-opts");
    const why = el("div", "qz-why");
    why.hidden = true;
    const next = el("button", "btn btn-light", i + 1 < quiz.questions.length ? "Next question" : "See my score");
    next.type = "button";
    next.hidden = true;
    next.addEventListener("click", () => { i += 1; draw(); });
    q.choices.forEach((c, k) => {
      const b = el("button", "qz-opt");
      b.type = "button";
      b.innerHTML = `<b>${"ABCD"[k]}</b><span></span>`;
      b.querySelector("span").textContent = c;
      b.addEventListener("click", () => {
        if (!why.hidden) return;
        const right = k === q.answer;
        if (right) score += 1;
        opts.querySelectorAll(".qz-opt").forEach((o, n) => { o.classList.add(n === q.answer ? "right" : n === k ? "wrong" : "dim"); o.disabled = true; });
        why.innerHTML = `<p class="${right ? "ok" : "no"}">${right ? "Correct!" : `Not quite. The answer is ${"ABCD"[q.answer]}.`}</p>`;
        if (q.why) { const p = el("p"); p.textContent = q.why; why.append(p); }
        why.hidden = false;
        next.hidden = false;
        head.lastElementChild.textContent = `Question ${i + 1} of ${quiz.questions.length} · Score ${score}`;
        next.focus();
      });
      opts.append(b);
    });
    card.append(head, bar, qq, opts, why, next);
  };
  draw();
}

function runCards(deck) {
  let i = 0;
  const known = new Set();
  const wrap = el("div", "fc");
  mOut.replaceChildren(wrap);
  const draw = () => {
    wrap.replaceChildren();
    const c = deck.cards[i];
    const head = el("div", "qz-head");
    head.innerHTML = `<span>${escapeHtml(deck.title)}</span><span>Card ${i + 1} of ${deck.cards.length} · Known ${known.size}</span>`;
    const card = el("button", "fc-card");
    card.type = "button";
    card.setAttribute("aria-label", "Flip card");
    card.innerHTML = '<span class="fc-face fc-front"><small>Front</small><b></b></span><span class="fc-face fc-back"><small>Back</small><b></b></span>';
    card.querySelector(".fc-front b").textContent = c.front;
    card.querySelector(".fc-back b").textContent = c.back;
    if (known.has(i)) card.classList.add("known");
    card.addEventListener("click", () => card.classList.toggle("flipped"));
    const hint = el("p", "fine center", "Tap the card (or press Space) to flip it.");
    const row = el("div", "m-row center");
    const prev = el("button", "btn btn-ghost", "‹ Back");
    prev.type = "button";
    prev.disabled = i === 0;
    prev.addEventListener("click", () => { i = Math.max(0, i - 1); draw(); });
    const learn = el("button", "btn btn-ghost", "Still learning");
    learn.type = "button";
    learn.addEventListener("click", () => { known.delete(i); i = (i + 1) % deck.cards.length; draw(); });
    const got = el("button", "btn btn-light", "I know it");
    got.type = "button";
    got.addEventListener("click", () => { known.add(i); i = (i + 1) % deck.cards.length; draw(); });
    row.append(prev, learn, got);
    const ex = el("div", "m-row center");
    const txt = el("button", "btn btn-ghost", "Export as text");
    txt.type = "button";
    txt.addEventListener("click", () => download("flashcards.txt", `${deck.title}\n\n` + deck.cards.map((x) => `${x.front}\n  ${x.back}`).join("\n\n")));
    const csv = el("button", "btn btn-ghost", "Export CSV");
    csv.type = "button";
    csv.addEventListener("click", () => download("flashcards.csv", csvRows(["front", "back"], deck.cards.map((x) => [x.front, x.back])), "text/csv"));
    ex.append(txt, csv);
    wrap.append(head, card, hint, row, ex);
  };
  draw();
  document.addEventListener("keydown", (e) => {
    if (e.key === " " && document.querySelector(".fc-card") && !/INPUT|TEXTAREA|BUTTON|SELECT/.test(document.activeElement?.tagName || "")) {
      e.preventDefault();
      document.querySelector(".fc-card").classList.toggle("flipped");
    }
  });
}

// ---------- cite it ----------

setHint($("#cIn"), "https://… or e.g. Photosynthesis", "https://… or a topic");

$("#citeForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const v = $("#cIn").value.trim();
  if (!v) return;
  const out = $("#cOut");
  out.replaceChildren(loading("Reading the page…"));
  const isUrl = /^https?:\/\//i.test(v);
  try {
    const res = await fetch("/api/cite", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(isUrl ? { url: v } : { wikipedia: v }) });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(j.error?.message || "I couldn't cite that one.");
    out.replaceChildren();
    const card = el("div", "cites");
    const head = el("p", "fine");
    head.textContent = `${j.title} · ${j.site}`;
    card.append(head);
    for (const [k, label] of [["mla", "MLA 9"], ["apa", "APA 7"], ["chicago", "Chicago"]]) {
      const row = el("div", "cite");
      const h = el("b");
      h.textContent = label;
      const t = el("p");
      // *Title* marks italics in the formats: render it as <em>.
      t.innerHTML = escapeHtml(j[k]).replace(/\*([^*]+)\*/g, "<em>$1</em>");
      row.append(h, t, copyButton(() => t.textContent));
      card.append(row);
    }
    if (j.note) { const n = el("p", "fine"); n.textContent = j.note; card.append(n); }
    out.append(card);
  } catch (err) {
    const p = el("div", "card-msg");
    p.textContent = err.message;
    out.replaceChildren(p);
  }
});

// ---------- study timer (client only) ----------

const T = { focus: 25 * 60, break: 5 * 60 };
const tm = { mode: "focus", left: T.focus, round: 1, running: false, timer: 0, endsAt: 0 };
const ring = $("#ring");
function tDraw() {
  const m = Math.floor(tm.left / 60);
  const sec = tm.left % 60;
  $("#tTime").textContent = `${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
  $("#tMode").textContent = tm.mode === "focus" ? "Focus" : "Break";
  $("#tRound").textContent = `Round ${tm.round}`;
  $("#tStart").textContent = tm.running ? "Pause" : tm.left === T[tm.mode] ? "Start" : "Resume";
  ring.style.setProperty("--p", String(1 - tm.left / T[tm.mode]));
  ring.classList.toggle("brk", tm.mode === "break");
  document.title = tm.running ? `${$("#tTime").textContent} · ${tm.mode === "focus" ? "Focus" : "Break"} · Domi Study` : "Domi Study · a patient AI tutor for students";
}
function chime() {
  try {
    const ac = new AudioContext();
    const o = ac.createOscillator();
    const g = ac.createGain();
    o.frequency.value = 660;
    g.gain.setValueAtTime(0.0001, ac.currentTime);
    g.gain.exponentialRampToValueAtTime(0.2, ac.currentTime + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, ac.currentTime + 0.8);
    o.connect(g).connect(ac.destination);
    o.start();
    o.stop(ac.currentTime + 0.85);
  } catch { /* no audio */ }
}
function tSwitch() {
  if (tm.mode === "focus") { tm.mode = "break"; }
  else { tm.mode = "focus"; tm.round += 1; }
  tm.left = T[tm.mode];
  tm.endsAt = Date.now() + tm.left * 1000;
}
function tTick() {
  tm.left = Math.max(0, Math.round((tm.endsAt - Date.now()) / 1000));
  if (tm.left === 0) { chime(); tSwitch(); toast(tm.mode === "break" ? "Nice focus! Take 5." : "Break's over. Back at it!"); }
  tDraw();
}
$("#tStart").addEventListener("click", () => {
  if (tm.running) { clearInterval(tm.timer); tm.running = false; }
  else { tm.endsAt = Date.now() + tm.left * 1000; tm.timer = setInterval(tTick, 500); tm.running = true; }
  tDraw();
});
$("#tSkip").addEventListener("click", () => { tSwitch(); tDraw(); });
$("#tReset").addEventListener("click", () => { clearInterval(tm.timer); Object.assign(tm, { mode: "focus", left: T.focus, round: 1, running: false }); tDraw(); });
tDraw();

// ---------- start ----------
const want = new URLSearchParams(location.search).get("tool");
showTab(want && tabs.some((t) => t.dataset.tab === want) ? want : s.tab || "tutor");
