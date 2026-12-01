import { useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { useEffect, useState } from 'react'

import { trace } from '#/lib/client-trace'
import { forgetOpened } from '#/lib/last-opened'
import { startedNewConversationRecently } from './session-follow'
import { useLocale } from '#/lib/locale-context'
import {
  LAST_SESSION_KEY,
  hideDeletedSessions,
  markSessionMissing,
} from './session-delete-state'
import type { SessionsReply } from './session-delete-state'

export function useLeaveMissingSession(id: string, gone: boolean) {
  const { locale } = useLocale()
  const navigate = useNavigate()
  const client = useQueryClient()
  const [pendingExpired, setPendingExpired] = useState('')
  // A pending id, or a session whose next chat this page just started
  // (session-identity.md: the URL stays while the chat changes), may be
  // missing until the new chat is listed.
  const graced = id.startsWith('pending-') || startedNewConversationRecently(id)
  useEffect(() => {
    if (!gone || !graced) return
    trace('session-missing-leave', { id, skipped: 'pending-grace' })
    const timer = window.setTimeout(() => setPendingExpired(id), 30_000)
    return () => window.clearTimeout(timer)
  }, [gone, id, graced])
  useEffect(() => {
    if (!gone || (graced && pendingExpired !== id)) return
    // Evict before leaving so wide-split default selection cannot bounce back
    // to the same missing id in a replaceState loop.
    markSessionMissing(id)
    forgetOpened(LAST_SESSION_KEY, id)
    client.setQueryData<SessionsReply>(
      ['remote', 'sessions'],
      (data) => data && hideDeletedSessions(data, new Set([id])),
    )
    void client.invalidateQueries({ queryKey: ['remote', 'sessions'] })
    trace('session-missing-leave', { id })
    void navigate({
      to: '/{-$locale}/console/sessions',
      params: { locale: locale === 'en' ? undefined : locale },
      replace: true,
    })
  }, [gone, id, pendingExpired, client, locale, navigate])
}
