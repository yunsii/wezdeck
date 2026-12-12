// One changed file's diff in Git 状态 (session-git.tsx): read when
// shown (`session.git.diff`, native/wezdeck-host/session_git_diff.go) and
// drawn as numbered, coloured hunks by chat-diff.tsx's ToolBody.
import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { useEffect } from 'react'

import { FileCode2 } from 'lucide-react'

import { ListSkeleton } from '#/components/deck/list-skeleton'
import { Button } from '#/components/ui/button'
import { OverlayScroll } from '#/components/deck/overlay-scroll'
import { trace } from '#/lib/client-trace'
import { hostRead } from '#/lib/runtime-client'
import { ToolBody, parseBody } from './chat-diff'
import { useHostFileViewer } from './host-file-context'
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

/**
 * 查看文件 for a diff card: the file on disk in the file viewer, at the first
 * change; none outside a session or for a deleted file. Traced
 * `host-file-open` by the viewer.
 */
export function useOpenGitFile(path: string, code: string, patch?: string) {
  const viewer = useHostFileViewer()
  if (!viewer?.sessionId || code === 'D') return undefined
  return () => viewer.openFile({ path, lineStart: firstChangedLine(patch) })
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
  onOpen,
  ...rest
}: {
  /** 查看文件: the whole file in the file viewer */
  onOpen?: () => void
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
      className="min-w-0 overflow-hidden rounded-card bg-brand-surface"
    >
      <h4 className="flex min-w-0 items-center gap-2 border-b border-brand-edge px-3 py-2 font-mono text-meta">
        <span className="w-3 shrink-0 text-brand-label">{code}</span>
        <span title={path} className="min-w-0 flex-1 truncate text-brand-text">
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
        {onOpen ? (
          <Button
            variant="ghost"
            size="none"
            type="button"
            data-git-open-file
            title={t`The file as it is now, in the file viewer`}
            onClick={onOpen}
            className="-my-1 inline-flex shrink-0 items-center gap-1 rounded-control px-1.5 py-1 font-sans"
          >
            <FileCode2 size={14} aria-hidden />
            <span>{t`View file`}</span>
          </Button>
        ) : null}
      </h4>
      {body ??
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
        ))}
      {patch && truncated ? (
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
  const openFile = useOpenGitFile(file.path, file.code, diff?.patch)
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
            onOpen={openFile}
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
