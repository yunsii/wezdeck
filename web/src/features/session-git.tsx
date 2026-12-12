// The header's git tag, opened: a full-window dialog saying what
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
import { Button } from '#/components/ui/button'
import { Sheet } from '#/components/ui/sheet'
import { hostRead } from '#/lib/runtime-client'
import { trace } from '#/lib/client-trace'
import { useIsWide } from '#/lib/use-media'
import { cn } from '#/lib/utils'
import { ReviewTray } from './code-review'
import { GitDiffPane, gitFileKey } from './session-git-diff'
import type { GitFileDiff } from './session-git-diff'
import { GitFileTree, treeOrder } from './git-file-tree'
import {
  Commits,
  GitCommitFilePane,
  GitCommitPane,
  gitCommitKey,
  parseCommitFileKey,
  listedCommits,
} from './session-git-commit'
import type { CommitTree, GitCommitDetail, Pick } from './session-git-commit'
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

const STATE_ORDER: Array<GitFile['state']> = [
  'conflict',
  'staged',
  'modified',
  'untracked',
]

/** the files in the order the list shows them (each state's tree order) */
const orderedFiles = (detail: GitDetail) =>
  STATE_ORDER.flatMap((state) =>
    treeOrder(detail.files.filter((file) => file.state === state)),
  )

/** ↑ ↓ (or j k) between the visible rows; focus picks a file or commit */
function moveRowFocus(event: React.KeyboardEvent<HTMLElement>) {
  const step =
    event.key === 'ArrowDown' || event.key === 'j'
      ? 1
      : event.key === 'ArrowUp' || event.key === 'k'
        ? -1
        : 0
  if (!step) return
  const rows = Array.from(
    event.currentTarget.querySelectorAll<HTMLElement>('[data-git-row]'),
  )
  const at = rows.indexOf(document.activeElement as HTMLElement)
  if (!rows.length) return
  event.preventDefault()
  rows[Math.min(rows.length - 1, Math.max(0, at + step))].focus()
}

/**
 * The sentence over one list (2026-12-10, the 变更 / 提交 tabs folded into
 * it): the uncommitted files by state, each state a folder tree, then not
 * pushed, not pulled and the recent commits. Wide, the list sits beside the
 * picked row's pane — a file's diff, a commit's changes (VS Code's source
 * control: ↑ ↓ move and the pane follows); on a phone a tapped row opens
 * its pane as the dialog's next step (GitStatusButton).
 */
export function GitDetailView({
  detail,
  wide,
  selected,
  onSelect,
  tree,
  pane,
}: {
  detail: GitDetail
  wide: boolean
  /** the row whose pane shows (wide) or is open (phone) */
  selected?: string
  onSelect: (key: string) => void
  /** folds and unfolded commits, kept across a phone's steps */
  tree: CommitTree
  /** wide: the pane for the selected row */
  pane?: React.ReactNode
}) {
  const { t } = useLingui()
  const sentence = useGitSentence()
  const pick: Pick = { wide, selected, onSelect }
  const groups: Array<{ state: GitFile['state']; title: string }> = [
    { state: 'conflict', title: t({ message: 'Conflicts', context: 'git' }) },
    { state: 'staged', title: t({ message: 'Staged', context: 'git' }) },
    { state: 'modified', title: t({ message: 'Modified', context: 'git' }) },
    { state: 'untracked', title: t({ message: 'Untracked', context: 'git' }) },
  ]
  const split = wide && Boolean(pane)
  const empty =
    !detail.files.length &&
    !detail.ahead.length &&
    !detail.behind.length &&
    !detail.recent.length
  return (
    <div
      data-testid="git-detail"
      data-split={split ? '' : undefined}
      className={cn(
        'min-h-0 flex-1',
        split
          ? 'grid grid-cols-[minmax(16rem,20rem)_minmax(0,1fr)] grid-rows-[minmax(0,1fr)] gap-4'
          : 'flex flex-col',
      )}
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
        {/* the list fills the dialog; a long one scrolls inside */}
        <OverlayScroll data-testid="git-list" className="flex-1 pb-3">
          <div className="grid content-start gap-3" onKeyDown={moveRowFocus}>
            {groups.map(({ state, title }) => {
              const files = detail.files.filter((file) => file.state === state)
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
                  <GitFileTree
                    items={files.map((file) => ({
                      key: gitFileKey(file),
                      path: file.path,
                      code: file.code,
                    }))}
                    scope={state}
                    pick={pick}
                    folded={tree.folded}
                    onFold={tree.onFold}
                  />
                </section>
              )
            })}
            {detail.truncated ? (
              <p className="px-1 text-meta text-brand-label">
                {t`More files changed than listed here.`}
              </p>
            ) : null}
            {/* what needs you first, in colour; the recent ones for reference */}
            <Commits
              title={t`Not pushed`}
              commits={detail.ahead}
              tone="ahead"
              pick={pick}
              tree={tree}
            />
            <Commits
              title={t`Not pulled`}
              commits={detail.behind}
              tone="behind"
              pick={pick}
              tree={tree}
            />
            <Commits
              title={t`Recent commits`}
              commits={detail.recent}
              pick={pick}
              tree={tree}
            />
            {empty ? (
              <p className="px-1 py-4 text-center text-caption text-brand-muted">
                {t`No uncommitted changes.`}
              </p>
            ) : null}
          </div>
        </OverlayScroll>
      </div>
      {split ? pane : null}
    </div>
  )
}

/**
 * The tag in the header: a button that opens Git 状态 as a full-window
 * dialog. Wide it is two panes (the first file, else the first commit,
 * until a row is picked); on a phone the list, then a tapped file's diff or
 * commit as a step (‹, the system back or Esc return a step).
 */
export function GitStatusButton({
  id,
  git,
  sample,
  sampleDiffs,
  sampleCommits,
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
  /** 交互调试: the commits by sha */
  sampleCommits?: Record<string, GitCommitDetail>
}) {
  const { t } = useLingui()
  const wide = useIsWide()
  const [open, setOpen] = useState(false)
  const [picked, setPicked] = useState<string | undefined>()
  // a phone's file opened from its commit's page steps back to that page
  const [parent, setParent] = useState<string | undefined>()
  const [folded, setFolded] = useState<ReadonlySet<string>>(() => new Set())
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set())
  const read = useQuery({
    queryKey: ['remote', 'session-git', id],
    enabled: open && !sample,
    staleTime: 5_000,
    queryFn: async () => (await hostRead('session.git', { id })) as GitDetail,
  })
  const detail = sample
    ? { data: sample, isError: false as const, error: null }
    : read
  const data = detail.data
  const files = data ? orderedFiles(data) : []
  const commits = data
    ? listedCommits([data.ahead, data.behind, data.recent])
    : []
  const file = files.find((one) => gitFileKey(one) === picked)
  const commit = commits.find((one) => gitCommitKey(one.sha) === picked)
  // a file of an unfolded commit: the commit and the path
  const inCommit = parseCommitFileKey(picked)
  const inCommitOf = inCommit && commits.find((one) => one.sha === inCommit.sha)
  const pickedCommitFile =
    inCommit && inCommitOf
      ? { commit: inCommitOf, path: inCommit.path }
      : undefined
  // wide: always a pane beside the list (the first row until one is
  // picked); a phone shows the list until one is tapped
  const anyPick = file ?? commit ?? pickedCommitFile
  const shownFile = file ?? (wide && !anyPick ? files[0] : undefined)
  const shownCommit =
    commit ?? (wide && !anyPick && !shownFile ? commits[0] : undefined)
  const phoneFile = wide ? undefined : file
  const phoneCommit = wide ? undefined : commit
  const phoneCommitFile = wide ? undefined : pickedCommitFile
  const stepped = phoneFile ?? phoneCommit ?? phoneCommitFile
  const back = () => {
    setPicked(parent)
    setParent(undefined)
  }
  const select = (key: string) => {
    setParent(
      !wide && key.startsWith('commitfile:') && picked?.startsWith('commit:')
        ? picked
        : undefined,
    )
    setPicked(key)
  }
  const fold = (key: string, on: boolean) => {
    const next = new Set(folded)
    if (on) next.add(key)
    else next.delete(key)
    setFolded(next)
    trace('git-panel', { fold: on })
  }
  const tree: CommitTree = {
    id,
    samples: sample ? sampleCommits : undefined,
    expanded,
    onExpand: (sha, on) => {
      const next = new Set(expanded)
      if (on) next.add(sha)
      else next.delete(sha)
      setExpanded(next)
      trace('git-panel', { expand: on })
    },
    folded,
    onFold: fold,
  }
  const pick: Pick = {
    wide,
    selected: shownFile
      ? gitFileKey(shownFile)
      : pickedCommitFile
        ? picked
        : shownCommit && gitCommitKey(shownCommit.sha),
    onSelect: select,
  }
  const pane = shownFile ? (
    <GitDiffPane
      key={gitFileKey(shownFile)}
      id={id}
      file={shownFile}
      wide={wide}
      sample={sample ? sampleDiffs?.[gitFileKey(shownFile)] : undefined}
    />
  ) : pickedCommitFile ? (
    <GitCommitFilePane
      key={picked}
      id={id}
      commit={pickedCommitFile.commit}
      path={pickedCommitFile.path}
      wide={wide}
      sample={sample ? sampleCommits?.[pickedCommitFile.commit.sha] : undefined}
    />
  ) : shownCommit ? (
    <GitCommitPane
      key={shownCommit.sha}
      id={id}
      commit={shownCommit}
      wide={wide}
      pick={pick}
      tree={tree}
      sample={sample ? sampleCommits?.[shownCommit.sha] : undefined}
    />
  ) : undefined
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
          setParent(undefined)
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
        // Esc on a phone's step goes back a step, not out
        onOpenChange={(next) => (!next && stepped ? back() : setOpen(next))}
        // a full-window dialog (no side slide): the list beside the diff
        fullscreen
        panes
        title={
          phoneFile
            ? phoneFile.path.split('/').pop()
            : phoneCommitFile
              ? phoneCommitFile.path.split('/').pop()
              : phoneCommit
                ? // the subject heads the pane, whole: not twice
                  `${t({ message: 'Commit', context: 'git' })} ${phoneCommit.sha}`
                : t`Git status`
        }
        onBack={stepped ? back : undefined}
        step={
          wide
            ? undefined
            : stepped
              ? { key: picked ?? '', depth: parent ? 2 : 1 }
              : { key: 'list', depth: 0 }
        }
        testId="git-sheet"
        footer={<ReviewTray onSent={() => setOpen(false)} />}
      >
        {/* px-3 + the rows' own px-1: in line with the title's px-4 */}
        <div className="flex min-h-0 flex-1 flex-col px-3">
          {data ? (
            stepped ? (
              pane
            ) : (
              <GitDetailView
                detail={data}
                wide={wide}
                selected={pick.selected}
                onSelect={select}
                tree={tree}
                pane={pane}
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
