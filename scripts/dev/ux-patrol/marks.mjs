// Mark layer for ux-patrol evidence (docs/ux-patrol.md, Marks and review).
// Screenshots stay untouched; what is wrong where lives in marks.json next to
// them and is drawn as an SVG layer on top: crisp at any zoom, one element
// per mark (hover, select, drag in the review page), and the same SVG can be
// rasterized for sharing (`annotate`). Any producer can write this format —
// the engine (source detector), an agent's manual check (source agent), a
// person in the review page (source human).
//
// marks.json (version 1), paths relative to the run directory:
//   { version, run: { scenario, url, started, render },
//     device: { key, name, class, width, height },
//     shots: [{ id, file, width, height, step }],          // CSS pixels
//     marks: [{ id, shot|null, bbox:[x,y,w,h]|null, rule, severity 0–4,
//               dimension, selector, summary, repeats, source, evidence }] }
import { mkdirSync, readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs'
import { join, basename } from 'node:path'

export const SEVERITY_COLOR = { 4: '#e5484d', 3: '#f76b15', 2: '#ffb224', 1: '#3e63dd', 0: '#8b8d98' }
export const HUMAN_COLOR = '#8e4ec6'

const shotId = (file) => basename(file).replace(/\.[a-z]+$/, '')

/** Write evidence/<key>/marks.json for one device run; tags each candidate with its mark id. */
export function writeMarks(out, { key, name, cls, width, height }, run, candidates) {
  const shots = new Map()
  const marks = candidates.map((c, i) => {
    const shot = c.evidence?.shot || null
    if (shot && !shots.has(shot)) shots.set(shot, { id: shotId(shot), file: shot, width, height, step: c.step || null })
    const id = `m${i + 1}`
    c.mark = `${key}#${id}`
    const { shot: _s, ...rest } = c.evidence || {}
    return {
      id, shot: shot ? shotId(shot) : null, bbox: shot && c.bbox ? c.bbox : null,
      rule: c.rule, severity: c.severity, dimension: c.dimension, selector: c.selector || '',
      summary: c.summary, repeats: c.repeats, source: 'detector', step: c.step || null,
      ...(Object.keys(rest).length ? { evidence: rest } : {}),
    }
  })
  const finalShot = `evidence/${key}/shot-final.jpg`
  if (!shots.has(finalShot) && existsSync(join(out, finalShot))) shots.set(finalShot, { id: 'shot-final', file: finalShot, width, height, step: 'final' })
  const doc = { version: 1, run, device: { key, name, class: cls, width, height }, shots: [...shots.values()], marks }
  mkdirSync(join(out, 'evidence', key), { recursive: true })
  writeFileSync(join(out, 'evidence', key, 'marks.json'), JSON.stringify(doc, null, 2))
  return doc
}

/** All marks.json documents in a run directory, keyed by device key. */
export function readMarks(out) {
  const dir = join(out, 'evidence')
  if (!existsSync(dir)) return {}
  const docs = {}
  for (const key of readdirSync(dir)) {
    const f = join(dir, key, 'marks.json')
    if (existsSync(f)) docs[key] = JSON.parse(readFileSync(f, 'utf8'))
  }
  return docs
}

/** Boxes can extend past the viewport (a sideways-scrolling element): draw the visible part. */
export function clampBox([x, y, w, h], W, H) {
  const x0 = Math.max(0, Math.min(W, x)), y0 = Math.max(0, Math.min(H, y))
  return [x0, y0, Math.max(0, Math.min(W, x + w) - x0), Math.max(0, Math.min(H, y + h) - y0)]
}

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])

/**
 * SVG for one shot: the screenshot as <image> plus one numbered box per mark.
 * `href` is how the image is referenced (a URL or a data: URI); `verdicts`
 * (mark id → confirmed | false_positive | pending) dims rejected marks.
 */
export function shotSvg(doc, shot, { href, verdicts = {}, extra = [] } = {}) {
  const marks = [...doc.marks.filter((m) => m.shot === shot.id && m.bbox), ...extra.filter((m) => m.shot === shot.id)]
  const w = shot.width
  const h = shot.height
  const boxes = marks.map((m, i) => {
    const [x, y, bw, bh] = clampBox(m.bbox, w, h)
    const color = m.source === 'human' ? HUMAN_COLOR : SEVERITY_COLOR[m.severity] ?? SEVERITY_COLOR[0]
    const v = verdicts[m.id]
    const dim = v === 'false_positive' ? ' opacity="0.35"' : ''
    const n = doc.marks.indexOf(m) + 1 || `H${i + 1}`
    const ty = y > 22 ? y - 4 : y + bh + 16
    return `<g data-mark="${esc(m.id)}"${dim}><title>${esc(`${m.rule}: ${m.summary || ''}`)}</title>`
      + `<rect x="${x}" y="${y}" width="${Math.max(bw, 2)}" height="${Math.max(bh, 2)}" fill="${color}" fill-opacity="0.12" stroke="${color}" stroke-width="2"${v === 'false_positive' ? ' stroke-dasharray="6 4"' : ''}/>`
      + `<rect x="${x}" y="${ty - 14}" width="${String(n).length * 8 + 10}" height="18" rx="4" fill="${color}"/>`
      + `<text x="${x + 5}" y="${ty}" font-family="system-ui, sans-serif" font-size="12" font-weight="600" fill="#fff">${n}</text></g>`
  })
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}">`
    + `<image href="${esc(href ?? shot.file)}" x="0" y="0" width="${w}" height="${h}"/>${boxes.join('')}</svg>`
}

/**
 * Rasterize every shot that carries marks into evidence/<key>/annotated-<shot>.png,
 * for reports and chat. Uses the browser already needed for patrols.
 */
export async function annotateRun(pw, out, { verdictsFor = () => ({}) } = {}) {
  const browser = await pw.chromium.launch({ channel: 'chromium', headless: true })
  const written = []
  try {
    const page = await browser.newPage()
    for (const [key, doc] of Object.entries(readMarks(out))) {
      const verdicts = verdictsFor(key)
      for (const shot of doc.shots) {
        if (!doc.marks.some((m) => m.shot === shot.id && m.bbox)) continue
        const img = readFileSync(join(out, shot.file)).toString('base64')
        const mime = shot.file.endsWith(".png") ? "image/png" : "image/jpeg"
        const svg = shotSvg(doc, shot, { href: `data:${mime};base64,${img}`, verdicts })
        await page.setViewportSize({ width: shot.width, height: shot.height })
        await page.setContent(`<!doctype html><style>html,body{margin:0}</style>${svg}`)
        const file = join(out, 'evidence', key, `annotated-${shot.id}.png`)
        await page.locator('svg').screenshot({ path: file })
        written.push(file)
      }
    }
  } finally {
    await browser.close()
  }
  return written
}

// `ux-patrol annotate DIR`: rasterize the mark layer of a run, honouring the
// review (rejected marks dimmed) when review.json exists
if (import.meta.url === `file://${process.argv[1]}`) {
  const at = (k) => process.argv[process.argv.indexOf(k) + 1]
  const out = at('--run')
  // not from engine.mjs: it imports this module, and a cycle with top-level await deadlocks
  const { createRequire } = await import('node:module')
  const loadPlaywright = (web) => createRequire(join(web, 'package.json'))('@playwright/test')
  const review = (() => { try { return JSON.parse(readFileSync(join(out, 'review.json'), 'utf8')) } catch { return { verdicts: {} } } })()
  const verdictsFor = (key) => Object.fromEntries(Object.entries(review.verdicts).filter(([k]) => k.startsWith(`${key}#`)).map(([k, v]) => [k.slice(key.length + 1), v.verdict]))
  const files = await annotateRun(await loadPlaywright(at('--web')), out, { verdictsFor })
  for (const f of files) console.log(f)
  if (!files.length) console.error('ux-patrol annotate: no shot with marks in this run')
}
