import { useLingui } from '@lingui/react/macro'
import { ArrowLeftRight, History, Keyboard, Square } from 'lucide-react'

import { Button } from '#/components/ui/button'
import { Disclosure } from '#/components/ui/disclosure'
import { Sheet } from '#/components/ui/sheet'
import { trace } from '#/lib/client-trace'
import { HandoffActions } from './session-handoff'
import { KeyPanel } from './session-key-panel'
import type { Detail } from './session-detail-types'
import { RestartActions } from './session-restart'

export function SessionActionsSheet({
  id,
  agent,
  agentProfile,
  detail,
  disabled,
  open,
  onOpenChange,
  onRun,
  onNewConversation,
  onSwitchConversation,
}: {
  id: string
  agent?: string
  agentProfile?: string
  detail: Pick<
    Detail,
    'status' | 'running_kind' | 'interrupt_pending' | 'read_only'
  >
  disabled: boolean
  open: boolean
  onOpenChange: (open: boolean) => void
  onRun: (
    action: 'key' | 'session.restart',
    args: Record<string, unknown>,
  ) => Promise<boolean>
  onNewConversation: () => Promise<boolean>
  onSwitchConversation: () => void
}) {
  const { t } = useLingui()
  const close = () => onOpenChange(false)
  const running =
    detail.status === 'running' &&
    detail.running_kind !== 'background' &&
    !detail.interrupt_pending
  // read-only but resumable (dormant, agent exited): new / switch
  // conversation wake the agent first; keys and handoff would reach the shell
  const paneDisabled = detail.read_only === true
  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      title={t`Session actions`}
      testId="session-actions-sheet"
      write
    >
      <div className="px-4">
        {running ? (
          <Button
            variant="plain"
            type="button"
            disabled={disabled}
            onClick={() => {
              trace('session-controls', { action: 'interrupt' })
              void onRun('key', { key: 'C-c', interrupt: true })
              close()
            }}
            className="flex min-h-11 w-full items-center gap-3 rounded-md px-2 text-left text-body text-status-waiting hover:bg-brand-soft"
          >
            <Square size={17} aria-hidden />
            {t`Interrupt`}
          </Button>
        ) : null}
        <RestartActions
          agent={agent}
          disabled={disabled}
          onNewConversation={onNewConversation}
          onDone={close}
        />
        <Button
          variant="plain"
          type="button"
          disabled={disabled}
          onClick={() => {
            close()
            onSwitchConversation()
          }}
          className="flex min-h-11 w-full items-center gap-3 rounded-md px-2 text-left text-body hover:bg-brand-soft"
        >
          <History size={17} aria-hidden />
          {t`Switch conversation`}
        </Button>
        <Disclosure
          title={
            <span className="flex items-center gap-3">
              <Keyboard size={17} aria-hidden />
              {t`Terminal keys`}
            </span>
          }
          triggerClassName="rounded-md px-2 font-normal text-brand-text hover:bg-brand-soft"
          panelClassName="pb-2"
        >
          <KeyPanel
            disabled={disabled || paneDisabled}
            onKey={(key) => void onRun('key', { key })}
            onClose={close}
          />
        </Disclosure>
        <Disclosure
          title={
            <span className="flex items-center gap-3">
              <ArrowLeftRight size={17} aria-hidden />
              {t`Switch agent`}
            </span>
          }
          triggerClassName="rounded-md px-2 font-normal text-brand-text hover:bg-brand-soft"
          panelClassName="pb-2"
        >
          <HandoffActions
            id={id}
            agent={agent}
            agentProfile={agentProfile}
            disabled={disabled || paneDisabled}
            onDone={close}
          />
        </Disclosure>
      </div>
    </Sheet>
  )
}
