// ux-patrol review page. Two views (hash routes): the run list (#/) and a run
// (#/run/<name>/<device>/<mark>): issue list, the stage (viewer.js) and the
// details of the selected issue. All writes go through one endpoint and land
// in the run's review.json; every write can be undone (⌘/Ctrl+Z).
import { $, h, put, T, toast, dialog, relTime, isTyping, mod } from './dom.js'
import { icon } from './icons.js'
import { Viewer } from './viewer.js'

const BASE = location.pathname.endsWith('/') ? location.pathname : `${location.pathname}/`
const fileUrl = (run, f) => `${BASE}file/${encodeURIComponent(run)}/${f.split('/').map(encodeURIComponent).join('/')}`
async function api(path, body) {
  const r = await fetch(BASE + path, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {})
  const j = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`)
  return j
}

const app = $('#app')
const st = {
  view: null, run: null, data: null, key: null, shotId: null, sel: null, hot: null,
  filter: 'all', q: '', layer: true, spot: false, tool: 'select',
  autoNext: localStorage.getItem('uxp.autoNext') !== '0', undo: [], viewer: null, zoom: 1, listOpen: false,
}

/* ---------------- data helpers ---------------- */
const VERDICT_ICON = { confirmed: ['check', 'text-ok'], false_positive: ['x', 'text-faint'], pending: ['pending', 'text-muted'] }
const doc = () => st.data?.marks[st.key]
const verdict = (id) => st.data.review.verdicts[`${st.key}#${id}`]?.verdict || null
const noteOf = (m) => (m.source === 'human' ? m.note : st.data.review.verdicts[`${st.key}#${m.id}`]?.note) || ''
const candidateOf = (m) => st.data.summary?.devices?.[st.key]?.candidates?.find((c) => c.mark === `${st.key}#${m.id}`)

/** Detector/agent marks then hand boxes, numbered, with review state attached. */
function marks() {
  const d = doc()
  if (!d) return []
  const base = d.marks.map((m, i) => ({ ...m, label: String(i + 1), sevClass: `sev-${m.severity ?? 0}`, verdict: verdict(m.id) }))
  const human = st.data.review.human.filter((x) => x.key === st.key).map((x) => ({ ...x, rule: T.human, summary: x.note, label: x.id.toUpperCase(), sevClass: 'sev-h', verdict: null }))
  return [...base, ...human]
}
const isOpen = (m) => m.source !== 'human' && (!m.verdict || m.verdict === 'pending')
const matches = (m) => {
  if (st.filter === 'open' && !isOpen(m)) return false
  if (st.filter === 'confirmed' && m.verdict !== 'confirmed' && m.source !== 'human') return false
  if (st.filter === 'false_positive' && m.verdict !== 'false_positive') return false
  if (!st.q) return true
  const q = st.q.toLowerCase()
  return [m.label, m.rule, m.summary, m.selector].some((v) => String(v || '').toLowerCase().includes(q))
}
const progress = () => {
  const all = marks().filter((m) => m.source !== 'human')
  return { done: all.filter((m) => !isOpen(m)).length, total: all.length }
}

/* ---------------- routing ---------------- */
function go(hash, replace = false) {
  if (location.hash === hash) return
  if (replace) history.replaceState(null, '', hash); else location.hash = hash
  if (replace) route()
}
const runHash = () => `#/run/${encodeURIComponent(st.run)}/${encodeURIComponent(st.key || '')}${st.sel ? `/${encodeURIComponent(st.sel)}` : ''}`

async function route() {
  const [, view, run, key, sel] = location.hash.split('/').map((x) => decodeURIComponent(x || ''))
  try {
    if (view === 'run' && run) await openRun(run, key, sel)
    else await showRuns()
  } catch (e) {
    put(app, h('div', { class: 'p-10 text-center text-muted' }, String(e.message || e)))
  }
}

/* ---------------- run list ---------------- */
async function showRuns() {
  st.view = 'runs'; st.run = null; st.data = null
  const runs = await api('api/runs')
  const withMarks = runs.filter((r) => r.marks > 0)
  const without = runs.filter((r) => !r.marks)
  let q = ''
  let showAll = false
  const grid = h('div', { class: 'grid gap-3 sm:grid-cols-2 xl:grid-cols-3' })
  const rest = h('div', { class: 'mt-6' })
  const card = (r) => {
    const pct = r.marks ? Math.round((r.reviewed / r.marks) * 100) : 0
    const ext = r.url && /^https?:/.test(r.url) ? h('a', { href: r.url, target: '_blank', rel: 'noopener noreferrer', class: 'btn btn-icon absolute right-2 top-2 z-10 bg-surface/90 backdrop-blur border border-line', title: T.openPage, 'aria-label': T.openPage }, icon('external', 'size-3.5')) : null
    return h('div', { class: 'relative' }, ext, h('a', { href: `#/run/${encodeURIComponent(r.name)}`, class: 'group panel overflow-hidden flex flex-col h-full transition-shadow hover:shadow-pop hover:border-line-strong focus-visible:shadow-pop' },
      h('div', { class: 'relative h-40 bg-stage overflow-hidden border-b border-line' },
        r.thumb ? h('img', { src: fileUrl(r.name, r.thumb), loading: 'lazy', alt: '', class: 'size-full object-cover object-top transition-transform duration-300 group-hover:scale-[1.02]' })
          : h('div', { class: 'size-full grid place-items-center text-faint' }, icon('image', 'size-6')),
        r.render ? h('span', { class: 'absolute left-2 top-2 chip bg-surface/90 backdrop-blur border-transparent' }, r.render) : null),
      h('div', { class: 'p-3 flex flex-col gap-2' },
        h('div', { class: 'min-w-0' }, h('div', { class: 'font-semibold truncate' }, r.scenario), h('div', { class: 'text-[12px] text-muted truncate' }, r.url || r.name)),
        h('div', { class: 'flex items-center gap-2 text-[12px] text-muted' },
          h('span', { class: 'tabular-nums' }, T.reviewed(r.reviewed, r.marks)), r.human ? h('span', { class: 'chip h-5 sev-h' }, h('span', { class: 'sev-dot' }), `+${r.human}`) : null,
          h('span', { class: 'ml-auto' }, relTime(r.started))),
        h('div', { class: 'h-1 rounded-full bg-surface-2 overflow-hidden' }, h('div', { class: `h-full rounded-full ${pct === 100 ? 'bg-ok' : 'bg-accent'}`, style: `width:${pct}%` })))))
  }
  const paint = () => {
    const f = (r) => !q || `${r.scenario} ${r.url} ${r.name}`.toLowerCase().includes(q)
    put(grid, ...withMarks.filter(f).map(card))
    if (!withMarks.filter(f).length) grid.append(h('div', { class: 'col-span-full panel p-10 text-center text-muted' }, T.runsEmpty))
    const others = without.filter(f)
    put(rest, others.length ? h('button', { class: 'btn text-muted', onclick: () => { showAll = !showAll; paint() } }, icon(showAll ? 'back' : 'next', 'size-3.5 rotate-90'), T.unmarked(others.length)) : '')
    if (showAll) rest.append(h('div', { class: 'mt-2 panel divide-y divide-line' }, others.map((r) => h('a', { href: `#/run/${encodeURIComponent(r.name)}`, class: 'flex items-center gap-3 px-3 h-10 hover:bg-surface-2' },
      h('span', { class: 'truncate' }, r.scenario), h('span', { class: 'text-muted text-[12px] truncate' }, r.url || ''), h('span', { class: 'ml-auto text-faint text-[12px] shrink-0' }, relTime(r.started))))))
  }
  const search = h('input', { class: 'input pl-8', placeholder: T.search, type: 'search', oninput: (e) => { q = e.target.value.trim().toLowerCase(); paint() } })
  put(app, 
    h('header', { class: 'sticky top-0 z-10 bg-canvas/85 backdrop-blur border-b border-line' },
      h('div', { class: 'max-w-6xl mx-auto px-5 h-14 flex items-center gap-4' },
        h('div', { class: 'flex items-center gap-2 font-semibold whitespace-nowrap shrink-0' }, h('span', { class: 'grid place-items-center size-7 rounded-lg bg-accent text-accent-fg' }, icon('activity', 'size-4')), 'ux-patrol', h('span', { class: 'hidden sm:inline text-muted font-normal' }, `· ${T.runs}`)),
        h('div', { class: 'ml-auto relative flex-1 min-w-0 max-w-64' }, h('span', { class: 'absolute left-2.5 top-2 text-faint' }, icon('search')), search))),
    h('main', { class: 'max-w-6xl mx-auto px-5 py-6' }, grid, rest))
  paint()
}

/* ---------------- run view ---------------- */
async function openRun(run, key, sel) {
  if (st.run !== run || !st.data) {
    st.data = await api(`api/run/${encodeURIComponent(run)}`)
    st.run = run; st.undo = []; st.shotId = null
  }
  const keys = Object.keys(st.data.marks)
  st.key = keys.includes(key) ? key : keys[0] || null
  const ms = marks()
  st.sel = ms.some((m) => m.id === sel) ? sel : null
  const d = doc()
  const selM = ms.find((m) => m.id === st.sel)
  if (selM?.shot) st.shotId = selM.shot
  if (!d?.shots.some((x) => x.id === st.shotId)) st.shotId = d?.shots.find((x) => ms.some((m) => m.shot === x.id && m.bbox))?.id || d?.shots[0]?.id || null
  if (st.view !== 'run') buildRun()
  st.view = 'run'
  paint()
  if (selM?.bbox && selM.shot === st.shotId) requestAnimationFrame(() => st.viewer.focusBox(selM.bbox))
}

let R = {}
function buildRun() {
  R = {
    head: h('header', { class: 'h-12 shrink-0 border-b border-line bg-surface flex items-center gap-2 px-2' }),
    list: h('aside', { class: 'hidden lg:flex flex-col min-h-0 border-r border-line bg-surface', 'aria-label': 'issues' }),
    stageWrap: h('section', { class: 'relative h-[56vh] lg:h-auto lg:min-h-0' }),
    detail: h('aside', { class: 'flex flex-col lg:min-h-0 border-t lg:border-t-0 lg:border-l border-line bg-surface lg:overflow-y-auto', 'aria-label': T.details }),
  }
  const stageHost = h('div', { class: 'absolute inset-0' })
  R.noShot = h('div', { class: 'absolute inset-0 hidden overflow-auto bg-stage p-6' })
  R.shotBar = h('div', { class: 'absolute left-3 top-3 z-10', 'data-ui': '' })
  R.toolbar = h('div', { class: 'absolute left-1/2 -translate-x-1/2 bottom-4 z-10', 'data-ui': '' })
  R.stageWrap.append(stageHost, R.noShot, R.shotBar, R.toolbar)
  st.viewer = new Viewer(stageHost, {
    onSelect: (id) => select(id, { focus: false }),
    onHover: (id) => { st.hot = id; paintMarks(); highlightListItem() },
    onDraw: (bbox) => addHuman(bbox),
    onEdit: (id, bbox) => editHuman(id, { bbox }),
    onZoom: (k) => { st.zoom = k; const z = $('[data-zoom]', R.toolbar); if (z) z.textContent = `${Math.round(k * 100)}%` },
  })
  put(app, h('div', { class: 'h-full flex flex-col' }, R.head,
    h('div', { class: 'flex-1 min-h-0 overflow-y-auto lg:overflow-hidden grid content-start lg:content-stretch lg:grid-cols-[300px_minmax(0,1fr)_340px] lg:grid-rows-1' }, R.list, R.stageWrap, R.detail)))
}

function paint() {
  paintHead(); paintList(); paintStage(); paintDetail()
}

function paintHead() {
  const { info } = st.data
  const keys = Object.keys(st.data.marks)
  const p = progress()
  const pct = p.total ? (p.done / p.total) * 100 : 0
  put(R.head, 
    h('a', { href: '#/', class: 'btn btn-icon', 'aria-label': T.back, title: T.back }, icon('back')),
    h('button', { class: 'btn btn-icon lg:hidden', 'aria-label': 'issues', onclick: openListSheet }, icon('list')),
    h('div', { class: 'min-w-0 flex flex-col leading-tight mr-2' },
      h('span', { class: 'font-semibold truncate' }, info.scenario),
      h('span', { class: 'flex items-center gap-1 text-[11px] text-muted min-w-0' },
        info.url ? h('a', { href: info.url, target: '_blank', rel: 'noopener noreferrer', class: 'inline-flex items-center gap-1 min-w-0 hover:text-accent hover:underline underline-offset-2', title: T.openPage },
          h('span', { class: 'truncate max-w-[40vw] lg:max-w-[30vw]' }, info.url), icon('external', 'size-3')) : null,
        h('span', { class: 'hidden md:inline truncate' }, [info.render, relTime(info.started)].filter(Boolean).map((x) => ` · ${x}`).join('')))),
    keys.length > 1 ? h('div', { class: 'seg hidden md:inline-flex' }, keys.map((k) => h('button', { 'aria-pressed': String(k === st.key), onclick: () => { st.sel = null; st.shotId = null; go(`#/run/${encodeURIComponent(st.run)}/${encodeURIComponent(k)}`) } },
      k, h('span', { class: 'text-faint tabular-nums' }, st.data.marks[k].marks.length)))) : null,
    h('div', { class: 'ml-auto hidden sm:flex items-center gap-2 mr-1', title: T.reviewed(p.done, p.total) },
      h('div', { class: 'w-28 h-1.5 rounded-full bg-surface-2 overflow-hidden' }, h('div', { class: `h-full rounded-full transition-[width] duration-300 ${pct === 100 ? 'bg-ok' : 'bg-accent'}`, style: `width:${pct}%` })),
      h('span', { class: 'text-[12px] text-muted tabular-nums' }, T.reviewed(p.done, p.total))),
    h('button', { class: 'btn btn-outline ml-auto sm:ml-0', onclick: (e) => exportMenu(e.currentTarget) }, icon('download', 'size-3.5'), h('span', { class: 'hidden md:inline' }, T.export)),
    h('button', { class: 'btn btn-outline gap-1', onclick: palette, title: T.palette, 'aria-label': T.palette }, icon('command', 'size-3.5'), h('span', { class: 'kbd border-0 bg-transparent' }, 'K')),
    h('button', { class: 'btn btn-icon no-touch', onclick: shortcuts, 'aria-label': T.shortcuts, title: `${T.shortcuts} (?)` }, icon('keyboard')))
}

function listBody() {
  const ms = marks().filter(matches)
  const all = marks()
  const counts = { all: all.length, open: all.filter(isOpen).length, confirmed: all.filter((m) => m.verdict === 'confirmed' || m.source === 'human').length, false_positive: all.filter((m) => m.verdict === 'false_positive').length }
  const search = h('input', { class: 'input pl-8', type: 'search', placeholder: T.search, value: st.q, oninput: (e) => { st.q = e.target.value; paintListItems() } })
  const top = h('div', { class: 'p-3 flex flex-col gap-2 border-b border-line' },
    h('div', { class: 'relative' }, h('span', { class: 'absolute left-2.5 top-2 text-faint' }, icon('search')), search),
    h('div', { class: 'seg w-full' }, [['all', T.all], ['open', T.open], ['confirmed', T.confirmed], ['false_positive', T.false_positive]].map(([k, label]) =>
      h('button', { class: 'flex-1 justify-center', 'aria-pressed': String(st.filter === k), onclick: () => { st.filter = k; paintList() } }, label, h('span', { class: 'text-faint tabular-nums' }, counts[k])))))
  const items = h('div', { class: 'flex-1 overflow-y-auto p-2', role: 'listbox', 'aria-label': 'issues', 'data-items': '' })
  fillItems(items, ms)
  return [top, items]
}

function fillItems(items, ms) {
  put(items, )
  const d = doc()
  if (!d || !marks().length) { items.append(h('div', { class: 'p-6 text-center text-muted' }, T.noMarks)); return }
  const groups = [...(d.shots.map((sh) => ({ key: sh.id, title: `${T.shot} · ${sh.step || sh.id}`, shot: sh.id }))), { key: '_none', title: T.noShot }]
  for (const g of groups) {
    const gm = ms.filter((m) => (g.shot ? m.shot === g.shot && m.bbox : !(m.shot && m.bbox)))
    if (!gm.length) continue
    items.append(h('div', { class: 'px-2 pt-3 pb-1 text-[11px] font-semibold uppercase tracking-wide text-faint flex items-center gap-2' }, g.title, h('span', { class: 'tabular-nums' }, gm.length)))
    for (const m of gm) items.append(listItem(m))
  }
  if (!items.querySelector('[data-id]')) items.append(h('div', { class: 'p-6 text-center text-muted' }, '—'))
}

function listItem(m) {
  const [ic, color] = m.source === 'human' ? ['square', 'text-human'] : VERDICT_ICON[m.verdict] || [null, '']
  const selected = m.id === st.sel
  return h('button', {
    class: `w-full text-left flex gap-2.5 items-start px-2 py-2 rounded-lg transition-colors ${selected ? 'bg-accent-soft' : 'hover:bg-surface-2'} ${m.id === st.hot && !selected ? 'bg-surface-2' : ''}`,
    role: 'option', 'aria-selected': String(selected), 'data-id': m.id,
    onclick: () => select(m.id), onmouseenter: () => { st.hot = m.id; paintMarks() }, onmouseleave: () => { st.hot = null; paintMarks() },
  },
  h('span', { class: `sev-num ${m.sevClass} mt-px` }, m.label),
  h('span', { class: 'min-w-0 flex-1' },
    h('span', { class: `block font-medium truncate ${m.verdict === 'false_positive' ? 'line-through text-muted' : ''}` }, m.rule),
    m.summary ? h('span', { class: 'block text-[12px] text-muted line-clamp-2' }, m.summary) : null),
  ic ? h('span', { class: `mt-0.5 ${color}` }, icon(ic, 'size-3.5')) : h('span', { class: 'mt-1.5 size-1.5 rounded-full bg-accent shrink-0', title: T.open }))
}

function paintList() {
  put(R.list, ...listBody())
  if (st.listSheet) put(st.listSheet, ...listBody())
}
function paintListItems() {
  for (const host of [R.list, st.listSheet].filter(Boolean)) {
    const items = $('[data-items]', host)
    if (items) fillItems(items, marks().filter(matches))
  }
}
function highlightListItem() {
  for (const el of R.list.querySelectorAll('[data-id]')) el.classList.toggle('bg-surface-2', el.dataset.id === st.hot && el.dataset.id !== st.sel)
}
function openListSheet() {
  const box = h('div', { class: 'flex flex-col min-h-0 h-[70vh]' })
  st.listSheet = box
  box.append(...listBody())
  const dlg = dialog(box, { label: 'issues' })
  st.closeSheet = () => { dlg.close(); st.listSheet = null }
  box.addEventListener('click', (e) => { if (e.target.closest('[data-id]')) st.closeSheet() })
}

function paintStage() {
  const d = doc()
  const shot = d?.shots.find((x) => x.id === st.shotId)
  const selM = marks().find((m) => m.id === st.sel)
  const evidenceOnly = selM && !(selM.shot && selM.bbox)
  R.noShot.classList.toggle('hidden', !evidenceOnly && !!shot)
  if (evidenceOnly || !shot) paintEvidenceStage(selM)
  st.viewer.setShot(shot || null, shot ? fileUrl(st.run, shot.file) : null)
  st.viewer.setTool(st.tool)
  paintMarks()
  put(R.shotBar, d && d.shots.length > 1 && !evidenceOnly ? h('div', { class: 'seg shadow-pop bg-surface/90 backdrop-blur' }, d.shots.map((sh) => {
    const n = marks().filter((m) => m.shot === sh.id && m.bbox).length
    return h('button', { 'aria-pressed': String(sh.id === st.shotId), onclick: () => { st.shotId = sh.id; paintStage() } }, sh.step || sh.id, h('span', { class: 'text-faint tabular-nums' }, n))
  })) : '')
  const tb = (name, label, on, active, kbd) => h('button', { class: 'btn btn-icon', 'aria-label': label, title: kbd ? `${label} (${kbd})` : label, 'aria-pressed': active == null ? null : String(active), onclick: on }, icon(name))
  put(R.toolbar, !evidenceOnly && shot ? h('div', { class: 'panel shadow-pop flex items-center gap-0.5 p-1 bg-surface/95 backdrop-blur' },
    tb('pointer', T.tools.select, () => setTool('select'), st.tool === 'select', 'V'),
    tb('square', T.tools.rect, () => setTool('rect'), st.tool === 'rect', 'R'),
    h('span', { class: 'w-px h-5 bg-line mx-1' }),
    tb('zoomOut', T.zoomOut, () => st.viewer.zoomBy(1 / 1.25), null, '-'),
    h('button', { class: 'btn h-8 px-1.5 min-w-14 tabular-nums text-[12px]', title: `${T.fit} (0)`, onclick: () => st.viewer.fit(), 'data-zoom': '' }, `${Math.round(st.zoom * 100)}%`),
    tb('zoomIn', T.zoomIn, () => st.viewer.zoomBy(1.25), null, '+'),
    tb('fit', T.fit, () => st.viewer.fit(), null, '0'),
    h('span', { class: 'w-px h-5 bg-line mx-1' }),
    tb('layers', T.layer, () => { st.layer = !st.layer; paintStage() }, st.layer, 'L'),
    tb('spot', T.spot, () => { st.spot = !st.spot; paintMarks() }, st.spot, 'S')) : '')
}

function paintEvidenceStage(m) {
  if (!m) { put(R.noShot, h('div', { class: 'h-full grid place-items-center text-muted' }, T.noMarks)); return }
  const ev = evidenceFiles(m)
  put(R.noShot, h('div', { class: 'max-w-3xl mx-auto flex flex-col gap-4' },
    h('div', { class: 'flex items-center gap-2' }, h('span', { class: `sev-num ${m.sevClass}` }, m.label), h('span', { class: 'font-semibold' }, m.rule), h('span', { class: 'chip' }, T.noShot)),
    ev.length ? h('div', { class: 'grid grid-cols-2 gap-3' }, ev.map((f) => h('button', { class: 'panel overflow-hidden hover:border-line-strong', onclick: () => lightbox(f) }, h('img', { src: fileUrl(st.run, f), alt: '', class: 'w-full' }))))
      : h('div', { class: 'panel p-8 text-center text-muted' }, m.summary || '—')))
}

function paintMarks() {
  st.viewer.setMarks(marks().filter((m) => m.shot === st.shotId && m.bbox), { sel: st.sel, hot: st.hot, layer: st.layer, spot: st.spot })
}

const evidenceFiles = (m) => [m.evidence?.crop, ...(m.evidence?.frames || [])].filter(Boolean)

function paintDetail() {
  const m = marks().find((x) => x.id === st.sel)
  if (!m) {
    const p = progress()
    put(R.detail, h('div', { class: 'p-6 flex flex-col items-center text-center gap-3 mt-10' },
      h('div', { class: 'grid place-items-center size-12 rounded-2xl bg-surface-2 text-muted' }, icon('pointer', 'size-5')),
      h('div', { class: 'font-medium' }, T.selectHint),
      h('div', { class: 'text-[12px] text-muted' }, T.reviewed(p.done, p.total)),
      p.done < p.total ? h('button', { class: 'btn btn-primary mt-2', onclick: nextOpen }, T.nextOpen, h('span', { class: 'kbd border-white/30 bg-white/15 text-white' }, '↵')) : null))
    return
  }
  const c = candidateOf(m)
  const metric = c?.metric ? Object.entries(c.metric).filter(([, v]) => typeof v !== 'object') : []
  const ev = evidenceFiles(m)
  const section = (title, ...kids) => h('section', { class: 'px-4 py-3 border-b border-line flex flex-col gap-2' }, h('h3', { class: 'text-[11px] font-semibold uppercase tracking-wide text-faint' }, title), ...kids)
  const note = h('textarea', { class: 'input h-auto min-h-[72px] py-2 resize-none leading-5', placeholder: T.notePh, rows: 3 }, noteOf(m))
  const status = h('span', { class: 'text-[11px] text-faint ml-auto transition-opacity' })
  let t
  note.addEventListener('input', () => {
    note.style.height = 'auto'; note.style.height = `${note.scrollHeight}px`
    status.textContent = T.saving; clearTimeout(t)
    t = setTimeout(async () => { await saveNote(m, note.value); status.textContent = T.saved }, 600)
  })
  const verdictBtn = (v, ic, kbd, tone) => h('button', {
    class: `flex-1 h-9 inline-flex items-center justify-center gap-1.5 rounded-lg border text-[13px] font-medium transition-colors ${m.verdict === v ? tone : 'border-line hover:bg-surface-2'}`,
    'aria-pressed': String(m.verdict === v), onclick: () => setVerdict(m, v),
  }, icon(ic, 'size-3.5'), h('span', { class: 'truncate' }, T[v]), h('span', { class: 'kbd ml-0.5 hidden sm:inline-flex' }, kbd))
  put(R.detail, 
    h('div', { class: 'px-4 pt-4 pb-3 border-b border-line flex flex-col gap-2' },
      h('div', { class: 'flex items-center gap-2' }, h('span', { class: `sev-num ${m.sevClass}` }, m.label), h('span', { class: 'font-semibold text-[14px] truncate' }, m.rule)),
      h('div', { class: 'flex flex-wrap gap-1.5' },
        m.source !== 'human' ? h('span', { class: `chip ${m.sevClass}` }, h('span', { class: 'sev-dot' }), `${T.severity} ${m.severity}`) : null,
        m.repeats ? h('span', { class: 'chip' }, `${T.repeats} ${m.repeats}`) : null,
        m.dimension ? h('span', { class: 'chip' }, m.dimension) : null,
        m.source && m.source !== 'detector' ? h('span', { class: 'chip' }, m.source) : null)),
    m.source !== 'human' ? h('div', { class: 'px-4 py-3 border-b border-line flex gap-2' },
      verdictBtn('confirmed', 'check', 'Y', 'border-ok bg-ok-soft text-ok'),
      verdictBtn('false_positive', 'x', 'N', 'border-line-strong bg-bad-soft text-muted'),
      verdictBtn('pending', 'pending', 'U', 'border-accent bg-accent-soft text-accent'))
      : section(T.severity, h('div', { class: 'seg' }, [1, 2, 3, 4].map((n) => h('button', { 'aria-pressed': String(m.severity === n), onclick: () => editHuman(m.id, { severity: n }) }, h('span', { class: `sev-dot sev-${n}` }), n))),
        h('button', { class: 'btn btn-outline text-[#e5484d] self-start', onclick: () => removeHuman(m) }, icon('trash', 'size-3.5'), T.del, h('span', { class: 'kbd ml-1' }, 'Del'))),
    m.summary && m.source !== 'human' ? section(T.summary, h('p', { class: 'text-[13px] leading-5' }, m.summary)) : null,
    m.selector ? section(T.selector, h('div', { class: 'group relative' },
      h('code', { class: 'block font-mono text-[11.5px] leading-4 bg-surface-2 rounded-lg p-2 pr-9 break-all text-muted' }, m.selector),
      h('button', { class: 'btn btn-icon absolute right-1 top-1 size-7 opacity-0 group-hover:opacity-100 focus:opacity-100', 'aria-label': 'copy', onclick: () => copyText(m.selector) }, icon('copy', 'size-3.5')))) : null,
    metric.length ? section(T.metric, h('dl', { class: 'grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[12px]' }, metric.flatMap(([k, v]) => [h('dt', { class: 'text-muted' }, k), h('dd', { class: 'font-mono tabular-nums truncate' }, String(v))]))) : null,
    ev.length ? section(T.evidence, h('div', { class: 'grid grid-cols-3 gap-1.5' }, ev.map((f) => h('button', { class: 'aspect-square rounded-lg overflow-hidden border border-line bg-stage hover:border-line-strong', onclick: () => lightbox(f), 'aria-label': f }, h('img', { src: fileUrl(st.run, f), alt: '', loading: 'lazy', class: 'size-full object-cover' }))))) : null,
    section(h('span', { class: 'flex items-center' }, T.note, status), note),
    h('div', { class: 'p-4 mt-auto flex items-center gap-2' },
      h('label', { class: 'flex items-center gap-2 text-[12px] text-muted cursor-pointer select-none' },
        h('span', { class: `relative inline-flex h-4 w-7 rounded-full transition-colors ${st.autoNext ? 'bg-accent' : 'bg-line-strong'}`, role: 'switch', 'aria-checked': String(st.autoNext), tabindex: '0',
          onclick: () => { st.autoNext = !st.autoNext; localStorage.setItem('uxp.autoNext', st.autoNext ? '1' : '0'); paintDetail() },
          onkeydown: (e) => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); e.currentTarget.click() } } },
        h('span', { class: `absolute top-0.5 size-3 rounded-full bg-white shadow transition-transform ${st.autoNext ? 'translate-x-3.5' : 'translate-x-0.5'}` })), T.autoNext),
      h('button', { class: 'btn btn-outline ml-auto', onclick: nextOpen }, T.nextOpen, h('span', { class: 'kbd' }, '↵'))))
  requestAnimationFrame(() => { note.style.height = `${Math.max(72, note.scrollHeight)}px` })
}

/* ---------------- actions ---------------- */
function select(id, { focus = true } = {}) {
  st.sel = id
  const m = marks().find((x) => x.id === id)
  if (m?.shot && m.bbox) st.shotId = m.shot
  history.replaceState(null, '', runHash())
  paintStage(); paintListItems(); paintDetail()
  if (id) R.list.querySelector(`[data-id="${CSS.escape(id)}"]`)?.scrollIntoView({ block: 'nearest' })
  if (focus && m?.bbox && m.shot === st.shotId) st.viewer.focusBox(m.bbox)
}

function step(dir) {
  const ms = marks().filter(matches)
  if (!ms.length) return
  const i = ms.findIndex((m) => m.id === st.sel)
  select(ms[(i + dir + ms.length) % ms.length].id)
}

function nextOpen() {
  const ms = marks()
  const i = ms.findIndex((m) => m.id === st.sel)
  const order = [...ms.slice(i + 1), ...ms.slice(0, i + 1)]
  const n = order.find(isOpen)
  if (n) select(n.id)
}

async function post(action) {
  st.data.review = await api(`api/review/${encodeURIComponent(st.run)}`, action)
}

async function setVerdict(m, v) {
  const prev = verdict(m.id)
  const next = prev === v ? null : v
  await post({ type: 'verdict', mark: `${st.key}#${m.id}`, verdict: next })
  pushUndo(() => post({ type: 'verdict', mark: `${st.key}#${m.id}`, verdict: prev }))
  toast(next ? T.verdictSet(T[next]) : T.undone, { label: T.undo, run: undo })
  paintHead(); paintListItems(); paintMarks()
  if (next && next !== 'pending' && st.autoNext && st.filter !== 'confirmed' && st.filter !== 'false_positive') nextOpen()
  else paintDetail()
}

async function saveNote(m, note) {
  await post({ type: 'note', mark: `${st.key}#${m.id}`, note })
  paintListItems()
}

async function addHuman(bbox) {
  await post({ type: 'add', key: st.key, shot: st.shotId, bbox, severity: 2 })
  const added = st.data.review.human.filter((x) => x.key === st.key).at(-1)
  pushUndo(() => post({ type: 'remove', key: st.key, id: added.id }))
  setTool('select')
  toast(T.added, { label: T.undo, run: undo })
  st.sel = added.id
  paint()
  requestAnimationFrame(() => $('textarea', R.detail)?.focus())
}

async function editHuman(id, patch) {
  const before = st.data.review.human.find((x) => x.key === st.key && x.id === id)
  const old = { bbox: before.bbox, severity: before.severity }
  await post({ type: 'update', key: st.key, id, ...patch })
  pushUndo(() => post({ type: 'update', key: st.key, id, ...old }))
  paintMarks(); paintListItems(); if (patch.severity) paintDetail()
}

async function removeHuman(m) {
  const copy = st.data.review.human.find((x) => x.key === st.key && x.id === m.id)
  await post({ type: 'remove', key: st.key, id: m.id })
  pushUndo(() => post({ type: 'restore', mark: copy }))
  if (st.sel === m.id) st.sel = null
  toast(T.deleted, { label: T.undo, run: undo })
  paint()
}

function pushUndo(fn) { st.undo.push(fn); if (st.undo.length > 50) st.undo.shift() }
async function undo() {
  const fn = st.undo.pop()
  if (!fn) return
  await fn()
  toast(T.undone)
  if (st.sel && !marks().some((m) => m.id === st.sel)) st.sel = null
  paint()
}

function setTool(t) { st.tool = t; st.viewer.setTool(t); paintStage() }

async function copyText(text) {
  await navigator.clipboard.writeText(text).then(() => toast(T.copied), () => toast('×'))
}

function lightbox(f) {
  const img = h('img', { src: fileUrl(st.run, f), alt: '', class: 'max-h-[64vh] w-auto mx-auto rounded-lg' })
  dialog(h('div', { class: 'p-3 bg-stage' }, img), { label: f, wide: true })
}

/* ---------------- export ---------------- */
function exportMenu(anchor) {
  const r = anchor.getBoundingClientRect()
  const close = () => { menu.remove(); removeEventListener('mousedown', outside, true); removeEventListener('keydown', esc, true) }
  const outside = (e) => { if (!menu.contains(e.target)) close() }
  const esc = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close() } }
  const item = (ic, label, fn, disabled) => h('button', { class: 'w-full flex items-center gap-2.5 px-2.5 h-8 rounded-md text-left hover:bg-surface-2 disabled:opacity-40', role: 'menuitem', disabled, onclick: () => { close(); fn() } }, icon(ic, 'size-3.5 text-muted'), label)
  const hasShot = !!doc()?.shots.find((x) => x.id === st.shotId)
  const menu = h('div', { class: 'pop-in fixed z-40 panel shadow-pop p-1 w-56', role: 'menu', style: `top:${r.bottom + 6}px;left:${Math.max(8, r.right - 224)}px` },
    item('download', T.exportPng, downloadPng, !hasShot), item('image', T.copyPng, copyPng, !hasShot), item('file', T.copyMd, copyMarkdown))
  document.body.append(menu)
  addEventListener('mousedown', outside, true); addEventListener('keydown', esc, true)
  menu.querySelector('button:not([disabled])')?.focus()
}

async function downloadPng() {
  const blob = await st.viewer.toPng()
  const a = h('a', { download: `${st.run}-${st.key}-${st.shotId}.png`, href: URL.createObjectURL(blob) })
  document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 2000)
}

async function copyPng() {
  try {
    const blob = await st.viewer.toPng()
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })])
    toast(T.copied)
  } catch { await downloadPng(); toast(T.copyFail) }
}

function markdown() {
  const { info } = st.data
  const lines = [`## ${info.scenario}`, '', `${info.url || ''}${info.render ? ` · ${info.render}` : ''}`, '']
  for (const key of Object.keys(st.data.marks)) {
    const saved = st.key
    st.key = key
    const ms = marks()
    const ok = ms.filter((m) => m.verdict === 'confirmed' || m.source === 'human')
    const fp = ms.filter((m) => m.verdict === 'false_positive')
    const open = ms.filter(isOpen)
    lines.push(`### ${key}`, '')
    for (const m of ok) lines.push(`- **${m.label} ${m.rule}**${m.severity != null ? ` (${T.severity} ${m.severity})` : ''}: ${m.summary || ''}${noteOf(m) && m.source !== 'human' ? ` — ${noteOf(m)}` : ''}`)
    if (!ok.length) lines.push('- —')
    if (fp.length) lines.push('', `${T.false_positive}: ${fp.map((m) => `${m.label} ${m.rule}`).join(', ')}`)
    if (open.length) lines.push('', `${T.open}: ${open.map((m) => `${m.label} ${m.rule}`).join(', ')}`)
    lines.push('')
    st.key = saved
  }
  return lines.join('\n')
}
const copyMarkdown = () => copyText(markdown())

/* ---------------- palette and shortcuts ---------------- */
function palette() {
  const cmds = () => {
    const list = [
      { label: T.nextOpen, hint: '↵', run: nextOpen },
      ...(st.data.info.url ? [{ label: T.openPage, run: () => window.open(st.data.info.url, '_blank', 'noopener,noreferrer') }] : []),
      { label: `${T.fit}`, hint: '0', run: () => st.viewer.fit() },
      { label: '100%', hint: '1', run: () => st.viewer.actual() },
      { label: `${T.layer} ${st.layer ? '✓' : ''}`, hint: 'L', run: () => { st.layer = !st.layer; paintStage() } },
      { label: `${T.spot} ${st.spot ? '✓' : ''}`, hint: 'S', run: () => { st.spot = !st.spot; paintMarks() } },
      { label: T.tools.rect, hint: 'R', run: () => setTool('rect') },
      { label: T.exportPng, run: downloadPng },
      { label: T.copyPng, run: copyPng },
      { label: T.copyMd, run: copyMarkdown },
      { label: T.shortcuts, hint: '?', run: shortcuts },
      { label: T.back, run: () => go('#/') },
      ...Object.keys(st.data.marks).filter((k) => k !== st.key).map((k) => ({ label: `→ ${k}`, run: () => { st.sel = null; go(`#/run/${encodeURIComponent(st.run)}/${encodeURIComponent(k)}`) } })),
      ...marks().map((m) => ({ label: `#${m.label} ${m.rule}`, sub: m.summary, run: () => select(m.id), mark: m })),
    ]
    return list
  }
  let idx = 0
  const input = h('input', { class: 'w-full h-12 px-4 bg-transparent text-[14px] outline-none border-b border-line placeholder:text-faint', placeholder: T.palettePh })
  const list = h('div', { class: 'overflow-y-auto p-1.5 max-h-[50vh]', role: 'listbox' })
  const dlg = dialog(h('div', { class: 'flex flex-col' }, input, list), { label: T.palette, wide: true })
  const filtered = () => {
    const q = input.value.trim().toLowerCase().replace(/^#/, '')
    return cmds().filter((c) => !q || c.label.toLowerCase().includes(q) || String(c.sub || '').toLowerCase().includes(q) || c.mark?.label === q)
  }
  const draw = () => {
    const fs = filtered()
    idx = Math.min(idx, Math.max(0, fs.length - 1))
    put(list, ...fs.map((c, i) => h('button', { class: `w-full flex items-center gap-3 px-3 h-9 rounded-lg text-left ${i === idx ? 'bg-accent-soft text-fg' : 'hover:bg-surface-2'}`, role: 'option', 'aria-selected': String(i === idx), onmousemove: () => { if (idx !== i) { idx = i; draw() } }, onclick: () => { dlg.close(); c.run() } },
      c.mark ? h('span', { class: `sev-num ${c.mark.sevClass}` }, c.mark.label) : icon('next', 'size-3.5 text-faint'),
      h('span', { class: 'truncate' }, c.mark ? c.mark.rule : c.label), c.sub ? h('span', { class: 'text-muted text-[12px] truncate' }, c.sub) : null,
      c.hint ? h('span', { class: 'kbd ml-auto' }, c.hint) : null)))
    if (!fs.length) list.append(h('div', { class: 'p-6 text-center text-muted' }, '—'))
    list.children[idx]?.scrollIntoView({ block: 'nearest' })
  }
  input.addEventListener('input', () => { idx = 0; draw() })
  input.addEventListener('keydown', (e) => {
    const fs = filtered()
    if (e.key === 'ArrowDown') { idx = (idx + 1) % Math.max(1, fs.length); draw(); e.preventDefault() }
    else if (e.key === 'ArrowUp') { idx = (idx - 1 + fs.length) % Math.max(1, fs.length); draw(); e.preventDefault() }
    else if (e.key === 'Enter' && fs[idx]) { e.preventDefault(); dlg.close(); fs[idx].run() }
  })
  draw()
  input.focus()
}

function shortcuts() {
  dialog(h('div', { class: 'flex flex-col' },
    h('div', { class: 'px-4 h-12 flex items-center font-semibold border-b border-line' }, T.shortcuts),
    h('div', { class: 'p-4 grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 overflow-y-auto' }, T.keys.flatMap(([k, d]) => [
      h('span', { class: 'flex gap-1' }, k.split(' ').map((x) => (/^[+/]$/.test(x) ? h('span', { class: 'text-faint' }, x) : h('span', { class: 'kbd' }, x)))), h('span', { class: 'text-muted' }, d)]))), { label: T.shortcuts })
}

addEventListener('keydown', (e) => {
  if (st.view !== 'run' || document.querySelector('[role="dialog"]')) return
  if (mod(e) && e.key.toLowerCase() === 'k') { e.preventDefault(); palette(); return }
  if (mod(e) && e.key.toLowerCase() === 'z' && !isTyping(e)) { e.preventDefault(); undo(); return }
  if (isTyping(e) || mod(e) || e.altKey) { if (e.key === 'Escape') e.target.blur?.(); return }
  const m = marks().find((x) => x.id === st.sel)
  const k = e.key
  const act = {
    j: () => step(1), ArrowDown: () => step(1), k: () => step(-1), ArrowUp: () => step(-1),
    y: () => m && m.source !== 'human' && setVerdict(m, 'confirmed'), n: () => m && m.source !== 'human' && setVerdict(m, 'false_positive'),
    u: () => m && m.source !== 'human' && setVerdict(m, 'pending'), Enter: nextOpen,
    v: () => setTool('select'), r: () => setTool('rect'), Escape: () => { if (st.tool !== 'select') setTool('select'); else select(null, { focus: false }) },
    Delete: () => m?.source === 'human' && removeHuman(m), Backspace: () => m?.source === 'human' && removeHuman(m),
    0: () => st.viewer.fit(), 1: () => st.viewer.actual(), '+': () => st.viewer.zoomBy(1.25), '=': () => st.viewer.zoomBy(1.25), '-': () => st.viewer.zoomBy(1 / 1.25),
    l: () => { st.layer = !st.layer; paintStage() }, s: () => { st.spot = !st.spot; paintMarks(); if (m?.bbox) st.viewer.focusBox(m.bbox) }, '?': shortcuts,
  }[k.length === 1 ? k.toLowerCase() : k]
  if (!act) return
  e.preventDefault()
  act()
})

addEventListener('hashchange', route)
route()
