import { Drawer } from '@base-ui/react/drawer'
import { useLingui } from '@lingui/react/macro'
import { ArrowLeft, X } from 'lucide-react'
import { useLayoutEffect, useRef, useState } from 'react'

import { Button } from './button'
import { useBackLayer } from '#/lib/back-layer'
import { trace } from '#/lib/client-trace'
import { cn } from '#/lib/utils'
import { SectionStrip } from '#/components/deck/section-strip'

/**
 * The phone's bottom sheet (Base UI Drawer: swipe down to dismiss, plus the
 * focus trap, Esc, backdrop tap and background scroll lock of a modal). The
 * swipe moves the popup through --drawer-swipe-movement-y (our transform;
 * enter / exit use the separate `translate` property, so they compose), with
 * transitions off while the finger is down. Kept on the paper colour so the
 * cards inside read as before; what separates it from the page is a darker
 * backdrop, a top edge with a shadow and a grab handle — on the dark theme
 * the old sheet (same colour as the page, 30 % backdrop) had no visible edge.
 */
/** a wide sheet is a dialog: its presses never start the drawer's swipe */
function stopSwipeWhenWide(event: React.SyntheticEvent) {
  if (matchMedia('(min-width: 768px)').matches) event.stopPropagation()
}

export function Sheet({
  open,
  onOpenChange,
  title,
  subtitle,
  actions,
  onBack,
  step,
  fullscreen = false,
  side = 'bottom',
  testId,
  write = false,
  className,
  children,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: React.ReactNode
  subtitle?: React.ReactNode
  actions?: React.ReactNode
  /** return from a nested view without dismissing the sheet */
  onBack?: () => void
  /**
   * The view shown when the sheet has steps (a list, then one item's
   * editor): a new key slides the body in from its direction — deeper
   * from the right, back from the left (useStepSlide) — the same 150 ms
   * glide the file viewer's nested hops use. Every stepped sheet passes it.
   */
  step?: { key: string; depth: number }
  /** edge-to-edge full-viewport sheet for long-form documents and code */
  fullscreen?: boolean
  /**
   * `right`: a full-height drawer from the right edge (VS Code's side panel
   * feel) — the whole width on a phone, swiped right to dismiss; up to
   * 960 px over a dimmed page when wide. Its body is a flex column that does
   * not scroll itself: the content lays out its own scrolling panes.
   */
  side?: 'bottom' | 'right'
  testId?: string
  /** a form that writes: the host diagnostics never click inside it */
  write?: boolean
  className?: string
  children: React.ReactNode
}) {
  const { t } = useLingui()
  const head = useRef<HTMLDivElement>(null)
  const body = useRef<HTMLDivElement>(null)
  // the system back closes it (or steps back through onBack) instead of
  // leaving the page under it (lib/back-layer.ts)
  useBackLayer(open, () => onOpenChange(false), onBack)
  // no Drawer until the first open: a session page mounts a dozen closed
  // sheets, and their roots were ~20 ms of the 4x-throttled render that holds
  // the push (2026-12-03). Once opened it stays, so closing still animates
  // (the reason sheets are kept mounted); opening animates by @starting-style.
  const opened = useOpenedOnce(open)
  const slide = useStepSlide(step, body)
  const right = side === 'right' && !fullscreen
  if (!opened) return null
  return (
    <Drawer.Root
      open={open}
      onOpenChange={onOpenChange}
      disablePointerDismissal={fullscreen}
      swipeDirection={right ? 'right' : undefined}
    >
      <Drawer.Portal>
        {!fullscreen ? (
          <Drawer.Backdrop
            data-deck
            className="fixed inset-0 z-50 bg-black/45 transition-opacity duration-[180ms] ease-[var(--ease-standard)] data-[ending-style]:opacity-0 data-[ending-style]:duration-[110ms] data-[starting-style]:opacity-0 starting:opacity-0"
          />
        ) : null}
        <Drawer.Viewport
          className={cn(
            'fixed inset-0 z-50 flex justify-center',
            fullscreen
              ? 'items-stretch p-0'
              : right
                ? 'items-stretch justify-end p-0'
                : 'items-end md:items-center md:p-6',
          )}
        >
          <Drawer.Popup
            data-deck
            // wide: a centred dialog, never pulled down — keep presses from the
            // Viewport's swipe handlers, which took a press that drifted a
            // pixel on a non-button control (a span switch) as a swipe and sent
            // its click to the popup (2026-12-04). The phone sheet still swipes.
            onPointerDown={stopSwipeWhenWide}
            onTouchStart={stopSwipeWhenWide}
            data-testid={testId}
            data-write={write ? '' : undefined}
            data-fullscreen={fullscreen ? 'true' : undefined}
            className={cn(
              // the header holds still; only the body below it scrolls, so the
              // scrollbar starts under the title and never runs into a corner
              'flex w-full flex-col overflow-hidden bg-brand-deck text-brand-text outline-none',
              // Fullscreen reader stays strictly opaque (opacity 1 — no hidden
              // backdrop or full-viewport opacity fade that churns title-bar
              // subpixel AA) and glides in/out via a short pure translateY.
              right
                ? cn(
                    'h-full max-h-full md:w-[min(960px,85vw)] md:border-l md:border-brand-edge md:shadow-[-10px_0_40px_rgba(0,0,0,0.28)]',
                    // in from the right edge and back out; a finger moves it 1:1
                    '[transform:translateX(var(--drawer-swipe-movement-x,0px))] transition-[translate,transform,opacity] duration-[var(--motion-medium)] ease-[var(--ease-enter)] data-[ending-style]:duration-[var(--motion-short)] data-[ending-style]:ease-[var(--ease-exit)] data-[swiping]:duration-0 data-[ending-style]:translate-x-full data-[starting-style]:translate-x-full starting:translate-x-full',
                    'motion-reduce:data-[ending-style]:translate-x-0 motion-reduce:data-[ending-style]:opacity-0 motion-reduce:data-[starting-style]:translate-x-0 motion-reduce:data-[starting-style]:opacity-0 motion-reduce:starting:translate-x-0 motion-reduce:starting:opacity-0',
                  )
                : fullscreen
                  ? 'h-full max-h-full max-w-none rounded-none border-0 transition-[translate,transform] duration-[200ms] ease-[var(--ease-enter)] data-[ending-style]:duration-[130ms] data-[ending-style]:ease-[var(--ease-exit)] data-[ending-style]:translate-y-4 data-[starting-style]:translate-y-4 starting:translate-y-4 motion-reduce:transition-none motion-reduce:translate-y-0'
                  : cn(
                      'max-h-[88dvh] rounded-t-sheet border-t border-brand-edge shadow-[0_-10px_40px_rgba(0,0,0,0.28)] md:max-w-xl',
                      // motion tokens (styles/motion.css): in slower and decelerating, out
                      // faster and accelerating; a finger on it moves it 1:1
                      '[transform:translateY(var(--drawer-swipe-movement-y,0px))] transition-[translate,transform,opacity] duration-[var(--motion-medium)] ease-[var(--ease-enter)] data-[ending-style]:duration-[var(--motion-short)] data-[ending-style]:ease-[var(--ease-exit)] data-[swiping]:duration-0 data-[ending-style]:translate-y-full data-[starting-style]:translate-y-full starting:translate-y-full',
                      // @starting-style too: the popup mounts and loses data-starting-style
                      // before its first style resolution, so that alone never animated
                      // reduced motion: it fades, it does not travel
                      'motion-reduce:data-[ending-style]:translate-y-0 motion-reduce:data-[ending-style]:opacity-0 motion-reduce:data-[starting-style]:translate-y-0 motion-reduce:data-[starting-style]:opacity-0 motion-reduce:starting:translate-y-0 motion-reduce:starting:opacity-0',
                      // desktop dialog: integer vertical glide + opacity (no scale,
                      // which blurs text mid-transition on fractional-DPR HiDPI screens)
                      'md:max-h-[85dvh] md:rounded-panel md:border md:duration-[180ms] md:data-[ending-style]:duration-[110ms] md:data-[ending-style]:translate-y-2 md:data-[ending-style]:opacity-0 md:data-[starting-style]:translate-y-2 md:data-[starting-style]:opacity-0 md:starting:translate-y-2 md:starting:opacity-0',
                    ),
              className,
            )}
          >
            <div
              ref={head}
              className={cn(
                'relative z-20 shrink-0',
                fullscreen
                  ? 'flex min-h-16 flex-col justify-center border-b border-brand-edge bg-brand-surface px-3 pt-[max(env(safe-area-inset-top),0.5rem)] pb-2 md:px-5'
                  : right
                    ? 'px-4 pt-[max(env(safe-area-inset-top),0.75rem)] pb-2'
                    : 'px-4 pt-2 pb-2 md:pt-4',
              )}
            >
              {!fullscreen && !right ? (
                /* the grab handle: drag the sheet down to close it */
                <div
                  aria-hidden
                  className="mx-auto mb-2 h-1 w-10 rounded-full bg-brand-label/40 md:hidden"
                />
              ) : null}
              <div
                className={cn(
                  'flex items-center gap-2',
                  onBack && !fullscreen ? 'justify-start' : 'justify-between',
                )}
              >
                <div className="flex min-w-0 flex-1 items-center gap-2">
                  {onBack ? (
                    <Button
                      variant="plain"
                      type="button"
                      aria-label={t`Back`}
                      onClick={onBack}
                      className="inline-flex size-9 shrink-0 items-center justify-center rounded-full text-brand-muted outline-none hover:bg-brand-soft hover:text-brand-text focus-visible:ring-2 focus-visible:ring-brand-running"
                    >
                      <ArrowLeft size={19} aria-hidden />
                    </Button>
                  ) : null}
                  <div className="min-w-0 flex-1">
                    <Drawer.Title
                      className={cn(
                        'truncate font-semibold',
                        fullscreen ? 'text-body md:text-title' : 'text-title',
                      )}
                    >
                      {title}
                    </Drawer.Title>
                    {subtitle ? (
                      <div className="mt-0.5 min-w-0">{subtitle}</div>
                    ) : null}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  {actions}
                  {fullscreen || !onBack ? (
                    <Drawer.Close
                      aria-label={t`Close`}
                      className="inline-flex size-9 shrink-0 items-center justify-center rounded-full text-brand-muted outline-none hover:bg-brand-soft hover:text-brand-text focus-visible:ring-2 focus-visible:ring-brand-running"
                    >
                      <X size={18} aria-hidden />
                    </Drawer.Close>
                  ) : null}
                </div>
              </div>
              {/* the section the body is in (section-strip.tsx) */}
              <SectionStrip bar={head} scroller={body} />
            </div>
            <div
              ref={body}
              className={cn(
                // pt-1: room for a top field's 3 px focus halo (base.css
                // [data-text-field]); flush, the body clipped it
                'min-h-0 flex-1 overscroll-contain pt-1',
                right ? 'flex flex-col overflow-hidden' : 'overflow-y-auto',
                // the 8 px step slide must not flash a horizontal scrollbar
                step && 'overflow-x-hidden',
                right
                  ? 'pb-[env(safe-area-inset-bottom)]'
                  : fullscreen
                    ? '[scrollbar-gutter:stable] pb-[max(env(safe-area-inset-bottom),1.5rem)]'
                    : 'pb-[max(env(safe-area-inset-bottom),1rem)] md:mb-3',
              )}
            >
              {step ? (
                // keyed: a new step remounts, so its slide plays once
                <div
                  key={step.key}
                  data-sheet-step={step.key}
                  className={cn(slide, right && 'flex min-h-0 flex-1 flex-col')}
                >
                  {children}
                </div>
              ) : (
                children
              )}
            </div>
          </Drawer.Popup>
        </Drawer.Viewport>
      </Drawer.Portal>
    </Drawer.Root>
  )
}

/**
 * The slide for a step change: forward when the new step is deeper, back
 * when shallower, a plain fade-in for a sibling; none on the first view.
 * The body scrolls to the top with each step and the sheet's height glides
 * from the old step's to the new one's (240 ms, --motion-medium /
 * --ease-enter). Traced `sheet` `action=step` (`from`, `to` px).
 */
function useStepSlide(
  step: { key: string; depth: number } | undefined,
  body: React.RefObject<HTMLDivElement | null>,
) {
  const last = useRef(step)
  const slide = useRef('')
  const from = useRef(0)
  const previous = last.current
  if (step && previous && step.key !== previous.key) {
    // the old step is still in the DOM while this render runs: its height
    // is where the sheet's height glides from (read once per step change)
    from.current = body.current?.parentElement?.offsetHeight ?? 0
    slide.current =
      step.depth > previous.depth
        ? 'content-slide-forward'
        : step.depth < previous.depth
          ? 'content-slide-back'
          : 'content-enter'
  }
  last.current = step
  const key = step?.key
  useLayoutEffect(() => {
    if (!key || !slide.current) return
    body.current?.scrollTo({ top: 0 })
    // the sheet's height glides to the new step's instead of jumping (a
    // bottom sheet's top edge would snap); none under reduced motion
    const popup = body.current?.parentElement
    const to = popup?.offsetHeight ?? 0
    const height = from.current
    if (
      popup &&
      height &&
      Math.abs(to - height) > 1 &&
      !matchMedia('(prefers-reduced-motion: reduce)').matches
    )
      popup.animate(
        [
          { height: `${height}px`, overflow: 'hidden' },
          { height: `${to}px`, overflow: 'hidden' },
        ],
        { duration: 240, easing: 'cubic-bezier(0.05, 0.7, 0.1, 1)' },
      )
    trace('sheet', { action: 'step', slide: slide.current, from: height, to })
  }, [key, body])
  return slide.current
}

/** true from the first time `open` is, for good: mount an overlay's body on
 * its first open and keep it, so closing still animates */
export function useOpenedOnce(open: boolean) {
  const [opened, setOpened] = useState(open)
  if (open && !opened) setOpened(true)
  return opened || open
}

/**
 * Renders `children` only once `open` has been true. For a sheet whose own
 * component does work while closed (hooks, derived rows): the element is
 * cheap, its function is not called until then. Not for a component that
 * must run closed (a keyboard shortcut that opens it).
 */
export function MountOnOpen({
  open,
  children,
}: {
  open: boolean
  children: React.ReactNode
}) {
  return useOpenedOnce(open) ? children : null
}
