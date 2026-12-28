// The search sheet's result rows, for keyword and agent results alike.
import { useLingui } from '@lingui/react/macro'
import { Sparkles } from 'lucide-react'

import { Button } from '#/components/ui/button'

import { AgentAvatar, agentLabel } from './agent-avatar'
import type { SearchItem } from './session-global-search-types'

export function SearchRows({
  items,
  onSelect,
}: {
  items: Array<SearchItem>
  onSelect: (key: string, rank: number) => void
}) {
  const { t } = useLingui()
  return (
    <ul className="divide-y divide-brand-edge">
      {items.map((item, rank) => (
        <li key={item.key}>
          <Button
            variant="plain"
            type="button"
            onClick={() => onSelect(item.key, rank)}
            className="flex min-h-16 w-full items-center gap-3 px-4 py-2 text-left"
            data-search-session={item.id}
          >
            <AgentAvatar
              agent={item.agent}
              profile={item.profile}
              size={32}
              tone="idle"
            />
            <span className="grid min-w-0 flex-1 gap-0.5">
              <span className="truncate text-body font-medium">
                {item.title || item.prompt || t`Untitled session`}
              </span>
              {item.why ? (
                <span
                  data-testid="session-search-why"
                  className="flex min-w-0 items-center gap-1 text-caption text-brand-text"
                >
                  <Sparkles
                    size={12}
                    aria-hidden
                    className="shrink-0 text-brand-running"
                  />
                  <span className="truncate">{item.why}</span>
                </span>
              ) : (
                <span className="truncate text-caption text-brand-muted">
                  {item.matched_task || item.prompt || item.worktree}
                </span>
              )}
              <span className="truncate text-meta text-brand-label">
                {item.repo_label} · {item.worktree.split('/').at(-1)} ·{' '}
                {agentLabel(item.agent, item.profile)} ·{' '}
                {item.open ? t`Open` : t`History`}
              </span>
            </span>
          </Button>
        </li>
      ))}
    </ul>
  )
}
