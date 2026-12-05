// GET /frame/canvas: the sealed box that runs what Domi wrote (a mini app, a page, a diagram, a calculation).
//
// The chat page puts this address in <iframe sandbox="allow-scripts">: no allow-same-origin, so the frame has
// an origin of its own that matches nothing. It cannot read the chat, the page, sessionStorage, localStorage
// or cookies (there are none). Its own policy, below, refuses every load and every connection: no fetch, no
// WebSocket, no image, font, script, frame or form from anywhere. Inline script is allowed HERE AND ONLY HERE,
// because running the code Domi wrote is the whole point of the box; every other response keeps the site's
// policy (src/http.js) unchanged, and a test holds that.
//
// The shell is fixed text. It waits for ONE message from the page that framed it and then either
//   - "page": puts the given HTML in a frame of its own, nested inside this one (srcdoc), sandboxed again:
//             "allow-scripts" when the page may run its scripts (the chat page sends only such pages now; an
//             empty sandbox, no scripts at all, for any other). Never into this
//             document itself: a page in this document could move this frame to another address on Domi's own
//             site (location, a link, a refresh), and an address can carry words. The nested frame's moves are
//             checked against THIS policy's frame-src 'none', so it can't open any page. Tried in Chromium and
//             WebKit: location, links, refresh tags, downloads, forms, pop-ups and the parent's or top's location
//             all stay put. What the nested page posts comes back through here, as capped text.
//   - "run":  runs the given JavaScript in a Web Worker made from a blob, hands it `data`, and posts back what
//             it printed and returned. The Worker is stopped after RUN_MS. A Worker has no page to move and
//             inherits this policy: fetch, XHR, WebSocket, EventSource, WebTransport, importScripts and import()
//             are all refused (tried in Chromium and WebKit), and it has no WebRTC.
// Two doors no policy shuts, found by test: WebRTC (every browser, from a script: a TURN request carries the
// user name it is given) and, in WebKit (Safari, the iPhone app), <link rel="preconnect">, which opens a connection
// to the host it names (a DNS look-up, then a TLS hello that names the host in plain text) from markup alone, with
// scripts on or off, or made by a script. So the chat page takes every <link> and nested frame out of a page,
// again and again until a parse of its text finds nothing more (public/js/tame.js), but that and this policy are
// hardening, not the promise: a page that runs here is web code that could reach the internet. What comes here
// is decided by the two rules in public/js/cleanroom.js: nothing runs without the person's own tap on its Open or Run,
// and those are only on a build the server marked as written in the clean room (src/chat.js: the current message's
// words alone, so it holds nothing private). Every other answer's code is shown as text and never comes here.
// /privacy and /anonymous say so.
// Nothing here is ever sent to the server: this route reads no body and no query.

import { SECURITY_HEADERS, noTransform } from "./http.js";

export const FRAME_PATH = "/frame/canvas";
/** How long a "run" may take before its Worker is stopped (the page shows "took too long"). */
export const RUN_MS = 5000;
/** The most text a run may hand back (what it printed, and its result). */
export const RUN_OUT_CHARS = 20000;

export const FRAME_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline' blob:",
  "style-src 'unsafe-inline'",
  "img-src data: blob:",
  "media-src data: blob:",
  "font-src data:",
  "worker-src blob:",
  "connect-src 'none'",
  "frame-src 'none'",
  "object-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
  "frame-ancestors 'self'",
  // Opened by itself (not in the chat page's frame) it is sandboxed all the same.
  "sandbox allow-scripts",
].join("; ");

export const FRAME_HEADERS = {
  ...SECURITY_HEADERS,
  "content-security-policy": FRAME_CSP,
  "x-frame-options": "SAMEORIGIN",
  "permissions-policy": "camera=(), geolocation=(), microphone=(), payment=(), usb=(), interest-cohort=()",
  "content-type": "text/html; charset=utf-8",
  "cache-control": noTransform("public, max-age=3600"),
};

/** How long one task of a page Domi wrote may spend in loops before its loop is stopped. */
export const LOOP_MS = 2000;
/** What the person is told when that happens (the chat page shows it under the canvas). */
export const LOOP_STOPPED = `Domi stopped a loop that ran for more than ${LOOP_MS / 1000} seconds, so the page would not freeze.`;

// Runs first inside a page Domi wrote, when its scripts may run:
// - storage that lives in memory (the real one throws in a sealed frame);
// - __domiLoop, which every loop head calls (public/js/tame.js puts the calls in). It hands back its argument,
//   reads the clock every 64 calls, and throws once one task has spent LOOP_MS in loops, then again at every
//   loop until that task is over. The task's clock is reset by a message the page posts to itself, which can
//   only arrive once the task and its microtasks have let go of the thread: a loop that never lets go is
//   stopped, and so is an endless loop of awaits. Safari runs this frame on the chat page's own thread, so
//   there an endless loop would freeze the chat. The clock is the one the page had before its own code ran.
//   The stop is reported by the check itself: WebKit tells a page in a sealed frame only "Script error." of an
//   error, so the error event can't carry the words. Errors while a task is stopped are its own echo: not sent.
// - alert() as a note on the chat page, and script errors reported, so the person is told why nothing happens;
// - the WebRTC names taken away from this window. That is not a lock (a frame the page makes gets them back); it
//   is one reason the promise is the two rules (public/js/cleanroom.js), not this frame.
const PAGE_PRELUDE = String.raw`(function(){
function mem(){var m={};return{getItem:function(k){return Object.prototype.hasOwnProperty.call(m,k)?m[k]:null},setItem:function(k,v){m[k]=String(v)},removeItem:function(k){delete m[k]},clear:function(){m={}},key:function(i){return Object.keys(m)[i]||null},get length(){return Object.keys(m).length}}}
var real=false;try{real=!!window.localStorage&&typeof window.localStorage.length==="number"}catch(e){}
if(!real){try{Object.defineProperty(window,"localStorage",{value:mem(),configurable:true});Object.defineProperty(window,"sessionStorage",{value:mem(),configurable:true})}catch(e){}}
var LIMIT=__LOOP_MS__,STOP=__LOOP_STOPPED__,now=Date.now,later=setTimeout,n=0,t0=0,over=false,ch=null;
function reset(){t0=0;over=false}
try{ch=new MessageChannel();ch.port1.onmessage=reset}catch(e){}
function loop(v){if(over)throw new Error(STOP);if((++n&63)===0){var t=now();if(!t0){t0=t;if(ch)ch.port2.postMessage(0);else later(reset,0)}else if(t-t0>LIMIT){over=true;say("error",STOP);throw new Error(STOP)}}return v}
try{Object.defineProperty(window,"__domiLoop",{value:loop})}catch(e){}
try{["RTCPeerConnection","webkitRTCPeerConnection","RTCDataChannel","WebSocket","EventSource","WebTransport"].forEach(function(k){try{window[k]=undefined}catch(e){}})}catch(e){}
function say(k,v){try{var m={domi:1};m[k]=String(v).slice(0,300);parent.postMessage(m,"*")}catch(e){}}
window.alert=function(t){say("note",t)};window.confirm=function(){return true};window.prompt=function(){return null};
addEventListener("error",function(e){if(!over)say("error",e.message||"Script error")});
addEventListener("unhandledrejection",function(e){if(!over)say("error",(e.reason&&e.reason.message)||e.reason||"Script error")});
})();`;

/** The prelude as it goes into a page (exported for the tests). */
export const PRELUDE = PAGE_PRELUDE.replace("__LOOP_MS__", String(LOOP_MS)).replace("__LOOP_STOPPED__", () => JSON.stringify(LOOP_STOPPED));

// The Worker a "run" happens in. __CODE__ is the code Domi wrote; `data` is what the page handed over (the rows
// of a file opened on this device, or nothing). table() and chart() hand a result back for the page to draw.
const WORKER_SOURCE = String.raw`var __o=[],__n=0,__CAP=__CAPN__,__t=null,__c=null;
function __s(v){try{if(typeof v==="string")return v;if(v instanceof Error)return String(v);var j=JSON.stringify(v,function(k,x){return typeof x==="bigint"?String(x)+"n":x},2);return j===undefined?String(v):j}catch(e){return String(v)}}
function __log(){var t=Array.prototype.map.call(arguments,__s).join(" ");if(__n<__CAP){__o.push(t.slice(0,__CAP-__n));__n+=t.length+1}}
console.log=console.info=console.warn=console.error=console.debug=__log;
function __plain(v,max){try{var j=JSON.stringify(v);return j&&j.length<=max?JSON.parse(j):null}catch(e){return null}}
function table(rows,title){__t=__plain({rows:Array.isArray(rows)?rows.slice(0,2000):[],title:String(title||"").slice(0,120)},4000000)}
function chart(spec){__c=__plain(spec,200000)}
self.onmessage=function(__e){var data=__e.data;self.onmessage=null;(async function(){
__CODE__
})().then(function(v){self.postMessage({ok:true,out:__o.join("\n"),value:v===undefined?"":__s(v).slice(0,__CAP),table:__t,chart:__c})},function(err){self.postMessage({ok:false,out:__o.join("\n"),error:String((err&&err.message)||err).slice(0,500)})})};`;

const SHELL_SCRIPT = String.raw`(function(){
var used=false,home="",inner=null;try{home=new URL(location.href).origin}catch(e){}
function tell(m){m.domi=1;try{parent.postMessage(m,"*")}catch(e){}}
addEventListener("message",function(e){
var d=e.data;
if(inner&&e.source===inner.contentWindow){if(d&&d.domi===1){if(typeof d.note==="string")tell({note:d.note.slice(0,300)});else if(typeof d.error==="string")tell({error:d.error.slice(0,300)})}return}
if(used||e.source!==parent||e.origin!==home||!d||d.domi!==1)return;
used=true;
if(d.kind==="run")return run(d);
if(d.kind==="page")page(d);
});
function page(m){
var on=m.scripts===true,h=String(m.html||""),dt=h.match(/^\s*<!doctype[^>]*>/i),rest=dt?h.slice(dt[0].length):h;
inner=document.createElement("iframe");
inner.setAttribute("sandbox",on?"allow-scripts":"");
inner.setAttribute("title",String(m.title||"Made by AI").slice(0,120));
inner.srcdoc=(dt?dt[0]:"<!doctype html>")+(on?"<scr"+"ipt>"+__PRELUDE__+"</scr"+"ipt>":"")+rest;
document.body.textContent="";document.body.appendChild(inner);
}
function run(m){
var t0=Date.now(),w=null,url="",timer=0,over=false;
function end(r){if(over)return;over=true;clearTimeout(timer);try{w&&w.terminate()}catch(e){}try{url&&URL.revokeObjectURL(url)}catch(e){}r.ms=Date.now()-t0;tell({result:r})}
try{url=URL.createObjectURL(new Blob([__WORKER__.replace("__CODE__",function(){return String(m.code||"")})],{type:"text/javascript"}));w=new Worker(url)}catch(e){return end({ok:false,out:"",error:"This browser can't run code in a sealed worker.",unsupported:true})}
w.onmessage=function(e){end(e.data&&typeof e.data==="object"?e.data:{ok:false,out:"",error:"No result."})};
w.onerror=function(e){try{e.preventDefault()}catch(x){}end({ok:false,out:"",error:String(e.message||"The code has a mistake in it and did not start.").slice(0,500)})};
timer=setTimeout(function(){end({ok:false,out:"",error:"It took longer than "+(__RUN_MS__/1000)+" seconds, so it was stopped.",timeout:true})},__RUN_MS__);
w.postMessage(m.data===undefined?null:m.data);
}
tell({ready:true});
})();`;

const script = SHELL_SCRIPT
  .replace("__PRELUDE__", () => JSON.stringify(PRELUDE).replace(/<\//g, "<\\/"))
  .replace("__WORKER__", () => JSON.stringify(WORKER_SOURCE.replace("__CAPN__", String(RUN_OUT_CHARS))).replace(/<\//g, "<\\/"))
  .replace(/__RUN_MS__/g, String(RUN_MS));

export const FRAME_HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Domi canvas</title><style>html,body{margin:0;height:100%;background:#0b1015;color:#b4bec8;font:15px/1.5 system-ui,sans-serif}p{margin:24px;text-align:center}iframe{display:block;width:100%;height:100%;border:0}</style></head><body><p>Nothing here on its own. This is the sealed box Domi's chat page runs mini apps in.</p><script>${script}</script></body></html>`;

/** The frame, for GET and HEAD. It reads nothing from the request. */
export function frameResponse(request) {
  return new Response(request?.method === "HEAD" ? null : FRAME_HTML, { status: 200, headers: FRAME_HEADERS });
}
