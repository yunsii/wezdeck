import { Switch as BaseSwitch } from '@base-ui/react/switch'
import { LoaderCircle } from 'lucide-react'
import type { ComponentProps } from 'react'

import { cn } from '#/lib/utils'

export type SwitchProps = ComponentProps<typeof BaseSwitch.Root> & {
  /** the host has not confirmed the change yet: a spinner in the thumb */
  pending?: boolean
}

/**
 * Base UI switch (role=switch) for a two-state setting (docs/web-ux.md §6):
 * it moves at once (optimistic), the thumb springs across
 * (`--ease-standard`), and `pending` spins in the thumb until the host
 * answers. Track in the action colour when on, neutral when off.
 */
export function Switch({ className, pending = false, ...props }: SwitchProps) {
  return (
    <BaseSwitch.Root
      data-pending={pending ? '' : undefined}
      aria-busy={pending || undefined}
      className={cn(
        'relative inline-flex h-7 w-12 shrink-0 cursor-pointer items-center rounded-full bg-[var(--segment-track)] p-0.5 outline-none transition-colors duration-[var(--motion-short)] ease-[var(--ease-standard)] focus-visible:ring-2 focus-visible:ring-brand-running data-checked:bg-(--submit-button-bg) data-disabled:cursor-not-allowed data-disabled:opacity-50',
        className,
      )}
      {...props}
    >
      <BaseSwitch.Thumb className="switch-thumb flex size-6 items-center justify-center rounded-full bg-white text-brand-muted shadow-[0_1px_3px_rgba(17,21,28,0.25)] data-checked:translate-x-5">
        {pending ? (
          <LoaderCircle size={14} aria-hidden className="animate-spin" />
        ) : null}
      </BaseSwitch.Thumb>
    </BaseSwitch.Root>
  )
}
