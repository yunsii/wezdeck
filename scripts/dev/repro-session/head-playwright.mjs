// Playwright head for repro-session.sh --browser playwright (headless
// Chromium in WSL; prepended `const CFG = {...}`, body.mjs appended). Gives
// body.mjs the same `page` surface as head-ego.mjs. Headless Chromium did
// not scroll-anchor a mount that phones and ego did (2026-12-02): use it for
// logic and timing, not for scroll anchoring or paint.
import { createRequire } from "node:module";
// no display for headless Chromium: a stuck WSLg compositor kept its GPU
// process from starting, and no frame was ever painted (docs/web-jank.md#traps-each-cost-hours-on-2026-12-31)
delete process.env.WAYLAND_DISPLAY;
delete process.env.DISPLAY;
const require = createRequire(CFG.web + "/package.json");
const { chromium } = require("@playwright/test");
const browser = await chromium.launch();
const context = await browser.newContext({ locale: "zh-CN" });
const raw = await context.newPage();
const session = await context.newCDPSession(raw);
const page = {
  goto: (url, opts) => raw.goto(url, opts),
  evaluate: (fn, arg) => raw.evaluate(fn, arg),
  cdp: (method, params) => session.send(method, params),
  fill: (selector, value) => raw.fill(selector, value),
  press: (selector, key) => raw.press(selector, key),
  click: (selector) => raw.click(selector),
  waitForFunction: (fn, arg, opts) => raw.waitForFunction(fn, arg, opts),
  waitForTimeout: (ms) => raw.waitForTimeout(ms),
};
const finish = () => browser.close();
