import { CountBadge } from '#/components/ui/count-badge'
import { SlideIndicator } from '#/lib/slide-indicator'
import { cn } from '#/lib/utils'

/**
 * Phone-first segmented control (iOS-style track + thumb): one tap, the
 * whole width, 44 px tall on touch. Used for filters and settings instead of
 * popover menus. The thumb slides to the chosen segment (SlideIndicator,
 * docs/web-motion.md); the labels stay put. A count is a corner badge
 * (docs/web-ux.md §5): every counted label reserves the same small room
 * after its text, so a count changing, appearing or leaving never moves a
 * label or the thumb.
 */
export function Segmented<TValue extends string>({
  label,
  value,
  options,
  onChange,
  className,
  dense = false,
}: {
  label: string
  value: TValue
  /** count: a corner badge on the label (filters); countTone: `action`
   * when the count asks for something (等你), a status tone (进行中) when
   * the filter is one, else a neutral total */
  options: Array<{
    value: TValue
    label: React.ReactNode
    count?: number
    countTone?: 'action' | 'neutral' | 'running' | 'done' | 'error'
    disabled?: boolean
    title?: string
    ariaLabel?: string
  }>
  onChange: (value: TValue) => void
  className?: string
  /** four segments beside a button on a 320 px phone */
  dense?: boolean
}) {
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className={cn(
        'relative flex rounded-card bg-[var(--segment-track)] p-[3px]',
        className,
      )}
    >
      <SlideIndicator
        value={value}
        className="rounded-control bg-[var(--segment-thumb)] shadow-[0_1px_2px_rgba(17,21,28,0.12)]"
      />
      {options.map((option) => {
        const active = option.value === value
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={active}
            data-value={option.value}
            data-slide-key={option.value}
            disabled={option.disabled}
            title={option.title}
            aria-label={option.ariaLabel}
            onClick={() => onChange(option.value)}
            className={cn(
              // never wrap: 「运行中 3」 broke in two on a 320 px phone
              'relative min-h-10 min-w-0 truncate rounded-control whitespace-nowrap outline-none focus-visible:ring-2 focus-visible:ring-brand-running md:min-h-8 md:text-caption',
              'flex-1',
              dense ? 'px-1 text-caption' : 'px-2 text-body',
              active ? 'font-semibold text-brand-text' : 'text-brand-muted',
              option.disabled && 'cursor-not-allowed opacity-40',
            )}
          >
            {option.count !== undefined ? (
              <span className="relative inline-flex max-w-full pr-3 align-middle">
                <span className="truncate">{option.label}</span>
                <CountBadge
                  n={option.count}
                  tone={option.countTone ?? 'neutral'}
                  corner
                  className="left-[calc(100%-0.75rem)] ml-0.5"
                />
              </span>
            ) : (
              <span className="relative block truncate">{option.label}</span>
            )}
          </button>
        )
      })}
    </div>
  )
}
