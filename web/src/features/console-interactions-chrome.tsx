// 交互调试 entries around the conversation: background task notifications,
// the git panel and churn, the status bar, session tags and toasts (split
// from console-interactions-sections.tsx, which keeps the prompts and the
// stream).
import { toast } from 'sonner'
import { Button } from '#/components/ui/button'
import type { Section } from './console-interactions-sections'
import { TaskEventRow } from './chat-command'
import type { Message } from './chat-thread'
import { GitStatusButton } from './session-git'
import { ReviewProvider } from './code-review'
import { GitStatusTag } from '#/components/deck/session-tags'
import {
  GitChurnDemo,
  StatusBarDemo,
  TagsDemo,
} from './console-interactions-demos'
import {
  GIT,
  GIT_COMMITS,
  GIT_DIFFS,
  TASK_NOTES,
} from './console-interactions-samples'
import { StatusFeedbackDemo } from './console-interactions-status-feedback'
import { AgentAvatarDemo } from './console-interactions-avatar'
import { repoAvatarSection } from './console-interactions-repo-avatar'
import { rowSwitchSection } from './console-interactions-row-switch'
import { sessionRowStatesSection } from './console-interactions-session-rows'
import { SkillsDemo } from './console-interactions-skills'
import { RepoLinksButton } from './repo-links'
import type { RepoLinksReply } from './repo-links-model'
import { RepoCapacityNotice } from './repo-links-open'
import { SessionRetitle } from './session-retitle'
import { SessionTitleHistorySection } from './session-title-history'

const TOASTS: Array<{ id: string; label: string; show: () => void }> = [
  { id: 'plain', label: '普通', show: () => toast('已复制引用') },
  {
    id: 'action',
    label: '带撤销',
    show: () =>
      toast('已清空输入', { action: { label: '撤销', onClick: () => {} } }),
  },
  {
    id: 'error',
    label: '错误',
    show: () => toast.error('复制引用失败：剪贴板不可用'),
  },
  {
    id: 'updated',
    label: '带副标题（已更新）',
    show: () =>
      toast('已更新到新版本', {
        id: 'demo-updated',
        description: '发布网页 513d7da6',
      }),
  },
  {
    id: 'sticky',
    label: '常驻（新版本）',
    show: () =>
      toast('有新版本', {
        id: 'demo-sticky',
        duration: Infinity,
        action: { label: '刷新', onClick: () => {} },
      }),
  },
  {
    id: 'long',
    label: '长文本',
    show: () =>
      toast(
        '已在 tmux 中打开：wezterm-config / dev-agent（会话 primary），终端窗口已切到前台',
      ),
  },
]

/**
 * Every kind of toast the console shows, from the real Toaster: a solid
 * card under the page's top bar, its action accent text, an error with its
 * icon; going back clears them (docs/web-ux.md §11).
 */
function ToastDemo() {
  return (
    <div className="flex flex-wrap gap-2">
      {TOASTS.map((kind) => (
        <Button
          key={kind.id}
          variant="plain"
          type="button"
          data-toast-kind={kind.id}
          onClick={kind.show}
          className="rounded-full bg-brand-surface px-3 py-1.5 text-caption"
        >
          {kind.label}
        </Button>
      ))}
    </div>
  )
}

const SAMPLE_REPO_LINKS: RepoLinksReply = {
  cli_available: true,
  cwd: '/home/yuns/github/wezterm-config',
  links: [
    {
      type: 'detected',
      source: 'detected:github',
      url: 'https://github.com/yunsii/wezterm-config',
      title: 'GitHub Repository',
    },
    {
      type: 'detected',
      source: 'detected:github',
      url: 'https://github.com/yunsii/wezterm-config/pulls',
      title: 'Pull Requests',
    },
    {
      type: 'local',
      source: 'settings:links.resources',
      url: 'https://wezdeck.yuns.love/console/sessions',
      title: 'WezDeck Web Console',
      description: 'Remote session & ticket deck',
    },
    {
      type: 'remote-shared',
      source: 'csv:#shared-links',
      url: 'https://docs.example.com/runbook',
      title: 'Team Runbook',
    },
  ],
}

/** a clean checkout, no upstream (the synced one adds upstream) */
const CLEAN = {
  staged: 0,
  unstaged: 0,
  untracked: 0,
  upstream: false,
  ahead: 0,
  behind: 0,
}

/** 任务轨迹 with steps (二级标题) under each goal */
function TitleStepsDemo() {
  return (
    <SessionTitleHistorySection
      sessionId="sample"
      sample
      history={[
        {
          title: 'sqlite3 迁移到 Node 内置模块',
          at: Date.now() - 7_200_000,
          ended_at: Date.now() - 1_800_000,
          source: 'auto',
          provider: 'grok',
          steps: [
            { title: '替换 sqlite3 调用', at: Date.now() - 7_000_000 },
            { title: '修复套件超时失败', at: Date.now() - 5_400_000 },
            { title: '核实 PFB 环境实测', at: Date.now() - 4_000_000 },
            { title: '起草上线反馈', at: Date.now() - 2_400_000 },
          ],
        },
        {
          title: '更新 lark-cli 技能包',
          at: Date.now() - 1_800_000,
          source: 'auto',
          provider: 'grok',
          steps: [{ title: '核对技能包版本', at: Date.now() - 1_500_000 }],
        },
      ]}
    />
  )
}

/** 任务轨迹: restore, re-title and steps */
function titleSections(): Array<Omit<Section, 'group'>> {
  return [
    {
      id: 'restore-auto-title',
      tags: ['common'],
      title: { zh: '恢复自动标题', en: 'Restore auto title' },
      source: {
        zh: '会话信息 › 任务轨迹：当前标题是手动名（Claude /rename、/clear 继承来的名字或网页改名）时出现；点了调 session.autotitle.update unlock，宿主记下交还的名字（released）并立刻重新生成一次',
        en: 'Session info › Task history: shown while the title is a manual name (Claude /rename, one inherited across /clear, or a web rename); it calls session.autotitle.update unlock, the host records the released name and regenerates at once',
      },
      keys: {
        zh: 'Tab 聚焦按钮，Enter 恢复',
        en: 'Tab to the button, Enter restores',
      },
      demo: (
        <SessionTitleHistorySection
          sessionId="sample"
          manual
          sample
          history={[
            { title: '组织管理', at: Date.now() - 3_600_000, source: 'manual' },
          ]}
        />
      ),
    },
    {
      id: 'retitle-guided',
      tags: ['common'],
      title: { zh: '按最新进展重新命名', en: 'Re-title from recent work' },
      source: {
        zh: '会话信息 › 任务轨迹：打开后调 session.autotitle.update suggest，宿主按最近的消息和步骤给 3 个候选；写一句引导（只用这一次，不保存）可重新生成；点候选调 apply，记成「选定」标题（不锁定，自动标题接着更新；手动名会先交还）',
        en: 'Session info › Task history: opening it calls session.autotitle.update suggest and the host answers 3 candidates from the recent messages and steps; a guidance line (used once, not stored) regenerates them; a pick calls apply and is recorded as a Picked title (not locked: auto-titling goes on; a manual name is handed back first)',
      },
      keys: {
        zh: '打开后焦点在引导框，Enter 重新生成，Tab 到候选后 Enter 采用，Esc 关闭',
        en: 'The guidance field is focused on open; Enter regenerates, Tab to a candidate and Enter applies it, Esc closes',
      },
      demo: <SessionRetitle sessionId="sample" sample />,
    },
    {
      id: 'title-steps',
      tags: ['common'],
      title: { zh: '二级标题与任务轨迹', en: 'Title steps in task history' },
      source: {
        zh: '自动标题第二行 STEP:（session_autotitle_steps.go）：主标题写整个会话的目标，当前子任务显示在会话页头标题下方，并记进任务轨迹对应目标下；收起时每个目标只显示最近 3 步',
        en: 'the auto-titler’s STEP: line (session_autotitle_steps.go): the title names the session goal, the current step shows under it in the session header and is recorded under that goal in Task history; collapsed, each goal shows its last 3 steps',
      },
      keys: {
        zh: 'Tab 聚焦「显示全部」，Enter 展开',
        en: 'Tab to “Show all”, Enter expands',
      },
      demo: <TitleStepsDemo />,
    },
  ]
}

/** around the conversation: tags, the status bar, git, toasts */
export function chromeSections(): Array<Omit<Section, 'group'>> {
  return [
    {
      id: 'skills',
      tags: ['common'],
      title: { zh: '能力与 / 补全', en: 'Skills and / completion' },
      source: {
        zh: '输入框上方「能力 N」：会话 agent 实际加载的 skill（session.skills：Claude 读转录 skill_listing、Codex 读 rollout、Grok 跑 inspect、Agy 扫 .agents/skills 与 ~/.gemini，session_skills.go），按来源分组、可搜索，点一项放进输入框；输入 / （Codex 为 $）弹出命令与能力补全',
        en: 'the 能力 N chip above the composer: the skills the session agent was actually given (session.skills: Claude transcript skill_listing, Codex rollout, Grok inspect, Agy .agents/skills & ~/.gemini — session_skills.go), grouped by origin and searchable, a tap drafts it; typing / (Codex $) opens command and skill completion',
      },
      keys: {
        zh: '/ 打开补全，↑ ↓ 选择，Tab / Enter 补全，Esc 关闭',
        en: '/ opens completion, ↑ ↓ move, Tab / Enter pick, Esc closes',
      },
      demo: <SkillsDemo />,
    },
    {
      id: 'task-notes',
      tags: ['claude'],
      title: { zh: '后台任务通知', en: 'Background task notifications' },
      source: {
        zh: '转录里的 task-notification（忙时为排队附件，空闲时为一条用户行）：Monitor 事件、Monitor 结束、后台命令结束；像终端一样在到达处显示一行，并挂到发起它的调用上（agent_claude.go taskNotification）',
        en: 'task-notification lines (a queued attachment while busy, a user line when idle): Monitor events, a Monitor ending, a background command ending; a row where it arrived, as the terminal prints it, and onto the call that started it (agent_claude.go taskNotification)',
      },
      keys: { zh: '无（长事件可点开）', en: 'None (a long event opens)' },
      demo: (
        <div className="grid gap-1">
          {TASK_NOTES.map((message: Message) => (
            <TaskEventRow key={message.text} message={message} />
          ))}
        </div>
      ),
    },
    {
      id: 'status-feedback',
      tags: ['common'],
      title: { zh: '同步与告警', en: 'Sync and alerts' },
      source: {
        zh: '同步、主机告警和页面渲染错误的示例。使用正式提示组件和固定数据。',
        en: 'Sample states for sync, host alerts and page rendering errors, using the live components.',
      },
      keys: {
        zh: '用 Tab 选中状态，按 Enter 或空格切换。',
        en: 'Focus a state with Tab and select it with Enter or Space.',
      },
      demo: <StatusFeedbackDemo />,
    },
    {
      id: 'toasts',
      tags: ['common'],
      title: { zh: '消息提示', en: 'Toasts' },
      source: {
        zh: '复制、发送命令、清空输入、错误、新版本等操作的结果提示（sonner，样式见 deck.css .deck-toast）；从当前页标题栏下方弹出，不挡返回按钮；离开页面（含返回）立即消失，新版本类全局提示除外（web-ux.md §11）',
        en: "results of copy, commands, clearing, errors, a new version… (sonner, styled by deck.css .deck-toast); they drop in under the page's top bar, never over its back button, and leave with the page — app-wide ones like a new version stay (web-ux.md §11)",
      },
      keys: {
        zh: '无（点按钮弹出对应提示）',
        en: 'None (each button shows that toast)',
      },
      demo: <ToastDemo />,
    },
    {
      id: 'status-bar',
      tags: ['common'],
      title: { zh: '底部状态栏', en: 'Status bar' },
      source: {
        zh: '输入框下方保留可行动信息：模型、git 改动、后台任务与额度（session_env.go / bg_detail.go）；分支和 worktree 归入会话信息的技术详情，后台任务向上浮出，不推动对话。上下文和额度在空间允许时显示在底栏，折叠的告警在标题栏补充',
        en: 'the composer keeps actionable essentials: model, git changes, background tasks and account limits (session_env.go / bg_detail.go); branch and worktree identity live in session information technical details. Background tasks open upward without moving the thread, while folded metrics surface in the header',
      },
      keys: { zh: '无（点各项查看）', en: 'None (tap an item)' },
      demo: <StatusBarDemo />,
    },
    {
      id: 'git-churn',
      tags: ['common'],
      title: { zh: 'git 改动频繁变化', en: 'Git counts churning' },
      source: {
        zh: 'agent 改文件时 git 数字每几秒就变：状态栏的 git 标签固定分段（零调暗、每段两位宽），宽度不变，后面的标签不挪动，状态栏始终一行',
        en: 'git counts change every few seconds while the agent edits: a fixed-segment git tag (zeros dimmed, two digits per segment) keeps its width, the tags after it hold still, the bar stays one line',
      },
      keys: { zh: '无', en: 'None' },
      demo: <GitChurnDemo />,
    },
    {
      id: 'session-tags',
      tags: ['common'],
      title: { zh: '会话标签', en: 'Session tags' },
      source: {
        zh: '会话列表的行与详情顶部共用同一个标签行（TagLine）：可换行，单个标签最长占满一整行，再长截断、悬停看全文；中性色标签用半透明底色，在两种底色上看起来一样',
        en: 'the list row and the header share one tag line (TagLine): it wraps, one tag takes at most a whole line (then truncates, full text on hover); neutral tags use a translucent fill that reads the same on both grounds',
      },
      keys: { zh: '无', en: 'None' },
      demo: <TagsDemo />,
    },
    sessionRowStatesSection(),
    rowSwitchSection(),
    {
      id: 'agent-avatar',
      tags: ['common'],
      title: { zh: '智能体头像角标', en: 'Agent avatar badges' },
      source: {
        zh: '会话列表、详情和新会话选择器共用 AgentAvatar；状态、不可用和后端角标在这里直接按实际尺寸渲染',
        en: 'The session list, detail and new-session picker share AgentAvatar; status, unavailable and backend badges render here at their actual sizes',
      },
      keys: { zh: '无', en: 'None' },
      demo: <AgentAvatarDemo />,
    },
    repoAvatarSection(),
    {
      id: 'repo-links',
      tags: ['common'],
      title: { zh: '仓库外链', en: 'Repository links' },
      source: {
        zh: '会话列表仓库分组标题栏 / 会话信息 / 快捷键 l：调用 repo.links 复用主机 vscode-links（含仓库主页及 .vscode/settings.json 自定义外链），支持搜索、方向键选择与复制链接',
        en: 'session list repo headers / Session info / key l: reads repo.links via the host vscode-links CLI (repo homepage plus .vscode/settings.json links), with search, arrow-key navigation and copy URL',
      },
      keys: {
        zh: 'l 打开，↑ ↓ 选择，Enter 新标签打开，Esc 清空搜索 / 关闭',
        en: 'l opens, ↑ ↓ move, Enter opens in a new tab, Esc clears search / closes',
      },
      demo: (
        <div data-testid="repo-links-demo" className="flex flex-wrap gap-2">
          <RepoLinksButton
            target={{
              label: 'wezdeck',
              repo: '/home/yuns/github/wezterm-config',
            }}
            sample={SAMPLE_REPO_LINKS}
          />
        </div>
      ),
    },
    {
      id: 'repo-capacity',
      tags: ['common'],
      title: { zh: '仓库工作树容量告警', en: 'Repository worktree capacity' },
      source: {
        zh: 'sessions 回复的 repo_capacity（repo_capacity.go，复用 30 秒工作树缓存）：已用到上限 80% 时顶部全局横幅显示黄色 N/上限，到上限变红（主机资源告警优先）；点「查看详情」在仓库面板顶部说明原因和释放办法',
        en: 'repo_capacity on the sessions reply (repo_capacity.go, reusing the 30 s worktree cache): the global banner shows N/limit in amber from 80 % and red at the limit (host resource alerts go first); View details explains why and how to free slots at the top of the repository sheet',
      },
      keys: {
        zh: 'Tab 聚焦「查看详情」，Enter 打开',
        en: 'Tab to View details, Enter opens',
      },
      demo: <RepoCapacityDemo />,
    },
    ...titleSections(),
    {
      id: 'git-status',
      tags: ['common'],
      title: { zh: 'git 状态面板', en: 'Git status panel' },
      source: {
        zh: '头部分支旁的 +S ~U ?T ↑A ↓B 标签（git_status.go 随轮询）；点开全屏弹窗读 session.git：一个列表，未提交的文件按状态分组、组内是目录树，下面是未推送 / 未拉取与最近提交（session_git.go）；点文件读 session.git.diff 看 diff、点提交读 session.git.commit 看说明与各文件改动（宽屏左右两栏、↑↓ 切换；手机逐层进入，‹ / Esc 返回）',
        en: 'the +S ~U ?T ↑A ↓B tag beside the branch (git_status.go, on the poll); tapping it opens a full-window dialog reading session.git: one list — the uncommitted files by state, each a folder tree, then unpushed / unpulled and recent commits (session_git.go); a file reads session.git.diff, a commit session.git.commit — its message and per-file changes (wide: two panes, ↑↓ between rows; phone: a step, ‹ / Esc back)',
      },
      keys: {
        zh: '↑ ↓ / j k 在文件、目录与提交间移动，← → 折叠 / 展开目录，Esc 关闭（手机详情页先返回）；diff 里点行（Shift 扩选）或聚焦后 j k / J K 选行，c 写评论，Ctrl+Enter 添加，底部「发到会话」',
        en: '↑ ↓ / j k between files, folders and commits, ← → fold / unfold a folder, Esc closes (a phone detail goes back first); in a diff click a line (Shift stretches) or, focused, j k / J K, c comments, Ctrl+Enter adds, 发到会话 at the bottom',
      },
      demo: (
        <div className="grid gap-2 text-meta text-brand-label">
          <span className="flex items-center gap-2">
            {/* the header's tag itself: tap it (or Enter / Space) */}
            点标签打开 →
            {/* a diff's lines take review comments; 发到会话 shows the
                message in a toast here (a session puts it in the composer) */}
            <ReviewProvider
              sessionId="interactions-git"
              send={(text) => toast(text, { id: 'review-sent' })}
            >
              <GitStatusButton
                id="sample"
                git={GIT.status}
                sample={GIT}
                sampleDiffs={GIT_DIFFS}
                sampleCommits={GIT_COMMITS}
              />
            </ReviewProvider>
          </span>
          <span
            data-testid="git-clean-tags"
            className="flex items-center gap-2"
          >
            没有改动时 →
            <GitStatusTag git={{ ...CLEAN, upstream: true }} />
            <GitStatusTag git={CLEAN} />
          </span>
        </div>
      ),
    },
  ]
}

function RepoCapacityDemo() {
  return (
    <div data-testid="repo-capacity-demo" className="grid gap-2">
      <RepoCapacityNotice
        warning={{
          target: {
            label: 'wezdeck',
            repo: '/home/yuns/github/wezterm-config',
          },
          capacity: { count: 54, limit: 64, level: 'warn' },
        }}
      />
      <RepoCapacityNotice
        warning={{
          target: { label: 'pollo', repo: '/home/yuns/github/pollo' },
          capacity: { count: 64, limit: 64, level: 'full' },
        }}
      />
    </div>
  )
}
