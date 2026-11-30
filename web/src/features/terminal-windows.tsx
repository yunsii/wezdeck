import { useLingui } from '@lingui/react/macro'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import {
  MessageSquare,
  Pencil,
  Plus,
  SquareTerminal,
  Trash2,
} from 'lucide-react'
import { useEffect, useState } from 'react'
import { toast } from 'sonner'

import { Button } from '#/components/ui/button'
import { Sheet } from '#/components/ui/sheet'
import { trace } from '#/lib/client-trace'
import { useLocale } from '#/lib/locale-context'
import { hostRead, hostWrite, postRuntimeAction } from '#/lib/runtime-client'
import { useConsoleMode } from './console-mode'
import { useDeviceState } from './device-state'

type WindowPane = {
  id: string
  command: string
  session?: string
  agent: boolean
}
type ManagedWindow = {
  socket: string
  id: string
  tmux_session: string
  name: string
  root: string
  repo: string
  worktree: string
  active: boolean
  panes: Array<WindowPane>
}

const eventName = 'wezdeck:terminal-windows'
export function openTerminalWindows(pane?: string) {
  window.dispatchEvent(new CustomEvent(eventName, { detail: { pane } }))
}

async function openWindowInTerminal(
  item: ManagedWindow,
  pane: WindowPane,
  errorLabel: string,
) {
  try {
    const result = await postRuntimeAction('sessions', 'focus_window', {
      socket: item.socket,
      pane: pane.id,
    })
    trace('window-manage', {
      action: 'open',
      outcome: result.ok ? 'ok' : 'failed',
    })
    if (!result.ok) toast(result.error?.message ?? errorLabel)
  } catch (error) {
    trace('window-manage', { action: 'open', outcome: 'failed' })
    toast(error instanceof Error ? error.message : errorLabel)
  }
}

function WindowAction({
  label,
  onClick,
  disabled,
  children,
}: {
  label: string
  onClick: () => void
  disabled?: boolean
  children: React.ReactNode
}) {
  return (
    <Button
      variant="plain"
      size="none"
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className="flex size-9 shrink-0 items-center justify-center rounded-md text-brand-muted hover:bg-brand-soft hover:text-brand-text disabled:opacity-40"
    >
      {children}
    </Button>
  )
}

export function TerminalWindowsSheet() {
  const { t } = useLingui()
  const { locale } = useLocale()
  const navigate = useNavigate()
  const client = useQueryClient()
  const device = useDeviceState()
  const mode = useConsoleMode()
  const [open, setOpen] = useState(false)
  const [targetPane, setTargetPane] = useState('')
  const [busy, setBusy] = useState('')
  useEffect(() => {
    const onOpen = (event: Event) => {
      const detail = (event as CustomEvent<{ pane?: string }>).detail
      setTargetPane(detail.pane ?? '')
      setOpen(true)
    }
    window.addEventListener(eventName, onOpen)
    return () => window.removeEventListener(eventName, onOpen)
  }, [])
  const query = useQuery({
    queryKey: ['remote', 'windows'],
    queryFn: () => hostRead('windows', {}) as Promise<Array<ManagedWindow>>,
    enabled: open,
    refetchInterval: open ? 5_000 : false,
  })
  const mutate = async (
    item: ManagedWindow,
    action: 'create' | 'rename' | 'close',
    name?: string,
  ) => {
    const key = item.socket + ':' + item.id
    setBusy(key)
    try {
      await hostWrite('window.manage', {
        action,
        socket: item.socket,
        window: item.id,
        name,
        confirm: action === 'close',
      })
      trace('window-manage', { action, outcome: 'ok' })
      await query.refetch()
      void client.invalidateQueries({ queryKey: ['remote', 'sessions'] })
    } catch (error) {
      trace('window-manage', { action, outcome: 'failed' })
      toast(
        error instanceof Error
          ? error.message
          : t({ message: 'Window action failed' }),
      )
    } finally {
      setBusy('')
    }
  }
  const windows = query.data ?? []
  const groups = [
    ...new Set(windows.map((item) => item.repo || item.tmux_session)),
  ].map(
    (repo) =>
      [
        repo,
        windows.filter((item) => (item.repo || item.tmux_session) === repo),
      ] as const,
  )
  return (
    <Sheet
      open={open}
      onOpenChange={setOpen}
      title={t({ message: 'Terminal windows' })}
      testId="terminal-windows-sheet"
      write
    >
      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-5 px-4 pb-5">
        {query.isPending ? (
          <p role="status" className="text-caption text-brand-muted">
            {t({ message: 'Loading windows…' })}
          </p>
        ) : query.isError ? (
          <p role="alert" className="text-caption text-brand-error">
            {t({ message: 'Windows are unavailable.' })}
          </p>
        ) : windows.length === 0 ? (
          <p className="text-caption text-brand-muted">
            {t({ message: 'No terminal windows.' })}
          </p>
        ) : (
          [...groups].map(([repo, items]) => (
            <section
              key={repo}
              className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-1"
            >
              <h3 className="text-caption font-semibold text-brand-label">
                {repo}
              </h3>
              <div className="min-w-0 divide-y divide-brand-edge">
                {items.map((item) => {
                  const key = item.socket + ':' + item.id
                  const agent = item.panes.find((pane) => pane.session)
                  const shellOnly = item.panes.every(
                    (pane) =>
                      !pane.agent &&
                      !pane.session &&
                      ['bash', 'zsh', 'sh', 'fish'].includes(pane.command),
                  )
                  return (
                    <div
                      key={key}
                      data-testid="terminal-window-row"
                      data-window={item.id}
                      data-socket={item.socket}
                      className={
                        'flex min-h-14 w-full min-w-0 items-center gap-2 py-2 ' +
                        (targetPane &&
                        item.panes.some((pane) => pane.id === targetPane)
                          ? 'bg-brand-soft'
                          : '')
                      }
                    >
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-body font-medium">
                          {item.name}
                        </p>
                        <p
                          className="truncate text-meta text-brand-muted"
                          title={item.root}
                        >
                          {item.root} · {item.panes.length}{' '}
                          {t({ message: 'panes' })}
                        </p>
                      </div>
                      {agent ? (
                        <WindowAction
                          label={t({ message: 'Open conversation' })}
                          onClick={() => {
                            setOpen(false)
                            void navigate({
                              to: '/{-$locale}/console/sessions/$id',
                              params: {
                                locale: locale === 'en' ? undefined : locale,
                                id: agent.session!,
                              },
                            })
                          }}
                        >
                          <MessageSquare size={17} aria-hidden />
                        </WindowAction>
                      ) : null}
                      {mode === 'local' ? (
                        <WindowAction
                          label={t({ message: 'Open in terminal' })}
                          onClick={() => {
                            void openWindowInTerminal(
                              item,
                              agent ?? item.panes[0],
                              t({ message: 'Window action failed' }),
                            )
                          }}
                        >
                          <SquareTerminal size={17} aria-hidden />
                        </WindowAction>
                      ) : null}
                      {device.state === 'approved' ? (
                        <>
                          <WindowAction
                            label={t({ message: 'New shell window' })}
                            disabled={!!busy}
                            onClick={() => void mutate(item, 'create')}
                          >
                            <Plus size={17} aria-hidden />
                          </WindowAction>
                          <WindowAction
                            label={t({ message: 'Rename window' })}
                            disabled={!!busy}
                            onClick={() => {
                              const name = window
                                .prompt(
                                  t({ message: 'Window name' }),
                                  item.name,
                                )
                                ?.trim()
                              if (name && name !== item.name)
                                void mutate(item, 'rename', name)
                            }}
                          >
                            <Pencil size={17} aria-hidden />
                          </WindowAction>
                          {shellOnly ? (
                            <WindowAction
                              label={t({ message: 'Close window' })}
                              disabled={!!busy}
                              onClick={() => {
                                if (
                                  window.confirm(
                                    t({ message: 'Close this shell window?' }),
                                  )
                                )
                                  void mutate(item, 'close')
                              }}
                            >
                              <Trash2 size={17} aria-hidden />
                            </WindowAction>
                          ) : null}
                        </>
                      ) : null}
                    </div>
                  )
                })}
              </div>
            </section>
          ))
        )}
      </div>
    </Sheet>
  )
}
