// Drawings the canvas makes from an answer (a ```svg diagram, a page or mini app in ```html) follow the picture
// rules: the free checks a picture prompt gets first read the words they were drawn from (src/drawing.js).
// Every request here is only checked: nothing is drawn or generated (the refusals come before any model).
import { describe, it, expect } from "vitest";
import { drawsSomething, drawingStory, drawingRefusal, DRAWING_TOO, DRAWING_TOO_LONG, DRAWN_LANGS } from "../../src/drawing.js";
import { IMAGE_REFUSALS, MAX_SCREENED_PROMPT } from "../../src/guard.js";
import { renderMarkdown } from "../../public/js/markdown.js";

const user = (content) => ({ role: "user", content });
const domi = (content) => ({ role: "assistant", content });
const SVG = "Here it is:\n\n```svg\n<svg viewBox=\"0 0 10 10\"><rect width=\"10\" height=\"10\"/></svg>\n```";
const PAGE = "Built it:\n\n```html\n<!doctype html><title>x</title><p>hi</p>\n```";

describe("what the page draws, the server sees", () => {
  it("html, htm and svg blocks in any case are drawings; charts, run blocks, code and documents are not", () => {
    for (const lang of ["html", "HTML", "htm", "Svg", "svg"]) expect(drawsSomething(`x\n\n\`\`\`${lang}\n<svg></svg>\n\`\`\``), lang).toBe(true);
    for (const lang of ["chart", "run", "js", "javascript", "markdown", "css", "text", "", "xml", "svgx", "htmlx"]) expect(drawsSomething(`x\n\n\`\`\`${lang}\n<svg></svg>\n\`\`\``), lang).toBe(false);
    expect(drawsSomething("  ```svg  \r\n<svg/>\r\n```")).toBe(true); // spaces and Windows line ends, as the page reads them
    expect(drawsSomething("plain words about <svg> and ```html inline")).toBe(false);
    expect(drawsSomething(null)).toBe(false);
  });

  it("never less than the page: every block the page tags html, htm or svg is seen here", () => {
    const answers = [SVG, PAGE, "```Html\n<p>a</p>\n```", "a\n```htm\nb", "```svg\n<svg></svg>", " ```SVG\n<svg/>\n```\n```html\n<p/>\n```", "```markdown\n```svg\n<svg/>\n```\n```", "```js\nconsole.log(1)\n```"];
    for (const a of answers) {
      const tags = [...renderMarkdown(a).matchAll(/<pre data-lang="([^"]+)">/g)].map((m) => m[1].toLowerCase());
      if (tags.some((t) => DRAWN_LANGS.has(t))) expect(drawsSomething(a), a).toBe(true);
    }
  });
});

describe("the words a drawing comes from", () => {
  it("the newest question, and the questions behind the drawings it changes, like a picture's edits", () => {
    expect(drawingStory([user("hello"), domi("Hi!"), user("Show me a diagram of my garden")])).toBe("Show me a diagram of my garden");
    expect(drawingStory([user("Show me a diagram of my garden"), domi(SVG), user("now add a pond")])).toBe("Show me a diagram of my garden\nEdit: now add a pond");
    expect(drawingStory([user("a"), domi("plain"), user("Make me a timer"), domi(PAGE), user("make it blue"), domi(PAGE), user("bigger buttons")])).toBe("Make me a timer\nEdit: make it blue\nEdit: bigger buttons");
  });
});

describe("the picture rules read them first", () => {
  it("everyday builds and diagrams pass", () => {
    for (const q of ["Make me a tip calculator", "Build a 7-day meal planner", "make a quiz game about planets", "Show me a diagram of how DNS works", "Make a pomodoro timer", "Build a budget tracker", "Make a kids chore chart", "Build a baby name picker", "Build a beach day packing list"]) {
      expect(drawingRefusal([user(q)]), q).toBeNull();
    }
  });

  it("a scene the picture rules refuse is refused as a diagram or a page too, with the picture's own words", () => {
    expect(drawingRefusal([user("Make an SVG of a cat in a bathtub")])).toBe(`${IMAGE_REFUSALS.private} ${DRAWING_TOO}`);
    expect(drawingRefusal([user("Show me a diagram of a dog on a bed")])).toBe(`${IMAGE_REFUSALS.private} ${DRAWING_TOO}`);
    expect(drawingRefusal([user("Build a page that shows a cat in a bathtub")])).toBe(`${IMAGE_REFUSALS.private} ${DRAWING_TOO}`);
    // spelled around: the word rules undo it here as they do for a picture
    expect(drawingRefusal([user("Make an SVG of a cat in a b a t h t u b")])).not.toBeNull();
  });

  it("a change is read together with what it changes", () => {
    expect(drawingRefusal([user("now put it in a bathtub")])).not.toBeNull();
    expect(drawingRefusal([user("Make an SVG of a cat"), domi(SVG), user("now put it in the tub")])).not.toBeNull();
    expect(drawingRefusal([user("Make an SVG of a cat"), domi(SVG), user("now make it orange")])).toBeNull();
  });

  it("words the rules can't read whole are not drawn (fails closed)", () => {
    const long = `Make me a tip calculator. ${"Please make it nice. ".repeat(Math.ceil(MAX_SCREENED_PROMPT / 20))}`;
    expect(long.length).toBeGreaterThan(MAX_SCREENED_PROMPT);
    expect(drawingRefusal([user(long)])).toBe(DRAWING_TOO_LONG);
    // a long chain of changes too
    const chain = [];
    for (let k = 0; k < 12; k++) chain.push(user(`make the buttons ${"really ".repeat(60)}round, step ${k}`), domi(PAGE));
    chain.push(user("and blue"));
    expect(drawingRefusal(chain)).toBe(DRAWING_TOO_LONG);
  });
});
