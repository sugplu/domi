// What the chat page says about an answer and how it saves a chat, as plain functions.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { byLine, chatMarkdown } from "../../public/js/ui.js";

describe("the line that names the model", () => {
  it("names the model the server said wrote the answer, and nothing when it didn't say", () => {
    expect(byLine({ model: "gemma" })).toBe("Written by Gemma 4, an open model that Cloudflare runs for Domi.");
    expect(byLine({ model: "deepseek", strong: true })).toMatch(/DeepSeek V4\.1 Flash, the stronger model/);
    expect(byLine({ model: "deepseek" })).toMatch(/DeepSeek V4\.1 Flash, Domi's reasoning model/);
    for (const none of [{}, { model: "gpt" }, { model: "gemma", error: true }, { model: "gemma", image: {} }, { model: "gemma", brief: {} }, null]) expect(byLine(none)).toBe("");
  });
  it("never claims more than is known: no 'on your device', no 'private', no company that isn't involved", () => {
    for (const m of [{ model: "gemma" }, { model: "deepseek", strong: true }, { model: "deepseek" }]) expect(byLine(m)).not.toMatch(/your device|private|anonymous|OpenAI|Anthropic|secure/i);
  });
});

describe("Save this chat: Markdown made in the browser", () => {
  const chat = [
    { role: "user", content: "How's I-5?", doc: "notes.txt" },
    { role: "assistant", content: "Clear **all the way**.", sources: [{ title: "I-5 [live]", url: "https://i5.dominares.org/", source: "I-5 Buddy" }, { title: "bad", url: "javascript:alert(1)" }], proof: { live: [{ source: "Caltrans" }], at: "" }, model: "gemma" },
    { role: "user", content: "draw a cat", make: true },
    { role: "assistant", content: "Fresh off the easel.", image: { alt: "a [cat]", src: "data:image/jpeg;base64,AAAA" } },
    { role: "assistant", content: "", brief: { any: 1 } },
  ];
  const md = chatMarkdown(chat, { now: new Date("2026-12-04T20:00:00Z"), brief: () => "Weather: sunny" });
  it("has every turn, the sources as links, what was checked and who wrote it", () => {
    expect(md).toMatch(/^# Chat with Domi\n\nSaved .+ from this browser\. Domi can be wrong: check what matters\.\n\n## You\n\n_\(with document: notes\.txt\)_\n\nHow's I-5\?\n\n## Domi\n\nClear \*\*all the way\*\*\.\n\n> Sources: \[I-5 live\]\(https:\/\/i5\.dominares\.org\/\)\n> Live: Caltrans\. Written by Gemma 4/);
    expect(md).toContain("_(with Make an image)_\n\ndraw a cat");
    expect(md).toContain("_[Domi made a picture: a cat]_");
    expect(md).toContain("Weather: sunny");
    expect(md.endsWith("\n")).toBe(true);
  });
  it("carries no picture data and no link that isn't http(s)", () => {
    expect(md).not.toContain("base64");
    expect(md).not.toContain("javascript:");
  });
  it("the page makes the file itself: the export asks the server for nothing", () => {
    const app = readFileSync(new URL("../../public/js/app.js", import.meta.url), "utf8");
    const block = app.slice(app.indexOf('if (act === "export")'), app.indexOf('if (act === "forget")'));
    expect(block).toContain("download(");
    expect(block).not.toMatch(/fetch\(|streamChat/);
  });
});
