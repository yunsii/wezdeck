// A surface: a filled panel on the page — no border, no shadow (the flat
// edges rule, docs/web-pwa.md "Edges"); the fill against the page tone is
// the boundary. Its corners come from the shape scale by role (tokens.css):
// `card` for a card or notice, `panel` for a large group or dialog body,
// `control` for a small inset block. Pages that hand-wrote
// `rounded-xl bg-brand-surface p-3` move onto this (one place to retune
// the card look, as Telegram / Discord do with one card style).
import { cva } from 'class-variance-authority'
import type { VariantProps } from 'class-variance-authority'
import { createElement } from 'react'
import type { ComponentProps } from 'react'

import { cn } from '#/lib/utils'

export const surfaceVariants = cva('min-w-0', {
  variants: {
    tone: {
      /** the raised fill: a card on the page */
      surface: 'bg-brand-surface',
      /** the page tone: a well inside a card */
      deck: 'bg-brand-deck',
      /** a light tint: a quiet inset on either tone */
      soft: 'bg-brand-soft',
    },
    shape: {
      card: 'rounded-card',
      panel: 'rounded-panel',
      control: 'rounded-control',
      /** edge to edge on a phone (a list that is the page) */
      flush: 'rounded-none',
    },
    pad: {
      none: '',
      sm: 'p-2.5',
      md: 'p-3',
      lg: 'p-4',
    },
  },
  defaultVariants: { tone: 'surface', shape: 'card', pad: 'md' },
})

type SurfaceTag = 'div' | 'section' | 'article' | 'ul'

export type SurfaceProps<T extends SurfaceTag = 'div'> = { as?: T } & Omit<
  ComponentProps<T>,
  'as'
> &
  VariantProps<typeof surfaceVariants>

export function Surface<T extends SurfaceTag = 'div'>({
  as,
  tone,
  shape,
  pad,
  className,
  ...props
}: SurfaceProps<T>) {
  return createElement(as ?? 'div', {
    ...props,
    'data-slot': 'surface',
    className: cn(surfaceVariants({ tone, shape, pad }), className),
  })
}
