import { describe, expect, it } from 'vitest'

import { buildFileTree, treeOrder } from '#/features/git-file-tree'
import type { GitFile } from '#/features/session-git'

const f = (path: string): GitFile => ({ path, state: 'modified', code: 'M' })

type Shape = string | [string, Array<Shape>]
const shape = (nodes: ReturnType<typeof buildFileTree>): Array<Shape> =>
  nodes.map((node) =>
    node.kind === 'file' ? node.name : [node.name, shape(node.children)],
  )

describe('git file tree', () => {
  it('joins single-folder chains and lists folders first, by name', () => {
    const tree = buildFileTree([
      f('web/src/features/session-git.tsx'),
      f('web/src/features/git-file-tree.tsx'),
      f('README.md'),
      f('native/wezdeck-host/session_git.go'),
      f('native/wezdeck-host/internal/hostlog/log.go'),
      f('.cnb.yml'),
    ])
    expect(shape(tree)).toEqual([
      [
        'native/wezdeck-host',
        [['internal/hostlog', ['log.go']], 'session_git.go'],
      ],
      ['web/src/features', ['git-file-tree.tsx', 'session-git.tsx']],
      '.cnb.yml',
      'README.md',
    ])
  })

  it('keeps a root file a root file', () => {
    expect(shape(buildFileTree([f('.code-review/OWNERS'), f('a')]))).toEqual([
      ['.code-review', ['OWNERS']],
      'a',
    ])
  })

  it('orders files as the tree shows them', () => {
    expect(
      treeOrder([f('z.md'), f('a/b.ts'), f('a/a.ts')]).map((x) => x.path),
    ).toEqual(['a/a.ts', 'a/b.ts', 'z.md'])
  })
})
