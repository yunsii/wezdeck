// ux-patrol review service (docs/ux-patrol.md, Marks and review): a small
// local web page where a person checks a run's candidates on the screenshots
// they were measured on — confirm, reject, or box what the detectors missed.
// Listens on 127.0.0.1 only; every URL carries a random token. It reads run
// directories and writes one file, review.json, inside the run directory; it
// makes no outbound requests.
//
//   node serve.mjs [--root DIR] [--run DIR ...] [--port N]
import http from 'node:http'
import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, extname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readMarks } from './marks.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const PAGE = join(here, 'review', 'index.html')
const TYPES = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.json': 'application/json' }
// the page's own files; nothing else under review/ is served
const ASSETS = { 'app.js': 'text/javascript', 'viewer.js': 'text/javascript', 'dom.js': 'text/javascript', 'icons.js': 'text/javascript', 'styles.css': 'text/css' }
const VERDICTS = new Set(['confirmed', 'false_positive', 'pending'])

function argv() {
  const a = { runs: [] }
  const v = process.argv.slice(2)
  for (let i = 0; i < v.length; i++) {
    if (v[i] === '--run') a.runs.push(v[++i])
    else if (v[i].startsWith('--')) a[v[i].slice(2)] = v[++i]
  }
  return a
}

/** name → absolute run directory: every child of root with summary.json, plus --run dirs. */
export function listRuns(root, extra = []) {
  const runs = new Map()
  const add = (dir) => {
    if (existsSync(join(dir, 'summary.json')) || existsSync(join(dir, 'evidence'))) runs.set(basename(dir), resolve(dir))
  }
  if (root && existsSync(root)) for (const d of readdirSync(root)) if (statSync(join(root, d)).isDirectory()) add(join(root, d))
  for (const d of extra) add(d)
  return runs
}

const readJson = (f, fallback) => { try { return JSON.parse(readFileSync(f, 'utf8')) } catch { return fallback } }

export function readReview(dir) {
  return readJson(join(dir, 'review.json'), { version: 1, verdicts: {}, human: [] })
}

function writeReview(dir, review) {
  review.updated = new Date().toISOString()
  const tmp = join(dir, `.review.${process.pid}.tmp`)
  writeFileSync(tmp, JSON.stringify(review, null, 2))
  renameSync(tmp, join(dir, 'review.json'))
}

function runInfo(name, dir) {
  const s = readJson(join(dir, 'summary.json'), null)
  const r = readReview(dir)
  const docs = Object.values(readMarks(dir))
  const marks = docs.reduce((n, d) => n + d.marks.length, 0)
  // card thumbnail: the first shot that carries a box
  const withBox = docs.flatMap((d) => d.shots.filter((sh) => d.marks.some((m) => m.shot === sh.id && m.bbox)))
  const thumb = (withBox[0] || docs.flatMap((d) => d.shots)[0])?.file || null
  return {
    name, scenario: s?.scenario || name, url: s?.url || null, started: s?.started || null, render: s?.render || null,
    candidates: s?.candidate_count ?? marks, marks, thumb,
    reviewed: Object.values(r.verdicts).filter((v) => v.verdict !== 'pending').length, human: r.human.length, updated: r.updated || null,
  }
}

/** Apply one review action; returns the new review or throws on bad input. */
export function applyAction(review, a) {
  const now = new Date().toISOString()
  if (a.type === 'verdict') {
    if (!a.mark || (a.verdict !== null && !VERDICTS.has(a.verdict))) throw new Error('verdict needs mark and confirmed | false_positive | pending | null')
    const note = String(a.note ?? review.verdicts[a.mark]?.note ?? '').slice(0, 2000)
    // null clears the verdict (undo); a note survives it
    if (a.verdict === null) { if (note) review.verdicts[a.mark] = { note, t: now }; else delete review.verdicts[a.mark] }
    else review.verdicts[a.mark] = { verdict: a.verdict, note, t: now }
  } else if (a.type === 'note') {
    if (!a.mark) throw new Error('note needs mark')
    // a hand-drawn box keeps its note on the box itself
    const hm = review.human.find((x) => `${x.key}#${x.id}` === a.mark)
    if (hm) { hm.note = String(a.note || '').slice(0, 2000); hm.t = now; return review }
    review.verdicts[a.mark] = { verdict: review.verdicts[a.mark]?.verdict || 'pending', note: String(a.note || '').slice(0, 2000), t: now }
  } else if (a.type === 'add') {
    const b = a.bbox
    if (!a.key || !a.shot || !Array.isArray(b) || b.length !== 4 || !b.every((x) => Number.isFinite(x))) throw new Error('add needs key, shot, bbox')
    const n = review.human.reduce((m, h) => Math.max(m, Number(h.id.slice(1)) || 0), 0) + 1
    review.human.push({ id: `h${n}`, key: a.key, shot: a.shot, bbox: b.map(Math.round), severity: Math.min(4, Math.max(0, Number(a.severity) || 2)), note: String(a.note || '').slice(0, 2000), source: 'human', t: now })
  } else if (a.type === 'update') {
    const hm = review.human.find((x) => x.key === a.key && x.id === a.id)
    if (!hm) throw new Error('no such box')
    if (a.bbox) {
      if (!Array.isArray(a.bbox) || a.bbox.length !== 4 || !a.bbox.every((x) => Number.isFinite(x))) throw new Error('bad bbox')
      hm.bbox = a.bbox.map(Math.round)
    }
    if (a.severity != null) hm.severity = Math.min(4, Math.max(0, Number(a.severity) || 0))
    if (a.note != null) hm.note = String(a.note).slice(0, 2000)
    hm.t = now
  } else if (a.type === 'restore') {
    // undo of a remove: put the same box back with its id
    const m = a.mark
    if (!m?.key || !m?.id || !Array.isArray(m.bbox) || review.human.some((x) => x.key === m.key && x.id === m.id)) throw new Error('bad restore')
    review.human.push({ id: String(m.id), key: String(m.key), shot: String(m.shot), bbox: m.bbox.map(Math.round), severity: Math.min(4, Math.max(0, Number(m.severity) || 2)), note: String(m.note || '').slice(0, 2000), source: 'human', t: now })
  } else if (a.type === 'remove') {
    review.human = review.human.filter((h) => !(h.key === a.key && h.id === a.id))
  } else throw new Error(`unknown action ${a.type}`)
  return review
}

export function createServer({ root, runs: extra = [], token = randomBytes(12).toString('hex') }) {
  const send = (res, code, body, type = 'application/json') => {
    res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' })
    res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body))
  }
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    const parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent)
    if (parts[0] !== token) return send(res, 404, { error: 'not found' })
    const [, kind, name, ...rest] = parts
    const runs = listRuns(root, extra)
    try {
      if (!kind) {
        // own files only; inline style attributes are how the stage positions boxes
        res.setHeader('content-security-policy', "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'")
        return send(res, 200, readFileSync(PAGE), 'text/html; charset=utf-8')
      }
      if (kind === 'assets' && ASSETS[name] && !rest.length) return send(res, 200, readFileSync(join(here, 'review', name)), `${ASSETS[name]}; charset=utf-8`)
      if (kind === 'api' && name === 'runs') {
        return send(res, 200, [...runs].map(([n, d]) => runInfo(n, d)).sort((a, b) => String(b.started).localeCompare(String(a.started))))
      }
      const dir = runs.get(kind === 'api' ? rest[0] : name)
      if (kind === 'api' && name === 'run' && dir) {
        return send(res, 200, { info: runInfo(rest[0], dir), summary: readJson(join(dir, 'summary.json'), null), marks: readMarks(dir), review: readReview(dir) })
      }
      if (kind === 'api' && name === 'review' && dir && req.method === 'POST') {
        // a page from another origin cannot know the token; still refuse a
        // cross-site form post outright
        if (req.headers['content-type'] !== 'application/json') return send(res, 415, { error: 'json only' })
        let body = ''
        for await (const c of req) { body += c; if (body.length > 64000) return send(res, 413, { error: 'too large' }) }
        const review = applyAction(readReview(dir), JSON.parse(body))
        writeReview(dir, review)
        return send(res, 200, review)
      }
      if (kind === 'file' && dir) {
        const file = resolve(dir, rest.join('/'))
        if (!file.startsWith(dir + sep) || !TYPES[extname(file)] || !existsSync(file)) return send(res, 404, { error: 'not found' })
        return send(res, 200, readFileSync(file), TYPES[extname(file)])
      }
      return send(res, 404, { error: 'not found' })
    } catch (e) {
      return send(res, 400, { error: e.message })
    }
  })
  return { server, token }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const a = argv()
  const root = a.root || join(process.env.XDG_STATE_HOME || join(process.env.HOME, '.local/state'), 'wezdeck/ux-patrol')
  const { server, token } = createServer({ root, runs: a.runs })
  const want = Number(a.port ?? 9440)
  const listen = (port) => new Promise((ok, fail) => {
    server.once('error', fail)
    server.listen(port, '127.0.0.1', () => ok(server.address().port))
  })
  let port
  for (let p = want; ; p = p ? p + 1 : 0) {
    try { port = await listen(p); break } catch (e) { if (e.code !== 'EADDRINUSE' || p > want + 20) throw e }
  }
  console.log(`ux-patrol review: http://127.0.0.1:${port}/${token}/`)
  console.log(`runs: ${root}${a.runs.length ? ` + ${a.runs.join(', ')}` : ''} (Ctrl-C to stop)`)
}
