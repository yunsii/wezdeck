// One changed file's diff in Git 状态 (session-git.tsx): read when
// shown (`session.git.diff`, native/wezdeck-host/session_git_diff.go) and
// drawn as numbered, coloured hunks by chat-diff.tsx's ToolBody.
import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { useEffect, useMemo, useState } from 'react'

import { ListSkeleton } from '#/components/deck/list-skeleton'
import { OverlayScroll } from '#/components/deck/overlay-scroll'
import { Segmented } from '#/components/deck/segmented'
import { trace } from '#/lib/client-trace'
import { highlightLines, langOf } from '#/lib/highlight'
import { hostRead } from '#/lib/runtime-client'
import { ToolBody, parseBody } from './chat-diff'
import { CodeLines } from './code-lines'
import type { CodeRow } from './code-lines'
import type { GitFile } from './session-git'

/** a file's identity in the lists: the same path can be staged and modified */
export const gitFileKey = (file: Pick<GitFile, 'state' | 'path'>) =>
  `${file.state}:${file.path}`

/** the first changed line on the new side (a removal: the line after it):
 * where 查看文件 opens — a hunk head counts its context lines too */
export function firstChangedLine(patch: string | undefined) {
  const rows = parseBody(patch ?? '').rows
  const change = rows.findIndex(
    (row) => row.kind === 'add' || row.kind === 'del',
  )
  if (change < 0) return undefined
  if (rows[change].kind === 'add') return rows[change].no
  const after = rows.slice(change).find((row) => row.kind !== 'del')
  // removed at the end of a hunk: about where the old line was
  return after?.no ?? rows[change].no
}

export type GitFileView = 'diff' | 'file'

/**
 * 改动 / 文件 for a diff card: the hunks, or the whole file on disk in the
 * same place (its added lines tinted, scrolled to the first change). None
 * on the demo page (no session) or for a deleted file. Traced `git-diff`
 * `view`.
 */
export function useGitFileView(
  id: string,
  path: string,
  code: string,
  sample: boolean,
) {
  const [view, setView] = useState<GitFileView>('diff')
  const on = !sample && code !== 'D'
  // read (and coloured) with the diff, so the first 文件 is drawn at once —
  // it showed a blank frame, then the file (measured 2026-12-12)
  const file = useQuery({
    queryKey: ['remote', 'git-whole-file', id, path],
    enabled: on,
    staleTime: 5_000,
    retry: false,
    queryFn: async () => {
      const res = (await hostRead('session.file', { id, path })) as WholeFile
      const lang = res.lang || langOf(path)
      if (lang && res.kind !== 'image')
        await highlightLines(res.content.split('\n'), lang)
      return res
    },
  })
  if (!on) return undefined
  return {
    view,
    file,
    onView: (next: GitFileView) => {
      setView(next)
      trace('git-diff', { view: next })
    },
  }
}

type WholeFile = {
  content: string
  kind: string
  lang?: string
  truncated?: boolean
}

/** the whole file (`session.file`) as numbered lines, its changes marked */
function GitWholeFile({
  data,
  path,
  patch,
  review,
}: {
  data: WholeFile
  path: string
  patch?: string
  review?: { path: string; ref?: string }
}) {
  const { t } = useLingui()
  const rows = useMemo(
    () =>
      data.content
        .split('\n')
        .map((text, i): CodeRow => ({ kind: 'ctx', text, no: i + 1 })),
    [data.content],
  )
  const { marked, first } = useMemo(() => {
    const added = parseBody(patch ?? '')
      .rows.filter((row) => row.kind === 'add' && row.no)
      .map((row) => row.no ?? 0)
    return { marked: new Set(added), first: firstChangedLine(patch) }
  }, [patch])
  if (data.kind === 'image')
    return (
      <p className="px-3 py-3 text-meta text-brand-muted">
        {t`Binary or special file: not shown.`}
      </p>
    )
  return (
    <div data-testid="git-file-view">
      <CodeLines
        rows={rows}
        lang={data.lang || langOf(path)}
        variant="file"
        marked={marked}
        highlight={first ? { start: first, end: first } : undefined}
        review={review ? { ...review, kind: 'file' } : undefined}
        className="overflow-x-auto py-1.5 leading-snug"
      />
      {data.truncated ? (
        <p className="border-t border-brand-edge px-3 py-2 text-meta text-brand-label">
          {t`Showing the first 256 KB of this file.`}
        </p>
      ) : null}
    </div>
  )
}

/** `session.git.diff`: one file's unified hunks (session_git_diff.go) */
export type GitFileDiff = {
  path: string
  state: GitFile['state']
  patch: string
  additions: number
  deletions: number
  binary?: boolean
  truncated?: boolean
}

/**
 * One file's change as a card — the same in 变更 and in a commit: a head
 * row (status letter, path, +/−) over the hunks (chat-diff.tsx's ToolBody),
 * or a line saying why there are none. `body` stands in for the hunks while
 * they load.
 */
export function GitFileCard({
  code,
  path,
  additions,
  deletions,
  patch,
  binary,
  truncated,
  body,
  review,
  view,
  context,
  ...rest
}: {
  /** a line over the path in the sticky head (a commit's sha · subject) */
  context?: React.ReactNode
  /** 改动 / 文件: switch the hunks for the whole file (useGitFileView) */
  view?: ReturnType<typeof useGitFileView>
  /** picking lines writes a review comment on this version of the file */
  review?: { path: string; ref?: string }
  code: string
  path: string
  additions?: number
  deletions?: number
  patch?: string
  binary?: boolean
  truncated?: boolean
  body?: React.ReactNode
} & React.ComponentPropsWithoutRef<'section'>) {
  const { t } = useLingui()
  return (
    <section
      {...rest}
      // clip, not hidden: hidden made the card a scroll container, and its
      // head could not stick to the pane's top
      className="min-w-0 overflow-clip rounded-card bg-brand-surface"
    >
      {/* the head stays at the pane's top while a long diff or file scrolls */}
      <div
        data-git-card-head
        className="sticky top-0 z-10 border-b border-brand-edge bg-brand-surface"
      >
        {context ? (
          <p className="flex min-w-0 items-center gap-1.5 px-3 pt-2 text-meta text-brand-label">
            {context}
          </p>
        ) : null}
        <h4 className="flex min-w-0 items-center gap-2 px-3 py-2 font-mono text-meta">
          <span className="w-3 shrink-0 text-brand-label">{code}</span>
          <span
            title={path}
            className="min-w-0 flex-1 truncate text-brand-text"
          >
            {path}
          </span>
          <span className="flex shrink-0 items-center gap-1.5 tabular-nums">
            {additions ? (
              <span className="text-status-done">+{additions}</span>
            ) : null}
            {deletions ? (
              <span className="text-status-error">−{deletions}</span>
            ) : null}
          </span>
          {view ? (
            <Segmented<GitFileView>
              label={t`Show`}
              value={view.view}
              onChange={view.onView}
              dense
              className="-my-1 shrink-0 font-sans"
              options={[
                { value: 'diff', label: t`Changes` },
                {
                  value: 'file',
                  label: t({ message: 'File', context: 'git view' }),
                  title: t`The whole file as it is now`,
                },
              ]}
            />
          ) : null}
        </h4>
      </div>
      {view?.view === 'file' && !body && view.file.data ? (
        <GitWholeFile
          data={view.file.data}
          path={path}
          patch={patch}
          review={review ? { path: review.path } : undefined}
        />
      ) : view?.view === 'file' && !body && view.file.isError ? (
        <p className="px-3 py-3 text-meta text-brand-muted">
          {String(view.file.error.message)}
        </p>
      ) : (
        (body ??
        (patch ? (
          <ToolBody
            text={patch}
            file={path}
            review={review}
            scrollable={false}
            className="max-h-none rounded-none bg-transparent"
          />
        ) : (
          <p className="px-3 py-3 text-meta text-brand-muted">
            {binary
              ? t`Binary or special file: not shown.`
              : truncated
                ? t`Long diff: only the first part is shown.`
                : t`No text changes.`}
          </p>
        )))
      )}
      {patch && truncated && view?.view !== 'file' ? (
        <p className="border-t border-brand-edge px-3 py-2 text-meta text-brand-label">
          {t`Long diff: only the first part is shown.`}
        </p>
      ) : null}
    </section>
  )
}

/**
 * One file's diff (`session.git.diff`, read when shown) as a GitFileCard in
 * a pane that scrolls on its own. Traced `git-diff` (`state`, `add`, `del`,
 * `binary`, `truncated`, `wide`).
 */
export function GitDiffPane({
  id,
  file,
  wide,
  sample,
}: {
  id: string
  file: GitFile
  wide: boolean
  /** 交互调试: the diff to show instead of reading the host */
  sample?: GitFileDiff
}) {
  const read = useQuery({
    queryKey: ['remote', 'session-git-diff', id, file.state, file.path],
    enabled: !sample,
    staleTime: 5_000,
    retry: false,
    queryFn: async () =>
      (await hostRead('session.git.diff', {
        id,
        path: file.path,
        state: file.state,
      })) as GitFileDiff,
  })
  const { t } = useLingui()
  const diff = sample ?? read.data
  const view = useGitFileView(id, file.path, file.code, Boolean(sample))
  useEffect(() => {
    if (!diff) return
    trace('git-diff', {
      state: diff.state,
      add: diff.additions,
      del: diff.deletions,
      binary: Boolean(diff.binary),
      truncated: Boolean(diff.truncated),
      wide,
    })
  }, [diff, wide])
  return (
    <section
      data-testid="git-diff"
      data-git-diff={gitFileKey(file)}
      aria-label={file.path}
      className="flex min-h-0 min-w-0 flex-1 flex-col"
    >
      <OverlayScroll className="flex-1">
        <div className="grid content-start pb-3">
          {/* the head row shows at once; the hunks fill in */}
          <GitFileCard
            code={file.code}
            path={file.path}
            additions={diff?.additions}
            deletions={diff?.deletions}
            patch={diff?.patch}
            binary={diff?.binary}
            truncated={diff?.truncated}
            view={view}
            review={{
              path: file.path,
              ref: file.state === 'staged' ? t`staged` : t`uncommitted`,
            }}
            body={
              diff ? undefined : read.isError ? (
                <p className="px-3 py-3 text-meta text-brand-muted">
                  {String(read.error.message)}
                </p>
              ) : (
                <div className="p-3">
                  <ListSkeleton rows={6} />
                </div>
              )
            }
          />
        </div>
      </OverlayScroll>
    </section>
  )
}
