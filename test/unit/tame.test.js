// A page Domi wrote, before it runs in the canvas: every loop gets a time check (guardLoops), and inside the
// frame the check stops a loop that runs too long (the prelude in src/canvas.js), so an endless loop can't
// freeze the chat page. Safari runs the canvas frame on the page's own thread, where it would.
import { describe, it, expect } from "vitest";
import vm from "node:vm";
import { guardLoops, LOOP_FN } from "../../public/js/tame.js";
import { PRELUDE, LOOP_MS, LOOP_STOPPED } from "../../src/canvas.js";
import { MOCK_TIP_APP, MOCK_PLANNER_APP } from "../../src/mock-canvas.js";

const checks = (js) => (js.match(new RegExp(`${LOOP_FN}\\(`, "g")) || []).length;

describe("guardLoops: a time check in the head of every loop", () => {
  it("while, do-while and for (;;) get one; the loop does what it did", () => {
    expect(guardLoops("while (x) { y() }")).toBe(`while (${LOOP_FN}((x))) { y() }`);
    expect(guardLoops("do { a++ } while (a < 10);")).toBe(`do { a++ } while (${LOOP_FN}((a < 10)));`);
    expect(guardLoops("for (let i = 0; i < n; i++) s += i;")).toBe(`for (let i = 0;${LOOP_FN}(( i < n)); i++) s += i;`);
    expect(guardLoops("for (;;) {}")).toBe(`for (;${LOOP_FN}(1);) {}`);
    expect(guardLoops("for (;/* forever */;) {}")).toBe(`for (;${LOOP_FN}(1);) {}`);
    expect(guardLoops("while (a, b) {}")).toBe(`while (${LOOP_FN}((a, b))) {}`); // a comma stays one argument
    expect(guardLoops("for (i = 0; i < n // count\n; i++) {}")).toBe(`for (i = 0;${LOOP_FN}(( i < n // count\n)); i++) {}`);
    // the check is in the condition, outside the body: a try/catch inside the loop can't swallow it
    expect(guardLoops("while (true) { try { work() } catch (e) {} }")).toBe(`while (${LOOP_FN}((true))) { try { work() } catch (e) {} }`);
    expect(checks(guardLoops("outer: for (var i = 0; i < 3; i++) { for (var j = 0; j < 3; j++) { if (j) continue outer; } }"))).toBe(2);
    expect(checks(guardLoops("function* g() { while (true) yield 1; }"))).toBe(1);
    expect(checks(guardLoops("var t = `a ${ (() => { let k = 0; while (k < 3) k++; return k })() } b`;"))).toBe(1);
  });

  it("leaves alone what isn't a loop head: for-in, for-of, strings, comments, templates, regular expressions, property names", () => {
    for (const same of [
      "for (const k in o) {} for (const v of xs) {} for await (const v of ys) {}",
      "var s = 'while(true){}'; var d = \"for(;;)\"; // while (1)\n/* for (;;) */",
      "var r = /while\\(true\\)/g; var t = `for(;;) ${ x } while(1)`;",
      "obj.while(x); obj.for(1); a?.for(2); var o = { while: 1, for() {}, while() {} };",
      "if (x) /while(/.test(s); else y = a / b / c;",
      "x = (a + b) / 2; y = arr[0] / 3; z = i++ / 4;",
      "",
    ]) expect(guardLoops(same), same).toBe(same);
  });

  it("what it can't read whole comes back unchanged", () => {
    for (const broken of ["let s = 'unclosed\nwhile (x) {}", "while (x) { /* no end", "while (x) {", "var t = `open ${ while (x) {} ", "f(]"]) expect(guardLoops(broken), broken).toBe(broken);
  });

  it("the result is still JavaScript, and it computes the same", () => {
    const prog = "let s = 0; for (let i = 0; i < 10; i++) s += i; let k = 0; while (k < 5) k++; let d = 0; do { d += 2 } while (d < 7); for (;;) { if (s > 0) break; } const q = [1, 2, 3].map((n) => n / 2); return [s, k, d, q];";
    const ctx = vm.createContext({ [LOOP_FN]: (v) => v });
    const run = (code) => vm.runInContext(`(function(){${code}})()`, ctx);
    expect(run(guardLoops(prog))).toEqual(run(prog));
    for (const app of [MOCK_TIP_APP, MOCK_PLANNER_APP]) {
      const js = app.match(/<script>([\s\S]*?)<\/script>/)[1];
      expect(() => new Function(guardLoops(js))).not.toThrow();
    }
  });

  it("a long script is read in one pass", () => {
    const big = "for (let i = 0; i < 3; i++) { s += i; }\n".repeat(5000);
    const t = Date.now();
    expect(checks(guardLoops(big))).toBe(5000);
    expect(Date.now() - t).toBeLessThan(2000);
  });
});

describe("the loop check inside the frame (the canvas prelude)", () => {
  /** Runs the prelude in a sandbox with a clock the test moves and a channel it can deliver by hand. */
  function frame() {
    const state = { clock: 1000, posted: 0, sent: [], listeners: {}, port: null };
    class Channel {
      constructor() {
        this.port1 = { onmessage: null };
        this.port2 = { postMessage: () => { state.posted++; } };
        state.port = this.port1;
      }
    }
    const win = {};
    const ctx = vm.createContext({
      window: win,
      Date: { now: () => state.clock },
      setTimeout: () => 0,
      MessageChannel: Channel,
      parent: { postMessage: (m) => state.sent.push(m) },
      addEventListener: (k, f) => { state.listeners[k] = f; },
    });
    vm.runInContext(PRELUDE, ctx);
    return { state, win, loop: win[LOOP_FN] };
  }
  const spin = (loop, times) => { for (let k = 0; k < times; k++) loop(k); };

  it("hands back what it was given, and can't be replaced by the page", () => {
    const { win, loop } = frame();
    expect(loop("x")).toBe("x");
    expect(loop(0)).toBe(0);
    const d = Object.getOwnPropertyDescriptor(win, LOOP_FN);
    expect(d.writable).toBe(false);
    expect(d.configurable).toBe(false);
  });

  it("stops a task that has spent more than LOOP_MS in loops, keeps stopping it, and lets go when the task is over", () => {
    expect(LOOP_MS).toBe(2000);
    const { state, loop } = frame();
    spin(loop, 64); // the first clock reading starts this task's clock and posts the message that ends it
    expect(state.posted).toBe(1);
    state.clock += LOOP_MS - 1;
    spin(loop, 64); // just under: still running
    state.clock += 2;
    expect(() => spin(loop, 64)).toThrow(LOOP_STOPPED);
    expect(() => loop(1)).toThrow(LOOP_STOPPED); // every loop in the same task, at once
    state.port.onmessage(); // the task let go of the thread: the posted message arrives
    expect(() => spin(loop, 640)).not.toThrow();
  });

  it("short tasks never add up: each one's clock starts again", () => {
    const { state, loop } = frame();
    for (let task = 0; task < 50; task++) {
      spin(loop, 64);
      state.clock += 500;
      spin(loop, 64);
      state.port.onmessage();
    }
    expect(state.posted).toBe(50);
  });

  it("the person is told in plain words, once, by the check itself; other errors pass through as they are", () => {
    const { state, loop } = frame();
    state.listeners.error({ message: "TypeError: x is undefined" });
    spin(loop, 64);
    state.clock += LOOP_MS + 1;
    expect(() => spin(loop, 64)).toThrow(LOOP_STOPPED);
    expect(() => loop(1)).toThrow(LOOP_STOPPED);
    // WebKit hands a sealed frame only "Script error." for the throw: that echo, and anything else in the stopped
    // task, is not sent
    state.listeners.error({ message: "Script error." });
    state.listeners.unhandledrejection({ reason: new Error(LOOP_STOPPED) });
    state.port.onmessage();
    state.listeners.unhandledrejection({ reason: new Error("no network here") });
    expect(state.sent).toEqual([{ domi: 1, error: "TypeError: x is undefined" }, { domi: 1, error: LOOP_STOPPED }, { domi: 1, error: "no network here" }]);
    expect(LOOP_STOPPED).toMatch(/^Domi stopped a loop/); // the chat page shows it without "The page hit an error"
  });
});
