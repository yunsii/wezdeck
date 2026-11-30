import { useLingui } from '@lingui/react/macro'

export function DraftPill() {
  const { t } = useLingui()
  return (
    <span
      data-testid="chat-draft"
      className="inline-flex shrink-0 items-center rounded bg-brand-waiting/15 px-1.5 py-0.5 text-meta leading-none font-semibold text-brand-waiting"
    >
      {t`Draft`}
    </span>
  )
}
