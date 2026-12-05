import type { ReactNode } from 'react'

import { cn } from '#/lib/utils'

export type ScopedTheme = 'light' | 'dark'

/**
 * Its children in one theme whatever the page's: a `[data-deck]` box with
 * `data-deck-theme`, whose scoped token blocks (deck.css) outrank the page's
 * `html[data-theme]` ones. Portalled overlays (sheets, menus) leave the box
 * and take the page's theme.
 */
export function ThemeScope({
  theme,
  className,
  children,
}: {
  theme: ScopedTheme
  className?: string
  children: ReactNode
}) {
  return (
    <div
      data-deck=""
      data-deck-theme={theme}
      style={{ colorScheme: theme }}
      className={cn('bg-brand-deck text-brand-text', className)}
    >
      {children}
    </div>
  )
}
