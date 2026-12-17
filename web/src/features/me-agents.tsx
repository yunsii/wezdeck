// 我的 › 智能体: the system default on top, then a split — each agent's
// summary (name · 默认, model · permission, note, remaining quota) on the
// left, its settings on the right. The open agent is the URL hash
// (me-selection.ts): below the split it is a pushed view, so the system back
// and the 我的 header's back return to the list. j / k walk the list on a
// wide screen, y copies the open agent's reference (CopyKey).
import { useLingui } from '@lingui/react/macro'
import { ChevronRight } from 'lucide-react'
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
import { useMeSelection } from './me-selection'
import { useListKeys } from './use-list-keys'
import { ListSkeleton } from '#/components/deck/list-skeleton'

// hairlines start at the text column: 12 px pad + 36 px avatar + 12 px gap
const LIST_INSET = { ['--list-inset' as string]: '3.75rem' }

// an agent row's box and avatar, shared with its skeleton (web-ux.md §8)
const AGENT_ROW_BOX = 'gap-x-3 px-3 py-2.5'
const AGENT_ROW_AVATAR = 36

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
    const overrides = Object.keys(profile.repo_permissions ?? {}).length
    return overrides > 0
      ? `${model} · ${permission} · ${t`${overrides} repo overrides`}`
      : `${model} · ${permission}`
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
        data-selected={selected ? '' : undefined}
        className={cn(
          'list-row grid w-full grid-cols-[auto_minmax(0,1fr)_auto] items-start text-left outline-none focus-visible:ring-2 focus-visible:ring-brand-running focus-visible:ring-inset',
          AGENT_ROW_BOX,
          profile.disabled && !selected && 'opacity-75',
        )}
      >
        <AgentAvatar
          profile={profile.id}
          size={AGENT_ROW_AVATAR}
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
  const [showDisabled, setShowDisabled] = useState(false)
  const desktop = useMediaQuery('(min-width: 1280px)', false)
  const selection = useMeSelection('agents', desktop)
  const rows = profiles.data?.profiles ?? []
  const quotaOf = new Map(
    (quotas.data?.profiles ?? []).map((profile) => [profile.id, profile.quota]),
  )
  const enabledRows = rows.filter((profile) => !profile.disabled)
  const disabledRows = rows.filter((profile) => profile.disabled)
  const picked = rows.find((profile) => profile.id === selection.selected)
  // a wide split always shows one; below it the list shows until one is open
  const selected =
    picked ?? (desktop ? (enabledRows.at(0) ?? rows.at(0)) : undefined)
  const mobileDetail = !desktop && Boolean(picked)
  const disabledExpanded = showDisabled || Boolean(picked?.disabled)
  const disabledCount = disabledRows.length
  const copyReference = useCopyAgentReference(rows)
  const visible = [...enabledRows, ...(disabledExpanded ? disabledRows : [])]
  useListKeys(
    desktop ? visible.map((profile) => profile.id) : [],
    selected?.id ?? '',
    selection.pick,
    'data-agent-profile',
  )
  const row = (profile: AgentProfile) => (
    <AgentProfileRow
      key={profile.id}
      profile={profile}
      quota={quotaOf.get(profile.id)}
      selected={selected?.id === profile.id}
      onSelect={() => selection.pick(profile.id)}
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
          mobileDetail && 'hidden',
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
            mobileDetail && 'hidden',
          )}
        >
          {profiles.isLoading ? (
            <ListSkeleton
              rows={3}
              lead="avatar"
              leadSize={AGENT_ROW_AVATAR}
              lines={2}
              lineClasses={['text-body', 'text-caption']}
              linesClassName="gap-0.5"
              rowClassName={cn('min-h-0 items-start', AGENT_ROW_BOX)}
            />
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
          {selected ? (
            <AgentDetail
              key={selected.id}
              profile={selected}
              quota={quotaOf.get(selected.id)}
              login={
                quotas.data?.profiles.find(({ id }) => id === selected.id)
                  ?.login
              }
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
