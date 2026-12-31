// ux-patrol selfcheck (docs/ux-patrol.md, Verification): serve fixture pages
// that each plant one defect, run the engine on a desktop and a mobile
// profile, and require every expected rule to fire, nothing unexpected on
// the clean pages, and no mutating request to reach the server.
// Expectations are `rule` or `rule@selector-substring`; `!` forbids.
import http from 'node:http'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { run, loadPlaywright, openBrowser } from './engine.mjs'
import { calibrate } from './calibrate.mjs'
import { DEVICES, checkDevice } from './devices.mjs'
import { readMarks } from './marks.mjs'
import { createServer } from './serve.mjs'
import { existsSync } from 'node:fs'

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
  { page: 'target', steps: [{ snapshot: 'end' }], marks: true, expect: { [D]: ['small-target@tiny', '!small-target@spaced', '!small-target@barlink'], [M]: ['mobile-tap-target@tiny', 'mobile-tap-target@mid', 'mobile-tap-target@spaced'] } },
  // hit area, not box: padded pseudo-element, a parent with onclick, a React
  // onClick parent and a <label> all enlarge a 16 px control past 44 px; a
  // clickable banner around a close button is not its hit area
  { page: 'hitarea', steps: [{ snapshot: 'end' }], expect: {
    [D]: ['!small-target'],
    [M]: ['mobile-tap-target@bare', 'mobile-tap-target@lone', 'mobile-tap-target@inbanner', '!mobile-tap-target@pad', '!mobile-tap-target@inwrap', '!mobile-tap-target@inreact', '!mobile-tap-target@box'] } },
  { page: 'error', steps: [{ wait: 300 }], expect: { [D]: ['hydration-error', 'console-error'], [M]: ['hydration-error'] } },
  { page: 'dup', steps: [{ wait: 300 }], expect: { [D]: ['duplicate-request@/api/data'], [M]: ['duplicate-request'] } },
  { page: 'jank', steps: SCROLL, repeat: 3, expect: { [D]: ['scroll-dropped-frames'], [M]: ['scroll-dropped-frames'] } },
  { page: 'noviewport', steps: [{ snapshot: 'end' }], expect: { [D]: ['!no-viewport-meta'], [M]: ['no-viewport-meta'] } },
  { page: 'flash', steps: [{ wait: 800 }], expect: { [D]: ['blank-flash'], [M]: ['blank-flash'] } },
  { page: 'overlap', steps: [{ snapshot: 'end' }], expect: { [D]: ['overlap@hidden-btn', '!overlap@ghost'], [M]: ['overlap@hidden-btn', '!overlap@ghost'] } },
  { page: 'fixed', steps: [{ snapshot: 'end' }], expect: { [D]: ['!fixed-cover'], [M]: ['fixed-cover@topbar'] } },
  // login state: the cookie reaches the server, the signed-in marker is
  // checked, and a wrong session fails setup instead of running signed out
  {
    page: 'auth', steps: [{ snapshot: 'end' }],
    auth: { source: 'command', command: `printf '%s' '[{"name":"uxp_session","value":"ok","domain":"127.0.0.1","path":"/","httpOnly":true}]'`, signed_in: 'text=/Signed in as/' },
    expect: { [D]: [], [M]: [] }, exact: true, authCookies: 1,
  },
  {
    page: 'auth', label: 'auth-expired', steps: [{ snapshot: 'end' }],
    auth: { source: 'command', command: `printf '%s' '{"cookies":[{"name":"uxp_session","value":"stale","domain":"127.0.0.1","path":"/"}]}'`, signed_in: '#me' },
    expect: {}, setupError: /not signed in/,
  },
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
  const signedIn = /(?:^|;\s*)uxp_session=ok(?:;|$)/.test(req.headers.cookie || '')
  // rendered late, like a client-fetched account menu, and matched by a text= selector
  body = body.replace('__ME__', signedIn ? '<p id="me"></p><script>setTimeout(() => { me.textContent = "Signed in as tester" }, 1500)</script>' : '<a href="/login">Sign in</a>')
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
  const label = c.label || c.page
  const summary = await run({
    scenario: { name: label, url: `${base}/${c.page}`, steps: c.steps, readonly: c.readonly || {}, ...(c.auth ? { auth: c.auth } : {}) },
    // frame cases take the majority of 3 like production runs (host noise)
    devices: [D, M], repeat: c.repeat || 1, out: join(out, label), headed: false, web, browser: BROWSER, cpuCalibration, settleMs: 600, navTimeoutMs: 20000,
  })
  if (c.setupError) {
    if (!summary.setup_errors.some((e) => c.setupError.test(e))) failures.push(`${label}: expected a setup error ${c.setupError}; got [${summary.setup_errors.join('; ')}]`)
  } else for (const e of summary.setup_errors) failures.push(`${label}: setup: ${e}`)
  if (c.authCookies != null && summary.auth?.cookies !== c.authCookies) failures.push(`${label}: expected ${c.authCookies} login cookie(s); got ${JSON.stringify(summary.auth)}`)
  if (c.auth && JSON.stringify(summary).includes('"ok"')) failures.push(`${label}: a cookie value reached summary.json`)
  for (const [dev, exps] of Object.entries(c.expect)) {
    const cands = summary.devices[dev]?.candidates || []
    for (const exp of exps) {
      if (exp.startsWith('!') ? has(cands, exp.slice(1)) : !has(cands, exp)) failures.push(`${c.page} ${dev}: expected ${exp}; got [${cands.map((x) => x.rule).join(', ')}]`)
    }
    if (c.exact && cands.length) failures.push(`${c.page} ${dev}: expected clean; got ${cands.map((x) => `${x.rule} (${x.summary})`).join('; ')}`)
  }
  if (c.marks) {
    // every layout candidate lands on the shot it was measured on (marks.json)
    const docs = readMarks(join(out, label))
    for (const dev of [D, M]) {
      const doc = docs[dev]
      const layoutMarks = (doc?.marks || []).filter((m) => m.dimension === 'layout' || m.dimension === 'a11y')
      if (!layoutMarks.length) failures.push(`${label} ${dev}: marks.json has no layout marks`)
      for (const m of layoutMarks) {
        const shot = doc.shots.find((x) => x.id === m.shot)
        if (!shot || !m.bbox || !existsSync(join(out, label, shot.file))) failures.push(`${label} ${dev}: mark ${m.id} (${m.rule}) has no shot or box`)
      }
    }
  }
  for (const kind of c.blocked || []) {
    if (!summary.blocked.some((b) => b.kind === kind)) failures.push(`${c.page}: guard did not report a blocked ${kind}`)
  }
  const got = Object.fromEntries(Object.entries(summary.devices).map(([k, v]) => [k, (v.candidates || []).map((x) => x.rule)]))
  console.log(`${label.padEnd(12)} ${String(Date.now() - t).padStart(5)} ms  ${JSON.stringify(got)}`)
}
if (writes.length) failures.push(`mutating requests reached the server: ${writes.join(', ')}`)

// review service: token required, no path escape, verdicts written to review.json
{
  const { server: rs, token } = createServer({ root: out })
  await new Promise((r) => rs.listen(0, '127.0.0.1', r))
  const rb = `http://127.0.0.1:${rs.address().port}`
  const code = async (path, init) => (await fetch(rb + path, init)).status
  if ((await code('/')) !== 404) failures.push('review: page served without the token')
  if ((await code(`/${token}/file/target/..%2F..%2F..%2Fetc%2Fpasswd`)) !== 404) failures.push('review: path escape not refused')
  if ((await code(`/${token}/file/target/evidence/${D}/marks.json`)) !== 200) failures.push('review: marks.json not served')
  const post = (body, type = 'application/json') => code(`/${token}/api/review/target`, { method: 'POST', headers: { 'content-type': type }, body: JSON.stringify(body) })
  if ((await post({ type: 'verdict', mark: `${M}#m1`, verdict: 'confirmed' }, 'text/plain')) !== 415) failures.push('review: non-JSON post accepted')
  if ((await post({ type: 'verdict', mark: `${M}#m1`, verdict: 'confirmed' })) !== 200) failures.push('review: verdict not accepted')
  if ((await post({ type: 'add', key: M, shot: 'shot-final', bbox: [1, 2, 30, 40], note: 'missed' })) !== 200) failures.push('review: hand box not accepted')
  if ((await code(`/${token}/assets/app.js`)) !== 200 || (await code(`/${token}/assets/styles.css`)) !== 200) failures.push('review: page assets not served')
  if ((await code(`/${token}/assets/build-css.mjs`)) !== 404) failures.push('review: a non-page file under review/ was served')
  if ((await post({ type: 'update', key: M, id: 'h1', bbox: [5, 6, 30, 40], severity: 3 })) !== 200) failures.push('review: box update not accepted')
  if ((await post({ type: 'verdict', mark: `${M}#m2`, verdict: 'false_positive' })) !== 200 || (await post({ type: 'verdict', mark: `${M}#m2`, verdict: null })) !== 200) failures.push('review: verdict undo not accepted')
  const review = JSON.parse(readFileSync(join(out, 'target', 'review.json'), 'utf8'))
  if (review.verdicts[`${M}#m2`] || review.human[0]?.bbox?.[0] !== 5 || review.human[0]?.severity !== 3) failures.push(`review: update or undo not applied ${JSON.stringify(review)}`)
  if (review.verdicts[`${M}#m1`]?.verdict !== 'confirmed' || review.human[0]?.note !== 'missed') failures.push(`review: review.json wrong ${JSON.stringify(review)}`)
  rs.close()
  // the committed page CSS must match the classes the page uses
  try { execFileSync(process.execPath, [join(here, 'review', 'build-css.mjs'), '--check'], { stdio: 'pipe' }) } catch (e) { failures.push(`review: ${String(e.stdout || e.message).trim()}`) }
  console.log('review       token, path escape, assets, verdict, undo and hand box checked')
}
server.close()
if (!process.env.UX_PATROL_KEEP) rmSync(out, { recursive: true, force: true })
else console.log(`kept: ${out}`)
if (failures.length) {
  console.log(`\nselfcheck FAILED (${failures.length}):`)
  for (const f of failures) console.log(`  - ${f}`)
  process.exit(1)
}
console.log(`\nselfcheck ok: ${CASES.length} fixtures × 2 devices, no write reached the server`)
