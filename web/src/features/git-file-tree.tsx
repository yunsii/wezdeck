// Files as a tree in the git drawer (session-git.tsx) — the uncommitted
// ones by state and an expanded commit's (session-git-commit.tsx) — like
// VS Code's tree view / GitLens: folders first, then files, by name; a
// folder with a single folder inside reads as one row (`web/src/features`).
// A row is a button: a folder folds (← / → too), a file picks its diff.
import { ChevronRight } from 'lucide-react'

import { Button } from '#/components/ui/button'
import { cn } from '#/lib/utils'
import type { Pick } from './session-git-commit'

/** a file the tree lists: its pick key, path and status letter */
export type TreeItem = { key: string; path: string; code: string }

type Dir<T> = {
  kind: 'dir'
  name: string
  /** the folder's path, the fold's key */
  path: string
  children: Array<Node<T>>
}
type Leaf<T> = { kind: 'file'; name: string; file: T }
type Node<T> = Dir<T> | Leaf<T>

/** paths → nested folders, single-folder chains joined, folders first */
export function buildFileTree<T extends { path: string }>(
  files: Array<T>,
): Array<Node<T>> {
  const root: Dir<T> = { kind: 'dir', name: '', path: '', children: [] }
  for (const file of files) {
    const parts = file.path.split('/')
    let dir = root
    parts.slice(0, -1).forEach((part, index) => {
      const path = parts.slice(0, index + 1).join('/')
      let next = dir.children.find(
        (child): child is Dir<T> => child.kind === 'dir' && child.path === path,
      )
      if (!next) {
        next = { kind: 'dir', name: part, path, children: [] }
        dir.children.push(next)
      }
      dir = next
    })
    dir.children.push({ kind: 'file', name: parts[parts.length - 1], file })
  }
  const tidy = (nodes: Array<Node<T>>): Array<Node<T>> =>
    nodes
      .map((node) => {
        if (node.kind === 'file') return node
        let dir = node
        while (dir.children.length === 1 && dir.children[0].kind === 'dir') {
          const only: Dir<T> = dir.children[0]
          dir = { ...only, name: `${dir.name}/${only.name}` }
        }
        return { ...dir, children: tidy(dir.children) }
      })
      .sort((a, b) =>
        a.kind !== b.kind
          ? a.kind === 'dir'
            ? -1
            : 1
          : a.name.localeCompare(b.name),
      )
  return tidy(root.children)
}

/** the files in the order the tree shows them (all folders open) */
export function treeOrder<T extends { path: string }>(
  files: Array<T>,
): Array<T> {
  const out: Array<T> = []
  const walk = (nodes: Array<Node<T>>) => {
    for (const node of nodes)
      if (node.kind === 'file') out.push(node.file)
      else walk(node.children)
  }
  walk(buildFileTree(files))
  return out
}

const indent = (depth: number) => ({ paddingLeft: `${0.25 + depth * 0.9}rem` })

/**
 * Files as tree rows: one state's (已暂存, 已修改…) or a commit's. `folded`
 * holds the folded folders as `<scope>:<path>`; `depth` indents the whole
 * tree (a commit's sits under its row).
 */
export function GitFileTree({
  items,
  scope,
  depth: base = 0,
  pick,
  folded,
  onFold,
}: {
  items: Array<TreeItem>
  scope: string
  depth?: number
  pick: Pick
  folded: ReadonlySet<string>
  onFold: (key: string, fold: boolean) => void
}) {
  const rows: Array<React.ReactNode> = []
  const walk = (nodes: Array<Node<TreeItem>>, depth: number) => {
    for (const node of nodes) {
      if (node.kind === 'dir') {
        const key = `${scope}:${node.path}`
        const open = !folded.has(key)
        rows.push(
          <li key={`dir:${key}`}>
            <Button
              variant="plain"
              type="button"
              data-git-row=""
              data-git-dir={key}
              aria-expanded={open}
              title={node.path}
              onClick={() => onFold(key, open)}
              onKeyDown={(event) => {
                // ← folds, → unfolds (the tree's own keys, VS Code's)
                if (event.key === 'ArrowLeft' && open) onFold(key, true)
                else if (event.key === 'ArrowRight' && !open) onFold(key, false)
                else return
                event.preventDefault()
              }}
              style={indent(depth)}
              className="flex w-full min-w-0 items-center gap-1 rounded-control py-1 pr-1 text-left font-mono text-meta text-brand-muted hover:bg-brand-soft/60"
            >
              <ChevronRight
                size={13}
                aria-hidden
                className={cn(
                  'shrink-0 text-brand-label transition-transform',
                  open && 'rotate-90',
                )}
              />
              <span className="min-w-0 flex-1 truncate">{node.name}</span>
            </Button>
          </li>,
        )
        if (open) walk(node.children, depth + 1)
        continue
      }
      const { file } = node
      const { key } = file
      const on = pick.wide && key === pick.selected
      rows.push(
        <li key={key}>
          <Button
            variant="plain"
            type="button"
            data-git-row=""
            data-git-file={key}
            data-git-pick={key}
            aria-current={on ? 'true' : undefined}
            title={file.path}
            onClick={() => pick.onSelect(key)}
            onFocus={() => {
              if (pick.wide) pick.onSelect(key)
            }}
            // a file sits under its folder's chevron, past it by the letter
            style={indent(depth)}
            className={cn(
              'flex w-full min-w-0 items-baseline gap-1 rounded-control py-1 pr-1 text-left font-mono text-meta',
              on ? 'bg-brand-soft text-brand-text' : 'hover:bg-brand-soft/60',
            )}
          >
            <span className="w-[13px] shrink-0 text-center text-brand-label">
              {file.code}
            </span>
            <span className="min-w-0 flex-1 truncate text-brand-text">
              {node.name}
            </span>
            {pick.wide ? null : (
              <span aria-hidden className="shrink-0 text-brand-label">
                ›
              </span>
            )}
          </Button>
        </li>,
      )
    }
  }
  walk(buildFileTree(items), base)
  return <ul className="grid gap-0.5">{rows}</ul>
}
