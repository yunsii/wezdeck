// One commit in the git drawer's 提交 tab (session-git.tsx): its whole
// message, then each file's hunks (chat-diff.tsx's ToolBody), read when
// shown (`session.git.commit`, native/wezdeck-host/session_git_commit.go).
import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { useEffect } from 'react'

import { ListSkeleton } from '#/components/deck/list-skeleton'
import { OverlayScroll } from '#/components/deck/overlay-scroll'
import { trace } from '#/lib/client-trace'
import { hostRead } from '#/lib/runtime-client'
import { Button } from '#/components/ui/button'
import { cn } from '#/lib/utils'
import { ToolBody } from './chat-diff'
import type { GitCommit } from './session-git'
import { useAgo } from './tickets-view'

/** a commit's identity in the lists (beside the files' gitFileKey) */
export const gitCommitKey = (sha: string) => `commit:${sha}`

export type GitCommitFile = {
  path: string
  /** A | D | M */
  status: string
  additions: number
  deletions: number
  binary?: boolean
  truncated?: boolean
  patch: string
}

export type GitCommitDetail = GitCommit & {
  files: Array<GitCommitFile>
  truncated?: boolean
}

/** the commits in list order, each once (a recent one may also be ahead) */
export const listedCommits = (lists: Array<Array<GitCommit>>) => {
  const seen = new Set<string>()
  return lists.flat().filter((commit) => {
    if (seen.has(commit.sha)) return false
    seen.add(commit.sha)
    return true
  })
}

/** what a row needs to pick a file or commit */
export type Pick = {
  wide: boolean
  /** the key shown (wide) or open (phone) */
  selected?: string
  onSelect: (key: string) => void
}

/**
 * One commit on two lines — the subject with the whole row to wrap in (up
 * to three lines), then sha · author · time — so a phone reads it whole; a
 * button that opens the commit (its message and changes, GitCommitPane).
 */
function CommitRow({
  commit,
  when,
  pick,
}: {
  commit: GitCommit
  when: string
  pick: Pick
}) {
  const key = gitCommitKey(commit.sha)
  const on = pick.wide && key === pick.selected
  return (
    <li data-commit={commit.sha}>
      <Button
        variant="plain"
        type="button"
        data-git-pick={key}
        aria-current={on ? 'true' : undefined}
        onClick={() => pick.onSelect(key)}
        onFocus={() => {
          if (pick.wide) pick.onSelect(key)
        }}
        className={cn(
          'grid w-full min-w-0 gap-0.5 rounded-control px-1 py-1.5 text-left',
          on ? 'bg-brand-soft' : 'hover:bg-brand-soft/60',
        )}
      >
        <span className="line-clamp-3 text-caption leading-snug text-brand-text">
          {commit.subject}
        </span>
        <span className="flex min-w-0 items-center gap-1.5 text-meta text-brand-label">
          <span className="font-mono">{commit.sha}</span>
          <span aria-hidden>·</span>
          <span className="truncate">{commit.author}</span>
          <span aria-hidden>·</span>
          <span className="shrink-0">{when}</span>
          {pick.wide ? null : (
            <span aria-hidden className="ml-auto shrink-0">
              ›
            </span>
          )}
        </span>
      </Button>
    </li>
  )
}

export function Commits({
  title,
  commits,
  tone,
  pick,
}: {
  title: string
  commits: Array<GitCommit>
  pick: Pick
  /** needs you: not pushed (accent) / not pulled (waiting) */
  tone?: 'ahead' | 'behind'
}) {
  const ago = useAgo()
  if (!commits.length) return null
  return (
    <section data-git-commits={tone ?? 'recent'} className="grid gap-1">
      <h3
        className={cn(
          'px-1 text-meta',
          tone === 'ahead'
            ? 'font-semibold text-status-running'
            : tone === 'behind'
              ? 'font-semibold text-status-waiting'
              : 'text-brand-label',
        )}
      >
        {title} · {commits.length}
      </h3>
      <ul className="grid gap-0.5">
        {commits.map((commit) => (
          <CommitRow
            key={commit.sha}
            commit={commit}
            when={ago(new Date(commit.at).toISOString())}
            pick={pick}
          />
        ))}
      </ul>
    </section>
  )
}

/**
 * The commit pane: subject, sha · author · time, the body, a file count with
 * +/−, then a section per file. Traced `git-commit` (`files`, `add`, `del`,
 * `truncated`, `wide`).
 */
export function GitCommitPane({
  id,
  commit,
  wide,
  sample,
}: {
  id: string
  commit: GitCommit
  wide: boolean
  /** 交互调试: the commit to show instead of reading the host */
  sample?: GitCommitDetail
}) {
  const { t } = useLingui()
  const ago = useAgo()
  const read = useQuery({
    queryKey: ['remote', 'session-git-commit', id, commit.sha],
    enabled: !sample,
    // a commit never changes
    staleTime: Infinity,
    retry: false,
    queryFn: async () =>
      (await hostRead('session.git.commit', {
        id,
        sha: commit.sha,
      })) as GitCommitDetail,
  })
  const detail = sample ?? read.data
  const add = detail?.files.reduce((n, file) => n + file.additions, 0) ?? 0
  const del = detail?.files.reduce((n, file) => n + file.deletions, 0) ?? 0
  const fileCount = detail?.files.length ?? 0
  useEffect(() => {
    if (!detail) return
    trace('git-commit', {
      files: detail.files.length,
      add,
      del,
      truncated: Boolean(detail.truncated),
      wide,
    })
  }, [detail, add, del, wide])
  // the list's copy until the full one lands: the head never blinks
  const head = detail ?? commit
  return (
    <section
      data-testid="git-commit"
      data-git-commit={commit.sha}
      aria-label={commit.subject}
      className="flex min-h-0 min-w-0 flex-1 flex-col"
    >
      <OverlayScroll className="flex-1">
        <div className="grid content-start gap-3 pb-3">
          <header className="grid gap-1.5 px-1">
            <p className="text-body leading-snug font-semibold text-brand-text">
              {head.subject}
            </p>
            <p className="flex min-w-0 items-center gap-1.5 text-meta text-brand-label">
              <span className="font-mono">{head.sha}</span>
              <span aria-hidden>·</span>
              <span className="truncate">{head.author}</span>
              <span aria-hidden>·</span>
              <span className="shrink-0">
                {ago(new Date(head.at).toISOString())}
              </span>
            </p>
            {head.body ? (
              <p className="rounded-control bg-brand-surface px-2.5 py-2 text-meta leading-relaxed whitespace-pre-wrap text-brand-muted">
                {head.body}
              </p>
            ) : null}
            {detail ? (
              <p className="flex items-center gap-1.5 font-mono text-meta text-brand-label tabular-nums">
                <span>{t`${fileCount} files`}</span>
                {add ? <span className="text-status-done">+{add}</span> : null}
                {del ? <span className="text-status-error">−{del}</span> : null}
              </p>
            ) : null}
          </header>
          {detail ? (
            detail.files.map((file) => (
              <section
                key={file.path}
                data-commit-file={file.path}
                className="min-w-0 overflow-hidden rounded-card bg-brand-surface"
              >
                <h4 className="flex min-w-0 items-center gap-2 border-b border-brand-edge px-3 py-2 font-mono text-meta">
                  <span className="w-3 shrink-0 text-brand-label">
                    {file.status}
                  </span>
                  <span
                    title={file.path}
                    className="min-w-0 flex-1 truncate text-brand-text"
                  >
                    {file.path}
                  </span>
                  <span className="flex shrink-0 items-center gap-1.5 tabular-nums">
                    {file.additions ? (
                      <span className="text-status-done">
                        +{file.additions}
                      </span>
                    ) : null}
                    {file.deletions ? (
                      <span className="text-status-error">
                        −{file.deletions}
                      </span>
                    ) : null}
                  </span>
                </h4>
                {file.patch ? (
                  <ToolBody
                    text={file.patch}
                    file={file.path}
                    scrollable={false}
                    className="max-h-none rounded-none bg-transparent"
                  />
                ) : (
                  <p className="px-3 py-3 text-meta text-brand-muted">
                    {file.binary
                      ? t`Binary or special file: not shown.`
                      : file.truncated
                        ? t`Long diff: only the first part is shown.`
                        : t`No text changes.`}
                  </p>
                )}
              </section>
            ))
          ) : read.isError ? (
            <p className="px-3 py-6 text-center text-caption text-brand-muted">
              {String(read.error.message)}
            </p>
          ) : (
            <div className="px-1">
              <ListSkeleton rows={6} />
            </div>
          )}
          {detail?.truncated ? (
            <p className="px-1 text-meta text-brand-label">
              {t`Long diff: only the first part is shown.`}
            </p>
          ) : null}
        </div>
      </OverlayScroll>
    </section>
  )
}
