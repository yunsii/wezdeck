// Login state for a scenario (docs/ux-patrol.md, Login state). The engine
// accepts a Playwright storageState from one of three sources and keeps it
// in this process only: it is never written to config.json, summary.json or
// logs, and contexts are off-the-record, so nothing reaches a browser
// profile on disk. The read-only guard applies as usual, so a signed-in run
// still cannot write.
//
//   ego      read cookies for the scenario's origin from the local Ego browser
//            (Network.getCookies on a blank page: no visit to the site)
//   command  run a shell command that prints a storageState (or a cookie
//            array) as JSON on stdout: the hook for any other source
//   file     read a storageState JSON file the caller manages
import { execFile } from 'node:child_process'
import { readFileSync } from 'node:fs'

const SAME_SITE = { strict: 'Strict', lax: 'Lax', none: 'None' }

function normalizeCookie(c) {
  const out = {
    name: c.name, value: c.value, domain: c.domain, path: c.path || '/',
    expires: c.session || !(c.expires > 0) ? -1 : c.expires,
    httpOnly: !!c.httpOnly, secure: !!c.secure,
  }
  const ss = SAME_SITE[String(c.sameSite || '').toLowerCase()]
  if (ss) out.sameSite = ss
  return out
}

/** Accept { cookies, origins } or a bare cookie array; drop anything else. */
export function normalizeState(raw) {
  const cookies = Array.isArray(raw) ? raw : raw?.cookies
  if (!Array.isArray(cookies)) throw new Error('login state has no cookies array')
  const ok = cookies.filter((c) => c && c.name && typeof c.value === 'string' && c.domain)
  const origins = Array.isArray(raw?.origins) ? raw.origins.filter((o) => o?.origin && Array.isArray(o.localStorage)) : []
  return { cookies: ok.map(normalizeCookie), origins }
}

function sh(file, argv, { input, timeoutMs }) {
  return new Promise((resolve, reject) => {
    const child = execFile(file, argv, { timeout: timeoutMs, maxBuffer: 8 << 20 }, (err, stdout, stderr) => {
      // stderr may echo the command's own diagnostics; keep only a short tail
      if (err) {
        const e = new Error(`${err.killed ? 'timed out' : `exit ${err.code}`}: ${String(stderr).trim().split('\n').slice(-2).join(' ').slice(0, 300)}`)
        // for matching known failures only; stdout may carry state, never print it
        e.output = `${stdout}\n${stderr}`
        reject(e)
      }
      else resolve(String(stdout))
    })
    if (input != null) child.stdin.end(input)
  })
}

// Runs in Ego's own Node.js (on Windows under WSL): ASCII only. A blank page
// is enough for Network.getCookies with explicit URLs, so the site sees no
// visit from the person's real browser.
const EGO_SCRIPT = (urls) => `
const task = await createTaskSpace("ux-patrol login state");
try {
  const page = task.page("p1");
  const r = await page.cdp("Network.getCookies", { urls: ${JSON.stringify(urls)} });
  console.log("UXP_STATE " + Buffer.from(JSON.stringify((r && r.cookies) || [])).toString("base64"));
} finally {
  await task.finish({ keep: [] }).catch(() => {});
}
`

async function fromEgo(urls, egoBin) {
  if (!egoBin) throw new Error('ego-browser not found (install Ego Lite)')
  let out
  try {
    out = await sh(egoBin, ['nodejs'], { input: EGO_SCRIPT(urls), timeoutMs: 60000 })
  } catch (e) {
    // Ego refuses cookie reads from scripts unless the person opts in: the
    // flag exposes every site's cookies to local scripts, so it is their call
    if (/cookie-reads|Reading cookies is not allowed/i.test(e.output || e.message)) {
      throw new Error('Ego does not allow scripts to read cookies; to use auth.source ego, enable ego://flags/#allow-ego-node-cdp-cookie-reads and relaunch Ego (it lets local scripts read every site\'s cookies), or use auth.source command / file')
    }
    throw e
  }
  const line = out.split('\n').find((l) => l.startsWith('UXP_STATE '))
  if (!line) throw new Error('Ego returned no cookies (is Ego running?)')
  return JSON.parse(Buffer.from(line.slice(10).trim(), 'base64').toString('utf8'))
}

/**
 * Resolve the scenario's `auth` block. Returns { state, info } where info is
 * safe to record (counts and domains, never values), or null for no auth.
 */
export async function loadAuth(auth, scenarioUrl, { egoBin } = {}) {
  if (!auth) return null
  const origin = auth.origin || new URL(scenarioUrl).origin
  const urls = auth.urls?.length ? auth.urls : [origin]
  let raw
  if (auth.source === 'ego') raw = await fromEgo(urls, egoBin)
  else if (auth.source === 'command') {
    if (!auth.command) throw new Error('auth.command is empty')
    raw = JSON.parse(await sh('bash', ['-c', auth.command], { timeoutMs: (auth.timeout_s || 60) * 1000 }))
  } else if (auth.source === 'file') {
    if (!auth.file) throw new Error('auth.file is empty')
    raw = JSON.parse(readFileSync(auth.file, 'utf8'))
  } else throw new Error(`unknown auth.source ${auth.source} (ego | command | file)`)
  const state = normalizeState(raw)
  if (!state.cookies.length && !state.origins.length) {
    throw new Error(`no login state for ${urls.join(', ')} from ${auth.source}${auth.source === 'ego' ? ' (sign in to the site in Ego first)' : ''}`)
  }
  const now = Date.now() / 1000
  const expiring = state.cookies.filter((c) => c.expires > 0 && c.expires < now + 600).length
  return {
    state,
    info: {
      source: auth.source, cookies: state.cookies.length, origins: state.origins.length,
      domains: [...new Set(state.cookies.map((c) => c.domain))].sort(),
      ...(expiring ? { expiring_within_10min: expiring } : {}),
      signed_in_check: auth.signed_in || null,
    },
  }
}

/** True when the scenario's signed-in marker is on the page (null: no check). */
// A Playwright selector (CSS or text=, same as never_click), waited for: client-rendered
// pages show the signed-in element only after their own fetches, well after `load`.
export async function checkSignedIn(page, auth, timeout = 10000) {
  if (!auth?.signed_in) return null
  return page.locator(auth.signed_in).first().waitFor({ state: 'visible', timeout }).then(() => true, () => false)
}
