// 我的 sub-pages that lay a list beside a detail (交互调试, 智能体): the open
// item is the URL hash, through the router (docs/web-pwa.md "Back"). On a
// phone or tablet opening one pushes a history entry, so the system back
// returns to the list; on a wide split a pick (click, j / k) replaces it,
// so walking the list leaves no trail. The page header's back pops that
// pushed entry instead of replacing it: a replace left the list twice in
// history, one dead back press.
import { useLocation, useNavigate, useRouter } from '@tanstack/react-router'
import { useEffect, useState } from 'react'

import { trace } from '#/lib/client-trace'
import { useLocale } from '#/lib/locale-context'

type ListPage = 'interactions' | 'agents'

/** set on the entry a phone pick pushed: the header back may pop it */
const PICKED = '__wdPicked'

export function useMeSelection(page: ListPage, wide: boolean) {
  const navigate = useNavigate()
  const { locale } = useLocale()
  const hash = useLocation({ select: (location) => location.hash })
  const [mounted, setMounted] = useState(false)
  useEffect(() => {
    setMounted(true)
  }, [])
  // SSR cannot see the URL hash; apply it only after the first render
  const selected = mounted && hash ? decodeURIComponent(hash) : null
  const pick = (id: string) =>
    void navigate({
      to: '/{-$locale}/console/me/$page',
      params: { locale: locale === 'en' ? undefined : locale, page },
      hash: id,
      replace: wide,
      state: wide
        ? undefined
        : (prev: Record<string, unknown>) => ({ ...prev, [PICKED]: true }),
    } as never)
  return { selected, pick }
}

/**
 * The 我的 header's back: an open item returns to its list (popping the
 * entry its pick pushed, else replacing the hash away); no item → `leave`.
 */
export function useMeSelectionBack(page: ListPage | null, leave: () => void) {
  const router = useRouter()
  const navigate = useNavigate()
  const { locale } = useLocale()
  const hash = useLocation({ select: (location) => location.hash })
  if (!page || !hash) return leave
  return () => {
    const pushed = Boolean(
      (router.history.location.state as unknown as Record<string, unknown>)[
        PICKED
      ],
    )
    trace('nav-parent', { from: `${page}#${hash}`, to: page, pop: pushed })
    if (pushed) {
      router.history.back()
      return
    }
    void navigate({
      to: '/{-$locale}/console/me/$page',
      params: { locale: locale === 'en' ? undefined : locale, page },
      hash: '',
      replace: true,
    })
  }
}
