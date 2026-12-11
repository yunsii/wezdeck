// 交互调试 (我的 › 交互调试): every special interaction of the session page, rendered with
// sample data by the real components. Each says where the page learns it
// from (always the transcript or a hook — never the screen) and which keys a
// tap sends; here the keys only go to the log at the top, nothing reaches a
// pane. Debug copy is bilingual inline (like the architecture page), not in
// the message catalogs.
import type { AskStep } from './ask-keys'
import { ChevronRight } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'

import { SessionTag } from '#/components/deck/session-tags'
import { OverlayScroll } from '#/components/deck/overlay-scroll'
import { Button } from '#/components/ui/button'
import { SectionHeading } from '#/components/ui/section-heading'
import { useLocale } from '#/lib/locale-context'
import { MotionScale } from '#/lib/motion'
import { useMeSelection } from './me-selection'
import { useMediaQuery } from '#/lib/use-media'
import { cn } from '#/lib/utils'
import { GROUPS, TAGS, buildSections } from './console-interactions-sections'
import type { Tag, Text } from './console-interactions-sections'

/**
 * 我的 › 交互调试: a list of interactions beside (wide) or before (phone)
 * the selected one — what it is, where it comes from, which keys a tap
 * sends, the live component and its own key log. The selection rides the
 * URL hash so a link can point at one interaction.
 */
export function InteractionsPage() {
  const { locale } = useLocale()
  const p = (text: Text) => (locale === 'zh' ? text.zh : text.en)
  // phone first: hydration must not flash the split on a phone
  const wide = useMediaQuery('(min-width: 1280px)', false)
  const fill = useFillWindow(wide)
  const [log, setLog] = useState<Array<string>>([])
  const keyFor = (name: string) => (key: string | Array<AskStep>) =>
    new Promise<void>((resolve) => {
      // Grok's loading is part of the demo: leave enough time to see the local
      // pending state before the simulated host write lands in the key log.
      setTimeout(
        () => {
          setLog((rows) =>
            [
              `${name} → ${typeof key === 'string' ? key : key.map((s) => ('key' in s ? s.key : `「${s.text}」`)).join(' · ')}`,
              ...rows,
            ].slice(0, 8),
          )
          resolve()
        },
        name === 'grok-ask' ? 180 : 0,
      )
    })
  const sections = buildSections(keyFor, Date.now())
  const tagChips = (tags: ReadonlyArray<Tag>) =>
    tags.map((id) => (
      <SessionTag key={id} tone={id === 'common' ? 'neutral' : id}>
        {p(TAGS.find((tag) => tag.id === id)?.label ?? { zh: id, en: id })}
      </SessionTag>
    ))
  // the selection is the URL hash (me-selection.ts): a phone pushes it, so
  // the system back and the header's back return to the list
  const selection = useMeSelection('interactions', wide)
  const selected =
    selection.selected && IDS.has(selection.selected)
      ? selection.selected
      : null
  useEffect(() => {
    setLog([])
  }, [selected])
  const pick = selection.pick
  // a wide screen always shows one; a phone starts on the list
  const current =
    sections.find((s) => s.id === selected) ?? (wide ? sections[0] : undefined)
  const list = (
    <nav
      aria-label={p({ zh: '交互列表', en: 'Interactions' })}
      // minmax(0,1fr) all the way down: a long title truncates instead of
      // widening the sidebar over the detail (the tags pushed it there)
      className={cn(
        'grid grid-cols-[minmax(0,1fr)] content-start',
        wide ? 'gap-4' : 'gap-3',
      )}
    >
      {GROUPS.map((group) => (
        <div key={group.id} className="grid grid-cols-[minmax(0,1fr)] gap-1">
          {/* on the page's ground, the full width of the scroller (a phone:
              out over the page gutters, its text in line with the rows) —
              each group's rows are their own card below it, so nothing
              scrolls past the heading's sides (section-heading.tsx) */}
          <SectionHeading
            as="h2"
            className={cn(
              'bg-brand-deck text-brand-label',
              wide
                ? 'px-2'
                : '-mx-[var(--page-x)] px-[calc(var(--page-x)+0.5rem)]',
            )}
          >
            {p(group.title)}
          </SectionHeading>
          {/* a phone gets the 我的 list row (ink, a rule between rows); a
              wide screen keeps the sidebar look beside the detail */}
          <ul
            className={cn(
              'grid grid-cols-[minmax(0,1fr)]',
              !wide && 'overflow-clip rounded-panel bg-brand-surface',
            )}
          >
            {sections
              .filter((s) => s.group === group.id)
              .map((s) => (
                <li
                  key={s.id}
                  className="border-b border-brand-edge last:border-b-0"
                >
                  <Button
                    variant="plain"
                    type="button"
                    data-interaction={s.id}
                    aria-current={current?.id === s.id ? 'true' : undefined}
                    data-selected={
                      wide && current?.id === s.id ? '' : undefined
                    }
                    onClick={() => pick(s.id)}
                    className={cn(
                      'flex w-full min-w-0 items-center justify-between gap-2 overflow-hidden text-left text-body',
                      wide ? 'px-2.5' : 'px-3',
                      !wide
                        ? 'key-press min-h-13 text-brand-text'
                        : // unpicked items read as items, not disabled
                          // (docs/web-ux.md §3): only the pick is solid
                          cn(
                            'list-row min-h-11 text-brand-text',
                            current?.id === s.id && 'font-medium',
                          ),
                    )}
                  >
                    <span className="min-w-0 flex-1 truncate">
                      {p(s.title)}
                    </span>
                    <span className="flex shrink-0 gap-1">
                      {tagChips(s.tags)}
                    </span>
                    {wide ? null : (
                      <ChevronRight
                        size={18}
                        aria-hidden
                        className="shrink-0 text-brand-label"
                      />
                    )}
                  </Button>
                </li>
              ))}
          </ul>
        </div>
      ))}
    </nav>
  )
  // the description is a card; the demo renders on the page's own ground,
  // like the session page it copies, under its own heading — the two used
  // to run together (a diff read as part of the copy)
  const detail = current ? (
    <section
      key={current.id}
      data-testid="interaction-detail"
      data-interaction={current.id}
      className="grid min-w-0 content-start gap-4"
    >
      <h2 className="sticky top-[var(--sticky-top,0px)] z-10 flex flex-wrap items-center gap-2 bg-brand-deck py-1 text-title font-semibold">
        {p(current.title)}
        {tagChips(current.tags)}
      </h2>
      <dl className="grid gap-2 rounded-panel bg-brand-surface p-3 text-caption md:rounded-none md:border-y md:border-brand-edge md:bg-transparent md:px-0">
        <div className="grid gap-0.5">
          <dt className="text-meta text-brand-label">
            {p({ zh: '怎么识别', en: 'Where it comes from' })}
          </dt>
          <dd className="leading-relaxed text-brand-muted">
            {p(current.source)}
          </dd>
        </div>
        <div className="grid gap-0.5">
          <dt className="text-meta text-brand-label">
            {p({ zh: '点了发什么', en: 'What a tap sends' })}
          </dt>
          <dd className="leading-relaxed text-brand-muted">
            {p(current.keys)}
          </dd>
        </div>
      </dl>
      <DemoStage
        title={p({ zh: '演示', en: 'Demo' })}
        slowLabel={p({ zh: '慢放 0.4×', en: 'Slow 0.4×' })}
      >
        {current.demo}
      </DemoStage>
      <div
        data-testid="interaction-log"
        className="grid gap-1 border-t border-brand-edge pt-2"
      >
        <span className="text-meta text-brand-label">
          {p({
            zh: '按键日志（这里不会发到任何窗格）',
            en: 'Key log (nothing here reaches a pane)',
          })}
        </span>
        <p className="min-h-5 font-mono text-caption whitespace-pre-wrap text-brand-muted">
          {log.length
            ? log.join('\n')
            : p({ zh: '还没有按键', en: 'No keys yet' })}
        </p>
      </div>
    </section>
  ) : null
  if (!wide)
    return detail ? (
      <div className="md:max-xl:px-[var(--page-x)]">{detail}</div>
    ) : (
      list
    )
  return (
    // each column scrolls on its own and together they fill the rest of
    // the window exactly: the page itself never scrolls (it had 88 px of
    // room, so a scroll moved the page first and the list with it)
    <div
      ref={fill.box}
      style={fill.height ? { height: fill.height } : undefined}
      // both columns scroll on their own, below the PageBar: nothing to
      // stick under there
      className="grid grid-cols-[15rem_minmax(0,1fr)] gap-0 border-t border-brand-edge [--sticky-top:0px]"
    >
      <OverlayScroll
        data-testid="interaction-list-scroll"
        className="min-h-0 min-w-0 border-r border-brand-edge"
      >
        {list}
      </OverlayScroll>
      <OverlayScroll
        data-testid="interaction-detail-scroll"
        className="min-h-0 min-w-0 pl-4"
      >
        {detail}
      </OverlayScroll>
    </div>
  )
}

/**
 * The rest of the scroller's height below this box (its top inside the
 * scroller, the enclosing pane's bottom padding off): the two columns fill the window
 * and scroll inside, the page never does. Re-measured on resize.
 */
function useFillWindow(on: boolean) {
  const box = useRef<HTMLDivElement>(null)
  const [height, setHeight] = useState(0)
  useLayoutEffect(() => {
    const el = box.current
    const scroller = el?.closest<HTMLElement>('.overflow-y-auto')
    if (!on || !el || !scroller || typeof ResizeObserver === 'undefined') return
    const pane = el.closest<HTMLElement>('[data-testid="me-pane"]')
    const measure = () => {
      const top =
        el.getBoundingClientRect().top -
        scroller.getBoundingClientRect().top +
        scroller.scrollTop
      const pad = pane ? parseFloat(getComputedStyle(pane).paddingBottom) : 0
      setHeight(Math.max(240, Math.floor(scroller.clientHeight - top - pad)))
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(scroller)
    return () => observer.disconnect()
  }, [on])
  return { box, height }
}

/**
 * The live demo under its heading, with the slow-motion switch: every motion
 * inside runs 2.5× slower (JS via MotionScale, CSS via [data-motion-slow]),
 * to watch it frame by frame (motion-craft-lab's 0.4× switch).
 */
function DemoStage({
  title,
  slowLabel,
  children,
}: {
  title: string
  slowLabel: string
  children: React.ReactNode
}) {
  const [slow, setSlow] = useState(false)
  return (
    <div
      data-testid="interaction-stage"
      // its sample lists' section titles are not the page's (section-strip)
      data-no-section-strip
      className="grid min-w-0 gap-2"
    >
      <h3 className="flex items-center gap-2 px-1 text-meta font-semibold text-brand-label">
        {title}
        <span className="h-px flex-1 bg-brand-edge" />
        {/* every motion in the demo 2.5× slower, to watch it frame by
            frame (motion-craft-lab's 0.4× switch) */}
        <Button
          variant="key"
          type="button"
          role="switch"
          aria-checked={slow}
          data-testid="interaction-slow"
          onClick={() => setSlow((value) => !value)}
          className={cn(
            'font-normal',
            slow && 'ring-2 ring-brand-running ring-inset',
          )}
        >
          {slowLabel}
        </Button>
      </h3>
      <MotionScale.Provider value={slow ? SLOW_MOTION : 1}>
        <div
          data-motion-slow={slow ? '' : undefined}
          // the tokens inherit through it; the stage's layout is untouched
          className="contents"
        >
          {children}
        </div>
      </MotionScale.Provider>
    </div>
  )
}

/** the slow-motion switch: 0.4× speed, as styles/motion.css [data-motion-slow] */
const SLOW_MOTION = 2.5

/** every interaction id (the hash a link may carry) */
const IDS = new Set(
  buildSections(() => () => Promise.resolve(), 0).map((s) => s.id),
)
