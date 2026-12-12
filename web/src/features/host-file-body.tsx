// Body renderers for `FileViewerSheet`: full-height loading skeleton,
// Shiki-highlighted code view with `#L10-L20` scrolling, and responsive
// document Markdown view with mobile collapsible TOC & sticky desktop TOC rail.
import { useLingui } from '@lingui/react/macro'
import { List } from 'lucide-react'
import { useMemo, useRef } from 'react'

import { Button } from '#/components/ui/button'
import { Disclosure } from '#/components/ui/disclosure'
import { Skeleton, SkeletonGroup } from '#/components/ui/skeleton'
import { langOf } from '#/lib/highlight'
import { extractMarkdownHeadings } from '#/lib/host-file-link'
import type { MarkdownHeading } from '#/lib/host-file-link'
import { cn } from '#/lib/utils'
import { ChatMarkdown } from './chat-markdown'
import { CodeLines } from './code-lines'
import type { CodeRow } from './code-lines'

export function FileLoadingSkeleton({ isCode = false }: { isCode?: boolean }) {
  const { t } = useLingui()
  return (
    <div
      data-testid="host-file-loading"
      role="status"
      aria-live="polite"
      aria-label={t`Loading…`}
      className={cn(
        'mx-auto w-full min-w-0 px-3 py-4 sm:px-6 md:py-6',
        isCode ? 'max-w-6xl' : 'max-w-4xl',
      )}
    >
      <div className="rounded-panel border border-brand-edge/70 bg-brand-surface px-4 py-5 sm:px-7 sm:py-7 md:px-9 md:py-8">
        <SkeletonGroup className="flex flex-col gap-5">
          <div className="border-b border-brand-edge pb-4">
            <Skeleton className="h-7 w-2/3 rounded-control" />
          </div>
          <div className="grid gap-2.5">
            <Skeleton className="h-4 w-full rounded" />
            <Skeleton className="h-4 w-11/12 rounded" />
            <Skeleton className="h-4 w-4/5 rounded" />
          </div>
          <Skeleton className="h-44 w-full rounded-card" />
          <div className="grid gap-2.5">
            <Skeleton className="h-5 w-1/3 rounded-control" />
            <Skeleton className="h-4 w-full rounded" />
            <Skeleton className="h-4 w-10/12 rounded" />
            <Skeleton className="h-4 w-3/4 rounded" />
          </div>
          <div className="grid gap-2.5 pt-2">
            <Skeleton className="h-4 w-full rounded" />
            <Skeleton className="h-4 w-5/6 rounded" />
          </div>
        </SkeletonGroup>
      </div>
    </div>
  )
}

export function CodeFileBody({
  content,
  path,
  reviewPath,
  langHint,
  lineStart,
  lineEnd,
}: {
  content: string
  path: string
  /** the path a review comment names (the repo-relative one when known) */
  reviewPath?: string
  langHint?: string
  lineStart?: number
  lineEnd?: number
}) {
  const rows = useMemo(
    () =>
      content
        .split('\n')
        .map((text, i): CodeRow => ({ kind: 'ctx', text, no: i + 1 })),
    [content],
  )
  const highlight = useMemo(
    () =>
      lineStart
        ? { start: lineStart, end: Math.max(lineStart, lineEnd ?? lineStart) }
        : undefined,
    [lineStart, lineEnd],
  )
  return (
    <div className="mx-auto w-full max-w-6xl min-w-0 px-3 py-4 sm:px-6 md:py-6">
      <CodeLines
        rows={rows}
        lang={langHint || langOf(path)}
        variant="file"
        highlight={highlight}
        review={{ path: reviewPath ?? path, kind: 'file' }}
        testId="host-file-code"
        className="overflow-x-auto rounded-panel border border-brand-edge bg-brand-surface py-3 leading-relaxed"
      />
    </div>
  )
}

function TocList({
  headings,
  onJump,
}: {
  headings: Array<MarkdownHeading>
  onJump: (text: string) => void
}) {
  return (
    <ul className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-0.5">
      {headings.map((h) => (
        <li key={`${h.index}-${h.text}`} className="min-w-0">
          <Button
            variant="plain"
            size="none"
            type="button"
            onClick={() => onJump(h.text)}
            className={cn(
              'block w-full truncate rounded-control px-2 py-1.5 text-left text-caption text-brand-muted hover:bg-brand-soft hover:text-brand-text',
              h.level === 3 && 'pl-5 text-meta',
            )}
          >
            {h.text}
          </Button>
        </li>
      ))}
    </ul>
  )
}

export function MarkdownFileBody({
  content,
  compact = false,
}: {
  content: string
  compact?: boolean
}) {
  const { t } = useLingui()
  const containerRef = useRef<HTMLDivElement>(null)
  const headings = useMemo(() => extractMarkdownHeadings(content), [content])
  const hasToc = headings.length >= 2

  const jumpTo = (text: string) => {
    const root = containerRef.current
    if (!root) return
    const nodes = root.querySelectorAll('[data-doc-heading]')
    for (const node of nodes) {
      if ((node.textContent || '').trim() === text) {
        node.scrollIntoView({ block: 'start', behavior: 'smooth' })
        return
      }
    }
  }

  return (
    <div
      ref={containerRef}
      data-testid="host-file-markdown"
      className={cn(
        'mx-auto w-full min-w-0 px-3 py-4 sm:px-6 md:py-6',
        hasToc ? 'max-w-6xl' : 'max-w-4xl',
        compact && 'max-w-none px-0 sm:px-0',
      )}
    >
      {hasToc ? (
        <div className="mb-3 lg:hidden">
          <Disclosure
            defaultOpen={false}
            triggerClassName="rounded-card border border-brand-edge bg-brand-surface px-3.5 py-2.5 text-caption font-medium text-brand-text"
            panelClassName="pt-1.5"
            title={
              <span className="inline-flex items-center gap-1.5">
                <List size={14} aria-hidden className="text-brand-muted" />
                <span>{t`Contents`}</span>
                <span className="font-mono text-meta font-normal text-brand-label tabular-nums">
                  {headings.length}
                </span>
              </span>
            }
          >
            <div className="rounded-card border border-brand-edge bg-brand-surface p-2">
              <TocList headings={headings} onJump={jumpTo} />
            </div>
          </Disclosure>
        </div>
      ) : null}

      <div
        className={cn(
          'grid min-w-0 grid-cols-[minmax(0,1fr)] gap-6',
          hasToc && 'lg:grid-cols-[minmax(0,1fr)_15rem] lg:items-start',
        )}
      >
        <article
          className={cn(
            'min-w-0 max-w-full rounded-panel border border-brand-edge/70 bg-brand-surface px-4 py-5 text-brand-text sm:px-7 sm:py-7 md:px-9 md:py-8',
            compact && 'px-3 sm:px-4 md:px-5',
          )}
        >
          <ChatMarkdown text={content} variant="document" />
        </article>

        {hasToc ? (
          <aside className="sticky top-6 hidden min-w-0 rounded-panel border border-brand-edge/70 bg-brand-surface p-3 lg:block">
            <div className="mb-2 flex items-center gap-1.5 px-2 text-meta font-semibold text-brand-label">
              <List size={13} aria-hidden />
              <span>{t`Contents`}</span>
              <span className="ml-auto font-mono font-normal tabular-nums">
                {headings.length}
              </span>
            </div>
            <div className="max-h-[calc(100dvh-10rem)] overflow-y-auto">
              <TocList headings={headings} onJump={jumpTo} />
            </div>
          </aside>
        ) : null}
      </div>
    </div>
  )
}
