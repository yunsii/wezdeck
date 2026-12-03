// 我的 › 自动标题: status and controls for the host's background session
// auto-titler (session.autotitle.status / session.autotitle.update).
import { useLingui } from '@lingui/react/macro'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import {
  ChevronDown,
  ChevronUp,
  History,
  RefreshCw,
  Unlock,
} from 'lucide-react'
import { useState, useSyncExternalStore } from 'react'
import { toast } from 'sonner'

import { Segmented } from '#/components/deck/segmented'
import { Button } from '#/components/ui/button'
import { Field, FieldList } from '#/components/ui/field'
import { SectionHeading } from '#/components/ui/section-heading'
import { Select } from '#/components/ui/select'
import { useLocale } from '#/lib/locale-context'
import { remoteLink } from '#/lib/remote-link'
import { hostRead, hostWrite } from '#/lib/runtime-client'
import { AgentAvatar } from './agent-avatar'
import { useConsoleMode } from './console-mode'
import type { TitleHistoryItem } from './console-sessions'
import { useDeviceState } from './device-state'
import { TitleHistoryTimeline } from './session-title-history'
import { ListSkeleton } from '#/components/deck/list-skeleton'

type AutoTitleProvider = {
  id: string
  available: boolean
  disabled?: boolean
  note?: string
  model: string
}

type AutoTitleItem = {
  session_id: string
  agent: string
  title: string
  source: 'auto' | 'locked' | 'native'
  provider?: string
  updated_at?: number
  user_turns?: number
  locked?: boolean
  active: boolean
  history?: Array<TitleHistoryItem>
}

export type AutoTitleStatus = {
  enabled: boolean
  provider: string
  effective_provider: string
  effective_model: string
  interval_s: number
  providers: Array<AutoTitleProvider>
  entries: Array<AutoTitleItem>
}

const PROVIDER_LABELS: Record<string, string> = {
  grok: 'Grok',
  claude: 'Claude',
  codex: 'Codex',
}

function providerLabel(id?: string) {
  if (!id) return ''
  return PROVIDER_LABELS[id] ?? id
}

const AUTOTITLE_QUERY_KEY = ['remote', 'session.autotitle.status'] as const

function useRemoteOnline() {
  return useSyncExternalStore(
    remoteLink.subscribe,
    () => {
      const m = remoteLink.snapshot().mode
      return m === 'websocket' || m === 'webrtc'
    },
    () => false,
  )
}

function useAutoTitleReachable() {
  const mode = useConsoleMode()
  const remoteOnline = useRemoteOnline()
  const device = useDeviceState()
  const authorized = mode === 'local' || device.state === 'approved'
  const reachable =
    mode === 'local' ||
    (mode === 'remote' && remoteOnline && device.state === 'approved')
  return { mode, device, authorized, reachable }
}

export function useAutoTitleStatus(pollMs = 15_000) {
  const { reachable } = useAutoTitleReachable()
  return useQuery({
    queryKey: AUTOTITLE_QUERY_KEY,
    queryFn: async () =>
      (await hostRead('session.autotitle.status')) as AutoTitleStatus,
    enabled: reachable,
    staleTime: 8_000,
    refetchInterval: pollMs,
    placeholderData: (prev) => prev,
    retry: false,
  })
}

export function useAutoTitleSummary() {
  const { t } = useLingui()
  const { authorized } = useAutoTitleReachable()
  const status = useAutoTitleStatus(60_000)
  if (!authorized || !status.data) return undefined
  if (!status.data.enabled) return t`Off`
  const eff = providerLabel(status.data.effective_provider)
  if (!eff) return t`On`
  return status.data.provider ? eff : t`Auto · ${eff}`
}

function formatUpdated(ms?: number) {
  if (!ms) return ''
  return new Date(ms).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
  })
}

function AutoTitleEntryList({
  entries,
  localeParam,
  reachable,
  busy,
  onAction,
}: {
  entries: Array<AutoTitleItem>
  localeParam: 'en' | 'zh' | undefined
  reachable: boolean
  busy: boolean
  onAction: (payload: Record<string, unknown>) => void
}) {
  const { t } = useLingui()
  const [openHistory, setOpenHistory] = useState<Record<string, boolean>>({})
  if (entries.length === 0) {
    return (
      <p className="px-1 text-caption text-brand-muted">
        {t`No session titles recorded yet.`}
      </p>
    )
  }
  return (
    <ul className="min-w-0 divide-y divide-brand-edge overflow-hidden rounded-card bg-brand-surface">
      {entries.map((item) => {
        const eff = providerLabel(item.provider)
        const turns = item.user_turns
        const history = item.history ?? []
        const taskCount = history.length
        const isHistoryOpen = Boolean(openHistory[item.session_id])
        const sourceText =
          item.source === 'locked'
            ? t`Manual /rename`
            : item.source === 'auto'
              ? eff
                ? t`Auto · ${eff}`
                : t`Auto`
              : t`Native`
        const metaParts = [
          sourceText,
          item.active ? t`Active` : t`Archived`,
          item.updated_at ? formatUpdated(item.updated_at) : '',
          turns ? t`${turns} turns` : '',
        ].filter(Boolean)
        return (
          <li
            key={item.session_id}
            className="grid min-w-0 grid-cols-1 px-3.5 py-3"
          >
            <div className="flex min-w-0 items-center gap-3">
              <span className="shrink-0">
                <AgentAvatar agent={item.agent} size={32} />
              </span>
              <div className="grid min-w-0 flex-1 grid-cols-1 gap-0.5">
                {item.active ? (
                  <Link
                    to="/{-$locale}/console/sessions/$id"
                    params={{ locale: localeParam, id: item.session_id }}
                    className="block truncate text-body leading-snug font-medium hover:underline"
                  >
                    {item.title}
                  </Link>
                ) : (
                  <p className="truncate text-body leading-snug font-medium text-brand-muted">
                    {item.title}
                  </p>
                )}
                <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                  <p className="min-w-0 truncate text-meta text-brand-label tabular-nums">
                    {metaParts.join(' · ')}
                  </p>
                  {history.length > 0 ? (
                    <Button
                      type="button"
                      variant="plain"
                      size="none"
                      aria-expanded={isHistoryOpen}
                      onClick={() =>
                        setOpenHistory((prev) => ({
                          ...prev,
                          [item.session_id]: !prev[item.session_id],
                        }))
                      }
                      className="inline-flex shrink-0 items-center gap-1 rounded-full bg-brand-soft px-2 py-0.5 text-meta text-brand-muted transition-colors hover:text-brand-text"
                    >
                      <History size={11} aria-hidden />
                      {taskCount === 1 ? t`1 task` : t`${taskCount} tasks`}
                      {isHistoryOpen ? (
                        <ChevronUp size={11} aria-hidden />
                      ) : (
                        <ChevronDown size={11} aria-hidden />
                      )}
                    </Button>
                  ) : null}
                </div>
              </div>
              {item.locked ? (
                <Button
                  size="sm"
                  variant="ghost"
                  type="button"
                  disabled={!reachable || busy}
                  title={t`Unlock to resume auto-titling`}
                  className="shrink-0"
                  onClick={() =>
                    onAction({ op: 'unlock', session_id: item.session_id })
                  }
                >
                  <Unlock size={14} aria-hidden />
                  {t`Unlock`}
                </Button>
              ) : item.active ? (
                <Button
                  size="sm"
                  variant="ghost"
                  type="button"
                  disabled={!reachable || busy}
                  title={t`Regenerate title now`}
                  className="shrink-0"
                  onClick={() =>
                    onAction({ op: 'refresh', session_id: item.session_id })
                  }
                >
                  <RefreshCw size={14} aria-hidden />
                  {t`Regenerate`}
                </Button>
              ) : null}
            </div>
            {isHistoryOpen && history.length > 0 ? (
              <div className="mt-2.5 border-t border-brand-edge/60 pt-1 pl-11">
                <TitleHistoryTimeline
                  history={history}
                  defaultLimit={10}
                  compact
                  testId={`autotitle-history-${item.session_id}`}
                />
              </div>
            ) : null}
          </li>
        )
      })}
    </ul>
  )
}

export function AutoTitlePage() {
  const { t } = useLingui()
  const { locale } = useLocale()
  const localeParam = locale === 'en' ? undefined : locale
  const { authorized, reachable } = useAutoTitleReachable()
  const queryClient = useQueryClient()
  const queryKey = AUTOTITLE_QUERY_KEY
  const status = useAutoTitleStatus(10_000)

  const mutate = useMutation({
    mutationFn: async (payload: Record<string, unknown>) =>
      (await hostWrite('session.autotitle.update', payload)) as
        AutoTitleStatus | { ok: boolean; queued: number | string },
    onMutate: async (vars) => {
      // configure / unlock outcomes are predictable: apply the intent now and
      // roll back on error. refresh stays server-driven (result unknowable).
      if (vars.op !== 'configure' && vars.op !== 'unlock') return
      await queryClient.cancelQueries({ queryKey })
      const previous = queryClient.getQueryData<AutoTitleStatus>(queryKey)
      queryClient.setQueryData<AutoTitleStatus>(queryKey, (current) => {
        if (!current) return current
        if (vars.op === 'configure') {
          return {
            ...current,
            ...(typeof vars.enabled === 'boolean'
              ? { enabled: vars.enabled }
              : {}),
            ...(typeof vars.provider === 'string'
              ? { provider: vars.provider }
              : {}),
            ...(typeof vars.interval_s === 'number'
              ? { interval_s: vars.interval_s }
              : {}),
          }
        }
        return {
          ...current,
          entries: current.entries.map((entry) =>
            entry.session_id === vars.session_id
              ? { ...entry, locked: false }
              : entry,
          ),
        }
      })
      return { previous }
    },
    onSuccess: (res, vars) => {
      if ('enabled' in res) {
        queryClient.setQueryData(queryKey, res)
      }
      if (vars.op === 'refresh') {
        toast(
          vars.session_id
            ? t`Regenerating title for this session…`
            : t`Refreshing session titles in the background…`,
        )
        window.setTimeout(() => {
          void queryClient.invalidateQueries({ queryKey })
          void queryClient.invalidateQueries({ queryKey: ['remote'] })
        }, 4_000)
      } else if (vars.op === 'unlock') {
        toast(t`Title unlocked; auto-titling will resume.`)
      } else {
        toast(t`Auto-title settings saved`)
      }
      void queryClient.invalidateQueries({ queryKey })
    },
    onError: (err, _vars, context) => {
      if (context?.previous)
        queryClient.setQueryData(queryKey, context.previous)
      toast.error(err instanceof Error ? err.message : String(err))
    },
  })

  if (!authorized) {
    return (
      <p className="text-caption text-brand-muted">
        {t`Approve this device in Device access to manage auto titles.`}
      </p>
    )
  }

  if (status.isError && !status.data) {
    return (
      <p role="alert" className="text-caption text-status-error">
        {t`Could not read auto-title status.`}
      </p>
    )
  }

  const data = status.data
  if (!data) {
    return <ListSkeleton rows={3} rowClassName="px-0" />
  }

  const providers = data.providers
  const enabledProviders = providers.filter((p) => p.available && !p.disabled)
  const autoChain = enabledProviders.map((p) => providerLabel(p.id)).join(' → ')
  const autoLabel = autoChain ? t`Auto (${autoChain})` : t`Auto`
  const visibleProviders = providers.filter(
    (p) => !p.disabled || p.id === data.provider,
  )
  const effectiveText = data.effective_provider
    ? data.effective_model
      ? `${providerLabel(data.effective_provider)} (${data.effective_model})`
      : providerLabel(data.effective_provider)
    : t`No local CLI available`

  const refreshPending = mutate.isPending && mutate.variables.op === 'refresh'

  const intervalValue =
    data.interval_s <= 30 ? '20' : data.interval_s <= 90 ? '60' : '180'

  return (
    <div
      className="grid min-w-0 grid-cols-1 gap-5"
      data-testid="autotitle-page"
    >
      <div className="grid min-w-0 grid-cols-1 gap-4 rounded-card bg-brand-surface p-4">
        <p className="text-caption text-brand-muted">
          {t`Runs in the host relay using a local agent CLI to keep active session titles aligned with your latest task. Manual /rename titles are never overwritten.`}
        </p>

        <div className="grid min-w-0 grid-cols-1 gap-1.5">
          <span className="text-caption text-brand-muted">{t`Background auto-titling`}</span>
          <Segmented
            label={t`Background auto-titling`}
            value={data.enabled ? 'on' : 'off'}
            onChange={(next) =>
              mutate.mutate({ op: 'configure', enabled: next === 'on' })
            }
            options={[
              { value: 'on', label: t`On` },
              { value: 'off', label: t`Off` },
            ]}
          />
        </div>

        <div className="grid min-w-0 grid-cols-1 gap-1.5">
          <span className="text-caption text-brand-muted">{t`Agent CLI used to generate titles`}</span>
          <Select
            aria-label={t`Auto-title agent CLI`}
            size="lg"
            value={data.provider}
            disabled={!reachable}
            onValueChange={(next) =>
              mutate.mutate({ op: 'configure', provider: next })
            }
            options={[
              {
                value: '',
                label: autoLabel,
                icon: <AgentAvatar size={24} />,
              },
              ...visibleProviders.map((p) => ({
                value: p.id,
                icon: <AgentAvatar agent={p.id} size={24} />,
                label: p.disabled
                  ? `${providerLabel(p.id)} (${t`Disabled`})`
                  : p.available
                    ? `${providerLabel(p.id)} · ${p.model}`
                    : `${providerLabel(p.id)} (${t`Unavailable`})`,
                disabled: !p.available || Boolean(p.disabled),
              })),
            ]}
          />
        </div>

        <div className="grid min-w-0 grid-cols-1 gap-1.5">
          <span className="text-caption text-brand-muted">{t`Scan interval`}</span>
          <Segmented
            label={t`Scan interval`}
            value={intervalValue}
            onChange={(next) =>
              mutate.mutate({ op: 'configure', interval_s: Number(next) })
            }
            options={[
              { value: '20', label: '20s' },
              { value: '60', label: '60s' },
              { value: '180', label: '180s' },
            ]}
          />
        </div>
      </div>

      <section className="grid min-w-0 grid-cols-1 gap-1.5">
        <SectionHeading as="h2" className="bg-brand-deck">
          {t`Current runner`}
        </SectionHeading>
        <FieldList>
          <Field label={t`Active CLI`} value={effectiveText} mono />
          <Field
            label={t`Tracked titles`}
            value={String(data.entries.length)}
            mono
          />
        </FieldList>
        <div className="flex flex-wrap items-center gap-2 px-1 pt-1">
          <Button
            size="sm"
            variant="outline"
            disabled={!reachable || refreshPending || !data.enabled}
            onClick={() => mutate.mutate({ op: 'refresh' })}
          >
            <RefreshCw size={14} aria-hidden />
            {t`Refresh active sessions now`}
          </Button>
        </div>
      </section>

      <section className="grid min-w-0 grid-cols-1 gap-1.5">
        <SectionHeading as="h2" className="bg-brand-deck">
          {t`Session titles`}
        </SectionHeading>
        <AutoTitleEntryList
          entries={data.entries}
          localeParam={localeParam}
          reachable={reachable}
          busy={refreshPending}
          onAction={(payload) => mutate.mutate(payload)}
        />
      </section>
    </div>
  )
}
