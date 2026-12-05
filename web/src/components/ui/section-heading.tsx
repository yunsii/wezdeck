import { jumpToSection, useSectionTitle } from '#/components/deck/section-strip'
import { cn } from '#/lib/utils'

/**
 * A section's heading in long, sectioned scrolling content (会话信息, 本机,
 * 交互调试…): it sticks to the top of the scroller while its section scrolls
 * under it, and the next heading pushes it away — so the nearest heading is
 * always in view, the way the conversation pins the user's message
 * (chat-sticky.tsx). A tap brings its section to the top. Interaction
 * convention: docs/web-pwa.md "Sticky context".
 *
 * Where its scroller has a bar above it that hosts a SectionStrip (PageBar,
 * StickyBar, Sheet — components/deck/section-strip.tsx) the heading stays
 * in the flow and the strip pins its title; only a scroller without one (a
 * wide column's own scroller) keeps this sticky, at `--sticky-top` (0 by
 * default). `data-section-title` is the strip's mark.
 *
 * Lay it out on the ground it sits on, full width of its scroller, with the
 * cards below it — not inside a card with gutters beside it: nothing then
 * scrolls past its sides (iOS / Telegram grouped lists). `className` brings
 * that ground's fill; `.section-cover` (styles/deck.css) repeats it above
 * the box only — 8 px in place, 32 px once stuck (`scroll-state(stuck:
 * top)`) — and the heading gets its own layer.
 */
/** the heading text's box inside the bar (shared with list skeletons) */
export const SECTION_HEADING_PAD = 'px-1 py-1.5'

export function SectionHeading({
  as: Tag = 'h3',
  className,
  children,
}: {
  as?: 'h2' | 'h3'
  /** the fill of the surface it sits on: bg-brand-deck, bg-brand-key … */
  className?: string
  children: React.ReactNode
}) {
  // the strip shows the same look and words, not the in-flow button (its
  // own button jumps to the section)
  const look = cn('text-caption font-semibold text-brand-muted', className)
  const title = useSectionTitle({
    className: look,
    content: () => (
      <span className={cn('section-heading-text block', SECTION_HEADING_PAD)}>
        {children}
      </span>
    ),
  })
  return (
    <Tag
      {...title}
      className={cn(
        'section-heading sticky top-[var(--sticky-top,0px)] z-10 text-caption font-semibold text-brand-muted',
        className,
      )}
    >
      <span aria-hidden className="section-cover" />
      <button
        type="button"
        data-section-heading
        onClick={(event) => {
          const heading = event.currentTarget.parentElement
          if (heading) jumpToSection(heading)
        }}
        className={cn(
          'section-heading-text block w-full cursor-pointer text-left outline-none focus-visible:ring-2 focus-visible:ring-brand-running',
          SECTION_HEADING_PAD,
        )}
      >
        {children}
      </button>
    </Tag>
  )
}
