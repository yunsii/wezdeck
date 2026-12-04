import { useLingui } from '@lingui/react/macro'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { QueryClient } from '@tanstack/react-query'
import { useNavigate, useRouter } from '@tanstack/react-router'
import { useState } from 'react'
import { toast } from 'sonner'
import { CARRY_TOAST } from '#/lib/page-toasts'

import { Button } from '#/components/ui/button'
import { Sheet } from '#/components/ui/sheet'
import { trace } from '#/lib/client-trace'
import { forgetOpened } from '#/lib/last-opened'
import { useLocale } from '#/lib/locale-context'
import { hostWrite } from '#/lib/runtime-client'
import { detailKey, readDetail } from './session-detail-read'
import {
  LAST_SESSION_KEY,
  hideDeletedSessions,
  nextSessionAfterDelete,
  sessionDeleteKey,
} from './session-delete-state'
import { sessionIdFromPath } from './session-follow'
import type {
  SessionDeleteReply,
  SessionDeleteRequest,
  SessionsReply,
} from './session-delete-state'
import type { SessionCard } from './session-card'

type DeleteTarget = Pick<
  SessionCard,
  'id' | 'title' | 'agent' | 'tmux_pane'
> & {
  readOnly?: boolean
  worktree?: string
}

const sessionsKey = ['remote', 'sessions']

/** Optimistically hide an archived row; returns the snapshot for rollback. */
async function hideSessionRowOptimistically(
  client: QueryClient,
  id: string,
): Promise<SessionsReply | undefined> {
  await client.cancelQueries({ queryKey: sessionsKey })
  const previous = client.getQueryData<SessionsReply>(sessionsKey)
  client.setQueryData<SessionsReply>(
    sessionsKey,
    (data) => data && hideDeletedSessions(data, new Set([id])),
  )
  return previous
}

async function writeSessionDelete({
  id,
  decision,
  expectedHead,
  expectedStatus,
}: SessionDeleteRequest): Promise<SessionDeleteReply> {
  try {
    return (await hostWrite('session.delete', {
      id,
      confirm: true,
      keep_worktree: decision === 'keep' || undefined,
      discard_worktree: decision === 'discard' || undefined,
      expected_head: expectedHead,
      expected_status: expectedStatus,
    })) as SessionDeleteReply
  } finally {
    toast.dismiss(`session-delete:${id}`)
  }
}

/** Where to land after an archive settles; reads the route at settle time. */
function useArchiveNavigation() {
  const { locale } = useLocale()
  const client = useQueryClient()
  const navigate = useNavigate()
  const router = useRouter()
  const nextSession = (session: DeleteTarget) =>
    nextSessionAfterDelete(
      client.getQueryData<SessionsReply>(sessionsKey)?.sessions ?? [],
      session,
    )
  const warmSession = (id: string) =>
    client.prefetchQuery({
      queryKey: detailKey(id),
      queryFn: () => readDetail(client, id),
      staleTime: 10_000,
    })
  const goToSession = (id: string) =>
    void navigate({
      to: '/{-$locale}/console/sessions/$id',
      params: { locale: locale === 'en' ? undefined : locale, id },
    })
  // Decide on the route at settle time, not at ask time: if the user moved to
  // another session while the archive ran, stay there.
  const leaveArchived = ({
    session,
    selected,
  }: {
    session: DeleteTarget
    selected: boolean
  }) => {
    forgetOpened(LAST_SESSION_KEY, session.id)
    if (sessionIdFromPath(router.state.location.pathname) !== session.id) {
      if (selected)
        trace('session-delete', {
          id: session.id,
          event: 'stay',
          reason: 'moved',
        })
      return
    }
    const next = nextSession(session)
    if (next) goToSession(next)
    else
      void navigate({
        to: '/{-$locale}/console/sessions',
        params: { locale: locale === 'en' ? undefined : locale },
        replace: true,
      })
  }
  return { nextSession, warmSession, goToSession, leaveArchived }
}

export function useDeleteSession() {
  const { t } = useLingui()
  const client = useQueryClient()
  const [request, setRequest] = useState<{
    session: DeleteTarget
    selected: boolean
  }>()
  const [open, setOpen] = useState(false)
  const [review, setReview] = useState<SessionDeleteReply | null>(null)
  const { nextSession, warmSession, goToSession, leaveArchived } =
    useArchiveNavigation()
  const mutation = useMutation({
    mutationKey: sessionDeleteKey,
    retry: false,
    mutationFn: writeSessionDelete,
    onMutate: async ({ id, decision }) => {
      setOpen(false)
      toast.loading(decision ? t`Archiving session…` : t`Checking session…`, {
        id: `session-delete:${id}`,
      })
      trace('session-delete', {
        id,
        event: 'apply',
        decision: decision || 'check',
      })
      // The confirmation review already happened: once the user decides, hide
      // the row at 0 ms and restore it if the archive fails.
      if (!decision) return
      return { previous: await hideSessionRowOptimistically(client, id) }
    },
    onSuccess: async (reply, { id, decision }) => {
      if (reply.needs_confirmation) {
        setReview(reply)
        setOpen(true)
        trace('session-delete', { id, event: 'review', reason: reply.reason })
        return
      }
      setOpen(false)
      setReview(null)
      await client.cancelQueries({ queryKey: sessionsKey })
      client.setQueryData<SessionsReply>(
        sessionsKey,
        (data) => data && hideDeletedSessions(data, new Set([id])),
      )
      if (decision === 'discard' && reply.worktree_outcome !== 'removed')
        toast.warning(t`Session archived; the worktree could not be removed.`, {
          className: CARRY_TOAST,
        })
      else toast(t`Session archived`, { className: CARRY_TOAST })
      trace('session-delete', {
        id,
        event: 'settle',
        outcome: reply.worktree_outcome,
        reason: reply.worktree_reason,
      })
      if (request?.session.id === id) leaveArchived(request)
    },
    onError: (error, { id }, context) => {
      if (context?.previous) client.setQueryData(sessionsKey, context.previous)
      setOpen(true)
      setReview(null)
      trace('session-delete', { id, event: 'rollback', error: error.message })
      toast.error(error.message, {
        action: { label: t`Open session`, onClick: () => goToSession(id) },
      })
    },
    onSettled: () => {
      void client.invalidateQueries({ queryKey: sessionsKey })
    },
  })
  const confirm = () => {
    if (!request || !open || mutation.isPending) return
    const { session } = request
    if (
      client.isMutating({
        mutationKey: sessionDeleteKey,
        predicate: (pending) =>
          (pending.state.variables as SessionDeleteRequest).id === session.id,
      })
    )
      return
    mutation.mutate({ id: session.id })
  }
  const decide = (decision: 'keep' | 'discard') => {
    if (!request || !review || mutation.isPending) return
    if (decision === 'discard' && review.can_discard === false) return
    mutation.mutate({
      id: request.session.id,
      decision,
      expectedHead: review.expected_head,
      expectedStatus: review.expected_status,
    })
  }
  const title = request?.session.title || request?.session.agent || ''
  const action = t`Archive session`
  return {
    ask: (session: DeleteTarget, selected: boolean) => {
      setRequest({ session, selected })
      setReview(null)
      setOpen(true)
      const next = selected && nextSession(session)
      if (next) void warmSession(next)
    },
    confirmation: request ? (
      <Sheet
        open={open}
        write
        title={review ? t`Remove worktree?` : action}
        testId={review ? 'session-discard-confirm' : 'session-delete-confirm'}
        onOpenChange={(next) => {
          if (!next && !mutation.isPending) setOpen(false)
        }}
      >
        <div className="grid gap-4 px-4">
          {review ? (
            <>
              <p className="text-body text-brand-muted">
                {review.can_discard === false
                  ? t`The worktree could not be checked. Archive the session and keep the worktree.`
                  : review.reason === 'dirty'
                    ? t`This worktree has local changes. Removing it discards uncommitted and ignored files. The branch and conversation transcript remain.`
                    : review.reason === 'undelivered'
                      ? t`This worktree has commits not confirmed on the main branch. Removing the checkout keeps the branch and conversation transcript.`
                      : t`The worktree could not be confirmed as delivered. Removing it keeps the branch and conversation transcript.`}
              </p>
              <p className="break-all text-caption text-brand-label">
                {review.worktree}
              </p>
            </>
          ) : (
            <p className="text-body text-brand-muted">
              {request.session.tmux_pane
                ? t`Archive “${title}”? This closes its Agent pane. An eligible, delivered session worktree is removed automatically. If it has local changes, you may be asked whether to keep it. The conversation remains searchable for up to 30 days.`
                : t`Archive “${title}”? This removes it from the session list. The conversation remains searchable for up to 30 days while its transcript exists.`}
            </p>
          )}
          <div
            aria-busy={mutation.isPending}
            className="flex flex-col-reverse gap-2.5 md:flex-row md:justify-end"
          >
            <Button
              type="button"
              variant="key"
              size="md"
              className="inline-flex w-full items-center justify-center px-4 font-medium md:w-auto"
              disabled={mutation.isPending}
              onClick={() => setOpen(false)}
            >
              {t`Cancel`}
            </Button>
            {review ? (
              <>
                <Button
                  type="button"
                  variant="key"
                  size="md"
                  className="inline-flex w-full items-center justify-center px-4 font-medium md:w-auto"
                  disabled={mutation.isPending}
                  onClick={() => decide('keep')}
                >
                  {t`Keep worktree`}
                </Button>
                {review.can_discard === false ? null : (
                  <Button
                    type="button"
                    variant="solid"
                    size="md"
                    className="inline-flex w-full items-center justify-center bg-brand-error px-4 text-on-error md:w-auto"
                    disabled={mutation.isPending}
                    onClick={() => decide('discard')}
                  >
                    {t`Remove worktree`}
                  </Button>
                )}
              </>
            ) : (
              <Button
                type="button"
                variant="solid"
                size="md"
                className="inline-flex w-full items-center justify-center bg-brand-error px-4 text-on-error md:w-auto"
                disabled={mutation.isPending}
                onClick={confirm}
              >
                {action}
              </Button>
            )}
          </div>
        </div>
      </Sheet>
    ) : null,
  }
}
