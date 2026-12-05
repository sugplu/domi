// Draws the PNG icons, favicon.ico and the 1200x630 share card from HTML with Playwright.
// Run: node scripts/draw-assets.mjs                (everything)
//      node scripts/draw-assets.mjs favicon.ico    (only the files named)
import { chromium } from "playwright";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";

const root = new URL("../public/", import.meta.url);
const only = process.argv.slice(2);
const wanted = (out) => !only.length || only.some((name) => out.endsWith(name));
const font = (f) => `data:font/woff2;base64,${readFileSync(new URL(`fonts/${f}`, root)).toString("base64")}`;
const MARK = '<g transform="translate(24.93 0) skewX(-14)" fill="currentColor"><path d="M0 0H20V80H60V100H0Z"/><path d="M28 0H64L88 24V76L68 96V20H28Z"/><path d="M35 41H53V59H35Z"/></g>';
const css = `@font-face{font-family:"Inter";src:url(${font("inter-latin.woff2")})}@font-face{font-family:"Inter Tight";src:url(${font("inter-tight-latin.woff2")})}
*{margin:0;padding:0;box-sizing:border-box}body{background:#05070a;overflow:hidden}`;

function icon(size, pad) {
  const m = size * (1 - pad * 2);
  return `<style>${css}
  .i{width:${size}px;height:${size}px;position:relative;overflow:hidden;background:radial-gradient(120% 90% at 30% 10%,#0c3a2a 0%,#06140f 45%,#05070a 80%)}
  .g{position:absolute;inset:-20%;background:radial-gradient(closest-side at 70% 20%,rgba(25,198,192,.35),transparent),radial-gradient(closest-side at 25% 30%,rgba(0,176,112,.45),transparent)}
  svg{position:absolute;left:${(size - m) / 2 + m * 0.02}px;top:${(size - m * 0.885) / 2}px;width:${m}px;height:auto;color:#2FD394;filter:drop-shadow(0 0 ${size / 18}px rgba(47,211,148,.7))}
  </style><div class="i"><div class="g"></div><svg viewBox="0 0 113 100">${MARK}</svg></div>`;
}

const og = `<style>${css}
.c{width:1200px;height:630px;position:relative;overflow:hidden;font-family:"Inter";color:#f2f5f7}
.b{position:absolute;border-radius:50%;filter:blur(90px)}
.b1{width:820px;height:520px;left:-60px;top:-200px;background:radial-gradient(closest-side,#00b070,transparent);opacity:.6}
.b2{width:760px;height:560px;left:520px;top:-160px;background:radial-gradient(closest-side,#0fa7a8,transparent);opacity:.45}
.h{position:absolute;left:50%;top:540px;width:2600px;height:2600px;transform:translateX(-50%);border-radius:50%;background:#05070a;box-shadow:0 -2px 0 rgba(47,211,148,.6),0 -18px 60px rgba(0,176,112,.5),0 -60px 180px rgba(25,198,192,.3)}
.t{position:absolute;left:90px;top:96px}
.brand{display:flex;align-items:center;gap:16px;font:700 26px "Inter Tight";letter-spacing:.24em}
.brand svg{width:52px;color:#00B070;filter:drop-shadow(0 0 14px rgba(47,211,148,.6))}
h1{font:600 92px/1 "Inter Tight";letter-spacing:-.045em;margin-top:44px}
h1 span{background:linear-gradient(100deg,#e9fff5 0%,#6ff0bd 40%,#2FD394 60%,#5fe3df 100%);-webkit-background-clip:text;background-clip:text;color:transparent}
p{font-size:28px;color:#b4bec8;margin-top:26px}
.u{position:absolute;right:90px;bottom:120px;font:500 24px "Inter";color:#2FD394}
</style><div class="c"><div class="b b1"></div><div class="b b2"></div><div class="h"></div>
<div class="t"><div class="brand"><svg viewBox="0 0 113 100">${MARK}</svg>DOMI</div>
<h1>Ask anything.<br><span>Domi's already on it.</span></h1>
<p>Live news, weather and roads. Free. Nothing saved.</p></div>
<div class="u">domi.dominares.org</div></div>`;

const shell = `${homedir()}/Library/Caches/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-mac-arm64/chrome-headless-shell`;
const browser = await chromium.launch(existsSync(shell) ? { executablePath: shell } : {});
async function shoot(html, w, h, out) {
  if (!wanted(out)) return;
  const page = await browser.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: 1 });
  await page.setContent(html);
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: new URL(out, root).pathname });
  await page.close();
  console.log("drew", out);
}

/**
 * favicon.ico is what browsers, feed readers and link previews ask for when they are not told of another icon.
 * It is favicon.svg at 16, 32 and 48 px, each kept as a PNG inside the .ico (as dominares.org's own is).
 */
async function favicon(out, sizes = [16, 32, 48]) {
  if (!wanted(out)) return;
  const svg = readFileSync(new URL("favicon.svg", root), "utf8");
  const pngs = [];
  for (const s of sizes) {
    const page = await browser.newPage({ viewport: { width: s, height: s }, deviceScaleFactor: 1 });
    await page.setContent(`<style>*{margin:0}svg{display:block;width:${s}px;height:${s}px}</style>${svg}`);
    pngs.push(await page.screenshot({ omitBackground: true }));
    await page.close();
  }
  // ICONDIR (6 bytes), one ICONDIRENTRY (16 bytes) per picture, then the pictures.
  const head = Buffer.alloc(6 + 16 * pngs.length);
  head.writeUInt16LE(1, 2); // 1 = icon
  head.writeUInt16LE(pngs.length, 4);
  let at = head.length;
  pngs.forEach((png, i) => {
    const e = 6 + 16 * i;
    head.writeUInt8(sizes[i], e); // width
    head.writeUInt8(sizes[i], e + 1); // height
    head.writeUInt16LE(1, e + 4); // colour planes
    head.writeUInt16LE(32, e + 6); // bits per pixel
    head.writeUInt32LE(png.length, e + 8);
    head.writeUInt32LE(at, e + 12);
    at += png.length;
  });
  writeFileSync(new URL(out, root), Buffer.concat([head, ...pngs]));
  console.log("drew", out);
}

for (const [s, name] of [[180, "icon-180.png"], [192, "icon-192.png"], [512, "icon-512.png"]]) await shoot(icon(s, 0.2), s, s, `icons/${name}`);
await shoot(icon(512, 0.27), 512, 512, "icons/icon-512-maskable.png");
await shoot(og, 1200, 630, "og.png");
await favicon("favicon.ico");
await browser.close();
