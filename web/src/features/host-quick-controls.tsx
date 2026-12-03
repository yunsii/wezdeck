import { useLingui } from '@lingui/react/macro'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { Field, FieldList } from '#/components/ui/field'
import { SectionHeading } from '#/components/ui/section-heading'
import { SettingRow } from '#/components/ui/setting-row'
import { Switch } from '#/components/ui/switch'
import { hostRead, hostWrite } from '#/lib/runtime-client'
import { useDeviceState } from './device-state'
import { useConsoleMode, useRemoteState } from './console-mode'

type WarpStatus = {
  state:
    'connected' | 'disconnected' | 'connecting' | 'disconnecting' | 'unknown'
  reason?: string
}

type OppoStatus = {
  active: boolean | null
  last_result?: 'connected' | 'failed'
  last_at?: string
  error_code?: string
}

export function HostQuickControls() {
  const { t } = useLingui()
  const mode = useConsoleMode()
  const remote = useRemoteState()
  const device = useDeviceState()
  const queryClient = useQueryClient()
  const authorized = mode === 'local' || device.state === 'approved'
  const reachable =
    mode === 'local' ||
    (mode === 'remote' &&
      (remote.mode === 'websocket' || remote.mode === 'webrtc') &&
      device.state === 'approved')
  const warpKey = ['host.warp.status', mode, device.id]
  const warp = useQuery({
    queryKey: warpKey,
    queryFn: async () => (await hostRead('host.warp.status')) as WarpStatus,
    enabled: reachable,
    refetchInterval: 5000,
    retry: false,
  })
  const oppo = useQuery({
    queryKey: ['host.oppo.status', mode, device.id],
    queryFn: async () => (await hostRead('host.oppo.status')) as OppoStatus,
    enabled: reachable,
    refetchInterval: 10000,
    retry: false,
  })
  const change = useMutation({
    mutationFn: async (connected: boolean) =>
      (await hostWrite('host.warp.set', { connected })) as WarpStatus,
    onMutate: async (connected) => {
      await queryClient.cancelQueries({ queryKey: warpKey })
      const previous = queryClient.getQueryData<WarpStatus>(warpKey)
      // Project the transition state at 0 ms; the 5 s poll and the mutation
      // reply reconcile the real state machine, a failure rolls back.
      queryClient.setQueryData<WarpStatus>(warpKey, (current) =>
        current
          ? { ...current, state: connected ? 'connecting' : 'disconnecting' }
          : current,
      )
      return { previous }
    },
    onSuccess: (status) => queryClient.setQueryData(warpKey, status),
    onError: (_err, _connected, context) => {
      if (context?.previous) queryClient.setQueryData(warpKey, context.previous)
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: warpKey }),
  })

  const state = reachable && !warp.isError ? warp.data?.state : undefined
  const connected = state === 'connected'
  const transitioning = state === 'connecting' || state === 'disconnecting'
  const unknown = t`Unknown`
  const warpLabel = {
    connected: t`Connected`,
    disconnected: t`Disconnected`,
    connecting: t`Connecting…`,
    disconnecting: t`Disconnecting…`,
    unknown,
  }[state ?? 'unknown']
  // warp-cli's reason, said plainly (docs/web-ux.md §6): one that only
  // restates the change (Settings Changed — the switch itself) shows
  // nothing; an unknown one stays in the row's technical line
  const rawReason = reachable && !warp.isError ? (warp.data?.reason ?? '') : ''
  const reasonKind = warpReason(rawReason)
  const reasonText =
    reasonKind === 'no-network'
      ? t`No network`
      : reasonKind === 'unknown'
        ? null
        : ''
  const session = reachable && !oppo.isError ? oppo.data : undefined
  const lastResult =
    session?.last_result === 'connected'
      ? t`Connected`
      : session?.last_result === 'failed'
        ? t`Connection failed`
        : t`No recent result`
  const statusMessage =
    warp.error?.message ??
    oppo.error?.message ??
    (mode === 'remote' && device.state !== 'approved'
      ? t`Approve this device in Device access to use host controls.`
      : null)
  if (!authorized) return null
  return (
    <section className="grid min-w-0 grid-cols-1 gap-1.5">
      <SectionHeading as="h2" className="bg-brand-deck">
        {t`Network and remote control`}
      </SectionHeading>
      <div className="overflow-hidden rounded-card bg-brand-surface">
        <SettingRow
          id="host-warp"
          label="One Client (WARP)"
          hint={reasonText ? `${warpLabel} · ${reasonText}` : warpLabel}
          details={reasonText === null ? rawReason : undefined}
          error={change.error?.message}
          control={
            <Switch
              id="host-warp"
              data-testid="host-warp-switch"
              aria-label="One Client (WARP)"
              checked={connected || state === 'connecting'}
              pending={transitioning || change.isPending}
              disabled={
                !reachable ||
                !state ||
                state === 'unknown' ||
                transitioning ||
                change.isPending
              }
              onCheckedChange={(next) => change.mutate(next)}
            />
          }
        />
      </div>
      <FieldList>
        <Field
          label={t`OPPO remote control`}
          value={
            session?.active === true
              ? t`Session active`
              : session?.active === false
                ? t`No active session`
                : unknown
          }
        />
        <Field
          label={t`Latest OPPO connection`}
          value={[lastResult, session?.last_at, session?.error_code]
            .filter(Boolean)
            .join(' · ')}
        />
      </FieldList>
      {statusMessage ? (
        <div role="status" className="px-1 text-meta text-brand-muted">
          {statusMessage}
        </div>
      ) : null}
    </section>
  )
}

/**
 * warp-cli's `Reason:` sorted for the row: `quiet` when there is none or it
 * only restates the change the switch made (Settings Changed), `unknown`
 * for one we have no words for (shown raw, quietly, as the row's details).
 */
export function warpReason(raw: string): 'quiet' | 'no-network' | 'unknown' {
  switch (raw.trim()) {
    case '':
    case 'Settings Changed':
    case 'Manual Disconnection':
    case 'Manually Disconnected':
      return 'quiet'
    case 'No Network':
      return 'no-network'
    default:
      return 'unknown'
  }
}
