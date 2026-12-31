// ux-patrol run engine (docs/ux-patrol.md). Called by ux-patrol.sh with
// `--config FILE` (scenario as JSON plus CLI overrides) and `--out DIR`.
// For each device × locale × theme × repeat: fresh context, read-only
// guard, device profile, page collectors; walks the scenario's intents,
// records painted frames per step, scans layout, then runs the detectors.
// Exit 0 clean, 1 candidates, 2 setup error.
import { createRequire } from 'node:module'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, dirname, relative } from 'node:path'
import { writeMarks } from './marks.mjs'
import { cpus, loadavg } from 'node:os'
import { fileURLToPath } from 'node:url'
import { calibrate, hostScore, CPU_TIERS } from './calibrate.mjs'
import { DEVICES, applyProfile, PAGE_DEVICE_PROBE, checkDevice } from './devices.mjs'
import { contextOptions, installGuard } from './guard.mjs'
import { loadAuth, checkSignedIn } from './auth.mjs'
import { layoutScan } from './layout.mjs'
import { DEFAULT_BUDGETS, detectRun, frameStats, majority } from './detect.mjs'
import { runStep } from './intents.mjs'
import { launchWindowsChrome, displayHz } from './windows.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const INJECT = readFileSync(join(here, 'inject.js'), 'utf8')

function args(argv) {
  const a = {}
  for (let i = 0; i < argv.length; i++) if (argv[i].startsWith('--')) a[argv[i].slice(2)] = argv[i + 1]
  return a
}

export async function loadPlaywright(webDir) {
  const require = createRequire(join(webDir, 'package.json'))
  return require('@playwright/test')
}

const budgetsFor = (scenario, name, cls) => ({
  ...DEFAULT_BUDGETS, ignore_errors: scenario.ignore_errors || [], ...(scenario.budgets?.default || {}), ...(scenario.budgets?.[cls] || {}), ...(scenario.budgets?.[name] || {}),
})

const urlFor = (scenario, locale) => (locale && scenario.url_template ? scenario.url_template.replace('{locale}', locale) : scenario.url)

async function startTrace(cdp) {
  const ts = []
  const sizes = []
  const data = []
  const onData = (e) => {
    for (const v of e.value) if (v.name === 'Screenshot' && v.args?.snapshot) { ts.push(v.ts); sizes.push(v.args.snapshot.length); data.push(v.args.snapshot) }
  }
  const params = {
    traceConfig: { includedCategories: ['disabled-by-default-devtools.screenshot'], recordMode: 'recordAsMuchAsPossible' },
    transferMode: 'ReportEvents',
  }
  const end = async () => {
    const done = new Promise((r) => cdp.once('Tracing.tracingComplete', r))
    await cdp.send('Tracing.end').catch(() => {})
    // slow profiles (6× CPU) can take well over 10 s to flush
    await Promise.race([done, new Promise((r) => setTimeout(r, 30000))])
  }
  cdp.on('Tracing.dataCollected', onData)
  try {
    await cdp.send('Tracing.start', params)
  } catch {
    // an earlier flush did not finish: end it and try once more; a step
    // without frames is better than losing the whole repeat
    await end()
    ts.length = sizes.length = data.length = 0
    try { await cdp.send('Tracing.start', params) } catch { cdp.off('Tracing.dataCollected', onData); return async () => ({ ts: [], sizes: [], data: [], failed: true }) }
  }
  return async () => {
    await end()
    cdp.off('Tracing.dataCollected', onData)
    return { ts, sizes, data }
  }
}

/** Frames whose JPEG is far smaller than both neighbours: a transient near-empty paint. */
function blankFlashes(sizes) {
  const out = []
  for (let i = 1; i < sizes.length - 1; i++) {
    const around = Math.min(sizes[i - 1], sizes[i + 1])
    if (around > 4000 && sizes[i] < around * 0.35) out.push({ index: i, ratio: Math.round((sizes[i] / around) * 100) / 100 })
  }
  return out
}

async function runOnce(pw, browser, scenario, device, deviceName, variant, cfg, saveEvidence) {
  const context = await browser.newContext({
    ...contextOptions(),
    viewport: { width: device.width, height: device.height },
    screen: { width: device.width, height: device.height },
    deviceScaleFactor: device.dpr, isMobile: device.class === 'mobile', hasTouch: device.touch,
    locale: variant.locale || undefined, colorScheme: variant.theme || 'light',
    // login state lives only in this process; contexts are off-the-record
    ...(cfg.authState ? { storageState: cfg.authState } : {}),
  })
  const blocked = await installGuard(context, scenario.readonly)
  await context.addInitScript(INJECT)
  const page = await context.newPage()
  if (cfg.browser === 'windows') await page.bringToFront()
  const cdp = await context.newCDPSession(page)
  await applyProfile(cdp, device, browser.version(), variant.theme)
  const requests = []
  const reqStart = new Map()
  page.on('request', (r) => reqStart.set(r, Date.now()))
  page.on('requestfinished', async (r) => {
    const res = await r.response().catch(() => null)
    requests.push({ t: reqStart.get(r) || Date.now(), method: r.method(), url: r.url(), type: r.resourceType(), status: res?.status() ?? 0 })
  })
  page.on('requestfailed', (r) => {
    const failure = r.failure()?.errorText || 'failed'
    requests.push({ t: reqStart.get(r) || Date.now(), tf: Date.now(), method: r.method(), url: r.url(), type: r.resourceType(), status: 0, failed: failure, blocked: /BLOCKED_BY_CLIENT/i.test(failure) })
  })
  const evDir = join(cfg.out, 'evidence', `${deviceName}${variant.tag}`)
  // evidence paths are relative to the run directory so a run can be moved
  // or served (ux-patrol serve) without rewriting them
  const relOut = (f) => relative(cfg.out, f)
  if (saveEvidence) mkdirSync(join(evDir, 'frames'), { recursive: true })

  const steps = []
  const skipped = []
  const url = urlFor(scenario, variant.locale)
  const record = async (name, intent, fn, scroll = false) => {
    // a navigation restarts the page clock: the load step starts at 0
    const t0 = intent === 'goto' ? 0 : await page.evaluate(() => performance.now()).catch(() => 0)
    const d0 = Date.now()
    const stop = await startTrace(cdp)
    let note = null
    try { note = await fn() } catch (e) { note = { error: e.message.split('\n')[0] } }
    await page.waitForTimeout(cfg.settleMs)
    const trace = await stop()
    const t1 = await page.evaluate(() => performance.now()).catch(() => t0)
    steps.push({ name, intent, t0, t1, d0, d1: Date.now(), scroll, note, trace })
  }

  await record('load', 'goto', async () => {
    await page.goto(url, { waitUntil: 'load', timeout: cfg.navTimeoutMs })
  })
  if (cfg.authState && (await checkSignedIn(page, scenario.auth)) === false) {
    // measuring a signed-out page as signed-in would mislead: stop here
    await context.close()
    throw new Error(`not signed in: ${scenario.auth.signed_in} is not on the page (session expired? sign in again at the source)`)
  }
  let seen = await page.evaluate(PAGE_DEVICE_PROBE)
  let problems = checkDevice(device, seen)
  if (problems.length) {
    // Playwright's own page setup can land a UA override without Client
    // Hints after ours (seen as userAgentData=null); re-apply once and reload
    await applyProfile(cdp, device, browser.version(), variant.theme)
    await page.reload({ waitUntil: 'load', timeout: cfg.navTimeoutMs })
    seen = await page.evaluate(PAGE_DEVICE_PROBE)
    problems = checkDevice(device, seen)
    seen.profileRetried = true
  }
  if (problems.length) {
    await context.close()
    return { setupError: `device profile not applied: ${problems.join(', ')}`, seen }
  }
  const ctx = { page, cdp, device, scenario, blocked, skipped, 
    // synthesized touch gestures only fire touchstart, headed or not (tested
    // 2026-12-05), so touch drags are dispatched event by event everywhere
    realTouch: false }
  const minTarget = device.class === 'mobile' ? 44 : 24
  // crops are cut right after the scan: bboxes are viewport coordinates
  let cropN = 0
  const scan = async (label) => {
    const layout = await page.evaluate(layoutScan, { minTarget, mobile: device.class === 'mobile', limit: 8 }).catch(() => null)
    if (!layout || !saveEvidence) return layout
    const items = [layout.horizontal?.offenders?.[0], ...layout.overflow, ...layout.small, ...layout.overlap, layout.fixedCover?.layers?.[0]].filter((x) => x?.bbox)
    // the viewport as the scan saw it, in CSS pixels, so every bbox of this
    // scan lands on it unchanged (marks.json, the review page draws on it)
    const shotFile = join(evDir, `shot-${label}.jpg`)
    const shot = await page.screenshot({ path: shotFile, type: 'jpeg', quality: 75, scale: 'css' }).then(() => relOut(shotFile)).catch(() => null)
    if (shot) for (const it of items) it.shot = shot
    for (const it of items) {
      const [x, y, w, h] = it.bbox
      if (w < 1 || h < 1) continue
      // clip is in document coordinates; bboxes are viewport coordinates
      const clip = { x: Math.max(0, x - 24 + layout.scroll.x), y: Math.max(0, y - 24 + layout.scroll.y), width: Math.min(device.width, w + 48), height: Math.min(device.height, h + 48) }
      const file = join(evDir, `crop-${String(++cropN).padStart(3, '0')}.jpg`)
      await page.screenshot({ path: file, type: 'jpeg', quality: 70, clip }).then(() => { it.crop = relOut(file) }).catch(() => {})
    }
    return layout
  }
  for (const [i, step] of (scenario.steps || []).entries()) {
    if (step.only && step.only !== device.class) continue
    const intent = Object.keys(step).find((k) => k !== 'only')
    const name = `${i + 1}-${intent}`
    const gesture = intent === 'swipe' || (intent === 'scroll' && step.scroll?.to !== 'top')
    await record(name, intent, () => runStep(ctx, intent, step[intent]), gesture)
    if (intent === 'snapshot') steps.at(-1).layout = await scan(name)
  }
  const finalLayout = await scan('final')
  const uxp = await page.evaluate(() => {
    const P = window.__uxp
    return { loaf: P.loaf, longtask: P.longtask, shifts: P.shifts, events: P.events, errors: P.errors, load: P.load, hidden: P.hidden, visible: document.visibilityState === 'visible' }
  })
  if (uxp.hidden.length || !uxp.visible) {
    await context.close()
    return { setupError: `the page was hidden during the run (${JSON.stringify(uxp.hidden.slice(0, 3))}); keep the patrol window in front and uncovered` }
  }
  const pageDeviceProbe = seen

  const within = (arr, s) => arr.filter((x) => x.t >= s.t0 && x.t < s.t1)
  const stepAt = (t) => (steps.find((s) => t >= s.t0 && t < s.t1) || steps[0]).name
  const runSteps = []
  const lastEnd = steps.at(-1).d1
  const guardHosts = [...new Set(blocked.filter((b) => b.kind !== 'click').map((b) => { try { return new URL(b.url).hostname } catch { return '' } }).filter(Boolean))]
  for (const [i, s] of steps.entries()) {
    const frames = frameStats(s.trace.ts, 1000 / cfg.displayHz)
    const flashes = blankFlashes(s.trace.sizes)
    const step = {
      name: s.name, intent: s.intent, scroll: s.scroll, note: s.note, touchDispatch: device.touch && !ctx.realTouch,
      loaf: within(uxp.loaf, s), events: within(uxp.events, s), errors: within(uxp.errors, s),
      // failures after the last step are the context closing on in-flight media
      requests: requests.filter((r) => r.t >= s.d0 && r.t < s.d1 && !(r.tf && r.tf > lastEnd)), frames,
      guardHosts, blockedWrites: blocked.filter((b) => b.kind === 'write' && b.t >= s.d0 && b.t < s.d1).length,
      blankFlashes: flashes.map((f) => ({ ...f, files: [] })),
      layout: s.layout || (i === steps.length - 1 ? finalLayout : null),
    }
    if (saveEvidence) {
      const save = (idx) => {
        const file = join(evDir, 'frames', `${s.name}-f${String(idx).padStart(4, '0')}.jpg`)
        writeFileSync(file, Buffer.from(s.trace.data[idx], 'base64'))
        return relOut(file)
      }
      for (const f of step.blankFlashes) f.files = [f.index - 1, f.index, f.index + 1].map(save)
      if (frames && s.scroll && frames.jank_frames) {
        let worst = 1
        for (let k = 2; k < s.trace.ts.length; k++) if (s.trace.ts[k] - s.trace.ts[k - 1] > s.trace.ts[worst] - s.trace.ts[worst - 1]) worst = k
        step.frameFiles = [worst - 1, worst].map(save)
      }
    }
    runSteps.push(step)
  }
  let shot = null
  if (saveEvidence) {
    const file = join(evDir, 'final.jpg')
    shot = await page.screenshot({ path: file, type: 'jpeg', quality: 60 }).then(() => relOut(file)).catch(() => null)
  }
  const candidates = detectRun({ steps: runSteps, shifts: uxp.shifts, stepAt }, device, budgetsFor(scenario, deviceName, device.class))
  await context.close()
  return {
    candidates,
    metrics: {
      load: uxp.load,
      steps: runSteps.map((s) => ({ name: s.name, intent: s.intent, note: s.note, frames: s.frames, loaf_max: Math.max(0, ...s.loaf.map((l) => l.d)), requests: s.requests.length })),
      cls: Math.round(uxp.shifts.reduce((a, b) => a + b.v, 0) * 1000) / 1000,
      longtasks: uxp.longtask.length,
    },
    blocked, skipped, shot, pageDeviceProbe,
  }
}

function median(xs) {
  const v = xs.filter((x) => typeof x === 'number').sort((a, b) => a - b)
  return v.length ? v[Math.floor(v.length / 2)] : null
}

export async function openBrowser(pw, mode, headed) {
  if (mode === 'windows') {
    const { browser, close } = await launchWindowsChrome(pw)
    return { browser, close }
  }
  const browser = await pw.chromium.launch({ channel: 'chromium', headless: !headed })
  return { browser, close: () => browser.close() }
}

export async function run(cfg) {
  const scenario = cfg.scenario
  const pw = await loadPlaywright(cfg.web)
  const { browser, close: closeBrowser } = await openBrowser(pw, cfg.browser, cfg.headed)
  const visible = cfg.browser === 'windows'
  {
    const probe = await browser.newContext()
    const page = await probe.newPage()
    if (cfg.browser === 'windows') await page.bringToFront()
    cfg.displayHz = (await displayHz(page).catch(() => 60)) || 60
    await probe.close()
  }
  const started = Date.now()
  // frame and long-task numbers move with host load; record it so a noisy
  // run can be told apart from a slow page
  const load = () => Math.round((loadavg()[0] / cpus().length) * 100) / 100
  const summary = {
    host: { cpus: cpus().length, load_per_cpu_start: load() },
    scenario: scenario.name, url: scenario.url, browser: `chromium ${browser.version()}`,
    render: cfg.browser === 'windows' ? 'headed-windows' : cfg.headed ? 'headed-wsl' : 'headless', display_hz: cfg.displayHz,
    repeat: cfg.repeat, started: new Date(started).toISOString(), devices: {}, blocked: [], setup_errors: [],
  }
  const authCfg = cfg.auth === 'off' ? null : scenario.auth
  summary.auth = authCfg ? null : { source: 'none', ...(scenario.auth ? { disabled_by: '--auth off' } : {}) }
  if (authCfg) {
    try {
      const a = await loadAuth(authCfg, urlFor(scenario, scenario.locales?.[0]), { egoBin: cfg.egoBin })
      cfg.authState = a.state
      summary.auth = a.info
    } catch (e) {
      // never fall back to a signed-out run: the numbers would be for another page
      summary.auth = { source: authCfg.source, error: e.message.split('\n')[0] }
      summary.setup_errors.push(`auth: ${summary.auth.error}`)
      await closeBrowser()
      summary.duration_ms = Date.now() - started
      summary.candidate_count = 0
      writeFileSync(join(cfg.out, 'summary.json'), JSON.stringify(summary, null, 2))
      return summary
    }
  }
  const deviceNames = cfg.devices.length ? cfg.devices : scenario.devices || ['desktop-1440']
  // calibrated CPU tiers: the same phone speed on any host (calibrate.mjs)
  const tiers = [...new Set(deviceNames.map((n) => DEVICES[n]?.engine === 'chromium' && DEVICES[n].cpu_target).filter(Boolean))]
  if (tiers.length) {
    try {
      // a caller running many short runs (selfcheck) calibrates once
      summary.cpu_calibration = cfg.cpuCalibration || await calibrate(browser, { visible, tiers })
    } catch (e) {
      summary.cpu_calibration = { error: e.message.split('\n')[0] }
    }
  }
  const cpuRuns = []
  const effective = (device) => {
    if (!device.cpu_target) return { ...device, cpu_source: device.cpu > 1 ? 'fixed' : 'none' }
    const t = summary.cpu_calibration?.tiers?.[device.cpu_target]
    if (t?.rate) return { ...device, cpu: t.rate, cpu_source: `calibrated ${device.cpu_target} tier` }
    // host slower than the tier: run unthrottled; calibration failed: fixed
    if (t?.error) return { ...device, cpu: 1, cpu_source: `host below ${device.cpu_target} tier, unthrottled` }
    return { ...device, cpu_source: `fixed ${device.cpu}x (calibration failed)` }
  }
  const locales = scenario.locales?.length ? scenario.locales : [null]
  const themes = scenario.themes?.length ? scenario.themes : ['light']
  let total = 0
  for (const name of deviceNames) {
    const device = DEVICES[name] && effective(DEVICES[name])
    if (!device) { summary.setup_errors.push(`unknown device ${name}`); continue }
    if (device.engine !== 'chromium') { summary.devices[name] = { skipped: 'WebKit (L2) is not implemented yet' }; continue }
    for (const locale of locales) for (const theme of themes) {
      const variant = { locale, theme, tag: `${locale ? '-' + locale : ''}${themes.length > 1 ? '-' + theme : ''}` }
      const key = `${name}${variant.tag}`
      const runs = []
      for (let r = 0; r < cfg.repeat; r++) {
        let res
        // host speed wanders (other load, turbo): re-measure before every
        // calibrated run and rescale the tier rate (score ~ 1/rate)
        let dev = device
        if (device.cpu_source.startsWith('calibrated')) {
          const now = await hostScore(browser, visible).catch(() => null)
          const base = summary.cpu_calibration.host_score
          const rate = now ? Math.max(1, Number((device.cpu * now / base).toFixed(2))) : device.cpu
          dev = { ...device, cpu: rate }
          cpuRuns.push({ device: key, run: r, host_score: now, rate })
        }
        try { res = await runOnce(pw, browser, scenario, dev, name, variant, cfg, r === 0) } catch (e) { res = { setupError: e.message.split('\n')[0] } }
        if (res.setupError) { summary.setup_errors.push(`${key}: ${res.setupError}`); break }
        runs.push(res)
      }
      if (!runs.length) continue
      const candidates = majority(runs.map((r) => r.candidates)).map((c) => ({ ...c, device: name, device_class: device.class, fidelity: 'L1', render: summary.render, locale, theme }))
      total += candidates.length
      for (const b of runs[0].blocked) summary.blocked.push({ device: key, ...b })
      summary.devices[key] = {
        device: name, class: device.class,
        cpu: { source: device.cpu_source, rates: cpuRuns.filter((c) => c.device === key).map((c) => c.rate), ...(device.cpu_source.startsWith('calibrated') ? {} : { rate: device.cpu }) }, locale, theme, page_device_probe: runs[0].pageDeviceProbe,
        metrics: {
          lcp_ms: median(runs.map((r) => r.metrics.load.lcp)), fcp_ms: median(runs.map((r) => r.metrics.load.fcp)),
          cls: median(runs.map((r) => r.metrics.cls)), longtasks: median(runs.map((r) => r.metrics.longtasks)),
          steps: runs[0].metrics.steps,
        },
        skipped_steps: runs[0].skipped, screenshot: runs[0].shot, candidates,
      }
      // the mark layer for the review page and annotate (marks.mjs)
      writeMarks(cfg.out, { key, name, cls: device.class, width: device.width, height: device.height },
        { scenario: scenario.name, url: urlFor(scenario, locale), started: summary.started, render: summary.render }, candidates)
    }
  }
  if (summary.cpu_calibration?.host_score && !cfg.cpuCalibration) {
    // drift: the calibration holds only while the host stays as fast
    const end = await hostScore(browser, visible).catch(() => null)
    const start = summary.cpu_calibration.host_score
    summary.cpu_calibration.host_score_end = end
    summary.cpu_calibration.drift_pct = end ? Math.round(((end - start) / start) * 1000) / 10 : null
    summary.cpu_calibration.runs = cpuRuns
  }
  await closeBrowser()
  summary.duration_ms = Date.now() - started
  summary.host.load_per_cpu_end = load()
  summary.host.busy = Math.max(summary.host.load_per_cpu_start, summary.host.load_per_cpu_end) > 0.5
  summary.candidate_count = total
  writeFileSync(join(cfg.out, 'summary.json'), JSON.stringify(summary, null, 2))
  return summary
}

if (import.meta.url === `file://${process.argv[1]}` && process.argv.includes('--calibrate')) {
  const a = args(process.argv.slice(2).filter((x) => x !== '--calibrate' && x !== '--json'))
  const pw = await loadPlaywright(a.web)
  const mode = a.browser || 'headless'
  const { browser, close } = await openBrowser(pw, mode, false)
  try {
    const r = await calibrate(browser, { visible: mode === 'windows' })
    r.browser = `chromium ${browser.version()}`
    if (process.argv.includes('--json')) console.log(JSON.stringify(r, null, 2))
    else {
      console.log(`host BenchmarkIndex ${r.host_score} (${r.browser}, ${mode}), ${r.duration_ms} ms`)
      for (const [tier, t] of Object.entries(r.tiers)) {
        console.log(t.error ? `  ${tier.padEnd(4)} target ${t.target}: ${t.error}`
          : `  ${tier.padEnd(4)} target ${t.target} (${CPU_TIERS[tier].like}): rate ${t.rate.toFixed(1)}x -> score ${t.score} (${t.error_pct > 0 ? '+' : ''}${t.error_pct}%)${t.unstable ? ' UNSTABLE' : ''}`)
      }
    }
  } finally { await close() }
  process.exit(0)
}

if (import.meta.url === `file://${process.argv[1]}` && !process.argv.includes('--calibrate')) {
  const a = args(process.argv.slice(2))
  const cfg = JSON.parse(readFileSync(a.config, 'utf8'))
  mkdirSync(cfg.out, { recursive: true })
  const summary = await run(cfg)
  const ran = Object.values(summary.devices).filter((d) => !d.skipped).length
  for (const e of summary.setup_errors) console.error(`ux-patrol: setup: ${e}`)
  const unstable = Object.entries(summary.cpu_calibration?.tiers || {}).filter(([, t]) => t.unstable).map(([k, t]) => `${k} ${t.error_pct}%`)
  if (unstable.length) console.error(`ux-patrol: warning: CPU calibration off target (${unstable.join(', ')}); mobile numbers are less comparable across hosts`)
  if (summary.cpu_calibration?.error) console.error(`ux-patrol: warning: CPU calibration failed (${summary.cpu_calibration.error}); fixed multipliers used`)
  {
    // per-run rescaling absorbs drift; warn when the host swung widely anyway
    const scores = (summary.cpu_calibration?.runs || []).map((r) => r.host_score).filter(Boolean)
    const swing = scores.length ? (Math.max(...scores) - Math.min(...scores)) / Math.min(...scores) : 0
    if (swing > 0.25) console.error(`ux-patrol: warning: host speed varied ${Math.round(swing * 100)}% between runs (rates rescaled per run)`)
  }
  if (summary.host.busy) console.error(`ux-patrol: warning: host load per CPU reached ${Math.max(summary.host.load_per_cpu_start, summary.host.load_per_cpu_end)}; frame and long-task numbers may be inflated`)
  console.log(`ux-patrol: ${summary.candidate_count} candidate(s) on ${ran} device run(s), ${summary.blocked.length} blocked request(s), ${summary.duration_ms} ms`)
  process.exit(ran === 0 || summary.setup_errors.length ? 2 : summary.candidate_count ? 1 : 0)
}
