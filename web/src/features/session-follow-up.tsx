import { useLingui } from '@lingui/react/macro'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Pencil } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'

import { Button } from '#/components/ui/button'
import { SectionHeading } from '#/components/ui/section-heading'
import { Sheet } from '#/components/ui/sheet'
import { Textarea } from '#/components/ui/textarea'
import { trace } from '#/lib/client-trace'
import { hostWrite } from '#/lib/runtime-client'
import type { SessionCard } from './session-card'
import type { SessionsReply } from './session-delete-state'

const action = 'session.follow_up.update'
const sessionsKey = ['remote', 'sessions']

function FollowUpEditor({
  row,
  onClose,
}: {
  row: SessionCard
  onClose: () => void
}) {
  const { t } = useLingui()
  const client = useQueryClient()
  const [draft, setDraft] = useState(row.follow_up ?? '')
  const mutation = useMutation({
    mutationFn: (followUp: string) =>
      hostWrite(action, { id: row.id, follow_up: followUp }) as Promise<{
        id: string
        follow_up: string
      }>,
    onSuccess: (reply) => {
      client.setQueryData<SessionsReply>(
        sessionsKey,
        (current) =>
          current && {
            ...current,
            sessions: current.sessions.map((session) =>
              session.id === reply.id
                ? { ...session, follow_up: reply.follow_up }
                : session,
            ),
          },
      )
      trace('web-write', { action, id: reply.id, stage: 'host-accepted' })
      onClose()
      void client.invalidateQueries({ queryKey: sessionsKey })
    },
    onError: (error) => {
      trace('web-write', { action, id: row.id, stage: 'failed' })
      toast.error(
        error instanceof Error
          ? error.message
          : t`Could not save follow-up note`,
      )
    },
  })
  return (
    <Sheet
      open
      write
      title={t`Follow-up note`}
      onOpenChange={(open) => {
        if (!open && !mutation.isPending) onClose()
      }}
    >
      <div className="grid gap-3 px-4 pb-4">
        <Textarea
          autoFocus
          aria-label={t`Follow-up note`}
          value={draft}
          maxLength={500}
          rows={5}
          disabled={mutation.isPending}
          placeholder={t`What needs follow-up?`}
          onChange={(event) => setDraft(event.target.value)}
          className="resize-y"
        />
        <div className="flex items-center justify-between gap-2">
          <span className="text-meta text-brand-label tabular-nums">
            {draft.length}/500
          </span>
          <div className="flex gap-2">
            <Button
              type="button"
              variant="plain"
              disabled={mutation.isPending}
              onClick={onClose}
            >{t`Cancel`}</Button>
            <Button
              type="button"
              variant="solid"
              disabled={mutation.isPending}
              onClick={() => mutation.mutate(draft.trim())}
            >{t`Save`}</Button>
          </div>
        </div>
      </div>
    </Sheet>
  )
}

export function SessionFollowUp({
  row,
  canEdit,
}: {
  row?: SessionCard
  canEdit: boolean
}) {
  const { t } = useLingui()
  const [editing, setEditing] = useState(false)
  if (!row || (!canEdit && !row.follow_up)) return null
  return (
    <section className="grid gap-1">
      <SectionHeading className="bg-brand-deck">{t`Follow-up note`}</SectionHeading>
      {canEdit ? (
        <Button
          type="button"
          variant="plain"
          size="none"
          onClick={() => setEditing(true)}
          className="flex min-h-11 w-full items-start gap-2 rounded-control bg-brand-surface px-3 py-2 text-left text-caption text-brand-text hover:bg-brand-soft"
        >
          <span className="min-w-0 flex-1 whitespace-pre-wrap break-words">
            {row.follow_up || t`Add follow-up note`}
          </span>
          <Pencil
            size={16}
            className="mt-0.5 shrink-0 text-brand-muted"
            aria-hidden
          />
        </Button>
      ) : row.follow_up ? (
        <p className="whitespace-pre-wrap break-words px-3 py-2 text-caption text-brand-text">
          {row.follow_up}
        </p>
      ) : null}
      {editing ? (
        <FollowUpEditor row={row} onClose={() => setEditing(false)} />
      ) : null}
    </section>
  )
}
