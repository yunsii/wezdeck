// The mark beside a row's time when you dragged it into place (拖动排序,
// session-placement.ts): the row is out of time order until its next event.
import { useLingui } from '@lingui/react/macro'
import { ArrowUpDown } from 'lucide-react'

export function PlacedMark({ placed }: { placed?: boolean }) {
  const { t } = useLingui()
  if (!placed) return null
  return (
    <ArrowUpDown
      size={12}
      role="img"
      aria-label={t`Placed by hand`}
      data-testid="row-placed"
      className="shrink-0 text-brand-label"
    />
  )
}
