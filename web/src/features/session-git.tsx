// The header's git tag, opened: a drawer from the right edge saying what
// +S ~U ?T ↑A ↓B mean for this checkout in one sentence, then the changed
// files by state — each opens its diff — the commits not pushed / not
// pulled yet and the recent ones. The counts ride the session poll
// (git_status.go); the lists are read on open only (`session.git`,
// native/wezdeck-host/session_git.go), a file's diff when shown
// (`session.git.diff`, session_git_diff.go).
import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'

import { GitStatusTag, NoExpand } from '#/components/deck/session-tags'
import { OverlayScroll } from '#/components/deck/overlay-scroll'
import type { GitStatus } from '#/components/deck/session-tags'
import { Segmented } from '#/components/deck/segmented'
import { Button } from '#/components/ui/button'
import { Sheet } from '#/components/ui/sheet'
import { hostRead } from '#/lib/runtime-client'
import { trace } from '#/lib/client-trace'
import { useIsWide } from '#/lib/use-media'
import { cn } from '#/lib/utils'
import { GitDiffPane, gitFileKey } from './session-git-diff'
import type { GitFileDiff } from './session-git-diff'
import { useAgo } from './tickets-view'
import { defaultGitTab } from './git-tab'
import type { GitTab } from './git-tab'
import { ListSkeleton } from '#/components/deck/list-skeleton'

export type GitFile = {
  path: string
  state: 'staged' | 'modified' | 'untracked' | 'conflict'
  code: string
}
export type GitCommit = {
  sha: string
  subject: string
  /** the message after the subject (clipped by the host) */
  body?: string
  author: string
  at: number
}
export type GitDetail = {
  status: GitStatus
  branch?: string
  upstream?: string
  files: Array<GitFile>
  truncated?: boolean
  ahead: Array<GitCommit>
  behind: Array<GitCommit>
  recent: Array<GitCommit>
}

/** the counts in words: what the tag's shorthand says */
export function useGitSentence() {
  const { t } = useLingui()
  return (git: GitStatus) => {
    const { staged, unstaged, untracked, ahead, behind } = git
    const parts = [
      staged ? t`${staged} staged` : '',
      unstaged ? t`${unstaged} modified` : '',
      untracked ? t`${untracked} untracked` : '',
    ].filter(Boolean)
    const list = parts.join(t({ message: ', ', context: 'list separator' }))
    const files = parts.length ? t`Files: ${list}.` : t`No uncommitted changes.`
    const sync = !git.upstream
      ? t`No upstream branch: nothing to compare with.`
      : ahead && behind
        ? t`${ahead} commits to push, ${behind} to pull.`
        : ahead
          ? t`${ahead} commits not pushed yet.`
          : behind
            ? t`${behind} commits to pull.`
            : t`Level with upstream.`
    return `${files} ${sync}`
  }
}

/**
 * One commit on two lines — the subject with the whole row to wrap in (up
 * to three lines), then sha · author · time — so a phone reads it whole; one
 * with a body opens in place to it.
 */
function CommitRow({ commit, when }: { commit: GitCommit; when: string }) {
  const [open, setOpen] = useState(false)
  const lines = (
    <>
      <span
        className={cn(
          'text-caption leading-snug text-brand-text',
          !open && 'line-clamp-3',
        )}
      >
        {commit.subject}
      </span>
      <span className="flex min-w-0 items-center gap-1.5 text-meta text-brand-label">
        <span className="font-mono">{commit.sha}</span>
        <span aria-hidden>·</span>
        <span className="truncate">{commit.author}</span>
        <span aria-hidden>·</span>
        <span className="shrink-0">{when}</span>
        {commit.body ? (
          <span
            aria-hidden
            className={cn('ml-auto shrink-0 transition', open && 'rotate-90')}
          >
            ›
          </span>
        ) : null}
      </span>
    </>
  )
  return (
    <li data-commit={commit.sha}>
      {commit.body ? (
        <Button
          variant="plain"
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="grid w-full min-w-0 gap-0.5 rounded-control px-1 py-1.5 text-left"
        >
          {lines}
        </Button>
      ) : (
        <div className="grid min-w-0 gap-0.5 px-1 py-1.5">{lines}</div>
      )}
      {open && commit.body ? (
        <p className="mx-1 mb-1.5 rounded-control bg-brand-surface px-2.5 py-2 text-meta leading-relaxed whitespace-pre-wrap text-brand-muted">
          {commit.body}
        </p>
      ) : null}
    </li>
  )
}

function Commits({
  title,
  commits,
  tone,
}: {
  title: string
  commits: Array<GitCommit>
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
          />
        ))}
      </ul>
    </section>
  )
}

/** distinct paths (a file staged and modified is listed twice) */
const changedPaths = (detail: GitDetail) =>
  new Set(detail.files.map((file) => file.path)).size

const STATE_ORDER: Array<GitFile['state']> = [
  'conflict',
  'staged',
  'modified',
  'untracked',
]

/** the files in the order the list shows them */
const orderedFiles = (detail: GitDetail) =>
  STATE_ORDER.flatMap((state) =>
    detail.files.filter((file) => file.state === state),
  )

/** ↑ ↓ (or j k) between the file rows; focus selects when wide */
function moveFileFocus(event: React.KeyboardEvent<HTMLElement>) {
  const step =
    event.key === 'ArrowDown' || event.key === 'j'
      ? 1
      : event.key === 'ArrowUp' || event.key === 'k'
        ? -1
        : 0
  if (!step) return
  const rows = Array.from(
    event.currentTarget.querySelectorAll<HTMLElement>('[data-git-file]'),
  )
  const at = rows.indexOf(document.activeElement as HTMLElement)
  if (!rows.length) return
  event.preventDefault()
  rows[Math.min(rows.length - 1, Math.max(0, at + step))].focus()
}

/**
 * The sentence, the 变更 / 提交 switch and the list. Wide, the 变更 tab sits
 * beside the selected file's diff (VS Code's source control: the list on
 * the left, ↑ ↓ move and the diff follows); on a phone a tapped file opens
 * its diff as the drawer's next step (GitStatusButton).
 */
export function GitDetailView({
  detail,
  wide,
  selected,
  onSelect,
  diff,
}: {
  detail: GitDetail
  wide: boolean
  /** the file whose diff shows (wide) or is open (phone) */
  selected?: string
  onSelect: (key: string) => void
  /** wide: the diff pane for the selected file */
  diff?: React.ReactNode
}) {
  const { t } = useLingui()
  const sentence = useGitSentence()
  const [tab, setTab] = useState<GitTab>(() => defaultGitTab(detail))
  const groups: Array<{ state: GitFile['state']; title: string }> = [
    { state: 'conflict', title: t({ message: 'Conflicts', context: 'git' }) },
    { state: 'staged', title: t({ message: 'Staged', context: 'git' }) },
    { state: 'modified', title: t({ message: 'Modified', context: 'git' }) },
    { state: 'untracked', title: t({ message: 'Untracked', context: 'git' }) },
  ]
  const { ahead, behind } = detail.status
  const sync = [ahead ? `↑${ahead}` : '', behind ? `↓${behind}` : '']
    .filter(Boolean)
    .join(' ')
  const split = wide && tab === 'changes' && detail.files.length > 0
  return (
    <div
      data-testid="git-detail"
      data-tab={tab}
      data-split={split ? '' : undefined}
      className={cn(
        'min-h-0 flex-1',
        split
          ? 'grid grid-cols-[minmax(16rem,20rem)_minmax(0,1fr)] grid-rows-[minmax(0,1fr)] gap-4'
          : 'flex flex-col',
      )}
      onKeyDown={(event) => {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
        event.preventDefault()
        const next = tab === 'changes' ? 'commits' : 'changes'
        setTab(next)
        // keep focus on the switch, now on the other segment
        const root = event.currentTarget
        requestAnimationFrame(() =>
          root
            .querySelector<HTMLElement>(`[role=radio][data-value=${next}]`)
            ?.focus(),
        )
      }}
    >
      <div className="flex min-h-0 flex-1 flex-col gap-3">
        <p className="px-1 text-caption leading-relaxed text-brand-muted">
          {detail.branch ? (
            <span className="mr-1 font-mono text-brand-text">
              {detail.branch}
              {detail.upstream ? ` → ${detail.upstream}` : ''}
            </span>
          ) : null}
          {sentence(detail.status)}
        </p>
        <Segmented
          label={t`Git status`}
          value={tab}
          onChange={setTab}
          options={[
            {
              value: 'changes',
              label: t({ message: 'Changes', context: 'git' }),
              count: changedPaths(detail),
            },
            {
              value: 'commits',
              label: (
                <>
                  {t({ message: 'Commits', context: 'git' })}
                  {sync ? (
                    <span className="ml-1 text-[0.85em] tabular-nums opacity-70">
                      {sync}
                    </span>
                  ) : null}
                </>
              ),
            },
          ]}
        />
        {/* both tabs fill the drawer (it holds still while switching); a
            long list scrolls inside */}
        <OverlayScroll data-testid="git-tab-body" className="flex-1 pb-3">
          {tab === 'changes' ? (
            <div className="grid content-start gap-3" onKeyDown={moveFileFocus}>
              {groups.map(({ state, title }) => {
                const files = detail.files.filter(
                  (file) => file.state === state,
                )
                if (!files.length) return null
                return (
                  <section
                    key={state}
                    data-git-group={state}
                    className="grid gap-1"
                  >
                    <h3 className="px-1 text-meta text-brand-label">
                      {title} · {files.length}
                    </h3>
                    <ul className="grid gap-0.5">
                      {files.map((file) => {
                        const key = gitFileKey(file)
                        const on = wide && key === selected
                        return (
                          <li key={key}>
                            <Button
                              variant="plain"
                              type="button"
                              data-git-file={key}
                              aria-current={on ? 'true' : undefined}
                              title={file.path}
                              onClick={() => onSelect(key)}
                              onFocus={() => {
                                if (wide) onSelect(key)
                              }}
                              className={cn(
                                'flex w-full min-w-0 items-baseline gap-2 rounded-control px-1 py-1 text-left font-mono text-meta',
                                on
                                  ? 'bg-brand-soft text-brand-text'
                                  : 'hover:bg-brand-soft/60',
                              )}
                            >
                              <span className="w-3 shrink-0 text-brand-label">
                                {file.code}
                              </span>
                              <span className="min-w-0 flex-1 truncate text-brand-text">
                                {file.path}
                              </span>
                              {wide ? null : (
                                <span
                                  aria-hidden
                                  className="shrink-0 text-brand-label"
                                >
                                  ›
                                </span>
                              )}
                            </Button>
                          </li>
                        )
                      })}
                    </ul>
                  </section>
                )
              })}
              {detail.files.length ? null : (
                <p className="px-1 py-4 text-center text-caption text-brand-muted">
                  {t`No uncommitted changes.`}
                </p>
              )}
              {detail.truncated ? (
                <p className="px-1 text-meta text-brand-label">
                  {t`More files changed than listed here.`}
                </p>
              ) : null}
            </div>
          ) : (
            <div className="grid content-start gap-3">
              {/* what needs you first, in colour; the recent ones for reference */}
              <Commits
                title={t`Not pushed`}
                commits={detail.ahead}
                tone="ahead"
              />
              <Commits
                title={t`Not pulled`}
                commits={detail.behind}
                tone="behind"
              />
              <Commits title={t`Recent commits`} commits={detail.recent} />
            </div>
          )}
        </OverlayScroll>
      </div>
      {split ? diff : null}
    </div>
  )
}

/**
 * The tag in the header: a button that opens the git drawer from the right
 * edge. Wide it is two panes; on a phone the list, then a tapped file's
 * diff as a step (‹, the system back or a swipe right return to the list).
 */
export function GitStatusButton({
  id,
  git,
  sample,
  sampleDiffs,
  fixed = false,
}: {
  id: string
  git: GitStatus
  /** the status bar's fixed-width tag */
  fixed?: boolean
  /** 交互调试: show this instead of reading the host */
  sample?: GitDetail
  /** 交互调试: the diffs by gitFileKey */
  sampleDiffs?: Record<string, GitFileDiff>
}) {
  const { t } = useLingui()
  const wide = useIsWide()
  const [open, setOpen] = useState(false)
  const [picked, setPicked] = useState<string | undefined>()
  const read = useQuery({
    queryKey: ['remote', 'session-git', id],
    enabled: open && !sample,
    staleTime: 5_000,
    queryFn: async () => (await hostRead('session.git', { id })) as GitDetail,
  })
  const detail = sample
    ? { data: sample, isError: false as const, error: null }
    : read
  const files = detail.data ? orderedFiles(detail.data) : []
  const pickedFile = files.find((file) => gitFileKey(file) === picked)
  // wide: always a file beside the list (the first until one is picked);
  // a phone shows the list until one is tapped
  const shown = pickedFile ?? (wide ? files[0] : undefined)
  const phoneDiff = !wide && pickedFile ? pickedFile : undefined
  const back = () => setPicked(undefined)
  const pane = (file: GitFile) => (
    <GitDiffPane
      key={gitFileKey(file)}
      id={id}
      file={file}
      wide={wide}
      sample={sample ? sampleDiffs?.[gitFileKey(file)] : undefined}
    />
  )
  const name = phoneDiff?.path.split('/').pop()
  return (
    <>
      <Button
        variant="plain"
        type="button"
        data-testid="git-status-button"
        aria-haspopup="dialog"
        onClick={() => {
          trace('git-panel', { open: true })
          setPicked(undefined)
          setOpen(true)
        }}
        className="inline-flex shrink-0 rounded-full"
      >
        <NoExpand>
          <GitStatusTag git={git} fixed={fixed} />
        </NoExpand>
      </Button>
      <Sheet
        open={open}
        // a swipe right (or Esc) on a phone's diff goes back to the list
        onOpenChange={(next) => (!next && phoneDiff ? back() : setOpen(next))}
        side="right"
        title={phoneDiff ? name : t`Git status`}
        subtitle={
          phoneDiff ? (
            <span className="block truncate font-mono text-meta text-brand-label">
              {phoneDiff.code} {phoneDiff.path}
            </span>
          ) : undefined
        }
        onBack={phoneDiff ? back : undefined}
        step={
          wide
            ? undefined
            : phoneDiff
              ? { key: `diff:${gitFileKey(phoneDiff)}`, depth: 1 }
              : { key: 'list', depth: 0 }
        }
        testId="git-sheet"
      >
        {/* px-3 + the rows' own px-1: in line with the title's px-4 */}
        <div className="flex min-h-0 flex-1 flex-col px-3">
          {detail.data ? (
            phoneDiff ? (
              pane(phoneDiff)
            ) : (
              <GitDetailView
                detail={detail.data}
                wide={wide}
                selected={shown ? gitFileKey(shown) : undefined}
                onSelect={setPicked}
                diff={shown ? pane(shown) : undefined}
              />
            )
          ) : detail.isError ? (
            <p className="py-6 text-center text-caption text-brand-muted">
              {String(detail.error.message)}
            </p>
          ) : (
            <ListSkeleton rows={4} lines={2} />
          )}
        </div>
      </Sheet>
    </>
  )
}
