// `@` suggestions from the host's Lark contacts (contrib/plugins/lark-contacts):
// the host's own list of people seen before at once, then the search.
import { useEffect, useState } from 'react'

import { trace } from '#/lib/client-trace'
import { hostRead } from '#/lib/runtime-client'

export type ContactCandidate = {
  name: string
  default_name?: string
  department?: string
  email?: string
}

// The page's own answers, so a query typed again (backspace, the same name a
// second time) shows at once with no relay round trip; the host keeps the
// longer-lived cache on disk (internal/contact/store.go).
const PAGE_CACHE_TTL = 10 * 60_000
const PAGE_CACHE_MAX = 200
const pageCache = new Map<
  string,
  { at: number; items: Array<ContactCandidate> }
>()

function cached(query: string) {
  const hit = pageCache.get(query.toLowerCase())
  return hit && Date.now() - hit.at < PAGE_CACHE_TTL ? hit.items : undefined
}

function remember(query: string, items: Array<ContactCandidate>) {
  const key = query.toLowerCase()
  pageCache.delete(key)
  pageCache.set(key, { at: Date.now(), items })
  if (pageCache.size > PAGE_CACHE_MAX)
    pageCache.delete(pageCache.keys().next().value as string)
}

/** tests only */
export function clearContactPageCache() {
  pageCache.clear()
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
    const hit = cached(search)
    if (hit) {
      setContactState({ query: search, items: hit })
      trace('contact-suggest', { via: 'page-cache', n: hit.length })
      return
    }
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
          const result = response as {
            items?: Array<ContactCandidate>
          }
          // kept even when the user typed on: the next time this query comes
          remember(search, result.items ?? [])
          if (!live) return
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
