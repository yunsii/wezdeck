// The stage: one screenshot with its SVG mark layer, zoom and pan, mark
// selection, the box tool and editing of hand-drawn boxes.
// Coordinates: marks are in shot CSS pixels (the SVG viewBox); the world
// element is transformed by translate(tx, ty) scale(k). Box strokes use
// strokes take their width from --px (1 / zoom: the zoom is a CSS transform, which
// vector-effect does not undo) and number tags live in an HTML layer, so both stay the
// same size on screen at any zoom.
import { h, s } from './dom.js'

const MIN = 0.1
const MAX = 8
const clamp = (v, a, b) => Math.min(b, Math.max(a, v))

export class Viewer {
  constructor(host, cb) {
    this.cb = cb
    this.k = 1; this.tx = 0; this.ty = 0
    this.tool = 'select'
    this.marks = []; this.sel = null; this.hot = null
    this.layer = true; this.spot = false
    this.pointers = new Map()
    this.host = host
    host.className = 'relative h-full w-full overflow-hidden bg-stage select-none touch-none outline-none'
    host.tabIndex = -1
    this.world = h('div', { class: 'stage-world absolute left-0 top-0' })
    this.img = h('img', { class: 'block max-w-none rounded-[3px] shadow-pop', draggable: 'false', alt: '' })
    this.svg = s('svg', { class: 'absolute inset-0 overflow-visible' })
    this.world.append(this.img, this.svg)
    this.tags = h('div', { class: 'absolute inset-0 pointer-events-none' })
    this.handles = h('div', { class: 'absolute inset-0 pointer-events-none' })
    this.mini = h('div', { class: 'absolute right-3 bottom-3 hidden rounded-lg overflow-hidden border border-line shadow-pop bg-surface cursor-pointer' })
    this.miniImg = h('img', { class: 'block', draggable: 'false', alt: '' })
    this.miniView = h('div', { class: 'absolute border-2 border-accent rounded-sm bg-accent/10' })
    this.mini.append(this.miniImg, this.miniView)
    host.append(this.world, this.tags, this.handles, this.mini)
    this.bind()
    new ResizeObserver(() => { if (this.shot && this.autoFit) this.fit(false); else this.apply() }).observe(host)
  }

  /* ---------- content ---------- */
  setShot(shot, url) {
    const same = this.shot?.id === shot?.id && this.url === url
    this.shot = shot; this.url = url
    if (!shot) { this.world.hidden = true; this.mini.classList.add('hidden'); return }
    this.world.hidden = false
    if (same) return
    this.img.src = url; this.miniImg.src = url
    this.img.width = shot.width; this.img.height = shot.height
    this.svg.setAttribute('viewBox', `0 0 ${shot.width} ${shot.height}`)
    this.svg.setAttribute('width', shot.width); this.svg.setAttribute('height', shot.height)
    const mw = 168
    this.miniImg.style.width = `${mw}px`
    this.miniScale = mw / shot.width
    this.fit(false)
  }

  setMarks(marks, { sel, hot, layer, spot } = {}) {
    this.marks = marks; this.sel = sel; this.hot = hot; this.layer = layer; this.spot = spot
    this.renderMarks()
  }

  renderMarks() {
    const svg = this.svg
    svg.replaceChildren()
    if (!this.shot) return
    const W = this.shot.width, H = this.shot.height
    const defs = s('defs')
    svg.append(defs)
    const visible = this.layer ? this.marks : this.marks.filter((m) => m.id === this.sel)
    const focus = this.sel || this.hot
    svg.classList.toggle('dim-others', !!focus && visible.length > 1)
    for (const m of visible) {
      const [x, y, w, hh] = clip(m.bbox, W, H)
      const g = s('g', { class: `mark ${m.sevClass}${m.id === focus ? ' is-hot' : ''}${m.verdict === 'false_positive' ? ' is-rejected' : ''}`, 'data-id': m.id })
      const color = `var(--${m.source === 'human' ? 'human' : `sev${m.severity ?? 0}`})`
      g.append(s('rect', { class: 'mark-box', x, y, width: Math.max(w, 2), height: Math.max(hh, 2), rx: 2,
        fill: color, 'fill-opacity': m.id === this.sel ? 0.16 : 0.08, stroke: color, style: `--sw:${m.id === this.sel ? 3 : 2}` }))
      svg.append(g)
    }
    // spotlight: darken everything but the selected box
    const selM = this.marks.find((m) => m.id === this.sel)
    if (this.spot && selM) {
      const [x, y, w, hh] = clip(selM.bbox, W, H)
      const pad = 8 / this.k
      const mask = s('mask', { id: 'spot' })
      mask.append(s('rect', { x: 0, y: 0, width: W, height: H, fill: '#fff' }), s('rect', { x: x - pad, y: y - pad, width: w + pad * 2, height: hh + pad * 2, rx: 4 / this.k, fill: '#000' }))
      defs.append(mask)
      svg.insertBefore(s('rect', { x: 0, y: 0, width: W, height: H, fill: '#000', 'fill-opacity': 0.55, mask: 'url(#spot)', 'pointer-events': 'none' }), defs.nextSibling)
    }
    this.placeOverlays()
  }

  /* tags and handles are HTML at fixed screen size; re-placed on every transform */
  placeOverlays() {
    this.tags.replaceChildren(); this.handles.replaceChildren()
    if (!this.shot) return
    const W = this.shot.width, H = this.shot.height
    const visible = this.layer ? this.marks : this.marks.filter((m) => m.id === this.sel)
    const focus = this.sel || this.hot
    for (const m of visible) {
      const [x, y, , hh] = clip(m.bbox, W, H)
      const sx = this.tx + x * this.k, sy = this.ty + y * this.k
      const above = sy > 24
      const tag = h('span', { class: `sev-num ${m.sevClass} absolute shadow-sm transition-opacity`, style: `left:${sx}px;top:${above ? sy - 22 : sy + hh * this.k + 3}px` }, m.label)
      if (focus && m.id !== focus && visible.length > 1) tag.style.opacity = '.3'
      if (m.verdict === 'false_positive') tag.style.opacity = '.45'
      this.tags.append(tag)
    }
    const selM = this.marks.find((m) => m.id === this.sel)
    if (selM?.source === 'human' && this.tool === 'select') {
      const [x, y, w, hh] = selM.bbox
      for (const [cx, cy, c] of [[0, 0, 'nwse'], [1, 0, 'nesw'], [0, 1, 'nesw'], [1, 1, 'nwse']]) {
        const px = this.tx + (x + w * cx) * this.k, py = this.ty + (y + hh * cy) * this.k
        this.handles.append(h('span', { class: 'absolute size-2.5 -ml-[5px] -mt-[5px] rounded-sm bg-surface border-2 border-human pointer-events-auto', style: `left:${px}px;top:${py}px;cursor:${c}-resize`, 'data-handle': `${cx}${cy}` }))
      }
    }
  }

  /* ---------- transform ---------- */
  apply(animate = false) {
    this.world.classList.toggle('animate', animate)
    this.world.style.transform = `translate(${this.tx}px, ${this.ty}px) scale(${this.k})`
    this.svg.style.setProperty('--px', String(1 / this.k))
    if (animate) { clearTimeout(this.animT); this.animT = setTimeout(() => this.world.classList.remove('animate'), 340) }
    this.placeOverlays()
    this.updateMini()
    this.cb.onZoom?.(this.k)
  }

  fitScale() {
    const r = this.host.getBoundingClientRect()
    return clamp(Math.min((r.width - 48) / this.shot.width, (r.height - 48) / this.shot.height), MIN, 2)
  }

  fit(animate = true) {
    if (!this.shot) return
    const r = this.host.getBoundingClientRect()
    this.k = this.fitScale()
    this.tx = (r.width - this.shot.width * this.k) / 2
    this.ty = (r.height - this.shot.height * this.k) / 2
    this.autoFit = true
    this.apply(animate)
    if (this.spot) this.renderMarks()
  }

  actual() { this.zoomTo(1) }

  zoomTo(k, cx, cy, animate = true) {
    const r = this.host.getBoundingClientRect()
    cx ??= r.width / 2; cy ??= r.height / 2
    const nk = clamp(k, MIN, MAX)
    this.tx = cx - ((cx - this.tx) / this.k) * nk
    this.ty = cy - ((cy - this.ty) / this.k) * nk
    this.k = nk
    this.autoFit = false
    this.apply(animate)
    if (this.spot) this.renderMarks()
  }

  zoomBy(f, cx, cy, animate = true) { this.zoomTo(this.k * f, cx, cy, animate) }

  /** Bring a box into view: zoom so it fills about half the stage, never below fit. */
  focusBox(bbox) {
    if (!this.shot || !bbox) return
    const r = this.host.getBoundingClientRect()
    const [x, y, w, hh] = clip(bbox, this.shot.width, this.shot.height)
    const want = Math.min((r.width * 0.55) / Math.max(w, 40), (r.height * 0.55) / Math.max(hh, 40))
    // never jump past 5× the fit scale: on a phone a tiny box would fill the screen with blur
    const k = clamp(Math.min(want, 2.5, this.fitScale() * 5), this.fitScale(), MAX)
    this.k = k
    this.tx = r.width / 2 - (x + w / 2) * k
    this.ty = r.height / 2 - (y + hh / 2) * k
    this.keepInView(r)
    this.autoFit = false
    this.apply(true)
    if (this.spot) this.renderMarks()
  }

  /** No empty stage where the image could fill it: centre an axis that fits, clamp one that does not. */
  keepInView(r) {
    const W = this.shot.width * this.k, H = this.shot.height * this.k, pad = 24
    this.tx = W + pad * 2 <= r.width ? (r.width - W) / 2 : clamp(this.tx, r.width - W - pad, pad)
    this.ty = H + pad * 2 <= r.height ? (r.height - H) / 2 : clamp(this.ty, r.height - H - pad, pad)
  }

  toImage(e) {
    const r = this.host.getBoundingClientRect()
    return [(e.clientX - r.left - this.tx) / this.k, (e.clientY - r.top - this.ty) / this.k]
  }

  updateMini() {
    if (!this.shot) return
    const r = this.host.getBoundingClientRect()
    // narrow stages have no room for it next to the toolbar
    const bigger = r.width >= 560 && (this.shot.width * this.k > r.width + 4 || this.shot.height * this.k > r.height + 4)
    this.mini.classList.toggle('hidden', !bigger)
    if (!bigger) return
    const m = this.miniScale
    const vx = (-this.tx / this.k) * m, vy = (-this.ty / this.k) * m
    const vw = (r.width / this.k) * m, vh = (r.height / this.k) * m
    const mh = this.shot.height * m
    // tall pages: cap the minimap height and slide it with the view
    const cap = Math.min(mh, 200)
    const off = mh > cap ? clamp(vy + vh / 2 - cap / 2, 0, mh - cap) : 0
    this.mini.style.height = `${cap}px`
    this.miniImg.style.transform = `translateY(${-off}px)`
    Object.assign(this.miniView.style, { left: `${vx}px`, top: `${vy - off}px`, width: `${vw}px`, height: `${vh}px` })
    this.miniOff = off
  }

  setTool(tool) {
    this.tool = tool
    this.host.style.cursor = tool === 'rect' ? 'crosshair' : ''
    this.placeOverlays()
  }

  /* ---------- input ---------- */
  bind() {
    const host = this.host
    host.addEventListener('wheel', (e) => {
      e.preventDefault()
      const r = host.getBoundingClientRect()
      if (e.ctrlKey || e.metaKey) this.zoomBy(Math.exp(-e.deltaY * 0.0022), e.clientX - r.left, e.clientY - r.top, false)
      else { this.tx -= e.shiftKey ? e.deltaY : e.deltaX; this.ty -= e.shiftKey ? 0 : e.deltaY; this.autoFit = false; this.apply() }
    }, { passive: false })

    addEventListener('keydown', (e) => { if (e.code === 'Space' && !e.target.closest('input,textarea,button')) { this.space = true; host.style.cursor = 'grab' } })
    addEventListener('keyup', (e) => { if (e.code === 'Space') { this.space = false; this.setTool(this.tool) } })

    let drag = null
    host.addEventListener('pointerdown', (e) => {
      if (e.target.closest('[data-ui]')) return
      host.focus({ preventScroll: true })
      this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY })
      host.setPointerCapture(e.pointerId)
      if (this.pointers.size === 2) { drag = { kind: 'pinch', ...this.pinchState() }; return }
      if (e.target.closest('.mini-hit') || this.mini.contains(e.target)) { drag = { kind: 'mini' }; this.miniJump(e); return }
      const handle = e.target.dataset?.handle
      const markEl = e.target.closest?.('g.mark')
      const id = markEl?.dataset.id
      const selM = this.marks.find((m) => m.id === this.sel)
      if (e.button === 1 || this.space) { drag = { kind: 'pan', x: e.clientX, y: e.clientY, tx: this.tx, ty: this.ty }; host.style.cursor = 'grabbing'; return }
      if (handle && selM) { drag = { kind: 'resize', handle, start: this.toImage(e), box: [...selM.bbox], id: selM.id }; return }
      if (this.tool === 'rect' && this.shot) {
        const p = this.toImage(e)
        drag = { kind: 'draw', start: p, ghost: s('rect', { fill: 'var(--human)', 'fill-opacity': 0.12, stroke: 'var(--human)', class: 'is-ghost' }) }
        this.svg.append(drag.ghost)
        return
      }
      if (id) {
        const m = this.marks.find((x) => x.id === id)
        if (m?.source === 'human' && id === this.sel) { drag = { kind: 'move', start: this.toImage(e), box: [...m.bbox], id, moved: false }; return }
        drag = { kind: 'click', id, x: e.clientX, y: e.clientY }
        return
      }
      drag = { kind: 'pan', x: e.clientX, y: e.clientY, tx: this.tx, ty: this.ty, bg: true }
    })
    host.addEventListener('pointermove', (e) => {
      if (this.pointers.has(e.pointerId)) this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY })
      if (!drag) {
        const id = e.target.closest?.('g.mark')?.dataset.id || null
        if (id !== this.hoverId) { this.hoverId = id; this.cb.onHover?.(id) }
        return
      }
      if (drag.kind === 'pinch' && this.pointers.size === 2) {
        const now = this.pinchState()
        const r = host.getBoundingClientRect()
        this.zoomTo(drag.k * (now.d / drag.d), now.cx - r.left, now.cy - r.top, false)
        return
      }
      if (drag.kind === 'mini') return this.miniJump(e)
      if (drag.kind === 'pan') {
        this.tx = drag.tx + e.clientX - drag.x; this.ty = drag.ty + e.clientY - drag.y
        if (Math.abs(e.clientX - drag.x) + Math.abs(e.clientY - drag.y) > 3) { drag.moved = true; host.style.cursor = 'grabbing' }
        this.autoFit = false; this.apply(); return
      }
      const [px, py] = this.toImage(e)
      const W = this.shot.width, H = this.shot.height
      if (drag.kind === 'draw') {
        const [x0, y0] = drag.start
        const x = clamp(px, 0, W), y = clamp(py, 0, H)
        Object.entries({ x: Math.min(x, x0), y: Math.min(y, y0), width: Math.abs(x - x0), height: Math.abs(y - y0) }).forEach(([k, v]) => drag.ghost.setAttribute(k, v))
      } else if (drag.kind === 'move' || drag.kind === 'resize') {
        const dx = px - drag.start[0], dy = py - drag.start[1]
        let [x, y, w, hh] = drag.box
        if (drag.kind === 'move') { x = clamp(x + dx, 0, W - w); y = clamp(y + dy, 0, H - hh); drag.moved = true }
        else {
          const [cx, cy] = drag.handle.split('').map(Number)
          if (cx) w = Math.max(6, w + dx); else { x = clamp(x + dx, 0, x + w - 6); w = drag.box[0] + drag.box[2] - x }
          if (cy) hh = Math.max(6, hh + dy); else { y = clamp(y + dy, 0, y + hh - 6); hh = drag.box[1] + drag.box[3] - y }
        }
        const m = this.marks.find((q) => q.id === drag.id)
        m.bbox = [x, y, w, hh]
        this.renderMarks()
      }
    })
    const end = (e) => {
      this.pointers.delete(e.pointerId)
      if (!drag) return
      const d = drag; drag = null
      this.setTool(this.tool)
      if (d.kind === 'click') this.cb.onSelect?.(d.id)
      else if (d.kind === 'pan' && d.bg && !d.moved) this.cb.onSelect?.(null)
      else if (d.kind === 'draw') {
        const b = ['x', 'y', 'width', 'height'].map((k) => Number(d.ghost.getAttribute(k)) || 0)
        d.ghost.remove()
        if (b[2] >= 6 / this.k && b[3] >= 6 / this.k) this.cb.onDraw?.(b.map((v) => Math.round(v)))
      } else if ((d.kind === 'move' && d.moved) || d.kind === 'resize') {
        const m = this.marks.find((q) => q.id === d.id)
        this.cb.onEdit?.(d.id, m.bbox.map((v) => Math.round(v)))
      }
    }
    host.addEventListener('pointerup', end)
    host.addEventListener('pointercancel', end)
    host.addEventListener('pointerleave', () => { if (!drag && this.hoverId) { this.hoverId = null; this.cb.onHover?.(null) } })
  }

  pinchState() {
    const [a, b] = [...this.pointers.values()]
    return { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2, k: this.k }
  }

  miniJump(e) {
    const r = this.mini.getBoundingClientRect()
    const hr = this.host.getBoundingClientRect()
    const ix = (e.clientX - r.left) / this.miniScale
    const iy = (e.clientY - r.top + (this.miniOff || 0)) / this.miniScale
    this.tx = hr.width / 2 - ix * this.k; this.ty = hr.height / 2 - iy * this.k
    this.autoFit = false; this.apply()
  }

  /** PNG of the current shot with its marks (rejected ones dimmed), drawn on a canvas. */
  async toPng() {
    const W = this.shot.width, H = this.shot.height
    const scale = Math.max(1, Math.min(2, devicePixelRatio || 1))
    const c = document.createElement('canvas')
    c.width = W * scale; c.height = H * scale
    const g = c.getContext('2d')
    g.scale(scale, scale)
    await this.img.decode().catch(() => {})
    g.drawImage(this.img, 0, 0, W, H)
    const css = getComputedStyle(document.documentElement)
    for (const m of this.marks) {
      const [x, y, w, hh] = clip(m.bbox, W, H)
      const color = css.getPropertyValue(`--${m.source === 'human' ? 'human' : `sev${m.severity ?? 0}`}`).trim()
      g.globalAlpha = m.verdict === 'false_positive' ? 0.45 : 1
      g.fillStyle = color; g.strokeStyle = color; g.lineWidth = 2
      if (m.verdict === 'false_positive') g.setLineDash([6, 4]); else g.setLineDash([])
      g.save(); g.globalAlpha *= 0.1; g.fillRect(x, y, w, hh); g.restore()
      g.strokeRect(x + 1, y + 1, Math.max(w - 2, 1), Math.max(hh - 2, 1))
      g.setLineDash([])
      g.font = '600 12px system-ui, sans-serif'
      const tw = g.measureText(m.label).width + 10
      const ty = y > 22 ? y - 20 : y + hh + 2
      g.beginPath(); g.roundRect(x, ty, tw, 18, 4); g.fill()
      g.fillStyle = '#fff'; g.fillText(m.label, x + 5, ty + 13)
    }
    return new Promise((ok) => c.toBlob(ok, 'image/png'))
  }
}

/** Boxes can extend past the shot (a sideways-scrolling element): use the visible part. */
export function clip([x, y, w, hh], W, H) {
  const x0 = clamp(x, 0, W), y0 = clamp(y, 0, H)
  return [x0, y0, Math.max(0, Math.min(W, x + w) - x0), Math.max(0, Math.min(H, y + hh) - y0)]
}
