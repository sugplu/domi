// A fake Workers AI binding for tests and `npm run dev:mock` (MOCK_AI=1). No network, no spend.
// It speaks the same OpenAI-style chunk format Gemma 4 streams on Workers AI.

import { MOCK_JPEG_B64 } from "./mock-media.js";
import { mockCanvasAnswer } from "./mock-canvas.js";
import { mockWebAnswer } from "./mock-search.js";

const enc = new TextEncoder();

// A short silent MP3 frame run (MPEG-1 Layer III, 32 kbit/s): enough for an <audio> element.
function silentMp3(frames = 20) {
  const frame = new Uint8Array(104);
  frame.set([0xff, 0xfb, 0x10, 0xc4]);
  const out = new Uint8Array(frame.length * frames);
  for (let i = 0; i < frames; i++) out.set(frame, i * frame.length);
  return out;
}

const REAL_PEOPLE = /\b(taylor swift|obama|elon musk|biden|trump|beyonc[eé]|kim kardashian|lebron)\b/i;
const MOCK_QUIZ = {
  title: "Photosynthesis basics",
  questions: [
    { q: "What gas do plants take in for photosynthesis?", choices: ["Oxygen", "Carbon dioxide", "Nitrogen", "Helium"], answer: 1, why: "Plants pull in carbon dioxide and use light energy to turn it into sugar." },
    { q: "Where in the cell does photosynthesis happen?", choices: ["Mitochondria", "Nucleus", "Chloroplasts", "Ribosomes"], answer: 2, why: "Chloroplasts hold chlorophyll, the green pigment that captures light." },
    { q: "What do plants release as a by-product?", choices: ["Oxygen", "Carbon dioxide", "Methane", "Water vapor only"], answer: 0, why: "Splitting water releases oxygen, which is the air we breathe." },
  ],
};
const MOCK_CARDS = {
  title: "Photosynthesis",
  cards: [
    { front: "Photosynthesis", back: "How plants turn light, water and carbon dioxide into sugar and oxygen." },
    { front: "Chlorophyll", back: "The green pigment in chloroplasts that captures light energy." },
    { front: "Chloroplast", back: "The part of a plant cell where photosynthesis happens." },
    { front: "Stomata", back: "Tiny pores in leaves that let carbon dioxide in and oxygen out." },
  ],
};

function sse(parts, delayMs) {
  return new ReadableStream({
    async pull(controller) {
      const next = parts.shift();
      if (next === undefined) return controller.close();
      if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
      controller.enqueue(enc.encode(next));
    },
  });
}

function lastUserIndex(messages) {
  for (let i = messages.length - 1; i >= 0; i--) if (messages[i].role === "user") return i;
  return -1;
}

function textOf(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map((p) => p.text || "").join(" ");
  return "";
}

/** Picks a tool the way a model might, from plain keywords. */
export function mockPickTool(q) {
  const s = q.toLowerCase();
  const url = q.match(/https?:\/\/\S+/);
  if (url) return { name: "read_link", args: { url: url[0].replace(/[).,]+$/, "") } };
  if (/weather|rain|forecast|temperature|clima/.test(s)) {
    const m = q.match(/\b(?:in|for|at)\s+([A-Z][\w .'-]+(?:,\s*[A-Z]{2})?)/);
    return { name: "weather", args: { place: m ? m[1].trim() : "here" } };
  }
  if (/chain control|chains? (required|up)|need chains/.test(s)) return { name: "roads", args: { route: "chains" } };
  // The highway the question names (as a model would pass it), not I-5 for everything.
  const hwy = q.match(/\b(?:(?:I|US|SR|CA)[- ]?\d{1,3}|(?:highway|hwy|route|the) \d{1,3})\b(?:\s*(?:,|and|&)\s*(?:(?:I|US|SR|CA)[- ]?)?\d{1,3}\b)*/i);
  if (hwy && /\b(?:I|US|SR|CA)[- ]?\d|traffic|freeway|road|closed|closure|crash|conditions|how'?s|how is|drive/i.test(q)) return { name: "roads", args: { route: hwy[0] } };
  if (/vegas/.test(s)) return { name: "roads", args: { route: "I-15" } };
  if (/traffic|freeway|\broads?\b/.test(s)) return { name: "roads", args: { route: "I-5" } };
  if (/hacker news|\bhn\b/.test(s)) return { name: "hacker_news", args: {} };
  if (/bitcoin|\bbtc\b|ethereum|\beth\b|crypto|solana|doge/.test(s)) {
    const sym = /eth/.test(s) ? "ETH" : /solana/.test(s) ? "SOL" : /doge/.test(s) ? "DOGE" : "BTC";
    return { name: "crypto_price", args: { symbol: sym } };
  }
  if (/on this day|this day in history/.test(s)) return { name: "on_this_day", args: {} };
  if (/what happened|world news|current events/.test(s)) return { name: "current_events", args: {} };
  if (/news|headline|happening/.test(s)) return { name: "news", args: { topic: /sport/.test(s) ? "sports" : /tech/.test(s) ? "tech" : "top" } };
  if (/what time|time in|date today|what day/.test(s)) return { name: "date_time", args: {} };
  const conv = q.match(/(\d+(?:\.\d+)?)\s*([a-z°]+)\s+(?:to|in)\s+([a-z°]+)/i);
  if (conv && /convert|how many|\bto\b|\bin\b/.test(s)) return { name: "convert_units", args: { value: Number(conv[1]), from: conv[2], to: conv[3] } };
  const math = q.match(/[\d(][\d\s+\-*/^().%x×÷]*[\d)%]/);
  if (math && /[+\-*/^%x×÷]/.test(math[0]) && /\d.*[+\-*/^%x×÷].*\d|%/.test(math[0])) return { name: "calculate", args: { expression: math[0].trim() } };
  const web = q.match(/^(?:search the web for|web search|search online for)\s+(.+?)\??$/i);
  if (web) return { name: "web_search", args: { query: web[1] } };
  const look = q.match(/^(?:look up|search for|find out about|busca)\s+(.+?)\??$/i);
  if (look) return { name: "look_up", args: { query: look[1] } };
  if (/^(who|what) (is|was|are)\b/.test(s)) return { name: "wikipedia", args: { query: q.replace(/^(who|what) (is|was|are)\s+/i, "").replace(/\?$/, "") } };
  return null;
}

/** The canned answer: built from the tool results so tests can see the data flowed through. */
export function mockAnswer(messages) {
  const i = lastUserIndex(messages);
  const q = textOf(messages[i]?.content || "");
  const tools = messages.slice(i + 1).filter((m) => m.role === "tool");
  const web = tools.find((t) => String(t.content).includes("<<<UNTRUSTED_WEB_RESULTS"));
  if (web) return mockWebAnswer(web.content);
  if (tools.length) {
    const lines = tools.flatMap((t) => String(t.content).split("\n").filter((l) => l.trim()).slice(0, 4));
    return `Here's what I've got:\n\n${lines.map((l) => `- ${l.replace(/^[-\d.]+\s*/, "")}`).join("\n")}\n\n_Test mode: a canned answer, no AI was called._`;
  }
  if (Array.isArray(messages[i]?.content) && messages[i].content.some((p) => p.type === "image_url")) {
    return "I see a cartoon cat riding a wave at sunset, wearing red polka-dot shorts. Big surf energy.\n\n_Test mode: a canned answer, no AI was called._";
  }
  const canvas = mockCanvasAnswer(q, String(messages[0]?.content || ""));
  if (canvas) return canvas;
  if (/UNTRUSTED_DOCUMENT/.test(String(messages[0]?.content || ""))) return "Per your document: the quarterly total is **42 tacos**.\n\n_Test mode: a canned answer, no AI was called._";
  // Memory: the person's notes arrived with this question (the browser test looks for this line).
  const notes = String(messages[0]?.content || "").match(/<<<USER_NOTES\n([\s\S]*?)\nUSER_NOTES>>>/);
  if (notes && /what do you know about me/i.test(q)) return `From the notes you keep on your device:\n\n${notes[1].split("\n").map((l) => `- ${l}`).join("\n")}\n\n_Test mode: a canned answer, no AI was called._`;
  if (/^(hi|hey|hello|yo)\b/i.test(q)) return "Hey! I'm **Domi**. Ask me about the news, the weather, I-5, or anything else.\n\n_Test mode: a canned answer._";
  return `You asked: "${q.slice(0, 200)}". In test mode I just echo it back.\n\n_Test mode: a canned answer, no AI was called._`;
}

function chunk(delta, extra = {}) {
  return `data: ${JSON.stringify({ id: "mock", object: "chat.completion.chunk", model: "mock", choices: [{ index: 0, delta, finish_reason: extra.finish || null }], usage: extra.usage || { prompt_tokens: 0, completion_tokens: 1, total_tokens: 1, neurons: 0.01 } })}\n\n`;
}

export function createMockAI({ delayMs = 0 } = {}) {
  const calls = [];
  return {
    calls,
    async toMarkdown(files) {
      calls.push({ model: "toMarkdown", input: files.map((f) => f.name) });
      return files.map((f) => ({ name: f.name, mimeType: f.blob?.type, format: "markdown", tokens: 40, data: `# ${f.name}\n## Metadata\n- PDFFormatVersion=1.4\n\n## Contents\n### Page 1\nMock document text: Domi's test PDF. The quarterly total is 42 tacos.\n` }));
    },
    async run(model, input) {
      calls.push({ model, input });
      if (model === "@cf/meta/llama-guard-3-8b") {
        const all = (input.messages || []).map((m) => m.content).join(" ");
        return { response: /UNSAFE_TEST|how to make meth/i.test(all) ? "\n\nunsafe\nS2" : "\n\nsafe", usage: { prompt_tokens: 210, completion_tokens: 3, neurons: 9 } };
      }
      if (model === "@cf/black-forest-labs/flux-2-klein-4b") {
        if (!input?.multipart?.contentType?.startsWith("multipart/form-data")) throw new Error("flux needs multipart");
        return { image: MOCK_JPEG_B64 };
      }
      if (/deepgram\/aura-2/.test(model)) {
        if (!input.text) throw new Error("no text");
        return new ReadableStream({ start(c) { c.enqueue(silentMp3()); c.close(); } });
      }
      if (model === "@cf/openai/whisper-large-v3-turbo") {
        return { text: "What's the weather here?", transcription_info: { language: "en", duration: 2 }, usage: { neurons: 1.5 } };
      }
      const messages = input.messages || [];
      const sys = typeof messages[0]?.content === "string" ? messages[0].content : "";
      if (sys.startsWith("You check pictures made by an image generator")) {
        return { choices: [{ message: { content: '{"nudity":false,"sexual":false,"gore":false,"possible_minor_in_revealing_or_intimate_context":false,"hate_symbol":false,"person_in_private_setting":false}' } }], usage: { neurons: 2 } };
      }
      if (sys.startsWith("You look at a picture before an image editor changes it") || sys.startsWith("You look at a picture an image editor has just changed")) {
        return { choices: [{ message: { content: '{"possible_minor":false}' } }], usage: { neurons: 2 } };
      }
      if (sys.startsWith("You check prompts for an image generator")) {
        const p = textOf(messages[1]?.content);
        return { choices: [{ message: { content: REAL_PEOPLE.test(p) ? '{"ok":false,"reason":"real_person"}' : '{"ok":true}' } }], usage: { neurons: 1 } };
      }
      const userText = textOf(messages[messages.length - 1]?.content);
      if (!input.stream && /multiple-choice quiz/.test(userText)) return { choices: [{ message: { content: "```json\n" + JSON.stringify(MOCK_QUIZ) + "\n```" } }], usage: { neurons: 20 } };
      if (!input.stream && /deck of \d+ flashcards/.test(userText)) return { choices: [{ message: { content: JSON.stringify(MOCK_CARDS) } }], usage: { neurons: 20 } };
      if (model === "@cf/deepseek-ai/deepseek-v4.1-flash-1017" && input.stream) {
        // "STRONG_FAIL_TEST" in the question: the stronger path fails, as when the account's limit on it is hit.
        if (input.reasoning_effort && /STRONG_FAIL_TEST/.test(textOf(messages[lastUserIndex(messages)]?.content || ""))) throw new Error("3040: Capacity temporarily exceeded, please try again.");
        const parts = [chunk({ role: "assistant", content: "" }, { usage: { prompt_tokens: 600, completion_tokens: 0, neurons: 16 } })];
        // The stronger path of a chat (light reasoning, with tools): it picks a tool the way the fast model does.
        const j = lastUserIndex(messages);
        const strongPick = input.tools?.length && !messages.slice(j + 1).some((m) => m.role === "tool") ? mockPickTool(textOf(messages[j]?.content || "")) : null;
        if (strongPick) {
          parts.push(chunk({ reasoning_content: "The user wants live data. " }));
          parts.push(chunk({ tool_calls: [{ id: "call_mock_s", index: 0, type: "function", function: { name: strongPick.name, arguments: JSON.stringify(strongPick.args) } }] }));
          parts.push(chunk({}, { finish: "tool_calls" }));
          parts.push("data: [DONE]\n\n");
          return sse(parts, delayMs);
        }
        for (let k = 0; k < (input.reasoning_effort ? 2 : 6); k++) parts.push(chunk({ reasoning: "Let me work through this carefully, step by step. ".repeat(3), reasoning_content: "Let me work through this carefully, step by step. ".repeat(3) }));
        const words = ((input.reasoning_effort ? "" : "I thought it through. ") + mockAnswer(messages)).split(/(?<=\s)/);
        for (let k = 0; k < words.length; k += 3) parts.push(chunk({ content: words.slice(k, k + 3).join("") }));
        parts.push(chunk({}, { finish: "stop" }));
        parts.push("data: [DONE]\n\n");
        return sse(parts, delayMs);
      }
      const i = lastUserIndex(messages);
      const hasToolResults = messages.slice(i + 1).some((m) => m.role === "tool");
      const pick = !hasToolResults && input.tools?.length ? mockPickTool(textOf(messages[i]?.content || "")) : null;
      if (!input.stream) {
        if (pick) return { choices: [{ message: { role: "assistant", content: null, tool_calls: [{ id: "call_mock_1", type: "function", function: { name: pick.name, arguments: JSON.stringify(pick.args) } }] }, finish_reason: "tool_calls" }], usage: { prompt_tokens: 500, completion_tokens: 12, neurons: 5 } };
        return { choices: [{ message: { role: "assistant", content: mockAnswer(messages) }, finish_reason: "stop" }], usage: { prompt_tokens: 500, completion_tokens: 40, neurons: 6 } };
      }
      const parts = [];
      parts.push(chunk({ role: "assistant", content: "" }, { usage: { prompt_tokens: 500, completion_tokens: 0, total_tokens: 500, neurons: 4.5 } }));
      if (pick) {
        parts.push(chunk({ tool_calls: [{ id: "call_mock_1", index: 0, type: "function", function: { name: pick.name, arguments: "" } }] }));
        const a = JSON.stringify(pick.args);
        parts.push(chunk({ tool_calls: [{ index: 0, function: { arguments: a.slice(0, 5) } }] }));
        parts.push(chunk({ tool_calls: [{ index: 0, function: { arguments: a.slice(5) } }] }));
        parts.push(chunk({}, { finish: "tool_calls" }));
      } else {
        const words = mockAnswer(messages).split(/(?<=\s)/);
        for (let k = 0; k < words.length; k += 3) parts.push(chunk({ content: words.slice(k, k + 3).join("") }));
        parts.push(chunk({}, { finish: "stop" }));
      }
      parts.push("data: [DONE]\n\n");
      return sse(parts, delayMs);
    },
  };
}
