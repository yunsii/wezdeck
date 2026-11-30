import { useLingui } from '@lingui/react/macro'
import { Pin } from 'lucide-react'

export function pinGroupLabel(
  label: string,
  count: number | undefined,
  pinLabel: string,
) {
  return count ? `${label} · ${pinLabel} ${count}` : label
}

export function SessionGroupPinCount({ count }: { count?: number }) {
  const { t } = useLingui()
  if (!count) return null
  return (
    <span
      data-testid="chat-group-pinned"
      className="inline-flex shrink-0 items-center gap-0.5 text-meta text-brand-label tabular-nums"
      title={t`Pinned session`}
    >
      <Pin size={12} aria-hidden />
      {count}
    </span>
  )
}
