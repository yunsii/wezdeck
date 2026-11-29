import { useLingui } from '@lingui/react/macro'
import { Button } from '#/components/ui/button'
import { NoticeIcon } from '#/components/ui/notice-icon'

export function PageError(props: { message: string; onRetry: () => void }) {
  const { t } = useLingui()
  return (
    <div role="alert" className="deck-notice deck-notice-detail max-w-xl">
      <NoticeIcon tone="error" />
      <div className="grid min-w-0 justify-items-start gap-2">
        <p className="text-body">{t`This page hit a rendering error. The rest of the console is still available.`}</p>
        <p className="font-mono text-meta break-all text-brand-muted">
          {props.message}
        </p>
        <Button size="sm" variant="outline" onClick={props.onRetry}>
          {t`Retry`}
        </Button>
      </div>
    </div>
  )
}
