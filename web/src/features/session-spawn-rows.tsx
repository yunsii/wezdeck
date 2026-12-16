// A split group's members in the 会话 list that are not sessions yet
// (creating, failed, interrupted), and the count line its folded row shows.
import { useLingui } from '@lingui/react/macro'
import { useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { GitFork } from 'lucide-react'
import { Fragment, useState } from 'react'
import { toast } from 'sonner'

import { Button } from '#/components/ui/button'
import { useLocale } from '#/lib/locale-context'
import { cn } from '#/lib/utils'
import { useDeviceState } from './device-state'
import { statusToneClass } from './session-chat-badges'
import type { ChatTone, SessionChat } from './session-chats'
import { chatTone } from './session-chats'
import { jobSessionId } from './session-new-route'
import { MEMBER_ROW_AVATAR, MEMBER_ROW_BOX } from './session-row-geometry'
import { RepoLeadAvatar } from './session-row-lead'
import { writeSpawn } from './session-spawn'
import type { SpawnGroup, SpawnPending } from './session-spawn'

const pendingTone = (member: SpawnPending): ChatTone =>
  member.stage === 'failed' || member.stage === 'stalled' ? 'error' : 'running'

/** 1 等你确认 · 1 进行中 · 1 已结束 — most urgent first, zeros left out */
export function GroupProgress({ chat }: { chat: SessionChat }) {
  const { t } = useLingui()
  const pending = chat.spawn?.pending ?? []
  const count = (tone: ChatTone) =>
    chat.sessions.filter((row) => chatTone(row) === tone).length
  const waiting = count('waiting')
  const failed =
    count('error') + pending.filter((m) => pendingTone(m) === 'error').length
  const running = count('running')
  const creating = pending.filter((m) => pendingTone(m) === 'running').length
  const done = count('done')
  const idle = count('idle')
  const parts: Array<[number, ChatTone, string]> = [
    [waiting, 'waiting', t`${waiting} waiting on you`],
    [failed, 'error', t`${failed} failed`],
    [running, 'running', t`${running} working`],
    [creating, 'running', t`${creating} being created`],
    [done, 'done', t`${done} finished`],
    [idle, 'idle', t`${idle} idle`],
  ]
  return (
    <span data-testid="group-progress" className="min-w-0 truncate">
      {parts
        .filter(([n]) => n > 0)
        .map(([, tone, text], index) => (
          <Fragment key={text}>
            {index ? <span className="text-brand-label"> · </span> : null}
            <span className={statusToneClass(tone)}>{text}</span>
          </Fragment>
        ))}
    </span>
  )
}

function useMemberWrite(group: string, member: SpawnPending) {
  const client = useQueryClient()
  const [busy, setBusy] = useState(false)
  const run = (op: 'retry' | 'drop') => {
    setBusy(true)
    writeSpawn(client, { op, group, member: member.key })
      .catch((error: unknown) => toast.error((error as Error).message))
      .finally(() => setBusy(false))
  }
  return { busy, run }
}

export function PendingMemberRow({
  group,
  member,
}: {
  group: string
  member: SpawnPending
}) {
  const { t } = useLingui()
  const { locale } = useLocale()
  const approved = useDeviceState().state === 'approved'
  const { busy, run } = useMemberWrite(group, member)
  const tone = pendingTone(member)
  const reason = member.error ?? ''
  const status =
    member.stage === 'failed'
      ? t`Did not start: ${reason}`
      : member.stage === 'stalled'
        ? t`Interrupted while starting; its session may exist`
        : member.stage === 'planned'
          ? t`Waiting its turn to be created`
          : t`Creating…`
  const title = member.title
  const box = cn(MEMBER_ROW_BOX, 'min-w-0 flex-1 outline-none')
  const body = (
    <>
      <RepoLeadAvatar
        repo={member.repo_label}
        profile={member.agent}
        size={MEMBER_ROW_AVATAR}
        tone={tone}
      />
      <span className="grid min-w-0 flex-1 grid-rows-[24px_20px_18px] gap-0.5">
        <span className="truncate text-body font-medium">{title}</span>
        <span
          title={status}
          className={cn(
            'truncate text-caption leading-5',
            statusToneClass(tone),
          )}
        >
          {status}
        </span>
        <span className="truncate text-meta leading-4 text-brand-label">
          {member.repo_label}
        </span>
      </span>
    </>
  )
  return (
    <div
      data-testid="spawn-member"
      data-member={member.key}
      data-stage={member.stage}
      aria-busy={busy}
      className="flex min-w-0 items-center"
    >
      {member.job && tone === 'running' ? (
        // the creating page answers a trust prompt and shows each step
        <Link
          to="/{-$locale}/console/sessions/$id"
          params={{
            locale: locale === 'en' ? undefined : locale,
            id: jobSessionId(member.job),
          }}
          className={cn('list-row', box)}
        >
          {body}
        </Link>
      ) : (
        <div className={box}>{body}</div>
      )}
      {tone === 'error' ? (
        <span className="flex shrink-0 gap-1 pr-2">
          {member.stage === 'failed' ? (
            <Button
              variant="ghost"
              size="sm"
              type="button"
              disabled={busy || !approved}
              aria-label={t`Start ${title} again`}
              onClick={() => run('retry')}
            >
              {t`Retry`}
            </Button>
          ) : null}
          <Button
            variant="ghost"
            size="sm"
            type="button"
            disabled={busy || !approved}
            aria-label={t`Remove ${title} from the group`}
            onClick={() => run('drop')}
          >
            {t`Remove`}
          </Button>
        </span>
      ) : null}
    </div>
  )
}

/** groups whose sessions are all still to come: above the list, like a
 *  single session being created */
export function StartingGroups({ groups }: { groups: Array<SpawnGroup> }) {
  if (!groups.length) return null
  return (
    <>
      {groups.map((group) => (
        <section
          key={group.id}
          data-testid="starting-group"
          aria-label={group.name}
          className="border-b border-brand-edge bg-brand-surface"
        >
          <h3 className="flex min-h-8 items-center gap-1.5 px-3 py-1.5 text-caption leading-5 font-medium text-brand-muted">
            <GitFork
              size={12}
              className="shrink-0 text-brand-label"
              aria-hidden
            />
            <span className="min-w-0 flex-1 truncate">{group.name}</span>
            <span className="shrink-0 text-meta text-brand-label tabular-nums">
              {group.pending.length}
            </span>
          </h3>
          {group.pending.map((member) => (
            <PendingMemberRow
              key={member.key}
              group={group.id}
              member={member}
            />
          ))}
        </section>
      ))}
    </>
  )
}
