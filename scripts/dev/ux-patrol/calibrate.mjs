// CPU calibration for ux-patrol (docs/ux-patrol.md, CPU calibration).
// A fixed slowdown (4x) means a different phone on every host. Instead a
// mobile profile names a CPU tier, and each run measures the host with the
// Lighthouse BenchmarkIndex, then bisects the CDP throttling rate until the
// throttled score matches the tier. This is the method of the Chrome
// DevTools CPU calibration (Chrome 134+), with its tier scores; the
// benchmark function is Lighthouse's (Apache-2.0), as embedded in DevTools
// (BSD-3-Clause). Only the main thread is throttled: GPU, raster, memory
// bandwidth and thermal limits are not modelled.

/** Target BenchmarkIndex per tier (DevTools calibration constants). */
export const CPU_TIERS = {
  mid: { score: 1000, like: 'Pixel 5' },
  low: { score: 264, like: 'Moto G4 Power 2022' },
}

// 1 s windows (Lighthouse's default). DevTools uses 250 ms; on this
// project's measurements that gave 5-10% spread between samples at 3-11x,
// 1 s gave 1.4-3.6% and 2 s picked up GC and scheduler outliers.
const BENCH_MS = 1000
// close enough: within 2% (DevTools uses 10 points)
const tolerance = (target) => Math.max(10, target * 0.02)
const SAMPLES = 3
// a verified score further than 5% from the tier is corrected, then flagged
export const MAX_ERROR = 0.05

// Lighthouse BenchmarkIndex: average of a GC-heavy string build and an
// array copy, iterations per second / 10. 1000+ is desktop class.
function computeBenchmarkIndex(duration) {
  const halfTime = duration / 2
  function gc() {
    const start = Date.now()
    let iterations = 0
    while (Date.now() - start < halfTime) {
      let s = ''
      for (let j = 0; j < 10000; j++) s += 'a'
      if (s.length === 1) throw new Error('never')
      iterations++
    }
    return Math.round(iterations / 10 / ((Date.now() - start) / 1000))
  }
  function noGc() {
    const a = []
    const b = []
    for (let i = 0; i < 100000; i++) a[i] = b[i] = i
    const start = Date.now()
    let iterations = 0
    // check the clock every 10th pass (V8 JCC alignment cliff on some Intel CPUs)
    while (iterations % 10 !== 0 || Date.now() - start < halfTime) {
      const src = iterations % 2 === 0 ? a : b
      const tgt = iterations % 2 === 0 ? b : a
      for (let j = 0; j < src.length; j++) tgt[j] = src[j]
      iterations++
    }
    return Math.round(iterations / 10 / ((Date.now() - start) / 1000))
  }
  return (gc() + noGc()) / 2
}

// the throttling backend keeps hundredths
const hundredths = (n) => Number(n.toFixed(2))
const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]

async function openBench(browser, visible) {
  const context = await browser.newContext()
  const page = await context.newPage()
  await page.goto('about:blank')
  if (visible) await page.bringToFront()
  const cdp = await context.newCDPSession(page)
  await page.evaluate(`window.__bench = () => (${computeBenchmarkIndex})(${BENCH_MS})`)
  const score = async (rate, samples = SAMPLES) => {
    await cdp.send('Emulation.setCPUThrottlingRate', { rate })
    const xs = []
    for (let i = 0; i < samples; i++) xs.push(await page.evaluate('__bench()'))
    return median(xs)
  }
  await score(1, 1) // warm up: let V8 optimise
  return { score, close: () => context.close() }
}

/** Unthrottled host score, for drift checks around a run. */
export async function hostScore(browser, visible) {
  const b = await openBench(browser, visible)
  try { return await b.score(1) } finally { await b.close() }
}

/**
 * Find the throttling rate per tier. Returns { host_score, tiers: { mid:
 * { target, rate, score, error_pct } | { target, error } } }.
 */
export async function calibrate(browser, { visible = false, tiers = Object.keys(CPU_TIERS) } = {}) {
  const started = Date.now()
  const b = await openBench(browser, visible)
  const cache = new Map()
  // bisect on single samples; the result is verified on a median
  const run = async (rate) => {
    if (!cache.has(rate)) cache.set(rate, await b.score(rate, 1))
    return cache.get(rate)
  }
  try {
    const host = await b.score(1)
    cache.set(1, host)
    const out = { host_score: host, tiers: {} }
    // lowest tier first; its rate bootstraps the faster tiers
    const order = [...tiers].sort((x, y) => CPU_TIERS[x].score - CPU_TIERS[y].score)
    let anchor = null
    for (const tier of order) {
      const target = CPU_TIERS[tier].score
      if (host < target) { out.tiers[tier] = { target, error: `host scores ${host}, slower than the ${tier} tier` }; continue }
      let lo = 1
      let hi = host / target * 1.5
      if (anchor) { const r = anchor.rate * anchor.target / target; lo = Math.max(1, r * 0.75); hi = r * 1.25 }
      // widen until the bracket holds the target
      while (await run(hundredths(hi)) > target && hi < 100) hi *= 1.5
      while (lo > 1 && await run(hundredths(lo)) < target) lo = Math.max(1, lo / 1.5)
      let rate = hundredths((lo + hi) / 2)
      for (let i = 0; i < 10; i++) {
        rate = hundredths((lo + hi) / 2)
        const s = await run(rate)
        if (Math.abs(s - target) < tolerance(target)) break
        if (s < target) hi = rate
        else lo = rate
      }
      // verify on a fresh median; host speed wanders (hybrid cores, turbo),
      // so correct off-target results in proportion (score ~ 1/rate)
      let score = await b.score(rate)
      for (let k = 0; k < 2 && Math.abs(score - target) / target > MAX_ERROR; k++) {
        rate = hundredths(Math.max(1, rate * score / target))
        score = await b.score(rate)
      }
      const errorPct = Math.round(((score - target) / target) * 1000) / 10
      out.tiers[tier] = { target, rate, score, error_pct: errorPct, ...(Math.abs(errorPct) > MAX_ERROR * 100 ? { unstable: true } : {}) }
      anchor = { rate, target }
    }
    out.duration_ms = Date.now() - started
    return out
  } finally {
    await b.close()
  }
}
