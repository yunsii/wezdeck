// Measurement body for web-jank-probe.sh, after a repro-session head
// (head-ego.mjs / head-playwright.mjs: `page`, `finish`). Prints `X <json>`
// when this browser paints no frames at all, else one `R <json>` with where
// the main thread went while the reply arrived. The shell appends the reply
// at CFG.epoch (ms since 1970): ego prints nothing until it exits, so a
// READY line could not be the cue.
await page.cdp("Emulation.setDeviceMetricsOverride", {
  width: CFG.w,
  height: CFG.h,
  deviceScaleFactor: CFG.dpr,
  mobile: true,
});
await page.cdp("Emulation.setTouchEmulationEnabled", {
  enabled: true,
  maxTouchPoints: 5,
});
// headless Chromium on this host sometimes fires no animation frames at all
// (docs/web-jank.md#traps-each-cost-hours-on-2026-12-31): every number below would be meaningless
await page.goto("about:blank");
const fps = await page.evaluate(
  () =>
    new Promise((done) => {
      let n = 0;
      const frame = () => {
        n++;
        requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
      setTimeout(() => done(n), 1000);
    }),
);
if (fps < 10) {
  console.log("X " + JSON.stringify({ fps }));
} else {
  await page.goto(
    `${CFG.base}/zh/console/sessions/${CFG.id}?remote=1#pair=${CFG.token}`,
    { timeout: 30000 },
  );
  await page.waitForFunction(
    () => document.querySelector("[data-chat-start]"),
    undefined,
    { timeout: 40000 },
  );
  // past the landing (chat-grow.tsx LANDING_MS): a reply arriving earlier
  // shows whole instead of streaming
  await page.waitForTimeout(3000);
  await page.cdp("Emulation.setCPUThrottlingRate", { rate: CFG.cpu });
  await page.evaluate(() => {
    const w = window;
    w.__jank = { lt: [], loaf: [], frames: [], ink: false, on: true };
    const j = w.__jank;
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) j.lt.push(e.duration);
    }).observe({ type: "longtask" });
    new PerformanceObserver((list) => {
      for (const e of list.getEntries())
        j.loaf.push({
          d: e.duration,
          style: e.styleAndLayoutStart
            ? e.startTime + e.duration - e.styleAndLayoutStart
            : 0,
          scripts: e.scripts.map((s) => ({
            d: s.duration,
            forced: s.forcedStyleAndLayoutDuration,
            invoker: s.invoker,
            fn: s.sourceFunctionName,
            file: (s.sourceURL || "").split("/").pop(),
            pos: s.sourceCharPosition,
          })),
        });
    }).observe({ type: "long-animation-frame" });
    let last = performance.now();
    const frame = (t) => {
      if (!j.on) return;
      j.frames.push(t - last);
      last = t;
      j.ink ||= document.querySelector("[data-ink]") !== null;
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  });
  await page.cdp("Performance.enable");
  const metrics = async () =>
    Object.fromEntries(
      (await page.cdp("Performance.getMetrics")).metrics.map((m) => [
        m.name,
        m.value,
      ]),
    );
  const before = await metrics();
  const replies = () =>
    page.evaluate(() => document.querySelectorAll(".message-agent").length);
  const had = await replies();
  // the page was not settled by the epoch: the reply may land mid-load
  const late = Date.now() > CFG.epoch - 1000;
  const wait = CFG.epoch - 1000 - Date.now();
  if (wait > 0) await page.waitForTimeout(wait);
  const start = Date.now();
  let arrivedMs = null;
  while (Date.now() - start < CFG.secs * 1000) {
    await page.waitForTimeout(500);
    if (arrivedMs === null && (await replies()) > had)
      arrivedMs = Date.now() - start;
  }
  const after = await metrics();
  const delta = (key) => Math.round((after[key] - before[key]) * 1000);
  const page_ = await page.evaluate(() => {
    const j = window.__jank;
    j.on = false;
    const sum = (list) => list.reduce((a, b) => a + b, 0);
    const gaps = j.frames.slice(1);
    const sorted = [...gaps].sort((a, b) => a - b);
    const by = {};
    for (const f of j.loaf)
      for (const s of f.scripts) {
        const key = [s.invoker, s.fn, s.file, s.pos].join("|");
        by[key] ||= { ms: 0, forced: 0, ...s };
        by[key].ms += s.d;
        by[key].forced += s.forced;
      }
    const top = Object.values(by)
      .sort((a, b) => b.ms - a.ms)
      .slice(0, 8)
      .map(({ ms, forced, invoker, fn, file, pos }) => ({
        ms: Math.round(ms),
        forced: Math.round(forced),
        invoker,
        fn,
        file,
        pos,
      }));
    return {
      visible: document.visibilityState,
      streamed: j.ink,
      frames: gaps.length,
      gaps50: gaps.filter((g) => g > 50).length,
      p95: Math.round(sorted[Math.floor(sorted.length * 0.95)] ?? 0),
      longtaskMs: Math.round(sum(j.lt)),
      loafMs: Math.round(sum(j.loaf.map((f) => f.d))),
      loafStyleLayoutMs: Math.round(sum(j.loaf.map((f) => f.style))),
      top,
    };
  });
  await page.cdp("Emulation.setCPUThrottlingRate", { rate: 1 });
  console.log(
    "R " +
      JSON.stringify({
        fps,
        late,
        replies: [had, await replies()],
        arrivedMs,
        busyMs: delta("TaskDuration"),
        scriptMs: delta("ScriptDuration"),
        styleMs: delta("RecalcStyleDuration"),
        layoutMs: delta("LayoutDuration"),
        styles: Math.round(after.RecalcStyleCount - before.RecalcStyleCount),
        layouts: Math.round(after.LayoutCount - before.LayoutCount),
        ...page_,
      }),
  );
}
await finish();
