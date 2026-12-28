import { useLingui } from '@lingui/react/macro'
import {
  keepPreviousData,
  useInfiniteQuery,
  useQuery,
} from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'

import { Sheet } from '#/components/ui/sheet'
import { trace } from '#/lib/client-trace'
import { GLOBAL_TOAST } from '#/lib/page-toasts'
import { hostRead } from '#/lib/runtime-client'
import { useIsWidePhoneFirst } from '#/lib/use-media'

import { useOpenResult } from './session-global-search-open'
import { GlobalSearchPreview } from './session-global-search-preview'
import { GlobalSearchResults } from './session-global-search-results'
import type {
  SearchDetail,
  SearchRecent,
  SearchReply,
} from './session-global-search-types'
import {
  askAgent,
  askFor,
  onAskSettled,
  readAnswer,
  rememberSearch,
  resumeAsks,
  sameQuestion,
  useSearchRecents,
} from './session-search-store'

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

/**
 * The keyword search as you type. The last results stay on screen until the
 * next ones land, so the list never empties between two letters (2026-12-28:
 * the skeleton in between made the dialog jump on every key).
 */
function useKeywordSearch(q: string, enabled: boolean) {
  const search = useInfiniteQuery({
    queryKey: ['remote', 'session.search', q],
    enabled,
    initialPageParam: 0,
    queryFn: async ({ pageParam }) => ({
      ...((await hostRead('session.search', {
        q,
        offset: pageParam,
        limit: 40,
      })) as SearchReply),
      q,
    }),
    getNextPageParam: (last, pages) => {
      const shown = pages.reduce((count, page) => count + page.items.length, 0)
      return shown < last.total ? shown : undefined
    },
    refetchInterval: (queryState) =>
      queryState.state.data?.pages[0]?.indexing ? 1000 : false,
    placeholderData: keepPreviousData,
    staleTime: 3000,
    // a query typed again shows its rows at once and refreshes under them;
    // half-typed words are not kept for a week
    gcTime: 30 * 60_000,
  })
  const first = search.data?.pages[0]
  return {
    shownQuery: first?.q ?? q,
    items: search.data?.pages.flatMap((page) => page.items) ?? [],
    total: first?.total ?? 0,
    indexing: first?.indexing ?? false,
    partial: first?.partial ?? false,
    pending: search.isPending,
    error: search.isError ? search.error.message : undefined,
    more: search.hasNextPage,
    loadingMore: search.isFetchingNextPage || search.isPlaceholderData,
    onMore: () => void search.fetchNextPage(),
  }
}

/** An agent search that ends with its answer out of sight says so. */
function useAskNotice(
  watching: (q: string) => boolean,
  show: (ask: SearchRecent) => void,
) {
  const { t } = useLingui()
  const notice = (ask: SearchRecent) => {
    if (watching(ask.q)) return
    const { q, n } = ask
    trace('session-search-ask', { stage: 'notify', outcome: ask.stage, n })
    toast(
      ask.stage === 'done'
        ? t`The agent found ${n} for “${q}”`
        : t`The agent search for “${q}” failed`,
      {
        id: 'session-search-ask',
        className: GLOBAL_TOAST,
        duration: 10_000,
        action: { label: t`View`, onClick: () => show(ask) },
      },
    )
  }
  const latest = useRef(notice)
  useEffect(() => {
    latest.current = notice
  })
  useEffect(() => {
    const off = onAskSettled((ask) => latest.current(ask))
    resumeAsks()
    return off
  }, [])
}

export function GlobalSessionSearch() {
  const { t } = useLingui()
  const wide = useIsWidePhoneFirst()
  const input = useRef<HTMLInputElement>(null)
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [composing, setComposing] = useState(false)
  const [debounced, setDebounced] = useState('')
  const [selected, setSelected] = useState<string | null>(null)
  /** the question whose agent answer is shown in place of keyword results */
  const [viewing, setViewing] = useState<string | null>(null)
  const recents = useSearchRecents()
  const { go, opening, error, clearError } = useOpenResult(() => setOpen(false))

  const viewAsk = (ask: SearchRecent) => {
    setSelected(null)
    clearError()
    setQuery(ask.q)
    setViewing(ask.q)
    readAnswer(ask)
    setOpen(true)
  }
  const startAsk = (fresh = false) => {
    const q = query.trim()
    if (!q) return
    setViewing(q)
    askAgent(q, fresh)
  }

  useSessionSearchShortcut()
  useAskNotice(
    // in the sheet, the row under the box tells (AskRow)
    () => open,
    viewAsk,
  )
  useEffect(() => {
    const show = () => {
      setSelected(null)
      setOpen(true)
    }
    window.addEventListener('wezdeck:session-search', show)
    return () => window.removeEventListener('wezdeck:session-search', show)
  }, [])
  useEffect(() => {
    // the letters of an unfinished pinyin word are not a search
    if (composing) return
    const timer = setTimeout(() => setDebounced(query.trim()), 180)
    return () => clearTimeout(timer)
  }, [query, composing])
  useEffect(() => {
    if (!open || selected) return
    const frame = requestAnimationFrame(() => input.current?.focus())
    return () => cancelAnimationFrame(frame)
  }, [open, selected])

  const search = useKeywordSearch(debounced, open && !selected)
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

  return (
    <Sheet
      open={open}
      onOpenChange={setOpen}
      onBack={
        selected
          ? () => {
              setSelected(null)
              clearError()
            }
          : undefined
      }
      title={selected ? t`Conversation` : t`Search sessions`}
      fullscreen={!wide}
      // one height whatever it lists: a centred dialog sized by its results
      // moved under the cursor with every key
      className="md:h-[min(85dvh,46rem)] md:max-w-3xl"
      panes
      testId="global-session-search"
      write
    >
      {selected ? (
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain [scrollbar-gutter:stable]">
          <GlobalSearchPreview
            item={detail.data}
            pending={detail.isPending}
            loadError={detail.isError ? detail.error.message : undefined}
            actionError={error}
            opening={opening}
            onOpen={(item, fork) => void go(item, fork)}
          />
        </div>
      ) : (
        <GlobalSearchResults
          query={query}
          onQuery={(value) => {
            setQuery(value)
            // typing on goes back to keywords; the agent keeps looking
            if (viewing && !sameQuestion(value, viewing)) setViewing(null)
          }}
          onComposing={setComposing}
          inputRef={input}
          search={search}
          onSelect={(key, rank) => {
            if (viewing) trace('session-search-ask', { stage: 'pick', rank })
            else rememberSearch(query)
            setSelected(key)
          }}
          recents={recents}
          onRecent={(recent) => {
            trace('session-search-recent', { kind: recent.kind })
            if (recent.kind === 'agent') viewAsk(recent)
            else {
              setQuery(recent.q)
              setDebounced(recent.q)
              input.current?.focus()
            }
          }}
          viewing={viewing ? askFor(recents, viewing) : undefined}
          onAsk={startAsk}
          onView={viewAsk}
          onLeaveAsk={() => {
            setViewing(null)
            input.current?.focus()
          }}
        />
      )}
    </Sheet>
  )
}
