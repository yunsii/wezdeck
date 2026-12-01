// A dock: a bar that touches a screen edge — the phone tab bar, the session
// composer. Square and full width with a hairline on its inner edge
// (Telegram / Discord): the hairline runs from side to side and nothing
// behind a cut corner is left showing (2026-12-01; the tab bar's 20 px top
// corners had revealed the shell's plate, not the page). What sits on the
// dock is rounded by its role (the composer field, rounded-sheet). The
// global banner is the top dock (global-banner.tsx). Callers keep their own
// padding, fill and stacking; the shape and the edge live here.
import { createElement } from 'react'
import type { ComponentProps } from 'react'

import { cn } from '#/lib/utils'

type DockTag = 'nav' | 'form' | 'div'

export function Dock<T extends DockTag = 'div'>({
  as,
  className,
  ...props
}: { as?: T } & ComponentProps<T>) {
  return createElement(as ?? 'div', {
    ...props,
    'data-dock': '',
    className: cn(
      'deck-dock glass-surface rounded-none border-t border-brand-edge',
      className,
    ),
  })
}

/** the phone tab bar's dock */
export function NavDock(props: ComponentProps<'nav'>) {
  return <Dock as="nav" {...props} />
}

/** the session composer's dock */
export function FormDock(props: ComponentProps<'form'>) {
  return <Dock as="form" {...props} />
}
