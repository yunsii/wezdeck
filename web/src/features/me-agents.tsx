// 我的 › 智能体: the system default on top, then a split — each agent's
// summary (name · 默认, model · permission, note, remaining quota) on the
// left, its settings on the right (a pushed view on a phone). j / k walk the
// list on a wide screen, y copies the open agent's reference (CopyKey).
import { useLingui } from '@lingui/react/macro'
import { ArrowLeft, ChevronRight } from 'lucide-react'
import { useState } from 'react'

import { OverlayScroll } from '#/components/deck/overlay-scroll'
import { Badge } from '#/components/ui/badge'
import { Button } from '#/components/ui/button'
import { Disclosure } from '#/components/ui/disclosure'
import { Select } from '#/components/ui/select'
import { useMediaQuery } from '#/lib/use-media'
import { cn } from '#/lib/utils'
import { AgentAvatar } from './agent-avatar'
import type { AgentProfile, AgentQuota } from './agent-profiles'
import {
  patchSystemDefault,
  useAgentProfiles,
  useAgentQuotas,
  useProfileWrite,
} from './agent-profiles'
import { QuotaChip } from './agent-quota-view'
import { CopyKey, useCopyAgentReference } from './copy-reference'
import { useDeviceState } from './device-state'
import { AgentDetail } from './me-agent-detail'
import { useListKeys } from './use-list-keys'

// hairlines start at the text column: 12 px pad + 36 px avatar + 12 px gap
const LIST_INSET = { ['--list-inset' as string]: '3.75rem' }

/** model · permission, or why the agent cannot run */
function useProfileSummary() {
  const { t } = useLingui()
  return (profile: AgentProfile) => {
    if (profile.disabled) return t`Disabled`
    if (profile.id === 'claude_kimi' && !profile.configured)
      return t`Not configured`
    const model =
      profile.model_override ||
      profile.model ||
      profile.default_model ||
      t`CLI default`
    const permission =
      profile.permission === 'full-access' ? t`Full access` : t`Auto`
    return `${model} · ${permission}`
  }
}

function AgentProfileRow({
  profile,
  quota,
  selected,
  onSelect,
}: {
  profile: AgentProfile
  quota?: AgentQuota
  selected: boolean
  onSelect: () => void
}) {
  const { t } = useLingui()
  const summary = useProfileSummary()
  return (
    <li>
      <Button
        variant="plain"
        size="none"
        type="button"
        aria-current={selected ? 'true' : undefined}
        data-agent-profile={profile.id}
        onClick={onSelect}
        className={cn(
          'list-row grid w-full grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-x-3 px-3 py-2.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-brand-running focus-visible:ring-inset',
          selected && 'row-selected',
          profile.disabled && !selected && 'opacity-75',
        )}
      >
        <AgentAvatar
          profile={profile.id}
          size={36}
          unavailable={profile.disabled ? (profile.note ?? '') : undefined}
        />
        <span className="grid min-w-0 gap-0.5">
          <span className="flex min-w-0 items-center gap-1.5">
            <span className="truncate text-body text-brand-text">
              {profile.label}
            </span>
            {profile.default ? (
              <Badge
                size="sm"
                variant="outline"
                className="h-5 px-1.5"
                data-testid="agent-default-badge"
              >
                {t`Default`}
              </Badge>
            ) : null}
          </span>
          <span
            className="truncate text-caption text-brand-muted"
            data-testid="agent-summary"
          >
            {summary(profile)}
          </span>
          {profile.note ? (
            <span className="truncate text-meta text-brand-label">
              {profile.note}
            </span>
          ) : null}
        </span>
        <span className="flex items-center gap-1 pt-0.5">
          <QuotaChip quota={quota} />
          <ChevronRight
            size={16}
            aria-hidden
            className="shrink-0 text-brand-label xl:hidden"
          />
        </span>
      </Button>
    </li>
  )
}

export function AgentsPage() {
  const { t } = useLingui()
  const profiles = useAgentProfiles()
  const quotas = useAgentQuotas()
  const device = useDeviceState()
  const write = useProfileWrite()
  const [picked, setPicked] = useState('')
  const [mobileDetail, setMobileDetail] = useState(false)
  const [showDisabled, setShowDisabled] = useState(false)
  const desktop = useMediaQuery('(min-width: 1280px)', false)
  const rows = profiles.data?.profiles ?? []
  const quotaOf = new Map(
    (quotas.data?.profiles ?? []).map((profile) => [profile.id, profile.quota]),
  )
  const enabledRows = rows.filter((profile) => !profile.disabled)
  const disabledRows = rows.filter((profile) => profile.disabled)
  const selected =
    rows.find((profile) => profile.id === picked) ??
    enabledRows.at(0) ??
    rows.at(0)
  const disabledExpanded =
    showDisabled || Boolean(selected?.disabled && picked === selected.id)
  const disabledCount = disabledRows.length
  const copyReference = useCopyAgentReference(rows)
  const visible = [...enabledRows, ...(disabledExpanded ? disabledRows : [])]
  useListKeys(
    desktop ? visible.map((profile) => profile.id) : [],
    selected?.id ?? '',
    setPicked,
    'data-agent-profile',
  )
  const open = (id: string) => {
    setPicked(id)
    setMobileDetail(true)
  }
  const row = (profile: AgentProfile) => (
    <AgentProfileRow
      key={profile.id}
      profile={profile}
      quota={quotaOf.get(profile.id)}
      selected={selected?.id === profile.id}
      onSelect={() => open(profile.id)}
    />
  )

  if (profiles.isError)
    return (
      <p
        role="alert"
        className="text-caption text-status-error"
      >{t`Could not read agent profiles.`}</p>
    )

  return (
    <div className="min-w-0" data-testid="agents-page">
      {selected && (desktop || mobileDetail) ? (
        <CopyKey id={selected.id} copy={copyReference} />
      ) : null}
      <div
        className={cn(
          'mb-4 grid max-w-lg gap-1.5 md:ml-[var(--page-x)]',
          mobileDetail && !desktop && 'hidden',
        )}
      >
        <span className="text-caption text-brand-muted">{t`System default`}</span>
        <Select
          aria-label={t`System default`}
          size="lg"
          value={profiles.data?.system_override || ''}
          disabled={device.state !== 'approved'}
          onValueChange={(value) => {
            if (value === (profiles.data?.system_override || '')) return
            write.mutate({
              action: 'repo.agent.set',
              args: { scope: 'system', profile: value },
              patch: patchSystemDefault(value),
              failure: t`Could not save the system default`,
            })
          }}
          options={[
            {
              value: '',
              label: `${t`Machine setting`} · ${rows.find((profile) => profile.id === profiles.data?.machine_default)?.label || profiles.data?.machine_default || ''}`,
              icon: (
                <AgentAvatar
                  profile={profiles.data?.machine_default}
                  size={24}
                />
              ),
            },
            ...rows
              .filter(
                (profile) =>
                  !profile.disabled ||
                  profile.id === profiles.data?.system_override,
              )
              .map((profile) => ({
                value: profile.id,
                label: profile.disabled
                  ? `${profile.label} (${t`Disabled`})`
                  : profile.label,
                icon: <AgentAvatar profile={profile.id} size={24} />,
                disabled:
                  profile.disabled ||
                  (profile.id === 'claude_kimi' && !profile.configured),
              })),
          ]}
        />
      </div>
      <div className="grid min-h-[26rem] min-w-0 xl:grid-cols-[19rem_minmax(0,1fr)] xl:border-t xl:border-brand-edge">
        <OverlayScroll
          className={cn(
            'min-w-0 xl:border-r xl:border-brand-edge',
            mobileDetail && !desktop && 'hidden',
          )}
        >
          {profiles.isLoading ? (
            <p className="py-4 text-caption text-brand-muted">{t`Loading…`}</p>
          ) : (
            <div className="grid content-start">
              <ul
                className="list-group"
                style={LIST_INSET}
                aria-label={t`Agents`}
              >
                {enabledRows.map(row)}
              </ul>
              {disabledCount > 0 ? (
                <Disclosure
                  className="border-t border-brand-edge"
                  open={disabledExpanded}
                  onOpenChange={setShowDisabled}
                  triggerClassName="list-row px-3 text-caption font-normal text-brand-label focus-visible:ring-inset"
                  title={t`Unavailable agents (${disabledCount})`}
                >
                  <ul
                    className="list-group"
                    style={LIST_INSET}
                    aria-label={t`Unavailable agents`}
                  >
                    {disabledRows.map(row)}
                  </ul>
                </Disclosure>
              ) : null}
            </div>
          )}
        </OverlayScroll>
        <div
          className={cn(
            'min-w-0 pt-3 md:max-xl:pl-[var(--page-x)] xl:pl-4',
            !desktop && !mobileDetail && 'hidden',
          )}
        >
          {!desktop ? (
            <Button
              type="button"
              variant="plain"
              onClick={() => setMobileDetail(false)}
              className="mb-2 inline-flex min-h-11 items-center gap-1.5 px-1 text-caption text-brand-muted"
            >
              <ArrowLeft size={16} aria-hidden />
              {t`Back to agents`}
            </Button>
          ) : null}
          {selected ? (
            <AgentDetail
              key={selected.id}
              profile={selected}
              quota={quotaOf.get(selected.id)}
              quotaLoading={quotas.isPending}
              onCopy={() => void copyReference(selected.id)}
            />
          ) : (
            <div className="min-h-[24rem]" aria-hidden />
          )}
        </div>
      </div>
    </div>
  )
}
