import { useNavigate } from '@tanstack/react-router'
import { useEffect, useRef } from 'react'

import { lastOpened } from '#/lib/last-opened'
import { useLocale } from '#/lib/locale-context'
import { LAST_SESSION_KEY } from './session-delete-state'

export function useOpenRecentOnSpace(ids: Array<string>) {
  const navigate = useNavigate()
  const { locale } = useLocale()
  const idsRef = useRef(ids)
  idsRef.current = ids
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      if (
        event.key !== ' ' ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        target?.closest('input, textarea, select, [contenteditable="true"]') ||
        !/\/console\/sessions\/?$/.test(window.location.pathname)
      )
        return
      const currentIds = idsRef.current
      if (!currentIds.length) return
      event.preventDefault()
      const recent = lastOpened(LAST_SESSION_KEY)
      const id = currentIds.includes(recent) ? recent : currentIds[0]
      const row = Array.from(
        document.querySelectorAll<HTMLElement>('[data-session]'),
      ).find((element) => element.dataset.session === id)
      row?.scrollIntoView({ block: 'center', behavior: 'smooth' })
      void navigate({
        to: '/{-$locale}/console/sessions/$id',
        params: { locale: locale === 'en' ? undefined : locale, id },
        replace: true,
      })
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [locale, navigate])
}
