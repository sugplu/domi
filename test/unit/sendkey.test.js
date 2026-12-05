// The send key (public/js/sendkey.js): Enter sends, Shift+Enter is a new line, text being composed is never
// sent, and on a phone the on-screen keyboard's capitals are not a Shift.
// The key sequences marked "recorded" are what the iPhone Simulator's on-screen keyboard sent to a page (iOS
// 27.2, real key taps, 2026-12-03), written as [event, key, shiftKey]. scripts/ui-smoke.mjs (part "keys") tries
// the same rule in a browser, in the real boxes.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { shiftWatch, sendsOnEnter } from "../../public/js/sendkey.js";

const PHONE = { touchFirst: true };
const DESKTOP = { touchFirst: false };

/**
 * Plays key events to a page the way sendOnEnter hears them (the window first, then the box) and returns what
 * each Enter keydown did: "sent" or "new line". "away" is the page losing the keyboard (blur, hidden).
 */
function play(events, { touchFirst }) {
  const watch = shiftWatch();
  const did = [];
  for (const step of events) {
    if (step === "away") { watch.forget(); continue; }
    const [type, key, shiftKey, more = {}] = step;
    const e = { type, key, shiftKey, isComposing: false, ...more };
    watch.note(e);
    if (type === "keydown" && key === "Enter") did.push(sendsOnEnter(e, touchFirst, watch.down) ? "sent" : "new line");
  }
  return did;
}

// Recorded: one tap on the send key. iOS sets shiftKey while the keyboard's capitals are on.
const SEND_KEY_CAPITALS_ON = [["keydown", "Enter", true], ["keyup", "Enter", true]];
const SEND_KEY_CAPITALS_OFF = [["keydown", "Enter", false], ["keyup", "Enter", true]];
// Recorded: "ok", then space twice. The keyboard writes ". " and switches its capitals on, with no Shift key event.
const OK_FULL_STOP_SPACE = [
  ["keydown", "O", true], ["keyup", "O", false], ["keydown", "k", false], ["keyup", "k", false],
  ["keydown", " ", false], ["keyup", " ", false], ["keydown", " ", false], ["keyup", " ", true],
];
// Recorded: "?" from the numbers keys, then space.
const QUESTION_MARK_SPACE = [["keydown", "?", false], ["keyup", "?", false], ["keydown", " ", false], ["keyup", " ", true]];

describe("the send key on a phone or tablet (touch-first: its own keyboard is the one on the screen)", () => {
  it("sends while the keyboard's capitals are on by themselves: shiftKey is set, but no Shift key was pressed", () => {
    expect(play(SEND_KEY_CAPITALS_ON, PHONE)).toEqual(["sent"]); // an empty box starts with capitals
    expect(play([...OK_FULL_STOP_SPACE, ...SEND_KEY_CAPITALS_ON], PHONE)).toEqual(["sent"]); // after ". "
    expect(play([...QUESTION_MARK_SPACE, ...SEND_KEY_CAPITALS_ON], PHONE)).toEqual(["sent"]); // after "? "
    // Every press, not only the first: nothing is left over from the one before.
    expect(play([...SEND_KEY_CAPITALS_ON, ...OK_FULL_STOP_SPACE, ...SEND_KEY_CAPITALS_ON, ...SEND_KEY_CAPITALS_ON], PHONE)).toEqual(["sent", "sent", "sent"]);
  });

  it("sends with the capitals off, and with caps lock on", () => {
    expect(play(SEND_KEY_CAPITALS_OFF, PHONE)).toEqual(["sent"]);
    // Recorded: shift tapped twice. Caps lock is its own key and leaves shiftKey off.
    const capsLock = [["keydown", "Shift", true], ["keyup", "Shift", false], ["keydown", "CapsLock", false]];
    expect(play([...capsLock, ["keydown", "Enter", false], ["keyup", "Enter", false], ["keydown", "B", false], ["keyup", "B", false]], PHONE)).toEqual(["sent"]);
    // Recorded: capitals on by themselves, switched off with one tap on shift. That tap sends no key event at all.
    expect(play([["keydown", "Enter", false], ["keyup", "Enter", true]], PHONE)).toEqual(["sent"]);
  });

  it("a Shift that is really pressed (a hardware keyboard) makes Enter a new line for as long as it is held", () => {
    const shiftEnter = [["keydown", "Shift", true], ["keydown", "Enter", true], ["keyup", "Enter", true], ["keyup", "Shift", false]];
    expect(play(shiftEnter, PHONE)).toEqual(["new line"]);
    expect(play([["keydown", "Shift", true], ["keydown", "Enter", true], ["keyup", "Enter", true], ["keydown", "Enter", true], ["keyup", "Enter", true], ["keyup", "Shift", false]], PHONE)).toEqual(["new line", "new line"]);
    // Let go: the next Enter sends, whatever the keyboard's capitals say.
    expect(play([...shiftEnter, ["keydown", "Enter", false], ["keyup", "Enter", false]], PHONE)).toEqual(["new line", "sent"]);
    expect(play([...shiftEnter, ...SEND_KEY_CAPITALS_ON], PHONE)).toEqual(["new line", "sent"]);
    // A capital letter typed with Shift, Shift let go, then Enter.
    expect(play([["keydown", "Shift", true], ["keydown", "A", true], ["keyup", "A", true], ["keyup", "Shift", false], ["keydown", "Enter", false]], PHONE)).toEqual(["sent"]);
  });

  it("the on-screen shift key tapped by hand looks like a hardware Shift: that Enter is a new line, the next one sends", () => {
    // Recorded: "yo", a tap on shift, the send key. The keydown Shift comes with the tap, its keyup only after the
    // next key. Nothing in these events differs from a hardware Shift+Enter, so the careful reading wins: nothing
    // is sent that a Shift+Enter would have kept. The new line uses the shift up.
    const tappedShiftThenSend = [
      ["keydown", "Y", true], ["keyup", "Y", false], ["keydown", "o", false], ["keyup", "o", false],
      ["keydown", "Shift", true],
      ["keydown", "Enter", true], ["keyup", "Enter", true], ["keyup", "Shift", false],
    ];
    expect(play(tappedShiftThenSend, PHONE)).toEqual(["new line"]);
    expect(play([...tappedShiftThenSend, ...SEND_KEY_CAPITALS_ON], PHONE)).toEqual(["new line", "sent"]);
    // Recorded: shift tapped on, then tapped off again (its keyup comes with the second tap).
    expect(play([["keydown", "Shift", true], ["keyup", "Shift", false], ["keydown", "Enter", false], ["keyup", "Enter", true]], PHONE)).toEqual(["sent"]);
    // Recorded: shift tapped for one capital letter in the middle of a sentence.
    expect(play([["keydown", "Shift", true], ["keydown", "A", true], ["keyup", "A", false], ["keyup", "Shift", false], ...SEND_KEY_CAPITALS_ON], PHONE)).toEqual(["sent"]);
  });

  it("a Shift whose keyup never came is forgotten", () => {
    // Recorded: shift tapped on, the app sent to the background and brought back. No keyup Shift ever arrives;
    // the page sees blur and "hidden".
    expect(play([["keydown", "Shift", true], "away", ...SEND_KEY_CAPITALS_ON], PHONE)).toEqual(["sent"]);
    expect(play([["keydown", "Shift", true], "away", ["keydown", "Enter", false], ["keyup", "Enter", true]], PHONE)).toEqual(["sent"]);
    // Recorded: shift tapped on, the keyboard put away, the box tapped again. The keyup arrives with the keyboard.
    expect(play([["keydown", "Shift", true], ["keyup", "Shift", false], ...SEND_KEY_CAPITALS_ON], PHONE)).toEqual(["sent"]);
    // Without any of that, the first key that says "no Shift" ends it: no key can say so while one is held.
    expect(play([["keydown", "Shift", true], ["keydown", "b", false], ["keyup", "b", false], ...SEND_KEY_CAPITALS_ON], PHONE)).toEqual(["sent"]);
    expect(play([["keydown", "Shift", true], ["keydown", "Enter", false], ["keyup", "Enter", false]], PHONE)).toEqual(["sent"]);
  });

  it("never sends text that is still being composed", () => {
    for (const shiftKey of [false, true]) {
      expect(play([["keydown", "Enter", shiftKey, { isComposing: true }]], PHONE)).toEqual(["new line"]);
      expect(sendsOnEnter({ key: "Enter", shiftKey, isComposing: true }, true, false)).toBe(false);
    }
  });
});

describe("the send key where the device's own keyboard is a real one (a desktop, a laptop)", () => {
  it("reads Shift from the Enter key itself, exactly as before: Enter sends, Shift+Enter is a new line", () => {
    expect(play([["keydown", "Enter", false], ["keyup", "Enter", false]], DESKTOP)).toEqual(["sent"]);
    expect(play([["keydown", "Shift", true], ["keydown", "Enter", true], ["keyup", "Enter", true], ["keyup", "Shift", false]], DESKTOP)).toEqual(["new line"]);
    // What the Shift key's own events said plays no part here: only the Enter key's shiftKey does.
    for (const shiftKey of [false, true]) {
      for (const shiftDown of [false, true]) {
        const e = { key: "Enter", shiftKey, isComposing: false };
        expect(sendsOnEnter(e, false, shiftDown)).toBe(e.key === "Enter" && !e.shiftKey && !e.isComposing); // the line the pages had
      }
    }
    // So an Enter that arrives with shiftKey set and no Shift keydown before it is still a new line on a desktop,
    // and a Shift pressed before the page was looking still counts.
    expect(play(SEND_KEY_CAPITALS_ON, DESKTOP)).toEqual(["new line"]);
    expect(play([["keydown", "Shift", true], "away", ["keydown", "Enter", true]], DESKTOP)).toEqual(["new line"]);
  });

  it("never sends text that is still being composed, and no other key sends", () => {
    for (const touchFirst of [false, true]) {
      for (const shiftKey of [false, true]) {
        expect(sendsOnEnter({ key: "Enter", shiftKey, isComposing: true }, touchFirst, false)).toBe(false);
        for (const key of ["a", " ", "Tab", "Shift", "NumpadEnter", "Process", "Unidentified", ""]) {
          expect(sendsOnEnter({ key, shiftKey, isComposing: false }, touchFirst, false)).toBe(false);
        }
      }
    }
  });
});

describe("every box that sends on Enter", () => {
  const source = (name) => readFileSync(new URL(`../../public/js/${name}`, import.meta.url), "utf8");

  it("goes through sendOnEnter: no page script reads the Enter key or shiftKey by itself", () => {
    // The chat box (#q) and the one box the four Study chat tools share (#sq). Study's other boxes are one-line
    // fields in a form: there the keyboard's return key submits the form itself, whatever Shift says.
    expect(source("app.js")).toMatch(/^sendOnEnter\(input, \(\) => \{ if \(!controller\) form\.requestSubmit\(\); \}\);$/m);
    expect(source("study.js")).toMatch(/^sendOnEnter\(sq, \(\) => \{ if \(!busy\) sForm\.requestSubmit\(\); \}\);$/m);
    for (const name of ["app.js", "study.js", "ui.js"]) {
      expect(source(name), name).not.toMatch(/shiftKey|isComposing/);
      expect(source(name), name).not.toMatch(/["']Enter["']/);
    }
  });

  it("asks the device, not the browser's name, whether its keyboard is on the screen", () => {
    const src = source("sendkey.js");
    expect(src).toContain('const TOUCH_FIRST = "(hover: none) and (pointer: coarse)";');
    expect(src).not.toMatch(/userAgent|platform|maxTouchPoints/);
    // The Shift key is heard on the window, before the box (capture), and forgotten when the page loses the keyboard.
    expect(src).toContain('window.addEventListener("keydown", watch.note, true);');
    expect(src).toContain('window.addEventListener("keyup", watch.note, true);');
    expect(src).toContain('window.addEventListener("blur", watch.forget);');
    expect(src).toMatch(/visibilitychange.*document\.hidden.*watch\.forget\(\)/);
  });
});
