// 最近搜索: what was searched on this device, above the recent conversations
// while the box is empty. An agent search shows how it stands.
import { useLingui } from '@lingui/react/macro'
import { History, Sparkles } from 'lucide-react'

import { Button } from '#/components/ui/button'

import type { SearchRecent } from './session-global-search-types'
import { clearRecents } from './session-search-store'

export function useAskStatus() {
  const { t } = useLingui()
  return (ask: SearchRecent) => {
    const { n } = ask
    if (ask.stage === 'running') return t`Searching…`
    return ask.stage === 'failed' ? t`Failed` : t`${n} found`
  }
}

export function SearchRecents({
  recents,
  onPick,
}: {
  recents: Array<SearchRecent>
  onPick: (recent: SearchRecent) => void
}) {
  const { t } = useLingui()
  const status = useAskStatus()
  if (!recents.length) return null
  return (
    <section
      data-testid="session-search-recents"
      className="border-b border-brand-edge pb-1"
    >
      <div className="flex items-center justify-between px-4 pt-1 text-meta text-brand-label">
        <h3>{t`Recent searches`}</h3>
        <Button
          variant="plain"
          size="none"
          type="button"
          onClick={clearRecents}
          className="rounded-control px-2 py-1 text-meta text-brand-label hover:bg-brand-soft"
        >
          {t`Clear`}
        </Button>
      </div>
      <ul>
        {recents.map((recent) => (
          <li key={`${recent.kind}:${recent.q}`}>
            <Button
              variant="plain"
              size="none"
              type="button"
              onClick={() => onPick(recent)}
              data-search-recent={recent.kind}
              className="flex min-h-10 w-full items-center gap-2 px-4 text-left text-caption text-brand-text hover:bg-brand-soft"
            >
              {recent.kind === 'agent' ? (
                <Sparkles
                  size={15}
                  aria-hidden
                  className="shrink-0 text-brand-running"
                />
              ) : (
                <History
                  size={15}
                  aria-hidden
                  className="shrink-0 text-brand-label"
                />
              )}
              <span className="min-w-0 flex-1 truncate">{recent.q}</span>
              {recent.kind === 'agent' ? (
                <span className="shrink-0 text-meta text-brand-label">
                  {status(recent)}
                </span>
              ) : null}
            </Button>
          </li>
        ))}
      </ul>
    </section>
  )
}
