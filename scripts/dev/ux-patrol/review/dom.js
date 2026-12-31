// Small DOM helpers for the review page: element builder, toasts with undo,
// a modal dialog, and the i18n table.
export const ZH = (navigator.language || '').toLowerCase().startsWith('zh')

export const T = ZH ? {
  runs: '巡检记录', search: '搜索', runsEmpty: '还没有带标记的巡检记录', unmarked: (n) => `没有标记的记录（${n}）`,
  back: '返回', all: '全部', open: '待验', openPage: '打开被测页面', confirmed: '确认', false_positive: '误报', pending: '待定',
  reviewed: (a, b) => `${a}/${b} 已验收`, noShot: '无截图', shot: '截图', human: '人工补标',
  details: '详情', selectHint: '在左侧或图上选一个问题', summary: '现象', selector: '元素', metric: '指标', evidence: '证据',
  note: '备注', notePh: '为什么、怎么复现…', saved: '已保存', saving: '保存中…', severity: '严重度', repeats: '出现',
  tools: { select: '选择', rect: '补标框' }, zoomIn: '放大', zoomOut: '缩小', fit: '适应', layer: '标记层', spot: '聚焦',
  export: '导出', exportPng: '下载 PNG', copyPng: '复制图片', copyMd: '复制 Markdown 摘要', copied: '已复制',
  shortcuts: '快捷键', palette: '命令', palettePh: '输入命令或问题编号…', del: '删除', undo: '撤销', undone: '已撤销',
  verdictSet: (v) => `已标为「${v}」`, deleted: '已删除补标', added: '已添加补标', nextOpen: '下一条待验',
  autoNext: '验收后跳到下一条', noMarks: '这台设备没有问题', copyFail: '浏览器不允许写剪贴板，已改为下载',
  keys: [['J / K', '下一条 / 上一条'], ['Y', '确认'], ['N', '误报'], ['U', '待定'], ['Enter', '跳到下一条待验'], ['V / R', '选择 / 补标框工具'],
    ['Del', '删除选中的补标'], ['0 / 1', '适应 / 100%'], ['+ / -', '放大 / 缩小'], ['L', '显示或隐藏标记层'], ['S', '聚焦选中的问题'],
    ['空格 + 拖动', '平移'], ['⌘/Ctrl + 滚轮', '缩放'], ['⌘/Ctrl + K', '命令面板'], ['⌘/Ctrl + Z', '撤销'], ['?', '快捷键']],
} : {
  runs: 'Patrol runs', search: 'Search', runsEmpty: 'No runs with marks yet', unmarked: (n) => `Runs without marks (${n})`,
  back: 'Back', all: 'All', open: 'Open', openPage: 'Open the tested page', confirmed: 'Confirm', false_positive: 'False positive', pending: 'Pending',
  reviewed: (a, b) => `${a}/${b} reviewed`, noShot: 'No screenshot', shot: 'Shot', human: 'Added by hand',
  details: 'Details', selectHint: 'Pick an issue in the list or on the image', summary: 'What', selector: 'Element', metric: 'Metric', evidence: 'Evidence',
  note: 'Note', notePh: 'Why, how to reproduce…', saved: 'Saved', saving: 'Saving…', severity: 'Severity', repeats: 'Seen in',
  tools: { select: 'Select', rect: 'Add box' }, zoomIn: 'Zoom in', zoomOut: 'Zoom out', fit: 'Fit', layer: 'Marks', spot: 'Focus',
  export: 'Export', exportPng: 'Download PNG', copyPng: 'Copy image', copyMd: 'Copy Markdown summary', copied: 'Copied',
  shortcuts: 'Shortcuts', palette: 'Commands', palettePh: 'Type a command or an issue number…', del: 'Delete', undo: 'Undo', undone: 'Undone',
  verdictSet: (v) => `Marked “${v}”`, deleted: 'Box deleted', added: 'Box added', nextOpen: 'Next open issue',
  autoNext: 'Advance after a verdict', noMarks: 'No issues on this device', copyFail: 'Clipboard blocked; downloaded instead',
  keys: [['J / K', 'Next / previous'], ['Y', 'Confirm'], ['N', 'False positive'], ['U', 'Pending'], ['Enter', 'Next open issue'], ['V / R', 'Select / box tool'],
    ['Del', 'Delete selected box'], ['0 / 1', 'Fit / 100%'], ['+ / -', 'Zoom in / out'], ['L', 'Toggle marks'], ['S', 'Focus selected issue'],
    ['Space + drag', 'Pan'], ['⌘/Ctrl + wheel', 'Zoom'], ['⌘/Ctrl + K', 'Command palette'], ['⌘/Ctrl + Z', 'Undo'], ['?', 'Shortcuts']],
}
document.documentElement.lang = ZH ? 'zh-CN' : 'en'

export const $ = (s, el = document) => el.querySelector(s)

/** h('div', { class, onclick, ... }, ...children) */
export function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag)
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v)
    else if (k === 'class') el.className = v
    else if (k === 'value') el.value = v
    else el.setAttribute(k, v === true ? '' : v)
  }
  for (const c of kids.flat(Infinity)) if (c != null && c !== false) el.append(c instanceof Node ? c : String(c))
  return el
}

/** replaceChildren that skips null / false (replaceChildren would print "null") */
export function put(el, ...kids) {
  el.replaceChildren(...kids.flat(Infinity).filter((c) => c != null && c !== false))
  return el
}

const SVGNS = 'http://www.w3.org/2000/svg'
export function s(tag, attrs = {}) {
  const el = document.createElementNS(SVGNS, tag)
  for (const [k, v] of Object.entries(attrs)) if (v != null) el.setAttribute(k, v)
  return el
}

let toastHost
/** A toast; with `action` it shows a button (e.g. Undo) and stays a bit longer. */
export function toast(msg, action) {
  if (!toastHost) {
    toastHost = h('div', { class: 'fixed bottom-20 left-1/2 -translate-x-1/2 z-50 flex flex-col gap-2 items-center pointer-events-none', role: 'status', 'aria-live': 'polite' })
    document.body.append(toastHost)
  }
  const el = h('div', { class: 'toast-in pointer-events-auto flex items-center gap-3 rounded-xl bg-fg text-canvas pl-3.5 pr-1.5 h-10 shadow-pop text-[13px]' },
    h('span', {}, msg),
    action ? h('button', { class: 'h-7 px-2.5 rounded-lg font-medium text-accent-fg bg-accent hover:bg-accent/90', onclick: () => { action.run(); el.remove() } }, action.label) : null)
  if (!action) el.classList.add('pr-3.5')
  toastHost.replaceChildren(el)
  setTimeout(() => el.remove(), action ? 5000 : 1800)
}

/** Modal dialog; returns { el, close }. Esc and backdrop click close it. */
export function dialog(content, { label, wide } = {}) {
  const prev = document.activeElement
  const back = h('div', { class: 'fixed inset-0 z-40 bg-black/40 backdrop-blur-[2px] flex items-start justify-center pt-[12vh] px-4' })
  const box = h('div', { class: `pop-in panel shadow-pop w-full ${wide ? 'max-w-xl' : 'max-w-md'} max-h-[70vh] overflow-hidden flex flex-col`, role: 'dialog', 'aria-modal': 'true', 'aria-label': label || '' }, content)
  back.append(box)
  const close = () => { back.remove(); document.removeEventListener('keydown', onKey, true); prev?.focus?.() }
  const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close() } }
  back.addEventListener('mousedown', (e) => { if (e.target === back) close() })
  document.addEventListener('keydown', onKey, true)
  document.body.append(back)
  return { el: box, close }
}

export function relTime(iso) {
  if (!iso) return ''
  const d = (Date.now() - new Date(iso).getTime()) / 1000
  const rtf = new Intl.RelativeTimeFormat(ZH ? 'zh-CN' : 'en', { numeric: 'auto' })
  if (d < 3600) return rtf.format(-Math.max(1, Math.round(d / 60)), 'minute')
  if (d < 86400) return rtf.format(-Math.round(d / 3600), 'hour')
  if (d < 86400 * 30) return rtf.format(-Math.round(d / 86400), 'day')
  return new Date(iso).toLocaleDateString(ZH ? 'zh-CN' : 'en')
}

export const isTyping = (e) => !!e.target.closest?.('input, textarea, [contenteditable="true"]')
export const mod = (e) => e.metaKey || e.ctrlKey
