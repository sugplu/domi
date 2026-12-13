// Domi Buddy: the round D button that opens Domi, the Dominares AI, in a small panel inside this app.
//
// Put both files next to the app's own (each app serves its own copy: nothing is loaded from another site until the
// person taps the button), then:
//   <link rel="stylesheet" href="/domi-buddy.css">
//   <script src="/domi-buddy.js" data-app="i5" defer></script>
// data-app: this app's id on Domi's list (domi: public/js/buddyapps.js). data-pos="left" puts the button on the left;
// data-lift="1" or "2" raises it above a bar at the bottom of the screen; data-button="off" shows no round button at
// all (the app opens the panel from a row or a menu of its own with DomiBuddy.open()). The app's Content-Security-Policy needs
// frame-src https://domi.dominares.org (and its own 'self' for these two files). No inline style is written.
//
// Until the first tap nothing of Domi's is asked for: no request, no frame. The panel is a frame on Domi's own
// address: this app can't read it or write into it, and Domi can't read this app. Domi is told the app's id only.
// From the app's own code: DomiBuddy.open(), .close(), .toggle(), .hide() and .show() (the button).
(function () {
  "use strict";
  if (window.DomiBuddy || typeof document === "undefined") return;
  // Never inside a frame: the button belongs to the app's own top page.
  try { if (window.top !== window.self) return; } catch (e) { return; }

  var script = document.currentScript;
  var attr = function (name) { return (script && script.getAttribute(name)) || ""; };
  var app = /^[a-z0-9]{2,16}$/.test(attr("data-app")) ? attr("data-app") : "";
  // Domi's address. Another one is taken only for a try on the developer's own machine.
  var base = /^http:\/\/(localhost|127\.0\.0\.1):\d{2,5}$/.test(attr("data-domi")) ? attr("data-domi") : "https://domi.dominares.org";
  var SVG = "http://www.w3.org/2000/svg";

  function svg(viewBox, paths, stroke) {
    var s = document.createElementNS(SVG, "svg");
    s.setAttribute("viewBox", viewBox);
    s.setAttribute("aria-hidden", "true");
    paths.forEach(function (d) {
      var p = document.createElementNS(SVG, "path");
      p.setAttribute("d", d);
      if (stroke) {
        p.setAttribute("fill", "none");
        p.setAttribute("stroke", "currentColor");
        p.setAttribute("stroke-width", "2.2");
        p.setAttribute("stroke-linecap", "round");
      } else p.setAttribute("fill", "currentColor");
      s.appendChild(p);
    });
    return s;
  }

  var btn = document.createElement("button");
  btn.type = "button";
  btn.className = "domi-buddy-btn";
  btn.setAttribute("aria-label", "Ask Domi, the Dominares AI");
  btn.setAttribute("aria-haspopup", "dialog");
  btn.setAttribute("aria-expanded", "false");
  btn.title = "Ask Domi";
  // The Dominares D, already slanted (the mark's three shapes).
  btn.appendChild(svg("0 0 113 100", ["M24.93 0H44.93L24.99 80H64.99L60 100H0Z", "M52.93 0H88.93L106.95 24L93.98 76L69 96L87.94 20H47.94Z", "M49.71 41H67.71L63.22 59H45.22Z"]));

  var panel = document.createElement("div");
  panel.className = "domi-buddy-panel";
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-label", "Domi Buddy");
  panel.hidden = true;

  var close = document.createElement("button");
  close.type = "button";
  close.className = "domi-buddy-close";
  close.setAttribute("aria-label", "Close Domi");
  close.appendChild(svg("0 0 24 24", ["M6 6l12 12M18 6 6 18"], true));
  panel.appendChild(close);

  var root = document.createElement("div");
  root.className = "domi-buddy" + (attr("data-pos") === "left" ? " domi-buddy-left" : "") + (/^[12]$/.test(attr("data-lift")) ? " domi-buddy-lift" + attr("data-lift") : "") + (attr("data-button") === "off" ? " domi-buddy-nobtn" : "");
  root.appendChild(panel);
  root.appendChild(btn);

  var frame = null;
  var isOpen = false;
  // What had the keyboard's focus when the panel opened (the round button, or the app's own row): it gets it back.
  var opener = null;
  var vv = window.visualViewport;

  // A phone's keyboard covers the bottom of the screen: the panel ends where the keyboard begins.
  function fit() {
    var covered = isOpen && vv ? Math.round(window.innerHeight - vv.height - vv.offsetTop) : 0;
    if (covered > 80) panel.style.setProperty("bottom", covered + "px");
    else panel.style.removeProperty("bottom");
  }

  function open() {
    if (isOpen) return;
    if (!frame) {
      frame = document.createElement("iframe");
      frame.className = "domi-buddy-frame";
      frame.title = "Domi Buddy";
      frame.setAttribute("referrerpolicy", "no-referrer");
      // The frame may run Domi's own page and open links in a new tab. It can't move this app's page anywhere,
      // and it gets no camera, microphone or location.
      frame.setAttribute("sandbox", "allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox");
      frame.setAttribute("allow", "");
      frame.src = base + "/buddy" + (app ? "?app=" + encodeURIComponent(app) : "");
      panel.appendChild(frame);
    }
    opener = document.activeElement && document.activeElement !== document.body ? document.activeElement : null;
    isOpen = true;
    panel.hidden = false;
    root.classList.add("domi-buddy-open");
    btn.setAttribute("aria-expanded", "true");
    fit();
    try { close.focus({ preventScroll: true }); } catch (e) { close.focus(); }
  }

  function shut() {
    if (!isOpen) return;
    isOpen = false;
    panel.hidden = true;
    root.classList.remove("domi-buddy-open");
    btn.setAttribute("aria-expanded", "false");
    fit();
    var back = opener && opener.isConnected && opener !== close ? opener : btn;
    opener = null;
    try { back.focus({ preventScroll: true }); } catch (e) { try { back.focus(); } catch (e2) { /* nothing to focus */ } }
  }

  btn.addEventListener("click", function () { if (isOpen) shut(); else open(); });
  close.addEventListener("click", shut);
  document.addEventListener("keydown", function (e) { if (e.key === "Escape" && isOpen) shut(); });
  if (vv) {
    vv.addEventListener("resize", fit);
    vv.addEventListener("scroll", fit);
  }

  window.DomiBuddy = {
    open: open,
    close: shut,
    toggle: function () { if (isOpen) shut(); else open(); },
    /** Takes the button off the screen (a screen where it would be in the way); the panel closes with it. */
    hide: function () { shut(); root.classList.add("domi-buddy-off"); },
    show: function () { root.classList.remove("domi-buddy-off"); },
    get isOpen() { return isOpen; },
  };

  function mount() { if (document.body && !root.parentNode) document.body.appendChild(root); }
  if (document.body) mount();
  else document.addEventListener("DOMContentLoaded", mount);
})();
