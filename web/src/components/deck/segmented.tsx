import { useId } from 'react'

import { ActiveIndicator } from '#/lib/motion'
import { cn } from '#/lib/utils'

/**
 * Phone-first segmented control (iOS-style track + thumb): one tap, the
 * whole width, 44 px tall on touch. Used for filters and settings instead of
 * popover menus. The thumb slides to the chosen segment (ActiveIndicator,
 * docs/web-motion.md); the labels stay put.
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
  /** count: a number shown beside the label, smaller (filters) */
  options: Array<{
    value: TValue
    label: React.ReactNode
    count?: number
    disabled?: boolean
    title?: string
    ariaLabel?: string
  }>
  onChange: (value: TValue) => void
  className?: string
  /** four segments beside a button on a 320 px phone */
  dense?: boolean
}) {
  // one thumb per control: several can share a page
  const thumb = `segment-${useId()}`
  const counted = options.some((option) => option.count !== undefined)
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className={cn(
        'flex rounded-card bg-[var(--segment-track)] p-[3px]',
        className,
      )}
    >
      {options.map((option) => {
        const active = option.value === value
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={active}
            data-value={option.value}
            disabled={option.disabled}
            title={option.title}
            aria-label={option.ariaLabel}
            onClick={() => onChange(option.value)}
            className={cn(
              // never wrap: 「运行中 3」 broke in two on a 320 px phone
              'relative min-h-10 min-w-0 truncate rounded-control whitespace-nowrap outline-none focus-visible:ring-2 focus-visible:ring-brand-running md:min-h-8 md:text-caption',
              // filters with counts size by their text (「已结束 80」 is wider
              // than 「等你 3」); equal thirds would cut the long one
              counted ? 'flex-auto' : 'flex-1',
              dense ? 'px-1 text-caption' : 'px-2 text-body',
              active ? 'font-semibold text-brand-text' : 'text-brand-muted',
              option.disabled && 'cursor-not-allowed opacity-40',
            )}
          >
            {active ? (
              <ActiveIndicator
                layoutId={thumb}
                className="absolute inset-0 rounded-control bg-[var(--segment-thumb)] shadow-[0_1px_2px_rgba(17,21,28,0.12)]"
              />
            ) : null}
            <span className="relative block truncate">
              {option.label}
              {option.count !== undefined ? (
                <span className="ml-1 text-[0.85em] tabular-nums opacity-70">
                  {option.count}
                </span>
              ) : null}
            </span>
          </button>
        )
      })}
    </div>
  )
}
