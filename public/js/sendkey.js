// The key that sends. Enter sends what is in the box, Shift+Enter starts a new line, and text that is still
// being composed (an input method's candidate) is never sent.
//
// On a phone "Shift+Enter" cannot be read from the Enter key's own shiftKey. iOS sets shiftKey on every key
// event while the on-screen keyboard's capitals are on, and they switch themselves on at the start of a box and
// after ". " or "? ". Read that way, the keyboard's send key started a new line after every sentence and sent
// nothing. What tells a Shift that somebody presses from capitals the keyboard chose by itself is the Shift
// key's own keydown: a hardware keyboard sends one (and a keyup when the key is let go), the keyboard's
// automatic capitals send none. So on a touch-first device a Shift counts only from its own keydown to its
// keyup. On every other device (a desktop, a laptop) Shift is read from the Enter key itself, as it always was.
//
// Seen with real key taps in the iPhone Simulator (iOS 27.2), and replayed in test/unit/sendkey.test.js:
// - capitals on by themselves: keydown Enter with shiftKey true, and no Shift keydown before it;
// - the on-screen shift key tapped by hand does send a keydown Shift, like a hardware one, and its keyup only
//   after the next key. That one case cannot be told from a hardware Shift+Enter, so it stays a new line; the
//   new line uses the shift up, and the send key sends on the next press;
// - no keyup Shift arrives when the app goes to the background with shift on: hence forget().

const TOUCH_FIRST = "(hover: none) and (pointer: coarse)";

/** Remembers whether a Shift key is down, from the Shift key's own keydown and keyup. Give it every key event. */
export function shiftWatch() {
  let down = false;
  return {
    note(e) {
      if (e.key === "Shift") down = e.type === "keydown";
      // Any other key that says "no Shift" while one is remembered: its keyup never came.
      else if (!e.shiftKey) down = false;
    },
    /** The page lost the keyboard (another app, another tab): a Shift let go meanwhile sends no keyup here. */
    forget() { down = false; },
    get down() { return down; },
  };
}

/**
 * Does this keydown send the box? `touchFirst`: the device's own keyboard is the one on its screen.
 * `shiftDown`: what shiftWatch remembers.
 */
export function sendsOnEnter(e, touchFirst, shiftDown) {
  if (e.key !== "Enter" || e.isComposing) return false;
  return touchFirst ? !shiftDown : !e.shiftKey;
}

let watch = null;

/** Makes Enter in `box` call `send`. Shift+Enter is left alone: the box adds its new line. */
export function sendOnEnter(box, send) {
  if (!watch) {
    watch = shiftWatch();
    // On the window, before the box hears the key: a Shift counts wherever on the page it was pressed.
    window.addEventListener("keydown", watch.note, true);
    window.addEventListener("keyup", watch.note, true);
    window.addEventListener("blur", watch.forget);
    window.addEventListener("pagehide", watch.forget);
    document.addEventListener("visibilitychange", () => { if (document.hidden) watch.forget(); });
  }
  box.addEventListener("keydown", (e) => {
    if (!sendsOnEnter(e, window.matchMedia?.(TOUCH_FIRST).matches === true, watch.down)) return;
    e.preventDefault();
    send();
  });
}
