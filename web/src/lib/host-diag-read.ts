// host diag's read-only steps: `query` (one look) and `watch` (a
// frame-by-frame record around another step) on the person's own device.

type WatchStep = {
  do: string
  selector?: string
  attrs?: Array<string>
  ms?: number
  then?: WatchStep
}

const QUERY_MAX = 10

/**
 * `query` (read only): what the page shows for a selector — up to ten
 * elements' requested attributes, box and text — so a fix can be checked on
 * the person's own device and session instead of a sample (e.g.
 * {"do":"query","selector":"[data-testid=session-tags]","attrs":["data-folded"]}).
 */
export function query(step: WatchStep) {
  if (!step.selector) return { skipped: 'query needs a selector' }
  let found: Array<HTMLElement>
  try {
    found = [...document.querySelectorAll<HTMLElement>(step.selector)]
  } catch {
    return { skipped: 'bad selector' }
  }
  return {
    count: found.length,
    items: found.slice(0, QUERY_MAX).map((el) => {
      const r = el.getBoundingClientRect()
      return {
        tag: el.tagName.toLowerCase(),
        attrs: Object.fromEntries(
          (step.attrs ?? []).map((name) => [name, el.getAttribute(name)]),
        ),
        rect: [r.x, r.y, r.width, r.height].map(Math.round),
        text: el.textContent.trim().slice(0, 80),
      }
    }),
  }
}

const WATCH_MAX = 160

function rowState(el: HTMLElement) {
  const id =
    el.dataset.session ??
    el.dataset.slideKey ??
    el.textContent.trim().slice(0, 8)
  const mark = el.querySelector(
    ':scope > .session-selection:not([data-slide-indicator])',
  )
  const leaving = el.closest('[data-leaving]') ? 'L' : ''
  const bg = getComputedStyle(el).backgroundColor.replace(/\s+/g, '')
  const veil = el.closest('li')
    ? getComputedStyle(el.closest('li')!, '::before').backgroundColor
    : ''
  return `${id}${mark ? '+M' : ''}${leaving}${bg.endsWith('/0)') || bg === 'rgba(0,0,0,0)' ? '' : ` bg=${bg}`}${veil && !/\/ ?0\)|rgba\(0, 0, 0, 0\)/.test(veil) ? ` veil=${veil.replace(/\s+/g, '')}` : ''}`
}

/**
 * `watch` (read only besides its `then` step): every animation frame while
 * `then` runs and for `ms` after, what the rows matching `selector` show — the
 * last-opened mark, their own fill, a leaving copy, the sliding selection
 * block, the page transition and running animations — recorded when it
 * changes. Steps alone read the page about every 700 ms, too coarse for a
 * row switch seen on the person's phone (2026-12-10).
 */
export async function watchFrames(
  step: WatchStep,
  run: (then: WatchStep) => Promise<Record<string, unknown>>,
) {
  const selector = step.selector ?? '.list-row'
  const frames: Array<string> = []
  const start = performance.now()
  let last = ''
  let done = false
  const sample = () => {
    let rows: Array<HTMLElement> = []
    try {
      rows = [...document.querySelectorAll<HTMLElement>(selector)]
    } catch {
      rows = []
    }
    const shown = rows
      .filter((el) => {
        const r = el.getBoundingClientRect()
        return r.height > 0 && r.bottom > 0 && r.top < innerHeight
      })
      .filter((el) => {
        const state = rowState(el)
        return (
          state.includes('+M') ||
          state.includes(' bg=') ||
          state.includes('L') ||
          state.includes('veil=')
        )
      })
      .map(
        (el) => `${rowState(el)}@${Math.round(el.getBoundingClientRect().top)}`,
      )
    const blocks = [
      ...document.querySelectorAll<HTMLElement>('[data-slide-indicator]'),
    ]
      .filter(
        (el) =>
          el.closest(selector.split(' ')[0]) ||
          el.parentElement?.querySelector(selector),
      )
      .map((el) => {
        const r = el.getBoundingClientRect()
        const cs = getComputedStyle(el)
        return cs.visibility === 'hidden'
          ? 'block:hidden'
          : `block@${Math.round(r.top)}/${Math.round(r.height)} o=${cs.opacity}`
      })
    const vt = document.documentElement.matches(':active-view-transition')
      ? 'VT'
      : ''
    const anims = document
      .getAnimations()
      .map((a) =>
        a instanceof CSSAnimation
          ? a.animationName
          : a instanceof CSSTransition
            ? a.transitionProperty
            : 'js',
      )
      .filter((name) => name !== 'spin')
    const state = [
      location.pathname.split('/').slice(-1)[0],
      vt,
      ...shown,
      ...blocks,
      anims.length ? `anim=${[...new Set(anims)].join('|')}` : '',
    ]
      .filter(Boolean)
      .join(' ')
    if (state !== last && frames.length < WATCH_MAX) {
      frames.push(`${Math.round(performance.now() - start)} ${state}`)
      last = state
    }
  }
  const tick = () => {
    sample()
    if (!done) requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
  sample()
  const then =
    step.then && step.then.do !== 'watch' ? await run(step.then) : undefined
  await new Promise((r) => setTimeout(r, Math.min(step.ms ?? 1200, 5_000)))
  done = true
  // not `frames`: each step answer carries its own frame stats under it
  return { then, samples: frames }
}
