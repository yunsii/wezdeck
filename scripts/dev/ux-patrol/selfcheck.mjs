// ux-patrol selfcheck (docs/ux-patrol.md, Verification): serve fixture pages
// that each plant one defect, run the engine on a desktop and a mobile
// profile, and require every expected rule to fire, nothing unexpected on
// the clean pages, and no mutating request to reach the server.
// Expectations are `rule` or `rule@selector-substring`; `!` forbids.
import http from 'node:http'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { run, loadPlaywright, openBrowser } from './engine.mjs'
import { calibrate } from './calibrate.mjs'
import { DEVICES, checkDevice } from './devices.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const web = process.argv[process.argv.indexOf('--web') + 1]
// selfcheck runs headless by default; `--browser windows` checks the headed path
const BROWSER = process.argv.includes('--browser') ? process.argv[process.argv.indexOf('--browser') + 1] : 'headless'
const D = 'desktop-1440'
const M = 'android-mid'
const SCROLL = [{ scroll: { times: 2 } }, { snapshot: 'end' }]

const CASES = [
  { page: 'clean', steps: SCROLL, repeat: 3, expect: { [D]: [], [M]: [] }, exact: true },
  { page: 'ua', steps: [{ wait: 300 }], expect: { [D]: [], [M]: [] }, exact: true },
  { page: 'shift', steps: [{ wait: 1200 }], expect: { [D]: ['layout-shift'], [M]: ['layout-shift'] } },
  { page: 'loaf', steps: [{ wait: 600 }], expect: { [D]: ['loaf-over-budget'], [M]: ['loaf-over-budget'] } },
  { page: 'overflow', steps: [{ snapshot: 'end' }], expect: { [D]: ['overflow@tag', '!horizontal-scroll'], [M]: ['overflow@tag', 'horizontal-scroll@wide'] } },
  { page: 'target', steps: [{ snapshot: 'end' }], expect: { [D]: ['small-target@tiny', '!small-target@spaced', '!small-target@barlink'], [M]: ['mobile-tap-target@tiny', 'mobile-tap-target@mid', 'mobile-tap-target@spaced'] } },
  { page: 'error', steps: [{ wait: 300 }], expect: { [D]: ['hydration-error', 'console-error'], [M]: ['hydration-error'] } },
  { page: 'dup', steps: [{ wait: 300 }], expect: { [D]: ['duplicate-request@/api/data'], [M]: ['duplicate-request'] } },
  { page: 'jank', steps: SCROLL, repeat: 3, expect: { [D]: ['scroll-dropped-frames'], [M]: ['scroll-dropped-frames'] } },
  { page: 'noviewport', steps: [{ snapshot: 'end' }], expect: { [D]: ['!no-viewport-meta'], [M]: ['no-viewport-meta'] } },
  { page: 'flash', steps: [{ wait: 800 }], expect: { [D]: ['blank-flash'], [M]: ['blank-flash'] } },
  { page: 'overlap', steps: [{ snapshot: 'end' }], expect: { [D]: ['overlap@hidden-btn', '!overlap@ghost'], [M]: ['overlap@hidden-btn', '!overlap@ghost'] } },
  { page: 'fixed', steps: [{ snapshot: 'end' }], expect: { [D]: ['!fixed-cover'], [M]: ['fixed-cover@topbar'] } },
  {
    page: 'write', steps: [{ open: 'button.send' }, { wait: 300 }],
    readonly: { block_hosts: ['telemetry.example'], never_click: [] },
    expect: { [D]: [], [M]: [] }, blocked: ['write', 'telemetry', 'click'],
  },
]

const writes = []
const server = http.createServer((req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') writes.push(`${req.method} ${req.url}`)
  if (req.url.startsWith('/api/')) { res.setHeader('content-type', 'application/json'); return res.end('{}') }
  const name = req.url.slice(1).split('?')[0] || 'clean'
  let body
  try { body = readFileSync(join(here, 'fixtures', `${name}.html`), 'utf8') } catch { res.statusCode = 404; return res.end() }
  body = body.replace('__KIND__', req.headers['sec-ch-ua-mobile'] === '?1' ? 'mobile' : 'desktop')
  res.setHeader('content-type', 'text/html; charset=utf-8')
  res.end(body)
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const base = `http://127.0.0.1:${server.address().port}`
const out = mkdtempSync(join(tmpdir(), 'ux-patrol-selfcheck-'))
const failures = []

// the device check must refuse a profile whose UA and hints disagree
const mismatch = checkDevice(DEVICES[M], { uaMobile: false, uaHasMobile: true, hoverNone: true, coarse: true, touchPoints: 1, innerWidth: 412, dpr: 2.625 })
if (!mismatch.length) failures.push('device check accepted a mobile UA with desktop Client Hints')

const has = (cands, exp) => {
  const [rule, part] = exp.split('@')
  return cands.some((c) => c.rule === rule && (!part || (c.selector || '').includes(part)))
}

// calibrate once for every case; it must land a rate for the mid tier
let cpuCalibration
{
  const { browser, close } = await openBrowser(await loadPlaywright(web), BROWSER, false)
  try { cpuCalibration = await calibrate(browser, { visible: BROWSER === 'windows', tiers: ['mid'] }) } finally { await close() }
  const mid = cpuCalibration.tiers.mid
  console.log(`calibrate  host ${cpuCalibration.host_score}, mid tier ${mid.rate ?? '-'}x -> ${mid.score ?? mid.error} (${mid.error_pct ?? '-'}%)`)
  if (!mid.rate) failures.push(`calibration: ${mid.error}`)
  else if (mid.unstable) console.error('selfcheck: warning: mid tier calibration off by more than 5%; host is noisy')
}

for (const c of CASES) {
  const t = Date.now()
  const summary = await run({
    scenario: { name: c.page, url: `${base}/${c.page}`, steps: c.steps, readonly: c.readonly || {} },
    // frame cases take the majority of 3 like production runs (host noise)
    devices: [D, M], repeat: c.repeat || 1, out: join(out, c.page), headed: false, web, browser: BROWSER, cpuCalibration, settleMs: 600, navTimeoutMs: 20000,
  })
  for (const e of summary.setup_errors) failures.push(`${c.page}: setup: ${e}`)
  for (const [dev, exps] of Object.entries(c.expect)) {
    const cands = summary.devices[dev]?.candidates || []
    for (const exp of exps) {
      if (exp.startsWith('!') ? has(cands, exp.slice(1)) : !has(cands, exp)) failures.push(`${c.page} ${dev}: expected ${exp}; got [${cands.map((x) => x.rule).join(', ')}]`)
    }
    if (c.exact && cands.length) failures.push(`${c.page} ${dev}: expected clean; got ${cands.map((x) => `${x.rule} (${x.summary})`).join('; ')}`)
  }
  for (const kind of c.blocked || []) {
    if (!summary.blocked.some((b) => b.kind === kind)) failures.push(`${c.page}: guard did not report a blocked ${kind}`)
  }
  const got = Object.fromEntries(Object.entries(summary.devices).map(([k, v]) => [k, (v.candidates || []).map((x) => x.rule)]))
  console.log(`${c.page.padEnd(11)} ${String(Date.now() - t).padStart(5)} ms  ${JSON.stringify(got)}`)
}
if (writes.length) failures.push(`mutating requests reached the server: ${writes.join(', ')}`)
server.close()
if (!process.env.UX_PATROL_KEEP) rmSync(out, { recursive: true, force: true })
else console.log(`kept: ${out}`)
if (failures.length) {
  console.log(`\nselfcheck FAILED (${failures.length}):`)
  for (const f of failures) console.log(`  - ${f}`)
  process.exit(1)
}
console.log(`\nselfcheck ok: ${CASES.length} fixtures × 2 devices, no write reached the server`)
