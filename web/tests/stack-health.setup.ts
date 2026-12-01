// Before each cdp file: is the stack still serving one whole build?
// version.setup.ts checks the build once, before the run. On 2026-12-01
// web/dist was rebuilt under a running stack mid-run: the preview kept
// naming the old chunks, they answered 500, no page hydrated, and every
// test after that waited out its 15 s timeout — 9 files failed whole over
// ~15 minutes before anyone could tell. Here each file first checks, in a
// few ms, that the served build id is the run's and that a console page's
// entry scripts and styles load; if not, the file fails at once with the
// cause instead of timing out test by test.
import { inject } from 'vitest'

const base = process.env.WEZDECK_REMOTE_URL || 'http://127.0.0.1:3018'
const restart =
  'restart the stack: scripts/dev/remote-test-stack.sh start (then re-export its env)'
// a console page that server-renders its entry assets (/zh/console redirects)
const PAGE = '/zh/console/me/interactions'

async function status(url: string) {
  try {
    return (await fetch(url, { method: 'HEAD', cache: 'no-store' })).status
  } catch (e) {
    return String(e)
  }
}

const want = inject('webBuildId')
if (want) {
  let served = '?'
  try {
    const res = await fetch(`${base}/build.json?t=${Date.now()}`, {
      cache: 'no-store',
    })
    served = ((await res.json()) as { buildId?: string }).buildId ?? '?'
  } catch (e) {
    served = `unreachable (${String(e)})`
  }
  if (served !== want)
    throw new Error(
      `cdp stack changed mid-run: ${base} serves web build ${served}, the run started on ${want}; ${restart}`,
    )
}

const html = await fetch(`${base}${PAGE}`, { cache: 'no-store' })
  .then((res) => res.text())
  .catch(() => '')
const assets = [...new Set(html.match(/\/assets\/[\w.-]+\.(?:js|css)/g) ?? [])]
if (!assets.length)
  throw new Error(
    `cdp stack: ${base}${PAGE} names no entry assets (server down or not a console page); ${restart}`,
  )
const broken = (
  await Promise.all(
    assets.map(async (path) => [path, await status(`${base}${path}`)] as const),
  )
).filter(([, code]) => code !== 200)
if (broken.length)
  throw new Error(
    `cdp stack: entry assets do not load (${broken
      .map(([path, code]) => `${path} → ${code}`)
      .join(
        ', ',
      )}) — web/dist was likely rebuilt under the running preview, so no page can hydrate; ${restart}`,
  )
