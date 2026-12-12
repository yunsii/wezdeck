// Commits in Git 状态's list (session-git.tsx), GitLens-style: a row
// opens the commit — its whole message, then each file's card — and its
// chevron (or → / ←) unfolds the commit's files as a tree under it, each
// file opening its own diff. One read per commit, shared by all three
// (`session.git.commit`, native/wezdeck-host/session_git_commit.go).
import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { ChevronRight } from 'lucide-react'
import { useEffect } from 'react'

import { ListSkeleton } from '#/components/deck/list-skeleton'
import { OverlayScroll } from '#/components/deck/overlay-scroll'
import { trace } from '#/lib/client-trace'
import { hostRead } from '#/lib/runtime-client'
import { Button } from '#/components/ui/button'
import { cn } from '#/lib/utils'
import { GitFileTree } from './git-file-tree'
import { GitFileCard, useGitFileView } from './session-git-diff'
import type { GitCommit } from './session-git'
import { useAgo } from './tickets-view'

/** a commit's identity in the lists (beside the files' gitFileKey) */
export const gitCommitKey = (sha: string) => `commit:${sha}`

/** a file of an unfolded commit */
export const gitCommitFileKey = (sha: string, path: string) =>
  `commitfile:${sha}:${path}`

/** gitCommitFileKey's parts back (a sha holds no colon) */
export function parseCommitFileKey(key: string | undefined) {
  if (!key?.startsWith('commitfile:')) return undefined
  const rest = key.slice('commitfile:'.length)
  const at = rest.indexOf(':')
  return { sha: rest.slice(0, at), path: rest.slice(at + 1) }
}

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

/** what an unfolding commit row needs (GitStatusButton holds the state) */
export type CommitTree = {
  id: string
  /** 交互调试: the commits by sha */
  samples?: Record<string, GitCommitDetail>
  /** the unfolded commits' shas */
  expanded: ReadonlySet<string>
  onExpand: (sha: string, open: boolean) => void
  folded: ReadonlySet<string>
  onFold: (key: string, fold: boolean) => void
}

/** a commit read once and kept: it never changes */
export function useGitCommit(
  id: string,
  sha: string,
  sample?: GitCommitDetail,
) {
  return useQuery({
    queryKey: ['remote', 'session-git-commit', id, sha],
    enabled: !sample,
    staleTime: Infinity,
    retry: false,
    queryFn: async () =>
      (await hostRead('session.git.commit', { id, sha })) as GitCommitDetail,
  })
}

/** an unfolded commit's files, as a tree under its row */
function CommitFiles({
  sha,
  pick,
  tree,
}: {
  sha: string
  pick: Pick
  tree: CommitTree
}) {
  const { t } = useLingui()
  const sample = tree.samples?.[sha]
  const read = useGitCommit(tree.id, sha, sample)
  const detail = sample ?? read.data
  if (!detail)
    return read.isError ? (
      <p className="py-1 pl-6 text-meta text-brand-muted">
        {String(read.error.message)}
      </p>
    ) : (
      <div className="pl-6">
        <ListSkeleton rows={2} />
      </div>
    )
  if (!detail.files.length)
    return (
      <p className="py-1 pl-6 text-meta text-brand-muted">
        {t`No text changes.`}
      </p>
    )
  return (
    <GitFileTree
      items={detail.files.map((file) => ({
        key: gitCommitFileKey(sha, file.path),
        path: file.path,
        code: file.status,
      }))}
      scope={`commit:${sha}`}
      depth={1}
      pick={pick}
      folded={tree.folded}
      onFold={tree.onFold}
    />
  )
}

/**
 * One commit on two lines — the subject with the whole row to wrap in (up
 * to three lines), then sha · author · time — so a phone reads it whole; a
 * button that opens the commit (its message and changes, GitCommitPane),
 * beside a chevron that unfolds its files (→ / ← on the row too).
 */
function CommitRow({
  commit,
  when,
  pick,
  tree,
}: {
  commit: GitCommit
  when: string
  pick: Pick
  tree: CommitTree
}) {
  const { t } = useLingui()
  const key = gitCommitKey(commit.sha)
  const on = pick.wide && key === pick.selected
  const open = tree.expanded.has(commit.sha)
  return (
    <li data-commit={commit.sha}>
      <div className="flex min-w-0 items-start">
        {/* the pointer's way to unfold; keys use → / ← on the row */}
        <Button
          variant="plain"
          type="button"
          tabIndex={-1}
          data-commit-expand={commit.sha}
          aria-label={open ? t`Hide files` : t`Show files`}
          onClick={() => tree.onExpand(commit.sha, !open)}
          className="flex h-7 w-5 shrink-0 items-center justify-center rounded-control text-brand-label hover:bg-brand-soft/60"
        >
          <ChevronRight
            size={13}
            aria-hidden
            className={cn('transition-transform', open && 'rotate-90')}
          />
        </Button>
        <Button
          variant="plain"
          type="button"
          data-git-row=""
          data-git-pick={key}
          aria-current={on ? 'true' : undefined}
          aria-expanded={open}
          onClick={() => pick.onSelect(key)}
          onFocus={() => {
            if (pick.wide) pick.onSelect(key)
          }}
          onKeyDown={(event) => {
            if (event.key === 'ArrowRight' && !open)
              tree.onExpand(commit.sha, true)
            else if (event.key === 'ArrowLeft' && open)
              tree.onExpand(commit.sha, false)
            else return
            event.preventDefault()
          }}
          className={cn(
            'grid min-w-0 flex-1 gap-0.5 rounded-control px-1 py-1.5 text-left',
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
      </div>
      {open ? <CommitFiles sha={commit.sha} pick={pick} tree={tree} /> : null}
    </li>
  )
}

export function Commits({
  title,
  commits,
  tone,
  pick,
  tree,
}: {
  title: string
  commits: Array<GitCommit>
  pick: Pick
  tree: CommitTree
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
            tree={tree}
          />
        ))}
      </ul>
    </section>
  )
}

/**
 * The commit pane: subject, sha · author · time, the body, a file count with
 * +/−, then the commit's files as a tree — one picked, one diff shown
 * (GitCommitFilePane), never every file's hunks at once. Traced
 * `git-commit` (`files`, `add`, `del`, `truncated`, `wide`).
 */
export function GitCommitPane({
  id,
  commit,
  wide,
  pick,
  tree,
  sample,
}: {
  id: string
  commit: GitCommit
  wide: boolean
  pick: Pick
  tree: CommitTree
  /** 交互调试: the commit to show instead of reading the host */
  sample?: GitCommitDetail
}) {
  const { t } = useLingui()
  const ago = useAgo()
  const read = useGitCommit(id, commit.sha, sample)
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
            <GitFileTree
              items={detail.files.map((file) => ({
                key: gitCommitFileKey(commit.sha, file.path),
                path: file.path,
                code: file.status,
              }))}
              scope={`pane:${commit.sha}`}
              pick={pick}
              folded={tree.folded}
              onFold={tree.onFold}
            />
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

/**
 * One file of an unfolded commit: the commit it belongs to, then its card
 * (from the commit's read — no request of its own). Traced `git-diff`
 * (`source=commit`, `add`, `del`, `binary`, `truncated`, `wide`).
 */
export function GitCommitFilePane({
  id,
  commit,
  path,
  wide,
  sample,
}: {
  id: string
  commit: GitCommit
  path: string
  wide: boolean
  sample?: GitCommitDetail
}) {
  const read = useGitCommit(id, commit.sha, sample)
  const detail = sample ?? read.data
  const file = detail?.files.find((one) => one.path === path)
  // 文件 is the file as it is now, not as the commit left it (its title says so)
  const view = useGitFileView(id, path, file?.status ?? '', Boolean(sample))
  useEffect(() => {
    if (!file) return
    trace('git-diff', {
      source: 'commit',
      add: file.additions,
      del: file.deletions,
      binary: Boolean(file.binary),
      truncated: Boolean(file.truncated),
      wide,
    })
  }, [file, wide])
  return (
    <section
      data-testid="git-diff"
      data-git-diff={gitCommitFileKey(commit.sha, path)}
      aria-label={path}
      className="flex min-h-0 min-w-0 flex-1 flex-col"
    >
      <OverlayScroll className="flex-1">
        <div className="grid content-start gap-2 pb-3">
          <GitFileCard
            code={file?.status ?? ''}
            path={path}
            additions={file?.additions}
            deletions={file?.deletions}
            patch={file?.patch}
            binary={file?.binary}
            truncated={file?.truncated}
            review={{ path, ref: commit.sha }}
            view={view}
            // which commit this is from (the card alone reads like 变更):
            // in the sticky head, so nothing above the toggle scrolls away
            context={
              <>
                <span className="font-mono">{commit.sha}</span>
                <span aria-hidden>·</span>
                <span className="truncate">{commit.subject}</span>
              </>
            }
            body={
              file ? undefined : read.isError ? (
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
