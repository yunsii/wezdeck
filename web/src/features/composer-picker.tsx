import { useLayoutEffect, useRef } from 'react'
import type { ReactNode } from 'react'

export function ComposerPicker({
  id,
  label,
  testId,
  active,
  children,
}: {
  id: string
  label: string
  testId: string
  active: number
  children: ReactNode
}) {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const list = ref.current
    const option = list?.querySelector('[aria-selected="true"]')
    if (!list || !option) return
    const row = option.getBoundingClientRect()
    const top = list.getBoundingClientRect().top + list.clientTop
    const bottom = top + list.clientHeight
    if (row.top < top) list.scrollTop += row.top - top
    else if (row.bottom > bottom) list.scrollTop += row.bottom - bottom
  }, [active, id])

  return (
    <div
      ref={ref}
      role="listbox"
      id={id}
      aria-label={label}
      data-testid={testId}
      className="composer-picker absolute inset-x-0 bottom-[calc(100%+var(--composer-picker-offset,0px))] z-10 mb-1.5 grid max-h-[min(16rem,32dvh)] gap-0.5 overflow-y-auto overscroll-contain rounded-card border border-brand-edge bg-brand-surface p-1.5 text-brand-text shadow-[0_12px_32px_-12px_rgb(0_0_0/0.3)]"
    >
      {children}
    </div>
  )
}
