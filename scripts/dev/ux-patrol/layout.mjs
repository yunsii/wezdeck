// In-page layout scan for ux-patrol. Passed to page.evaluate, so it must be
// self-contained; it uses window.__uxp.sel from inject.js for selectors.
// Returns DOM-only candidates; the engine attaches a cropped screenshot to
// each so a judge can drop the ones a person cannot see.
export function layoutScan({ minTarget, mobile, limit }) {
  const sel = window.__uxp ? window.__uxp.sel : (el) => el.localName
  const vw = document.documentElement.clientWidth
  const vh = innerHeight
  const visible = (el, r) => {
    if (r.width < 1 || r.height < 1) return false
    const cs = getComputedStyle(el)
    return cs.visibility !== 'hidden' && cs.display !== 'none' && Number(cs.opacity) > 0.05
  }
  const inView = (r) => r.bottom > 0 && r.right > 0 && r.top < vh && r.left < vw
  const out = { scroll: { x: scrollX, y: scrollY }, viewportMeta: !!document.querySelector('meta[name=viewport]'), horizontal: null, overflow: [], small: [], overlap: [], fixedCover: null }

  // whole-page horizontal scroll, with the outermost offenders
  const docW = document.documentElement.scrollWidth
  if (docW > vw + 1) {
    const offenders = []
    for (const el of document.body.querySelectorAll('*')) {
      const r = el.getBoundingClientRect()
      if (r.right <= vw + 1 || !visible(el, r)) continue
      if (offenders.some((o) => o.el.contains(el))) continue
      offenders.push({ el, r })
      if (offenders.length >= limit) break
    }
    out.horizontal = { docWidth: docW, viewport: vw, offenders: offenders.map(({ el, r }) => ({ sel: sel(el), right: Math.round(r.right), bbox: [r.x, r.y, r.width, r.height].map(Math.round) })) }
  }

  // clipped text: content wider than its box, clipped, without an ellipsis
  for (const el of document.body.querySelectorAll('*')) {
    if (out.overflow.length >= limit) break
    if (!el.firstChild || ![...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) continue
    if (el.scrollWidth <= el.clientWidth + 1 || el.clientWidth === 0) continue
    const cs = getComputedStyle(el)
    if (!/(hidden|clip)/.test(cs.overflowX) || cs.textOverflow === 'ellipsis') continue
    const r = el.getBoundingClientRect()
    if (!visible(el, r) || !inView(r)) continue
    out.overflow.push({ sel: sel(el), text: el.textContent.trim().slice(0, 60), scrollWidth: el.scrollWidth, clientWidth: el.clientWidth, bbox: [r.x, r.y, r.width, r.height].map(Math.round) })
  }

  // interactive targets: too small, or overlapping each other
  const interactive = [...document.querySelectorAll('a[href],button,input:not([type=hidden]),select,textarea,[role=button],[role=link],[role=tab],[role=checkbox],[role=switch]')]
    .map((el) => ({ el, r: el.getBoundingClientRect() }))
    .filter(({ el, r }) => visible(el, r) && inView(r))
  const inlineInText = (el) => {
    if (el.localName !== 'a') return false
    const p = el.parentElement
    if (!p) return false
    const own = (p.textContent || '').length - (el.textContent || '').length
    return own > 20 && /^(p|li|span|td|dd)$/.test(p.localName)
  }
  // desktop follows WCAG 2.5.8 (24 px or spacing): an undersized target
  // passes when a 24 px circle on its centre meets no other target and no
  // other undersized target's circle. Mobile (44 px, platform guidelines)
  // has no spacing exception.
  // only targets a person can hit: a closed menu clipped by an ancestor is
  // still "visible" to computed style, so hit-test the centre
  const hittable = interactive.filter(({ el, r }) => {
    const x = r.left + r.width / 2
    const y = r.top + r.height / 2
    if (x < 0 || y < 0 || x >= vw || y >= vh) return false
    const top = document.elementFromPoint(x, y)
    return !!top && (el.contains(top) || top.contains(el))
  })
  // The box is not the hit area. Pages enlarge small controls with a padded
  // ::before/::after, a wrapping <label>, or a parent that takes the click
  // (React and Vue keep those handlers off the DOM). Measure what a finger can
  // actually hit: sample around the box and keep the points that land on the
  // control, its pseudo-elements (they resolve to it), or such a proxy parent.
  const CLICK = /^on(Click|PointerDown|PointerUp|MouseDown|MouseUp)$/
  const isTarget = (n) => interactive.some((o) => o.el === n)
  const handles = (n) => {
    if (typeof n.onclick === 'function' || n.hasAttribute('onclick')) return true
    for (const k of Object.keys(n)) {
      if (k.startsWith('__reactProps$') && n[k] && Object.keys(n[k]).some((h) => CLICK.test(h) && typeof n[k][h] === 'function')) return true
      if (k === '_vei' && n[k] && Object.keys(n[k]).some((h) => CLICK.test(h) && n[k][h])) return true
    }
    return false
  }
  // A parent that answers the click for this control alone: it holds no other
  // target and hugs the control (at most minTarget / 2 past each edge), i.e. a
  // hit-slop wrapper. A clickable card or banner around a close button does
  // something else on click, so it is not the close button's hit area. A
  // <label> is exempt: clicking it operates its control by definition.
  const proxyOf = (el, r) => {
    const slop = minTarget / 2
    for (let n = el.parentElement, i = 0; n && n !== document.body && i < 4; n = n.parentElement, i++) {
      const only = ![...n.querySelectorAll('a[href],button,input:not([type=hidden]),select,textarea,[role=button],[role=link],[role=tab],[role=checkbox],[role=switch]')].some((o) => o !== el && !el.contains(o) && isTarget(o))
      if (!only) return null
      if (n.localName === 'label' && n.control === el) return n
      const pr = n.getBoundingClientRect()
      const hugs = pr.left >= r.left - slop && pr.top >= r.top - slop && pr.right <= r.right + slop && pr.bottom <= r.bottom + slop
      if (!hugs) return null
      if (handles(n)) return n
    }
    return null
  }
  const hitArea = (el, r) => {
    const proxy = proxyOf(el, r)
    const reach = Math.ceil(minTarget / 2)
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
    for (let x = Math.max(0, r.left - reach); x < Math.min(vw, r.right + reach); x += 2) {
      for (let y = Math.max(0, r.top - reach); y < Math.min(vh, r.bottom + reach); y += 2) {
        const t = document.elementFromPoint(x, y)
        if (!t || !(el === t || el.contains(t) || (proxy && proxy.contains(t) && !isTarget(t)))) continue
        if (x < x0) x0 = x; if (y < y0) y0 = y; if (x > x1) x1 = x; if (y > y1) y1 = y
      }
    }
    // sampling steps 2 px: within that of the box, the box is the hit area
    const w = x1 >= x0 && x1 - x0 + 2 > r.width + 2 ? x1 - x0 + 2 : r.width
    const h = y1 >= y0 && y1 - y0 + 2 > r.height + 2 ? y1 - y0 + 2 : r.height
    return { w, h, proxy: proxy && (w > r.width || h > r.height) ? sel(proxy) : undefined }
  }
  const undersized = hittable
    .filter(({ el, r }) => Math.min(r.width, r.height) < minTarget && !inlineInText(el))
    .slice(0, limit * 4)
    .map((t) => ({ ...t, hit: hitArea(t.el, t.r) }))
    .filter(({ hit }) => Math.min(hit.w, hit.h) < minTarget)
  const centre = (r) => ({ x: r.left + r.width / 2, y: r.top + r.height / 2 })
  const spaced = ({ el, r }) => {
    const c = centre(r)
    for (const o of hittable) {
      if (o.el === el || o.el.contains(el) || el.contains(o.el)) continue
      const nx = Math.max(o.r.left, Math.min(c.x, o.r.right))
      const ny = Math.max(o.r.top, Math.min(c.y, o.r.bottom))
      if (Math.hypot(nx - c.x, ny - c.y) >= 12) continue
      // a neighbour only counts where it is on top: a card scrolled under a
      // sticky bar is not a target next to the bar's links
      // probe 1 px inside the neighbour: its edge may be the target's edge
      const px = Math.max(o.r.left + 1, Math.min(nx, o.r.right - 1, vw - 1))
      const py = Math.max(o.r.top + 1, Math.min(ny, o.r.bottom - 1, vh - 1))
      const atNear = document.elementFromPoint(px, py)
      if (atNear && (o.el.contains(atNear) || atNear.contains(o.el))) return sel(o.el)
    }
    for (const o of undersized) {
      if (o.el === el) continue
      const oc = centre(o.r)
      if (Math.hypot(oc.x - c.x, oc.y - c.y) < 24) return sel(o.el)
    }
    return null
  }
  for (const { el, r } of undersized) {
    if (out.small.length >= limit) break
    // the neighbour that breaks the spacing exception: required on desktop,
    // raises the severity on mobile
    const near = spaced({ el, r }) || undefined
    if (!mobile && !near) continue
    const hit = undersized.find((t) => t.el === el).hit
    out.small.push({ sel: sel(el), near, w: Math.round(hit.w), h: Math.round(hit.h), box: Math.round(hit.w) !== Math.round(r.width) || Math.round(hit.h) !== Math.round(r.height) ? [Math.round(r.width), Math.round(r.height)] : undefined, proxy: hit.proxy, text: (el.textContent || el.getAttribute('aria-label') || '').trim().slice(0, 40), bbox: [r.x, r.y, r.width, r.height].map(Math.round) })
  }
  for (let i = 0; i < interactive.length && out.overlap.length < limit; i++) {
    for (let j = i + 1; j < interactive.length; j++) {
      const a = interactive[i], b = interactive[j]
      if (a.el.contains(b.el) || b.el.contains(a.el)) continue
      const w = Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left)
      const h = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top)
      if (w <= 0 || h <= 0) continue
      const smaller = Math.min(a.r.width * a.r.height, b.r.width * b.r.height)
      if (w * h < smaller * 0.3) continue
      // only when the smaller one cannot be hit: its centre resolves to the other
      const [small, big] = a.r.width * a.r.height <= b.r.width * b.r.height ? [a, b] : [b, a]
      const top = document.elementFromPoint(small.r.left + small.r.width / 2, small.r.top + small.r.height / 2)
      if (!top || small.el.contains(top) || !big.el.contains(top)) continue
      // fully hidden (closed popup items, unplaced virtual cards) is not seen
      // by anyone; report only a target that shows but cannot be hit
      const inset = (v, lo, hi) => Math.min(Math.max(v, lo + 2), hi - 2)
      const peeks = [[small.r.left, small.r.top], [small.r.right, small.r.top], [small.r.left, small.r.bottom], [small.r.right, small.r.bottom]]
        .some(([x, y]) => {
          const hit = document.elementFromPoint(inset(x, small.r.left, small.r.right), inset(y, small.r.top, small.r.bottom))
          return hit && small.el.contains(hit)
        })
      if (!peeks) continue
      out.overlap.push({ a: sel(small.el), b: sel(big.el), area: Math.round(w * h), bbox: [small.r.x, small.r.y, small.r.width, small.r.height].map(Math.round) })
      if (out.overlap.length >= limit) break
    }
  }

  // mobile: fixed / sticky layers covering the visual viewport
  if (mobile) {
    let area = 0
    const layers = []
    for (const el of document.body.querySelectorAll('*')) {
      const cs = getComputedStyle(el)
      if (cs.position !== 'fixed' && cs.position !== 'sticky') continue
      const r = el.getBoundingClientRect()
      if (!visible(el, r) || !inView(r)) continue
      // decorative backdrops and full-screen layers (modals) are not bars
      if (cs.pointerEvents === 'none' || r.width * r.height >= vw * vh * 0.9) continue
      if (layers.some((l) => l.el.contains(el))) continue
      // sticky only covers once stuck at an edge
      if (cs.position === 'sticky' && r.top > 1 && r.bottom < vh - 1) continue
      const w = Math.max(0, Math.min(r.right, vw) - Math.max(r.left, 0))
      const h = Math.max(0, Math.min(r.bottom, vh) - Math.max(r.top, 0))
      layers.push({ el, area: w * h, r })
      area += w * h
    }
    out.fixedCover = { ratio: area / (vw * vh), layers: layers.slice(0, limit).map(({ el, area, r }) => ({ sel: sel(el), area: Math.round(area), bbox: [r.x, r.y, r.width, r.height].map(Math.round) })) }
  }
  return out
}
