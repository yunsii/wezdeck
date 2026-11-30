import { useLingui } from '@lingui/react/macro'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { useState } from 'react'
import { toast } from 'sonner'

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
import type {
  SessionDeleteReply,
  SessionDeleteRequest,
  SessionsReply,
} from './session-delete-state'
import type { SessionCard } from './session-card'

type DeleteTarget = Pick<SessionCard, 'id' | 'title' | 'agent'> & {
  readOnly?: boolean
  worktree?: string
}

const sessionsKey = ['remote', 'sessions']

export function useDeleteSession() {
  const { t } = useLingui()
  const { locale } = useLocale()
  const client = useQueryClient()
  const navigate = useNavigate()
  const [request, setRequest] = useState<{
    session: DeleteTarget
    selected: boolean
    options?: { force?: boolean; reviewReason?: 'dirty' | 'undelivered' }
  }>()
  const [open, setOpen] = useState(false)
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
  const mutation = useMutation({
    mutationKey: sessionDeleteKey,
    retry: false,
    mutationFn: async ({ id, force }: SessionDeleteRequest) =>
      (await hostWrite('session.delete', {
        id,
        confirm: true,
        ...(force ? { force: true } : {}),
      })) as SessionDeleteReply,
    onMutate: ({ id }) => {
      setOpen(false)
      trace('session-delete', { id, event: 'apply' })
    },
    onSuccess: async (
      { worktree_outcome: outcome, review_reason: reason },
      { id },
    ) => {
      if (outcome === 'review_required') {
        setRequest((current) =>
          current?.session.id === id
            ? { ...current, options: { force: true, reviewReason: reason } }
            : current,
        )
        setOpen(true)
        trace('session-delete', { id, event: 'rollback', reason })
        return
      }
      await client.cancelQueries({ queryKey: sessionsKey })
      client.setQueryData<SessionsReply>(
        sessionsKey,
        (data) => data && hideDeletedSessions(data, new Set([id])),
      )
      const messages: Record<string, string> = {
        removed: t`Session deleted and worktree removed`,
        dirty: t`Session deleted. The worktree has local changes.`,
        in_use: t`Session deleted. Another process is using the worktree.`,
        retained: t`Session deleted. The worktree could not be removed.`,
        undelivered: t`Session deleted. The worktree has changes outside the default branch.`,
      }
      toast(messages[outcome] ?? t`Session deleted`)
      trace('session-delete', { id, event: 'settle', outcome })
      if (request?.session.id === id) {
        forgetOpened(LAST_SESSION_KEY, id)
        if (request.selected) {
          const next = nextSession(request.session)
          if (next) goToSession(next)
          else
            void navigate({
              to: '/{-$locale}/console/sessions',
              params: { locale: locale === 'en' ? undefined : locale },
              replace: true,
            })
        }
      }
    },
    onError: (error, { id }) => {
      setOpen(true)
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
    const { session, options } = request
    if (
      client.isMutating({
        mutationKey: sessionDeleteKey,
        predicate: (pending) =>
          (pending.state.variables as SessionDeleteRequest).id === session.id,
      })
    )
      return
    mutation.mutate({ id: session.id, force: options?.force })
  }
  const title = request?.session.title || request?.session.agent || ''
  const force = request?.options?.force
  const reviewReason = request?.options?.reviewReason
  const action = force
    ? t`Force delete session and worktree`
    : t`Delete session`
  return {
    ask: (
      session: DeleteTarget,
      selected: boolean,
      options?: { force?: boolean },
    ) => {
      setRequest({ session, selected, options })
      setOpen(true)
      const next = selected && nextSession(session)
      if (next) void warmSession(next)
    },
    confirmation: request ? (
      <Sheet
        open={open}
        write
        title={action}
        testId="session-delete-confirm"
        onOpenChange={(next) => {
          if (!next && !mutation.isPending) setOpen(false)
        }}
      >
        <div className="grid gap-4 px-4">
          <p className="text-body text-brand-muted">
            {force
              ? reviewReason === 'undelivered'
                ? t`“${title}” has commits not confirmed on the default branch. Delete the session and worktree anyway? Those commits stay on the local branch, and the conversation history is kept.`
                : t`Delete “${title}” and its worktree anyway? Uncommitted changes and local files will be lost. Commits remain on the local branch; the conversation history is kept.`
              : request.session.readOnly
                ? t`Delete “${title}”? The conversation history is kept.`
                : t`Delete “${title}”? This stops its agent and removes an unused worktree when its changes are delivered. The conversation history is kept.`}
          </p>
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
            <Button
              type="button"
              variant="solid"
              size="md"
              className="inline-flex w-full items-center justify-center bg-brand-error px-4 text-white md:w-auto"
              disabled={mutation.isPending}
              onClick={confirm}
            >
              {action}
            </Button>
          </div>
        </div>
      </Sheet>
    ) : null,
  }
}
