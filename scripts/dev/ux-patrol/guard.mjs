// Read-only guard for ux-patrol (docs/ux-patrol.md, Read-only guard). Lives
// in the engine so a scenario or an explore agent cannot write: mutating
// methods and the target's telemetry are failed at the network layer,
// page-to-server WebSocket frames are dropped, service workers are blocked
// (they would bypass routing), dialogs are dismissed, downloads refused.
// Routing disables Playwright's HTTP cache, so every run measures a cold visit.

const SAFE = new Set(['GET', 'HEAD', 'OPTIONS'])

const hostMatch = (host, list) => list.some((h) => host === h || host.endsWith('.' + h))

export function contextOptions() {
  return { serviceWorkers: 'block', acceptDownloads: false }
}

/** Install the guard on a context. Returns the shared blocked-request log. */
export async function installGuard(context, readonly = {}) {
  const allowPost = readonly.allow_post || []
  const blockHosts = readonly.block_hosts || []
  const blocked = []
  const note = (kind, method, url) => {
    if (blocked.length < 500) blocked.push({ kind, method, url: url.slice(0, 300), t: Date.now() })
  }
  await context.route('**/*', (route) => {
    const req = route.request()
    const method = req.method()
    let url
    try { url = new URL(req.url()) } catch { return route.continue() }
    if (url.protocol === 'data:' || url.protocol === 'blob:') return route.continue()
    if (hostMatch(url.hostname, blockHosts)) {
      note('telemetry', method, req.url())
      return route.abort('blockedbyclient')
    }
    if (!SAFE.has(method) && !allowPost.some((p) => url.pathname.startsWith(p))) {
      note('write', method, req.url())
      return route.abort('blockedbyclient')
    }
    return route.continue()
  })
  if (typeof context.routeWebSocket === 'function') {
    await context.routeWebSocket(/.*/, (ws) => {
      const server = ws.connectToServer()
      // page → server frames are dropped (they may mutate); server → page pass
      ws.onMessage(() => note('websocket-send', 'WS', ws.url()))
      server.onMessage((m) => ws.send(m))
    })
  }
  context.on('page', (page) => {
    page.on('dialog', (d) => d.dismiss().catch(() => {}))
    page.on('filechooser', () => note('filechooser', 'UI', page.url()))
  })
  return blocked
}

/** True when an element must never be clicked (scenario never_click). */
export async function isForbidden(page, selector, neverClick = []) {
  return page.evaluate(({ selector, rules }) => {
    const el = document.querySelector(selector)
    if (!el) return null
    const text = (el.innerText || el.value || el.getAttribute('aria-label') || '').trim()
    for (const rule of rules) {
      if (rule.startsWith('text=')) {
        const m = /^text=\/(.*)\/([a-z]*)$/.exec(rule)
        const re = m ? new RegExp(m[1], m[2]) : null
        if (re ? re.test(text) : text.includes(rule.slice(5))) return rule
      } else {
        try { if (el.matches(rule) || el.closest(rule)) return rule } catch {}
      }
    }
    if (el.form && el.type === 'submit') return 'form submit'
    return null
  }, { selector, rules: neverClick })
}
