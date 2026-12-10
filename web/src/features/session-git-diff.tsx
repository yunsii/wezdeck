// One changed file's diff in the git drawer (session-git.tsx): read when
// shown (`session.git.diff`, native/wezdeck-host/session_git_diff.go) and
// drawn as numbered, coloured hunks by chat-diff.tsx's ToolBody.
import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { useEffect } from 'react'

import { ListSkeleton } from '#/components/deck/list-skeleton'
import { OverlayScroll } from '#/components/deck/overlay-scroll'
import { trace } from '#/lib/client-trace'
import { hostRead } from '#/lib/runtime-client'
import { ToolBody } from './chat-diff'
import type { GitFile } from './session-git'

/** a file's identity in the lists: the same path can be staged and modified */
export const gitFileKey = (file: Pick<GitFile, 'state' | 'path'>) =>
  `${file.state}:${file.path}`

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

/** +a −d, coloured */
function DiffCounts({ diff }: { diff: GitFileDiff }) {
  return (
    <span className="flex shrink-0 items-center gap-1.5 font-mono text-meta tabular-nums">
      {diff.additions ? (
        <span className="text-status-done">+{diff.additions}</span>
      ) : null}
      {diff.deletions ? (
        <span className="text-status-error">−{diff.deletions}</span>
      ) : null}
    </span>
  )
}

/**
 * One file's diff (`session.git.diff`, read when shown): numbered, coloured
 * hunks (chat-diff.tsx's ToolBody) in a pane that scrolls on its own.
 * Traced `git-diff` (`state`, `add`, `del`, `binary`, `truncated`, `wide`).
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
  const { t } = useLingui()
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
  const diff = sample ?? read.data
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
      className="flex min-h-0 min-w-0 flex-1 flex-col gap-2"
    >
      {wide ? (
        <header className="flex min-w-0 items-center gap-2 px-1 font-mono text-caption">
          <span className="w-3 shrink-0 text-brand-label">{file.code}</span>
          <span className="min-w-0 flex-1 truncate text-brand-text">
            {file.path}
          </span>
          {diff ? <DiffCounts diff={diff} /> : null}
        </header>
      ) : null}
      <OverlayScroll className="flex-1 rounded-card bg-brand-surface">
        {diff ? (
          <div className="grid gap-2 py-1">
            {diff.patch ? (
              <ToolBody
                text={diff.patch}
                file={diff.path}
                scrollable={false}
                className="max-h-none bg-transparent"
              />
            ) : (
              <p className="px-3 py-6 text-center text-caption text-brand-muted">
                {diff.binary
                  ? t`Binary or special file: not shown.`
                  : t`No text changes.`}
              </p>
            )}
            {diff.truncated ? (
              <p className="px-3 pb-2 text-meta text-brand-label">
                {t`Long diff: only the first part is shown.`}
              </p>
            ) : null}
          </div>
        ) : read.isError ? (
          <p className="px-3 py-6 text-center text-caption text-brand-muted">
            {String(read.error.message)}
          </p>
        ) : (
          <div className="p-3">
            <ListSkeleton rows={6} />
          </div>
        )}
      </OverlayScroll>
    </section>
  )
}
