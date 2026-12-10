// Sample data for 交互调试 (console-interactions.tsx): one of each special
// interaction the session page renders, fed to the real components.
import type { Message } from './chat-thread'
import type { Elicitation } from './session-elicitation'
import type { PendingCall } from './session-permission'
import type { BgTask } from './session-background'
import type { GitDetail } from './session-git'
import type { GitFileDiff } from './session-git-diff'
import type { GitCommitDetail } from './session-git-commit'
import type { WorkstationDirection } from './session-worktree-manager'

export const STATUS_WORKTREE_PATHS = {
  primary: '/workspace/wezdeck',
  agent: '/workspace/.worktrees/wezdeck/dev-agent',
  probe: '/workspace/.worktrees/wezdeck/task-probe',
  ready: '/workspace/.worktrees/wezdeck/dev-ready',
}

export const STATUS_WORKSTATIONS: WorkstationDirection[] = [
  {
    name: 'agent',
    description: 'Agent 工具与注意力',
    slots: [
      {
        path: STATUS_WORKTREE_PATHS.agent,
        name: 'dev-agent',
        branch: 'dev/agent',
        description: 'Agent 工具与注意力',
        state: 'running',
        sessions: ['demo-agent'],
      },
    ],
  },
  {
    name: 'probe',
    description: '隔离验证',
    slots: [
      {
        path: STATUS_WORKTREE_PATHS.probe,
        name: 'task-probe',
        branch: '',
        description: '隔离验证',
        state: 'detached',
      },
    ],
  },
  {
    name: 'ready',
    description: '已交付的空闲工作树',
    slots: [
      {
        path: STATUS_WORKTREE_PATHS.ready,
        name: 'dev-ready',
        branch: 'dev/ready',
        head: 'a'.repeat(40),
        description: '已交付的空闲工作树',
        state: 'idle',
      },
    ],
  },
]

export const ASK_ONE: Elicitation = {
  questions: [
    {
      header: '数据源',
      question: '周报读哪张表？',
      options: [
        { label: 'dev_report', description: '开发周报明细' },
        { label: 'team_stat', description: '团队统计汇总' },
        { label: '都读', description: '合并两张表' },
      ],
    },
  ],
}
// an option with a preview: the TUI draws it on the right, the phone under
// the option; a digit only moves there, so a tap sends digit + Enter
export const ASK_PREVIEW: Elicitation = {
  questions: [
    {
      header: '发送',
      question: '给 Gavin 的消息用右边这版，确认就以你的身份发出？',
      has_preview: true,
      options: [
        {
          label: '就发这版',
          preview:
            'Hi Gavin，确认两件事：\n1. 生产是否开着 mock？\n2. 这是预期的吗？',
        },
        { label: '只问前一点', preview: 'Hi Gavin，生产是否开着 mock？' },
        {
          // a box-drawn mockup: its lines must not wrap on a phone
          label: '附一张示意',
          preview:
            '┌──────────────────────────┐   ┌──────────────────────────┐\n│ ◉ 会话列表分组     07:41 │ → │ ◉ 会话列表分组     07:42 │\n│ ▸ 运行 pnpm test         │   │ ↑ 编辑 session-list.tsx  │\n└──────────────────────────┘   └──────────────────────────┘',
        },
        { label: '先不发' },
      ],
    },
  ],
}
export const ASK_MANY: Elicitation = {
  questions: [
    ...ASK_ONE.questions,
    {
      header: '范围',
      question: '统计哪几周？',
      options: [{ label: '本周' }, { label: '近四周' }],
    },
  ],
}
// a multi-select question first, as in a real ask (2026-12-04): its
// "Type something" row is ticked by the paste and finished with Tab, Enter
export const ASK_MULTI: Elicitation = {
  questions: [
    {
      header: '现象',
      question: '排队消息落定时，你看到的「不丝滑」是哪种？',
      multi_select: true,
      options: [
        { label: '整页跳一下', description: '整段对话上下跳了一下' },
        { label: '半透明转实色太突兀' },
        { label: '气泡挪了位置' },
      ],
    },
    ASK_MANY.questions[1],
  ],
}
export const GROK_ASK_MANY: Elicitation = {
  tool_call_id: 'grok-ask-demo',
  questions: [
    {
      question: '周报采用哪种数据源？',
      options: [
        { label: 'dev_report' },
        { label: 'team_stat' },
        { label: 'project_daily' },
        { label: 'commit_log' },
        { label: 'ticket_events' },
        { label: '第六项：合并数据源', description: '验证数字 6 与 Enter' },
      ],
    },
    {
      question: '报告包含哪些部分？',
      multi_select: true,
      options: [
        { label: '本周进展' },
        { label: '风险与阻塞' },
        { label: '下周计划' },
      ],
    },
  ],
}
export const BASH: PendingCall = {
  tool: 'Bash',
  text: 'Bash git push origin master',
  body: 'git push origin master',
}
export const EDIT: PendingCall = {
  tool: 'Edit',
  text: 'Edit /r/web/src/lib/upload.ts',
  file: '/r/web/src/lib/upload.ts',
  body: '@@ -8,3 +8,3 @@\n // a phone screenshot is megabytes of PNG\n-const LONG_EDGE = 1600\n+const LONG_EDGE = 1920\n export async function shrinkImage(file: Blob) {',
}
export const PLAN: PendingCall = {
  tool: 'ExitPlanMode',
  text: 'ExitPlanMode',
  plan: true,
  body: '## 计划\n\n1. relay 下发等待确认的工具调用\n2. 网页渲染确认卡片\n3. 交互调试页加入对照',
}
export const SCREEN =
  ' Do you want to proceed?\n ❯ 1. Yes\n   2. Yes, and don’t ask again for git push commands\n   3. No, and tell Claude what to do differently (esc)'
export const COMPACT: Array<Message> = [
  { role: 'user', text: '继续上一轮的重构' },
  {
    role: 'system',
    kind: 'compact',
    text: 'auto',
    body: '上下文摘要：已完成 A、B，待做 C。',
    ts: '2026-11-23T10:00:00Z',
  },
  { role: 'assistant', text: '好的，接着做 C。' },
]
export const SLASH: Array<Message> = [
  {
    role: 'system',
    kind: 'slash',
    text: '/model opus',
    body: 'Set model to Opus 5.5',
  },
  {
    role: 'system',
    kind: 'slash',
    text: '/context',
    body: 'Context usage\n  System prompt   3.1k\n  Messages       48.2k\n  Free           120k',
  },
]
/** a running foreground Bash: its row offers 转到后台 (short and long command) */
export const RUNNING = (command: string): Array<Message> => [
  {
    role: 'tool',
    tool: 'Bash',
    kind: 'command',
    text: `Bash ${command}`,
    pending: true,
  },
]
export const RUNNING_SHORT = 'pnpm test'
export const RUNNING_LONG =
  'cd /home/yuns/github/wezterm-config/web && corepack pnpm exec lingui extract >/dev/null 2>&1; cd .. && scripts/dev/check-web.sh 2>&1 | tail -2'
/** background tasks: a described Bash with output, a long Monitor, an id only */
export const BACKGROUND: Array<BgTask> = [
  {
    id: 'b7k2m9',
    type: 'shell',
    summary: 'task:b7k2m9',
    tool: 'Bash',
    label: 'Run the web cdp tests',
    command:
      'scripts/dev/web-affected-tests.sh --run web/tests/chat-stream.cdp.test.ts',
    started: new Date(Date.now() - 95_000).toISOString(),
    at: 3,
    tail: [
      '✓ tests/chat-stream.cdp.test.ts (1 test) 4446ms',
      ' Test Files  1 passed (1)',
    ],
  },
  {
    id: 'mon4x1',
    type: 'monitor',
    summary: 'task:mon4x1',
    tool: 'Monitor',
    label: 'Watch the relay log for git_status rows slower than 300 ms',
    command:
      'tail -F ~/.local/state/wezterm-runtime/logs/relay.log | grep --line-buffered git_status',
    started: new Date(Date.now() - 12 * 60_000).toISOString(),
  },
  { id: 'q93hz0', type: 'shell', summary: 'task:q93hz0' },
]
/** git status of a checkout: staged / modified / untracked, 2 ahead, 1 behind */
export const GIT: GitDetail = {
  status: {
    staged: 1,
    unstaged: 2,
    untracked: 3,
    upstream: true,
    ahead: 2,
    behind: 1,
  },
  branch: 'master',
  upstream: 'origin/master',
  files: [
    { path: 'web/src/features/session-git.tsx', state: 'staged', code: 'A' },
    {
      path: 'native/wezdeck-host/session_git.go',
      state: 'modified',
      code: 'M',
    },
    { path: 'docs/remote-sessions.md', state: 'modified', code: 'M' },
    {
      path: 'web/tests/session-git.cdp.test.ts',
      state: 'untracked',
      code: '?',
    },
    {
      path: 'native/wezdeck-host/session_git_test.go',
      state: 'untracked',
      code: '?',
    },
    { path: 'tmp/notes.md', state: 'untracked', code: '?' },
  ],
  ahead: [
    {
      sha: '2f44707',
      subject:
        'fix(web): 运行中插入新工具调用时状态栏不再跳动，整段对话平滑长高',
      body: '- 新的一组工具调用一次性加出整块（逐帧测得状态行先被顶下 128px、每多一行 24px，再滑回）\n- 平滑长高从单条回复提升到整段对话：会话活跃时对话条目外层每帧向真实高度缓动，贴底每帧跟到底，状态行固定',
      author: 'Yuns',
      at: Date.now() - 20 * 60_000,
    },
    {
      sha: '8b26f35',
      subject: 'feat(web): 后台任务显示说明、命令、运行时长与最新输出',
      author: 'Yuns',
      at: Date.now() - 50 * 60_000,
    },
  ],
  behind: [
    {
      sha: '9c1e0aa',
      subject: 'docs: split web-pwa.md by decision domain',
      author: 'Yuns',
      at: Date.now() - 5 * 60_000,
    },
  ],
  recent: [
    {
      sha: '2f44707',
      subject: 'fix(web): 运行中插入新工具调用时状态栏不再跳动',
      author: 'Yuns',
      at: Date.now() - 20 * 60_000,
    },
    {
      sha: '8b26f35',
      subject: 'feat(web): 后台任务显示说明、命令、运行时长与最新输出',
      author: 'Yuns',
      at: Date.now() - 50 * 60_000,
    },
    {
      sha: '3d99814',
      subject: 'fix(web): 长回复流式写出时回复容器平滑长高',
      author: 'Yuns',
      at: Date.now() - 90 * 60_000,
    },
  ],
}
/** task notifications as the thread shows them (kind "task") */
export const TASK_NOTES: Array<Message> = [
  {
    role: 'system',
    kind: 'task',
    text: 'Monitor event: "test 部署 #13241 阶段进度"',
    body: '[cmdb deploy] #13241 [5.9m] ✓ 推送镜像 30s\ntrace 0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
  },
  {
    role: 'system',
    kind: 'task',
    text: 'Monitor event: "coco-forge PR #1381 合入与发版进度"',
    body: '⛔ 平台闸门 blocked_on=status_check\n→ 平台这一关没过，不会自动合入\nci: lint ok · unit ok · e2e failed (2)\nretry in 60s\nlast run: https://ci.example/run/4412',
  },
  {
    role: 'system',
    kind: 'task',
    text: 'Monitor "test 部署 #13241 阶段进度" stream ended',
  },
  {
    role: 'system',
    kind: 'task',
    text: 'Monitor "等待 4aeee8bf 异步回归成功或失败" script failed (exit code 1)',
  },
  {
    role: 'system',
    kind: 'task',
    text: 'Background command "推送 test 分支并部署 test" completed (exit code 0)',
  },
]

/** the diffs of GIT's files (git 抽屉 picks one), keyed by gitFileKey */
export const GIT_DIFFS: Record<string, GitFileDiff> = {
  'staged:web/src/features/session-git.tsx': {
    path: 'web/src/features/session-git.tsx',
    state: 'staged',
    patch: [
      '@@ -0,0 +1,6 @@',
      "+import { useQuery } from '@tanstack/react-query'",
      '+',
      '+export function GitDiffPane({ id }: { id: string }) {',
      "+  const read = useQuery({ queryKey: ['git-diff', id] })",
      '+  return <pre>{read.data?.patch}</pre>',
      '+}',
    ].join('\n'),
    additions: 6,
    deletions: 0,
  },
  'modified:native/wezdeck-host/session_git.go': {
    path: 'native/wezdeck-host/session_git.go',
    state: 'modified',
    patch: [
      '@@ -84,7 +84,8 @@ func sessionGit(args json.RawMessage) (any, error) {',
      ' \tstart := time.Now()',
      '-\tout, err := gitOutput(cwd, "status", "--porcelain=v2", "--branch")',
      '+\td, err := checkoutStatus(cwd)',
      ' \tif err != nil {',
      '-\t\treturn nil, errors.New("not a git checkout")',
      '+\t\treturn nil, err',
      ' \t}',
      '+\t// the lists are read on open only',
      ' \tif d.Upstream != "" {',
    ].join('\n'),
    additions: 3,
    deletions: 2,
  },
  'modified:docs/remote-sessions.md': {
    path: 'docs/remote-sessions.md',
    state: 'modified',
    patch: [
      '@@ -40,3 +40,4 @@',
      ' The git tag opens the changed files and the commits.',
      '+Each file opens its diff in the drawer.',
      ' ',
    ].join('\n'),
    additions: 1,
    deletions: 0,
    truncated: true,
  },
  'untracked:web/tests/session-git.cdp.test.ts': {
    path: 'web/tests/session-git.cdp.test.ts',
    state: 'untracked',
    patch: [
      '@@ -0,0 +1,3 @@',
      "+describe('Git drawer', () => {",
      "+  it('shows a diff', async () => {})",
      '+})',
    ].join('\n'),
    additions: 3,
    deletions: 0,
  },
  'untracked:native/wezdeck-host/session_git_test.go': {
    path: 'native/wezdeck-host/session_git_test.go',
    state: 'untracked',
    patch: '',
    additions: 0,
    deletions: 0,
    binary: true,
  },
  'untracked:tmp/notes.md': {
    path: 'tmp/notes.md',
    state: 'untracked',
    patch: '@@ -0,0 +1,1 @@\n+- 抽屉宽屏两栏，手机逐层',
    additions: 1,
    deletions: 0,
  },
}

/** the commits of GIT's lists opened (git 抽屉 › 提交), by sha */
const commitOf = (sha: string) =>
  [...GIT.ahead, ...GIT.behind, ...GIT.recent].find((c) => c.sha === sha)!
export const GIT_COMMITS: Record<string, GitCommitDetail> = {
  '2f44707': {
    ...commitOf('2f44707'),
    files: [
      {
        path: 'web/src/features/chat-thread.tsx',
        status: 'M',
        additions: 3,
        deletions: 1,
        patch: [
          '@@ -120,6 +120,8 @@ export function ChatThread() {',
          '   const items = useItems(id)',
          '-  const height = useHeight(items)',
          '+  // ease toward the real height every frame while live',
          '+  const height = useEasedHeight(items, live)',
          '+  useStickToBottom(scroller, height)',
          '   return (',
        ].join('\n'),
      },
      {
        path: 'web/src/features/chat-ease.ts',
        status: 'A',
        additions: 2,
        deletions: 0,
        patch: [
          '@@ -0,0 +1,2 @@',
          '+export const useEasedHeight = (items: unknown[], live: boolean) =>',
          '+  live ? items.length * 24 : 0',
        ].join('\n'),
      },
      {
        path: 'web/public/thread-demo.png',
        status: 'M',
        additions: 0,
        deletions: 0,
        binary: true,
        patch: '',
      },
    ],
  },
  '8b26f35': {
    ...commitOf('8b26f35'),
    files: [
      {
        path: 'web/src/features/session-background.tsx',
        status: 'M',
        additions: 2,
        deletions: 0,
        patch: [
          '@@ -40,3 +40,5 @@',
          '   <span>{task.label}</span>',
          '+  <span>{elapsed(task.started)}</span>',
          '+  <span>{task.tail.at(-1)}</span>',
        ].join('\n'),
      },
    ],
  },
  '9c1e0aa': {
    ...commitOf('9c1e0aa'),
    files: [
      {
        path: 'docs/web-pwa.md',
        status: 'M',
        additions: 0,
        deletions: 1,
        patch: '@@ -12,2 +12,1 @@\n ## Layouts\n-(moved to web-ux.md)',
      },
    ],
  },
  '3d99814': {
    ...commitOf('3d99814'),
    files: [
      {
        path: 'web/src/features/chat-reply.tsx',
        status: 'M',
        additions: 1,
        deletions: 1,
        patch: [
          '@@ -8,2 +8,2 @@',
          "-  className='reply'",
          "+  className='reply transition-[height]'",
        ].join('\n'),
      },
    ],
  },
}
