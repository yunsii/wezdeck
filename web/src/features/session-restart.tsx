// 新对话 (/new) in the header's 会话操作 Sheet: asks first, in place — the
// button turns into what it will do plus 确认 / 取消 (focus on 确认, Esc
// cancels). /new starts the next chat of the same WezDeck session; the row
// and URL stay (docs/session-identity.md).
//
// 重启会话 and 新进程 are gone: the host resumes an idle session whose agent
// runs an older program than the installed one (agent_upgrade_restart.go),
// and a blank process is no longer needed to shed the name Claude carries
// across /clear (the relay drops that inherited title).
import { useLingui } from '@lingui/react/macro'
import { SquarePlus } from 'lucide-react'
import { useState } from 'react'

import { Button } from '#/components/ui/button'
import { trace } from '#/lib/client-trace'

const AGENTS = new Set(['claude', 'codex', 'grok', 'agy'])

export function RestartActions({
  agent,
  disabled,
  onNewConversation,
  onDone,
}: {
  agent?: string
  disabled: boolean
  onNewConversation: () => Promise<boolean>
  /** close the panel */
  onDone: () => void
}) {
  const { t } = useLingui()
  const [asking, setAsking] = useState(false)
  if (!agent || !AGENTS.has(agent)) return null
  const action =
    'flex min-h-11 w-full min-w-0 items-center gap-3 rounded-md px-2 text-left text-body hover:bg-brand-soft disabled:opacity-40'
  if (asking) {
    const run = async () => {
      trace('session-restart', { action: 'new', agent })
      setAsking(false)
      onDone()
      await onNewConversation()
    }
    return (
      <div
        role="group"
        aria-label={t`New conversation`}
        data-testid="session-restart-confirm"
        data-restart-asking="new"
        className="grid gap-2 py-2"
        onKeyDown={(event) => {
          if (event.key !== 'Escape') return
          event.preventDefault()
          event.stopPropagation()
          setAsking(false)
        }}
      >
        <p className="px-1 text-caption text-brand-muted">
          {t`Start a new conversation in the current agent without restarting its process. The current conversation stays available in Switch conversation.`}
        </p>
        <div className="grid grid-cols-2 gap-2">
          <Button
            variant="key"
            type="button"
            data-restart-cancel
            onClick={() => setAsking(false)}
            className="min-h-11 rounded-lg"
          >
            {t`Cancel`}
          </Button>
          <Button
            variant="solid"
            type="button"
            data-restart-confirm
            autoFocus
            disabled={disabled}
            onClick={() => void run()}
            className="min-h-11 rounded-lg"
          >
            {t`Start`}
          </Button>
        </div>
      </div>
    )
  }
  return (
    <div
      role="group"
      aria-label={t`New conversation`}
      data-testid="session-restart"
      className="grid"
    >
      <Button
        variant="plain"
        type="button"
        disabled={disabled}
        data-restart="new"
        aria-keyshortcuts="Control+N Meta+N"
        title={t`Start /new in the current agent (Ctrl+N)`}
        onClick={() => setAsking(true)}
        className={action}
      >
        <SquarePlus size={17} aria-hidden />
        {t`New conversation (/new)`}
        <kbd
          aria-hidden
          className="ml-auto hidden shrink-0 font-mono text-meta text-brand-label md:inline"
        >
          Ctrl/⌘+N
        </kbd>
      </Button>
    </div>
  )
}
