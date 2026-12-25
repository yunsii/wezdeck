import { useLingui } from '@lingui/react/macro'
import {
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { useEffect, useRef, useState } from 'react'

import { Sheet } from '#/components/ui/sheet'
import { trace } from '#/lib/client-trace'
import { useLocale } from '#/lib/locale-context'
import { hostRead, hostWrite } from '#/lib/runtime-client'
import { useIsWidePhoneFirst } from '#/lib/use-media'

import { prefetchSession } from './console-sessions'
import { GlobalSearchPreview } from './session-global-search-preview'
import { GlobalSearchResults } from './session-global-search-results'
import { useSessionAsk } from './session-global-search-ask'
import type { SearchDetail, SearchReply } from './session-global-search-types'
import { sessionIdFor } from '#/lib/session-ids'

export function openGlobalSessionSearch() {
  window.dispatchEvent(new Event('wezdeck:session-search'))
}

function useSessionSearchShortcut() {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        !location.pathname.includes('/console/sessions')
      )
        return
      if (
        event.target instanceof HTMLElement &&
        event.target.closest(
          'input, textarea, select, [contenteditable="true"]',
        )
      )
        return
      if (
        (event.key === '/' &&
          !event.altKey &&
          !event.ctrlKey &&
          !event.metaKey) ||
        (event.altKey &&
          event.code === 'Slash' &&
          !event.ctrlKey &&
          !event.metaKey)
      ) {
        event.preventDefault()
        openGlobalSessionSearch()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
}

export function GlobalSessionSearch() {
  const { t } = useLingui()
  const { locale } = useLocale()
  const navigate = useNavigate()
  const client = useQueryClient()
  const wide = useIsWidePhoneFirst()
  const input = useRef<HTMLInputElement>(null)
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [debounced, setDebounced] = useState('')
  const [selected, setSelected] = useState<string | null>(null)
  const [opening, setOpening] = useState(false)
  const [error, setError] = useState('')
  const { ask, start: startAsk, clear: clearAsk } = useSessionAsk()

  useSessionSearchShortcut()
  useEffect(() => {
    const show = () => {
      setSelected(null)
      setError('')
      setOpen(true)
    }
    window.addEventListener('wezdeck:session-search', show)
    return () => window.removeEventListener('wezdeck:session-search', show)
  }, [])
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(query.trim()), 180)
    return () => clearTimeout(timer)
  }, [query])
  useEffect(() => {
    if (!open || selected) return
    const frame = requestAnimationFrame(() => input.current?.focus())
    return () => cancelAnimationFrame(frame)
  }, [open, selected])

  const search = useInfiniteQuery({
    queryKey: ['remote', 'session.search', debounced],
    enabled: open && !selected,
    initialPageParam: 0,
    queryFn: ({ pageParam }) =>
      hostRead('session.search', {
        q: debounced,
        offset: pageParam,
        limit: 40,
      }) as Promise<SearchReply>,
    getNextPageParam: (last, pages) => {
      const shown = pages.reduce((count, page) => count + page.items.length, 0)
      return shown < last.total ? shown : undefined
    },
    refetchInterval: (queryState) =>
      queryState.state.data?.pages[0]?.indexing ? 1000 : false,
    staleTime: 3000,
  })
  const items = search.data?.pages.flatMap((page) => page.items) ?? []
  const total = search.data?.pages[0]?.total ?? 0
  const indexing = search.data?.pages[0]?.indexing ?? false
  const partial = search.data?.pages[0]?.partial ?? false
  const querySettled = query.trim() === debounced
  const detail = useQuery({
    queryKey: ['remote', 'session.search.detail', selected],
    enabled: open && Boolean(selected),
    queryFn: async () =>
      (
        (await hostRead('session.search.detail', { key: selected })) as {
          item: SearchDetail
        }
      ).item,
  })

  const go = async (item: SearchDetail, fork = false) => {
    if (opening) return
    // one result per WezDeck session: land on its page, not on the chat
    let target = item.session || sessionIdFor(item.id)
    const isTarget = (id?: string) =>
      Boolean(id) && sessionIdFor(id) === sessionIdFor(target)
    setOpening(true)
    setError('')
    try {
      if (!item.open || fork) {
        const reply = (await hostWrite('session.open', {
          key: item.key,
          ...(fork ? { fork } : {}),
        })) as {
          session_id?: string
          job?: string
        }
        if (
          fork ||
          (!isTarget(reply.session_id) && reply.session_id !== item.id)
        ) {
          if (!reply.job)
            throw new Error(t`The requested conversation did not start`)
          const deadline = Date.now() + (fork ? 90_000 : 35_000)
          for (;;) {
            const status = (await hostRead('session.open.job', {
              job: reply.job,
            })) as {
              job: { stage: string; session_id?: string; error?: string }
            }
            if (fork && status.job.stage === 'done' && status.job.session_id) {
              target = status.job.session_id
              break
            }
            if (
              status.job.stage === 'done' &&
              (isTarget(status.job.session_id) ||
                status.job.session_id === item.id)
            )
              break
            if (status.job.stage === 'failed')
              throw new Error(
                status.job.error || t`The requested conversation did not start`,
              )
            if (Date.now() >= deadline)
              throw new Error(t`Conversation startup is still in progress`)
            await new Promise((resolve) => setTimeout(resolve, 500))
          }
        }
      }
      await Promise.race([
        prefetchSession(client, target),
        new Promise((resolve) => setTimeout(resolve, 1000)),
      ])
      void client.invalidateQueries({ queryKey: ['remote', 'sessions'] })
      await navigate({
        to: '/{-$locale}/console/sessions/$id',
        params: { locale: locale === 'en' ? undefined : locale, id: target },
      })
      setOpen(false)
    } catch (cause) {
      setError((cause as Error).message)
    } finally {
      setOpening(false)
    }
  }

  return (
    <Sheet
      open={open}
      onOpenChange={setOpen}
      onBack={
        selected
          ? () => {
              setSelected(null)
              setError('')
            }
          : undefined
      }
      title={selected ? t`Conversation` : t`Search sessions`}
      fullscreen={!wide}
      className="md:max-w-3xl"
      testId="global-session-search"
      write
    >
      {selected ? (
        <GlobalSearchPreview
          item={detail.data}
          pending={detail.isPending}
          loadError={detail.isError ? detail.error.message : undefined}
          actionError={error}
          opening={opening}
          onOpen={(item, fork) => void go(item, fork)}
        />
      ) : (
        <GlobalSearchResults
          query={query}
          onQuery={(value) => {
            setQuery(value)
            // a new question leaves the agent's answer to the old one
            if (ask && value.trim() !== ask.q) clearAsk()
          }}
          inputRef={input}
          items={querySettled ? items : []}
          total={querySettled ? total : 0}
          indexing={querySettled && indexing}
          pending={!querySettled || search.isPending}
          error={
            querySettled && search.isError ? search.error.message : undefined
          }
          more={Boolean(search.hasNextPage)}
          loadingMore={search.isFetchingNextPage}
          onMore={() => void search.fetchNextPage()}
          onSelect={(key, rank) => {
            if (ask) trace('session-search-ask', { stage: 'pick', rank })
            setSelected(key)
          }}
          partial={querySettled && partial}
          ask={ask}
          onAsk={() => void startAsk(query.trim())}
          onLeaveAsk={clearAsk}
        />
      )}
    </Sheet>
  )
}
