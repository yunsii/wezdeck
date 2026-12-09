// `@` suggestions from the host's Lark contacts (contrib/plugins/lark-contacts):
// the host's own list of people seen before at once, then the search.
import { useEffect, useState } from 'react'

import { hostRead } from '#/lib/runtime-client'

export type ContactCandidate = {
  name: string
  default_name?: string
  department?: string
  email?: string
}

export function useContactSuggest(
  webMode: boolean,
  webQuery: string,
  sampleContacts: Array<ContactCandidate> | undefined,
) {
  const [state, setContactState] = useState<{
    query: string
    items: Array<ContactCandidate>
    error?: boolean
    /** people the host saw before, shown at once; the search is still out */
    local?: boolean
  }>({ query: '', items: [] })
  useEffect(() => {
    const search = webMode ? webQuery : ''
    if (search.length < 2 || sampleContacts) return
    let live = true
    let searched = false
    // the host's own list first (no lark-cli call, a few ms): a search
    // takes 1–3 s (2026-12-09)
    void hostRead('contact.suggest', {
      query: search,
      locale: 'en_us',
      local: true,
    })
      .then((response) => {
        const result = response as { items?: Array<ContactCandidate> }
        if (live && !searched && result.items?.length)
          setContactState({ query: search, items: result.items, local: true })
      })
      .catch(() => undefined)
    const timer = setTimeout(() => {
      void hostRead('contact.suggest', { query: search, locale: 'en_us' })
        .then((response) => {
          searched = true
          if (!live) return
          const result = response as {
            items?: Array<ContactCandidate>
          }
          setContactState({ query: search, items: result.items ?? [] })
        })
        .catch(() => {
          searched = true
          if (live)
            setContactState((now) =>
              now.query === search && now.local
                ? { ...now, local: false }
                : { query: search, items: [], error: true },
            )
        })
    }, 250)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [webMode, webQuery, sampleContacts])
  return state
}
