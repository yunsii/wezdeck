// The mark beside a row's time when you keep it at the bottom (置底,
// session-view-groups.ts): why it sits below older rows.
import { useLingui } from '@lingui/react/macro'
import { ArrowDownToLine } from 'lucide-react'

export function SunkMark({ sunk }: { sunk?: boolean }) {
  const { t } = useLingui()
  if (!sunk) return null
  return (
    <ArrowDownToLine
      size={12}
      role="img"
      aria-label={t`Kept at the bottom`}
      data-testid="row-sunk"
      className="shrink-0 text-brand-label"
    />
  )
}
