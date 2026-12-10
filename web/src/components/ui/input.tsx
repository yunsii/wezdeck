import { Input as BaseInput } from '@base-ui/react/input'
import type { ComponentProps } from 'react'

import { cn } from '#/lib/utils'

// One text-field size everywhere you type (docs/web-ux.md): 44 px, 15 px
// text — a 32 px dense look in sheets and searches read as cramped beside
// their 44 px buttons and selects (2026-12-10), so it is gone.
const looks = {
  /** a form or search field: 44 px tall, 15 px text */
  field:
    'min-h-11 w-full rounded-card bg-brand-surface px-3 text-body text-brand-text outline-none placeholder:text-brand-label disabled:opacity-60',
  /** no chrome: sits inside a styled container (search box, composer) */
  bare: 'min-w-0 bg-transparent outline-none placeholder:text-brand-label',
}

export type InputProps = ComponentProps<typeof BaseInput> & {
  variant?: keyof typeof looks
}

/** text field (Base UI); eslint forbids a bare <input> outside components/ */
export function Input({ className, variant = 'field', ...props }: InputProps) {
  return (
    <BaseInput
      // every dense / phone field draws the shared edge (base.css "Edges")
      data-text-field={variant === 'bare' ? undefined : ''}
      className={cn(looks[variant], className)}
      {...props}
    />
  )
}
