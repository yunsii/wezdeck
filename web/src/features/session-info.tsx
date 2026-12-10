// 会话信息: Telegram-profile style 3-tier sheet opened from the header's ⓘ.
//   1. Quick action icon bar (copy reference, rename, repo links, local host
//      terminal / VS Code) + mark-read bar when unread;
//   2. First-screen overview (status/mode, model, directory) & usage summary;
//   3. Group management (new sibling, destructive red delete) + collapsible
//      Technical details keeping every host meta / capability row tap-to-copy.
import { useLingui } from '@lingui/react/macro'
import { ChevronRight, Plus, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'

import { AgentTag, TagLine } from '#/components/deck/session-tags'
import { Button } from '#/components/ui/button'
import { Disclosure } from '#/components/ui/disclosure'
import { Field, FieldList } from '#/components/ui/field'
import { SectionHeading } from '#/components/ui/section-heading'
import { MountOnOpen, Sheet } from '#/components/ui/sheet'
import { copyText } from '#/lib/clipboard'
import { SessionAvatar } from './session-row-lead'
import { useUnavailableProfile } from './agent-profiles'
import type { Detail, SessionCard } from './console-sessions'
import { useSessions } from './console-sessions'
import { useDeviceState } from './device-state'
import { RepoLinksSheet, useRepoLinksKey } from './repo-links'
import type { RepoLinksTarget } from './repo-links'
import { InboxButtons } from './session-inbox-menu'
import { useDeleteSession } from './session-delete'
import { useFocusKey } from './session-focus'
import { GitStatusButton } from './session-git'
import { SessionInfoQuickActions } from './session-info-actions'
import {
  buildOverviewRows,
  buildTechnicalGroups,
  buildUsageSummaryRows,
  formatMetaValue,
  metaValue,
} from './session-info-meta'
import { requestNewSession } from './session-new'
import { worktreeKey } from './session-order'
import { useStatusText } from './session-status-text'
import { SessionTitleHistorySection } from './session-title-history'
import { SessionDocumentsSection } from './host-file-context'
import { WorktreeManager } from './session-worktree-manager'
import { SessionTagsEditor, SessionTagsInline } from './session-tags-editor'
import { SessionFollowUp } from './session-follow-up'

export { metaValue }
export type { MetaGroup } from './session-info-meta'

function useLabels() {
  const { t } = useLingui()
  const groups: Record<string, string> = {
    session: t`Session`,
    location: t`Where it runs`,
    transcript: t`Transcript`,
    state: t`State`,
    usage: t`Usage`,
    capabilities: t`Capabilities`,
  }
  const keys: Record<string, string> = {
    id: t`Session id`,
    agent: 'Agent',
    title: t`Title`,
    title_source: t`Title source`,
    agent_name: t`Agent name`,
    window: t`tmux window`,
    model: t`Model`,
    cwd: t`Directory`,
    repo: t`Repository`,
    repo_root: t`Repository root`,
    worktree: t`Worktree`,
    branch: t`Branch`,
    tmux_socket: 'tmux socket',
    tmux_session: t`tmux session`,
    tmux_pane: t`tmux pane`,
    pane_role: t`Pane role`,
    pane_command: t`Running in pane`,
    pane: t`Pane`,
    path: t`File`,
    bytes: t`Size`,
    modified: t`Modified`,
    messages: t`Messages`,
    loaded: t`Loaded on this page`,
    compactions: t`Context compactions`,
    first_turn: t`First turn`,
    last_turn: t`Last turn`,
    status: t`Status`,
    mode: t`Execution mode`,
    reason: t`Reason`,
    running_kind: t`Running substate`,
    waiting_kind: t`Waiting for`,
    status_updated: t`Status updated`,
    desk_idle: t`Desk idle for`,
    background_tasks: t`Background tasks`,
    context: t`Context`,
    output: t`Output`,
    output_rate: t`Output rate`,
    cache_hit: t`Cache hit`,
    limits: t`Limits`,
    five_hour: t`5-hour limit`,
    seven_day: t`7-day limit`,
    ask_options: t`Tappable Ask options`,
    plan_review: t`Plan review`,
    usage_source: t`Usage from`,
    account_limits: t`Account limits`,
    mid_turn_input: t`A message sent mid-turn`,
    names_sessions: t`Names sessions`,
  }
  return { groups, keys, yes: t`yes`, no: t`no` }
}

function TechnicalDetailsSection({
  groups,
  worktrees,
  groupLabels,
  keys,
  humanStatus,
}: {
  groups: ReturnType<typeof buildTechnicalGroups>
  worktrees: NonNullable<Detail['worktrees']>
  groupLabels: Record<string, string>
  keys: Record<string, string>
  humanStatus: string
}) {
  const { t } = useLingui()
  if (!groups.length && worktrees.length <= 1) return null
  return (
    <Disclosure
      data-testid="session-tech-details"
      title={
        <span className="grid gap-0.5 text-left">
          <span className="text-caption font-medium text-brand-text">
            {t`Technical details`}
          </span>
          <span className="text-meta font-normal text-brand-label">
            {t`Session ID, tmux, transcript file and capabilities`}
          </span>
        </span>
      }
      triggerClassName="rounded-card bg-brand-surface px-3 py-2.5 transition-colors hover:bg-brand-soft"
      panelClassName="grid gap-3 pt-2"
    >
      <p className="px-1 text-meta text-brand-label">
        {t`Tap a row to copy its value; long-press or right-click for more.`}
      </p>
      {worktrees.length > 1 ? (
        <section className="grid gap-1">
          <SectionHeading className="bg-brand-deck">
            {t`Worktrees`}
          </SectionHeading>
          <WorktreeManager list={worktrees} repoPath={worktrees[0].path} />
        </section>
      ) : null}
      {groups.map((group) => (
        <section key={group.name} className="grid gap-1">
          <SectionHeading className="bg-brand-deck">
            {groupLabels[group.name] ?? group.name}
          </SectionHeading>
          <FieldList>
            {group.rows.map((row) => (
              <Field
                key={row.key}
                label={keys[row.key] ?? row.key}
                value={
                  row.key === 'status'
                    ? humanStatus
                    : formatMetaValue(row.key, row.value)
                }
                mono
              />
            ))}
          </FieldList>
        </section>
      ))}
    </Disclosure>
  )
}

function SessionInfoHeader({
  data,
  card,
}: {
  data: Detail
  card?: SessionCard
}) {
  const { t } = useLingui()
  const profile = card?.agent_profile
  const unavailable = useUnavailableProfile(profile)
  const fullTitle = data.title?.trim() || ''
  const copyTitle = () => {
    if (!fullTitle) return
    void copyText(fullTitle).then(() => {
      const shown =
        fullTitle.length > 40 ? `${fullTitle.slice(0, 39)}…` : fullTitle
      toast(t`Copied: ${shown}`)
    })
  }
  return (
    <div className="flex items-start gap-3 px-1">
      <span className="mt-0.5 flex shrink-0">
        <SessionAvatar
          card={card}
          agent={data.agent}
          profile={profile}
          size={44}
          unavailable={unavailable ? (unavailable.note ?? '') : undefined}
        />
      </span>
      <div className="grid min-w-0 flex-1 gap-1.5">
        {fullTitle ? (
          <Button
            variant="plain"
            size="none"
            type="button"
            data-testid="session-info-title"
            title={t`Copy value`}
            onClick={copyTitle}
            className="text-left text-title leading-snug font-semibold break-words text-brand-text"
          >
            {fullTitle}
          </Button>
        ) : (
          <p
            data-testid="session-info-title"
            className="text-title leading-snug font-semibold text-brand-label"
          >
            {t`Untitled session`}
          </p>
        )}
        {data.agent || data.git ? (
          <TagLine testId="info-tags">
            {data.agent && data.agent !== 'agent' ? (
              <AgentTag agent={data.agent} />
            ) : null}
            {data.git ? <GitStatusButton id={data.id} git={data.git} /> : null}
          </TagLine>
        ) : null}
      </div>
    </div>
  )
}

export function SessionInfo({
  data,
  open,
  onClose,
  onRename,
  renameDisabled,
}: {
  data: Detail
  open: boolean
  onClose: () => void
  /** paste `/rename <title>` into the agent TUI (Claude and Grok honor it) */
  onRename?: (title: string) => void
  renameDisabled?: boolean
}) {
  const sessions = useSessions()
  const card = sessions.data?.sessions.find((row) => row.id === data.id)
  const { ask: deleteSession, confirmation } = useDeleteSession()
  const device = useDeviceState()
  const [linksOpen, setLinksOpen] = useState(false)
  const [tagsOpen, setTagsOpen] = useState(false)
  const linksTarget = sessionLinksTarget(data, card)
  // keys stay live while closed; the rows wait for the first open (push cost)
  useFocusKey(data.focus)
  useRepoLinksKey(Boolean(linksTarget), () => setLinksOpen(true))
  if (typeof document === 'undefined') return null
  return (
    <>
      <MountOnOpen open={open}>
        <SessionInfoSheet
          data={data}
          card={card}
          open={open}
          onClose={onClose}
          onRename={onRename}
          renameDisabled={renameDisabled}
          approved={device.state === 'approved'}
          linksTarget={linksTarget}
          onOpenLinks={() => setLinksOpen(true)}
          onManageTags={() => setTagsOpen(true)}
          onArchive={deleteSession}
        />
      </MountOnOpen>
      {confirmation}
      <MountOnOpen open={linksOpen}>
        <RepoLinksSheet
          open={linksOpen}
          onOpenChange={setLinksOpen}
          target={linksTarget}
        />
      </MountOnOpen>
      {card && tagsOpen ? (
        <SessionTagsEditor row={card} open onOpenChange={setTagsOpen} />
      ) : null}
    </>
  )
}

function SessionInfoSheet({
  data,
  card,
  open,
  onClose,
  onRename,
  renameDisabled,
  approved,
  linksTarget,
  onOpenLinks,
  onManageTags,
  onArchive,
}: {
  data: Detail
  card: SessionCard | undefined
  open: boolean
  onClose: () => void
  onRename?: (title: string) => void
  renameDisabled?: boolean
  approved: boolean
  linksTarget: RepoLinksTarget | null
  onOpenLinks: () => void
  onManageTags: () => void
  onArchive: ReturnType<typeof useDeleteSession>['ask']
}) {
  const { t } = useLingui()
  const { groups: groupLabels, keys, yes, no } = useLabels()
  const statusText = useStatusText()
  const cwd = metaValue(data, 'cwd')

  const humanStatus = statusText(
    data.status,
    data.waiting_kind,
    data.running_kind,
    data.background?.length ?? 0,
    data.restart_pending,
  )
  const overviewRows = buildOverviewRows(data, humanStatus)
  const usageRows = buildUsageSummaryRows(data, {
    compacted: t`Just compacted; updates after the next reply`,
    cache: t`Cache`,
  })
  const technicalGroups = buildTechnicalGroups(data, {
    yes,
    no,
    steer: t`joins the current turn`,
    queue: t`is queued`,
  })

  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose()
      }}
      title={t`Session info`}
      testId="session-info"
    >
      <div className="grid gap-3 px-3 pb-2">
        <SessionInfoHeader data={data} card={card} />

        <div className="flex min-h-9 items-center justify-between gap-2">
          <SessionTagsInline tags={card?.tags} />
          {card && approved ? (
            <Button
              type="button"
              variant="plain"
              size="none"
              onClick={onManageTags}
              className="shrink-0 rounded-md px-2 py-1 text-meta font-medium text-brand-muted hover:bg-brand-soft"
            >
              {t`Manage tags`}
            </Button>
          ) : null}
        </div>

        <SessionInfoQuickActions
          pane={card?.tmux_pane}
          data={data}
          cwd={cwd}
          linksTarget={linksTarget}
          onRename={onRename}
          renameDisabled={renameDisabled}
          onOpenLinks={() => {
            onClose()
            onOpenLinks()
          }}
        />

        {approved ? <InboxButtons row={card} /> : null}

        <SessionFollowUp row={card} canEdit={approved} />

        {overviewRows.length ? (
          <section className="grid gap-1">
            <SectionHeading className="bg-brand-deck">
              {t`Overview`}
            </SectionHeading>
            <FieldList>
              {overviewRows.map((row) => (
                <Field
                  key={row.key}
                  label={keys[row.key] ?? row.key}
                  value={row.value}
                  mono={row.key === 'cwd'}
                />
              ))}
            </FieldList>
          </section>
        ) : null}

        <SessionDocumentsSection messages={data.messages} onSelect={onClose} />

        <SessionTitleHistorySection
          history={data.title_history}
          subtitle={data.subtitle}
          sessionId={data.id}
          manual={metaValue(data, 'title_source') === 'manual'}
        />

        {usageRows.length ? (
          <section className="grid gap-1">
            <SectionHeading className="bg-brand-deck">
              {groupLabels.usage}
            </SectionHeading>
            <FieldList>
              {usageRows.map((row) => (
                <Field
                  key={row.key}
                  label={keys[row.key] ?? row.key}
                  value={row.value}
                  mono
                />
              ))}
            </FieldList>
          </section>
        ) : null}

        {(card?.tmux_pane || data.read_only) && approved ? (
          <section className="grid gap-2">
            <div className="divide-y divide-brand-edge overflow-hidden rounded-card bg-brand-surface">
              {card?.tmux_pane ? (
                <Button
                  type="button"
                  variant="plain"
                  size="none"
                  onClick={() => {
                    onClose()
                    requestNewSession({
                      repo: card.repo_root || card.cwd,
                      anchor: card.id,
                      group:
                        card.worktree_description ||
                        worktreeKey(card).split('/').at(-1) ||
                        card.cwd,
                    })
                  }}
                  className="flex min-h-12 w-full items-center gap-2.5 px-3 text-left text-body font-medium text-brand-text transition-colors hover:bg-brand-soft active:bg-brand-soft"
                >
                  <Plus
                    size={16}
                    aria-hidden
                    className="shrink-0 text-brand-muted"
                  />
                  <span className="flex-1">{t`New session in this group`}</span>
                  <ChevronRight
                    size={16}
                    aria-hidden
                    className="shrink-0 text-brand-label"
                  />
                </Button>
              ) : null}
              <Button
                type="button"
                variant="plain"
                size="none"
                onClick={() => {
                  onClose()
                  onArchive(
                    card ?? {
                      id: data.id,
                      title: data.title || data.name || data.id,
                      agent: data.agent || 'agent',
                      readOnly: true,
                    },
                    true,
                  )
                }}
                className="flex min-h-12 w-full items-center gap-2.5 px-3 text-left text-body font-medium text-status-error transition-colors hover:bg-brand-error/10 active:bg-brand-error/10"
              >
                <Trash2 size={16} aria-hidden className="shrink-0" />
                <span className="flex-1">{t`Archive session`}</span>
                <ChevronRight
                  size={16}
                  aria-hidden
                  className="shrink-0 opacity-60"
                />
              </Button>
            </div>
          </section>
        ) : null}

        <TechnicalDetailsSection
          groups={technicalGroups}
          worktrees={data.worktrees ?? []}
          groupLabels={groupLabels}
          keys={keys}
          humanStatus={humanStatus}
        />
      </div>
    </Sheet>
  )
}

function sessionLinksTarget(
  data: Detail,
  card: SessionCard | undefined,
): RepoLinksTarget | null {
  const repoRoot = card?.repo_root || metaValue(data, 'repo_root')
  const cwd = metaValue(data, 'cwd') || card?.cwd || ''
  if (!repoRoot && !cwd) return null
  return {
    label: card?.repo_label || card?.repo || metaValue(data, 'repo') || '',
    repo: repoRoot || undefined,
    cwd: cwd || undefined,
  }
}
