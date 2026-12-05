// Screenshots of every Domi screen at 1440x900 and 390x844: node scripts/shots.mjs <baseUrl> <outDir> [photo.jpg]
// Against `wrangler dev` with the real AI this spends a little (about $0.01 for the whole set).
import { chromium } from "playwright";
import { existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";

const [, , base = "http://127.0.0.1:8790", out = "shots", photoArg] = process.argv;
mkdirSync(out, { recursive: true });
const photo = photoArg || fileURLToPath(new URL("../test/fixtures/cat.jpg", import.meta.url));
const shell = `${homedir()}/Library/Caches/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-mac-arm64/chrome-headless-shell`;
const browser = await chromium.launch({
  ...(existsSync(shell) ? { executablePath: shell } : {}),
  args: ["--mute-audio", "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"],
});
const idle = (p) => p.waitForFunction(() => !document.body.classList.contains("busy"), null, { timeout: 90000 });
const studyIdle = (p) => p.waitForFunction(() => !document.querySelector("#sSend.stop"), null, { timeout: 90000 });
const errors = [];

for (const [w, h] of [[1440, 900], [390, 844]]) {
  const size = `${w}x${h}`;
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 1, permissions: ["microphone"] });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(`${size}: ${e}`));
  page.on("console", (m) => { if (m.type() === "error") errors.push(`${size}: ${m.text()}`); });
  const shot = async (name, full = false) => { await page.waitForTimeout(500); await page.screenshot({ path: `${out}/${name}-${size}.png`, fullPage: full }); console.log("shot", name, size); };

  await page.goto(base + "/", { waitUntil: "networkidle" });
  await shot("empty");

  await page.fill("#q", "What's in the news today?");
  await page.keyboard.press("Enter");
  await page.waitForSelector(".turn .sources a.src", { timeout: 90000 });
  await idle(page);
  await shot("answer-sources");

  await page.click("#newchat");
  await page.click("#plus");
  await shot("tools-menu");
  await page.click("#menu [data-act=image]");
  await page.fill("#q", "a taco truck parked on a San Diego beach at golden hour, photo style");
  await page.keyboard.press("Enter");
  await page.waitForSelector(".turn figure.art img", { timeout: 90000 });
  await idle(page);
  await page.evaluate(() => document.querySelector(".turn figure.art")?.scrollIntoView({ block: "center" }));
  await shot("image-answer");

  await page.click("#newchat");
  await page.setInputFiles("#photoIn", photo);
  await page.waitForSelector(".pill.photo img");
  await page.fill("#q", "What's going on in this photo?");
  await page.keyboard.press("Enter");
  await page.waitForSelector(".me-photo");
  await idle(page);
  await shot("photo-answer");

  await page.click("#newchat");
  await page.click("#chips [data-act=brief]");
  await page.waitForSelector(".brief", { timeout: 60000 });
  await shot("daily-brief", true);

  // Share card preview on the photo answer would need an answer: use the brief-free route.
  await page.click("#newchat");
  await page.fill("#q", "Give me one fun fact about San Diego.");
  await page.keyboard.press("Enter");
  await page.waitForSelector(".turn .acts .act", { timeout: 90000 });
  await idle(page);
  await page.click(".turn .act:has-text('Share')");
  await page.waitForSelector("dialog.sheet img");
  await shot("share-card");
  await page.click("dialog.sheet .icon-btn");

  await page.click("#voice");
  await page.waitForSelector("#voiceUI:not([hidden])");
  await page.waitForTimeout(700);
  await page.screenshot({ path: `${out}/voice-mode-${size}.png` });
  console.log("shot voice-mode", size);
  await page.click("#vend");

  // Study
  await page.goto(base + "/study", { waitUntil: "networkidle" });
  await page.evaluate(() => sessionStorage.clear());
  await page.reload({ waitUntil: "networkidle" });
  await shot("study-empty");
  await page.fill("#sq", "I don't get how to solve 3x + 7 = 22");
  await page.keyboard.press("Enter");
  await page.waitForSelector("#sThread .turn .md:not(.cursor)", { timeout: 90000 });
  await studyIdle(page);
  await page.evaluate(() => document.querySelector("#sThread .turn")?.scrollIntoView({ block: "start" }));
  await shot("study-tutor");

  await page.click("[data-tab=quiz]");
  await page.fill("#mTopic", "the water cycle");
  await page.click("#mGo");
  await page.waitForSelector(".qz-opt", { timeout: 90000 });
  await page.click(".qz-opt >> nth=1");
  await page.waitForSelector(".qz-why:not([hidden])");
  await page.evaluate(() => document.querySelector(".qz")?.scrollIntoView({ block: "start" }));
  await shot("study-quiz");

  await page.click("[data-tab=cards]");
  await page.fill("#mTopic", "cell biology basics");
  await page.click("#mGo");
  await page.waitForSelector(".fc-card", { timeout: 90000 });
  await page.evaluate(() => document.querySelector(".fc")?.scrollIntoView({ block: "start" }));
  await shot("study-flashcards");
  await page.click(".fc-card");
  await page.waitForTimeout(700);
  await shot("study-flashcards-flipped");

  await page.click("[data-tab=timer]");
  await shot("study-timer");

  await page.goto(base + "/privacy", { waitUntil: "networkidle" });
  await shot("privacy");
  await ctx.close();
}
await browser.close();
console.log(errors.length ? "console errors:\n" + errors.join("\n") : "no console errors");
