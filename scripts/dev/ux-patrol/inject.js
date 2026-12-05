// Page-side collector for ux-patrol, installed with addInitScript before any
// page script runs. Everything lands in window.__uxp with page-relative
// timestamps (performance.now); the engine slices it per step. No network,
// no globals beyond __uxp.
;(() => {
  if (window.__uxp) return
  const P = (window.__uxp = { loaf: [], longtask: [], shifts: [], events: [], errors: [], raf: [], rafOn: false })
  const sel = (el) => {
    if (!el || el.nodeType !== 1) return ''
    const parts = []
    for (let n = el, depth = 0; n && n.nodeType === 1 && depth < 4; n = n.parentElement, depth++) {
      if (n.id) { parts.unshift('#' + CSS.escape(n.id)); break }
      let p = n.localName
      const testid = n.getAttribute('data-testid')
      if (testid) { parts.unshift(`${p}[data-testid="${testid}"]`); break }
      const cls = [...n.classList].filter((c) => !/[:[\]/]/.test(c)).slice(0, 2)
      if (cls.length) p += '.' + cls.map((c) => CSS.escape(c)).join('.')
      const parent = n.parentElement
      if (parent) {
        const same = [...parent.children].filter((c) => c.localName === n.localName)
        if (same.length > 1) p += `:nth-of-type(${same.indexOf(n) + 1})`
      }
      parts.unshift(p)
    }
    return parts.join(' > ')
  }
  P.sel = sel
  const observe = (type, opts, fn) => {
    try {
      new PerformanceObserver((list) => { for (const e of list.getEntries()) fn(e) }).observe({ type, buffered: true, ...opts })
    } catch {}
  }
  observe('long-animation-frame', {}, (e) => P.loaf.push({
    t: Math.round(e.startTime), d: Math.round(e.duration), block: Math.round(e.blockingDuration || 0),
    scripts: (e.scripts || []).slice(0, 3).map((s) => ({
      src: (s.sourceURL || '').slice(0, 160), fn: s.sourceFunctionName || '', invoker: (s.invoker || '').slice(0, 80), d: Math.round(s.duration),
    })),
  }))
  P.load = {}
  observe('paint', {}, (e) => { if (e.name === 'first-contentful-paint') P.load.fcp = Math.round(e.startTime) })
  observe('largest-contentful-paint', {}, (e) => { P.load.lcp = Math.round(e.startTime); P.load.lcpEl = sel(e.element) })
  observe('longtask', {},(e) => P.longtask.push({ t: Math.round(e.startTime), d: Math.round(e.duration) }))
  observe('layout-shift', {}, (e) => {
    if (e.hadRecentInput) return
    P.shifts.push({
      t: Math.round(e.startTime), v: e.value,
      sources: (e.sources || []).slice(0, 3).map((s) => ({
        sel: sel(s.node), prev: s.previousRect && s.previousRect.toJSON(), cur: s.currentRect && s.currentRect.toJSON(),
      })),
    })
  })
  observe('event', { durationThreshold: 40 }, (e) => {
    if (!e.interactionId) return
    P.events.push({ t: Math.round(e.startTime), d: Math.round(e.duration), name: e.name, id: e.interactionId, target: sel(e.target) })
  })
  // a hidden page is throttled (no rAF, slow timers): the engine voids runs
  // where this happened, since frame numbers would be meaningless
  P.hidden = document.visibilityState === 'visible' ? [] : [{ t: 0, state: document.visibilityState }]
  addEventListener('visibilitychange', () => P.hidden.push({ t: Math.round(performance.now()), state: document.visibilityState }), true)
  const err = (kind, msg, src) => P.errors.push({ t: Math.round(performance.now()), kind, msg: String(msg).slice(0, 300), src: String(src || '').slice(0, 160) })
  addEventListener('error', (e) => { if (e.message) err('error', e.message, e.filename) }, true)
  addEventListener('unhandledrejection', (e) => err('rejection', e.reason && (e.reason.message || e.reason)))
  const ce = console.error
  console.error = function (...args) {
    err('console', args.map((a) => (a && a.message) || (typeof a === 'string' ? a : (() => { try { return JSON.stringify(a) } catch { return String(a) } })())).join(' '))
    return ce.apply(this, args)
  }
  const tick = (ts) => {
    if (!P.rafOn) return
    P.raf.push(Math.round(ts * 10) / 10)
    requestAnimationFrame(tick)
  }
  P.startRaf = () => { if (!P.rafOn) { P.rafOn = true; requestAnimationFrame(tick) } }
  P.stopRaf = () => { P.rafOn = false }
})()
