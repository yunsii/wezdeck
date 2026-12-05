// Headed Windows Chrome for ux-patrol (`--browser windows`). Headless
// Chromium renders without a GPU and on its own frame clock; a visible
// Chrome on the host gives real compositing, vsync and Windows fonts. The patrol starts its own Chrome
// (own profile dir, own port) instead of the browser slot, so the user's
// backend is untouched, and closes it at the end. The window must stay in
// front and uncovered: Chrome stops rendering hidden or occluded windows,
// and the engine invalidates a run whose page was hidden.
import { spawn, execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'

const CHROME = [
  '/mnt/c/Program Files/Google/Chrome/Application/chrome.exe',
  '/mnt/c/Program Files (x86)/Google/Chrome/Application/chrome.exe',
]

// Low fixed range: random high ports can fall in Windows' reserved ranges
// or miss the WSL mirrored-network forward (seen 2026-12-05 with 41020).
// No WSL-side bind test: with mirrored networking a WSL listen holds the
// same Windows port for a while after close, so testing a port makes it
// busy. A failed devtools bind is read from Chrome's stderr instead.
const PORT_BASE = 9333
const PORT_SPAN = 100

const POWERSHELL = '/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe'

/** Stop Chrome processes that use the patrol's own profile dir (never others). */
function killPatrolChrome() {
  try {
    execFileSync(POWERSHELL, ['-NoProfile', '-Command',
      // stop, then wait until they are gone: a dying instance still holds the
      // profile lock and a new launch would hand its URL to it and exit
      "$q = { Get-CimInstance Win32_Process -Filter \"Name='chrome.exe'\" | Where-Object { $_.CommandLine -like '*\\wezdeck\\ux-patrol-chrome*' } }; " +
      '& $q | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }; ' +
      'for ($i = 0; $i -lt 40 -and (& $q); $i++) { Start-Sleep -Milliseconds 250 }; Start-Sleep -Milliseconds 500'],
    { stdio: 'ignore', cwd: '/mnt/c', timeout: 20000 })
  } catch {}
}

function localAppData() {
  try {
    return execFileSync('/mnt/c/Windows/System32/cmd.exe', ['/c', 'echo %LOCALAPPDATA%'], { encoding: 'utf8', cwd: '/mnt/c' }).trim()
  } catch {
    throw new Error('cannot reach Windows (cmd.exe); --browser windows needs WSL interop')
  }
}

/** Launch a visible Chrome on the Windows host and connect Playwright to it. */
export async function launchWindowsChrome(pw) {
  const exe = CHROME.find((p) => existsSync(p))
  if (!exe) throw new Error('Chrome not found under C:\\Program Files')
  const profile = `${localAppData()}\\wezdeck\\ux-patrol-chrome`
  // a leftover instance on this profile would swallow the new launch
  killPatrolChrome()
  let browser
  let port
  const tried = []
  let lastErr = ''
  const start = Math.floor(Math.random() * PORT_SPAN)
  for (let k = 0; k < 20; k++) {
    const candidate = PORT_BASE + ((start + k) % PORT_SPAN)
    tried.push(candidate)
    const child = spawn(exe, [
      `--remote-debugging-port=${candidate}`, `--user-data-dir=${profile}`,
      '--no-first-run', '--no-default-browser-check', '--disable-sync', '--new-window', 'about:blank',
    ], { stdio: ['ignore', 'ignore', 'pipe'], detached: true, cwd: '/mnt/c' })
    let bindFailed = false
    child.stderr.on('data', (d) => {
      const text = String(d)
      lastErr = text.trim().split('\n').filter((l) => !/TensorFlow/.test(l)).slice(-2).join(' | ') || lastErr
      if (/Cannot start http server for devtools/.test(text)) bindFailed = true
    })
    child.unref()
    for (let i = 0; i < 60 && !browser && !bindFailed; i++) {
      try { browser = await pw.chromium.connectOverCDP(`http://127.0.0.1:${candidate}`) } catch { await new Promise((r) => setTimeout(r, 250)) }
    }
    child.stderr.destroy()
    if (browser) { port = candidate; break }
    killPatrolChrome()
  }
  if (!browser) throw new Error(`could not reach a visible Chrome over CDP (tried ports ${tried.join(', ')}; last Chrome stderr: ${lastErr.slice(0, 300)})`)
  const close = async () => {
    try { const s = await browser.newBrowserCDPSession(); await s.send('Browser.close') } catch {}
    await browser.close().catch(() => {})
    killPatrolChrome()
  }
  return { browser, close, profile, port }
}

/** Median rAF interval of a visible page, as the display refresh rate. */
export async function displayHz(page) {
  return page.evaluate(() => new Promise((resolve) => {
    const t = []
    const f = (x) => {
      t.push(x)
      if (t.length < 61) return requestAnimationFrame(f)
      const d = t.slice(1).map((v, i) => v - t[i]).sort((a, b) => a - b)
      resolve(Math.round(1000 / d[30]))
    }
    requestAnimationFrame(f)
  }))
}
