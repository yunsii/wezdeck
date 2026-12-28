// 交互调试 › 界面规范: the page-level patterns of docs/web-ux.md drawn with
// the pages' own components fed samples, never a copy — the 会话 list's
// bars, view tabs, rows and skeleton; settings rows with a switch; buttons,
// checkbox, count badges, tags — in both themes side by side (ThemeScope),
// to compare without switching. A pattern changes in the page's component
// and shows here by itself.
import { PanelsTopLeft } from 'lucide-react'
import { useId, useState } from 'react'

import { BarTitle, ListBar } from '#/components/deck/bar'
import {
  HeaderIconButton,
  PrimaryAction,
  SearchTrigger,
} from '#/components/deck/list-header'
import { SessionTag } from '#/components/deck/session-tags'
import { ThemeScope } from '#/components/deck/theme-scope'
import type { ScopedTheme } from '#/components/deck/theme-scope'
import { Button } from '#/components/ui/button'
import { Checkbox } from '#/components/ui/checkbox'
import { ContentReveal } from '#/components/ui/content-reveal'
import { CountBadge } from '#/components/ui/count-badge'
import { SettingRow } from '#/components/ui/setting-row'
import { Switch } from '#/components/ui/switch'
import { chatOf, inert } from './console-interactions-session-rows'
import type { Sample } from './console-interactions-session-rows'
import { chatPreview } from './session-chats'
import { ChatListItem } from './session-list-item'
import { SessionListSkeleton } from './session-skeleton'
import { TagFilterTrigger } from './session-tag-filter'
import { useChatPreviewLabels } from './session-chat-badges'
import { useChatTimeLabel } from './chat-time-label'
import type { Section } from './console-interactions-sections'
import { RollDemo } from './console-interactions-roll'

// the real 会话 row (ChatListItem), as 交互调试 › 会话行状态 renders it: a
// hand-drawn copy went stale twice (status marks for avatars, a status
// word on the second line)
const ROWS: Array<Pick<Sample, 'id' | 'rows' | 'unread'>> = [
  {
    id: 'kit-a',
    rows: [
      {
        status: 'running',
        title: '工单流程图 + 节点交互',
        last_prompt: '加上节点点击',
        activity: {
          role: 'tool',
          tool: 'Bash',
          text: 'Bash pnpm test',
          pending: true,
        },
      },
    ],
  },
  {
    id: 'kit-b',
    rows: [
      {
        status: 'waiting',
        waiting_kind: 'permission',
        agent: 'codex',
        title: 'R2 直传自动重试',
        last_prompt: '允许执行 git push',
        tags: ['待跟进'],
      },
    ],
    unread: 2,
  },
  {
    id: 'kit-c',
    rows: [
      {
        status: 'done',
        agent: 'grok',
        title: '周报读哪张表',
        last_reply: '两张表合并统计',
      },
    ],
    unread: 1,
  },
  {
    id: 'kit-d',
    rows: [
      {
        status: 'done',
        turn_failed: true,
        agent: 'agy',
        title: '迁移 skills 到内网',
        last_reply: 'npm 403',
      },
    ],
  },
]

/** the rows through the real ChatListItem; a tap selects, never navigates */
function KitRows({
  count = ROWS.length,
  selected,
  onSelect,
}: {
  count?: number
  selected?: string
  onSelect?: (id: string) => void
}) {
  const labels = useChatPreviewLabels()
  const timeOf = useChatTimeLabel()
  const chats = ROWS.slice(0, count).map(chatOf)
  return (
    <>
      <ul
        className="chat-list"
        onClickCapture={(event) => {
          const row = (event.target as HTMLElement).closest<HTMLElement>(
            '[data-session]',
          )
          inert(event)
          if (row?.dataset.session) onSelect?.(row.dataset.session)
        }}
        onContextMenuCapture={inert}
      >
        {chats.map((chat) => (
          <ChatListItem
            key={chat.key}
            chat={chat}
            selected={selected}
            replace={false}
            preview={chatPreview(chat.focus, labels)}
            timeOf={timeOf}
          />
        ))}
      </ul>
    </>
  )
}

/** the 会话 list's head and rows as the page draws them: ListBar (title,
 * search, tag button, terminal windows, 新会话) and ChatListItem rows — the
 * page's own pieces, fed samples (one list, no view tabs) */
function ListDemo() {
  const [selected, setSelected] = useState(chatOf(ROWS[1]).focus.id)
  return (
    <div className="overflow-hidden rounded-card bg-brand-surface">
      <ListBar>
        <BarTitle>会话</BarTitle>
        <SearchTrigger label="搜索会话" onOpen={() => {}} />
        <TagFilterTrigger filter="" onOpen={() => {}} />
        <HeaderIconButton label="终端窗口">
          <PanelsTopLeft size={17} aria-hidden />
        </HeaderIconButton>
        <PrimaryAction label="新会话" onClick={() => {}} />
      </ListBar>
      <KitRows selected={selected} onSelect={setSelected} />
    </div>
  )
}

function SettingsDemo() {
  // two copies (one per theme): ids must not repeat
  const id = useId()
  const [on, setOn] = useState(true)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [fail, setFail] = useState(false)
  const change = (next: boolean) => {
    const before = on
    setOn(next)
    setPending(true)
    setError('')
    setTimeout(() => {
      setPending(false)
      if (fail) {
        setOn(before)
        setError('切换失败：主机没有响应，已恢复原状态')
      }
    }, 1_200)
  }
  return (
    <div className="overflow-hidden rounded-card bg-brand-surface">
      <SettingRow
        id={id}
        label="One Client (WARP)"
        hint={
          pending ? (on ? '正在连接…' : '正在断开…') : on ? '已连接' : '已断开'
        }
        control={
          <Switch
            id={id}
            checked={on}
            pending={pending}
            disabled={pending}
            onCheckedChange={change}
            aria-label="One Client (WARP)"
          />
        }
        error={error || undefined}
      />
      <SettingRow
        label="模拟主机失败"
        hint="打开后下一次切换会回滚并在行下提示"
        control={
          <Switch
            checked={fail}
            onCheckedChange={setFail}
            aria-label="模拟主机失败"
          />
        }
      />
    </div>
  )
}

/** the list's first read: the page's own SessionListSkeleton, then rows at
 * the same size */
function LoadingDemo() {
  const [loading, setLoading] = useState(false)
  const reload = () => {
    setLoading(true)
    setTimeout(() => setLoading(false), 1_500)
  }
  return (
    <div className="grid gap-2">
      <div className="overflow-hidden rounded-card bg-brand-surface">
        <ContentReveal loading={loading} skeleton={<SessionListSkeleton />}>
          <KitRows count={3} />
        </ContentReveal>
      </div>
      <Button
        size="sm"
        variant="ghost"
        className="justify-self-start"
        onClick={reload}
      >
        重新加载（骨架与内容同尺寸）
      </Button>
    </div>
  )
}

/** the palette at a glance: buttons enabled and disabled, a checkbox,
 * every count tone, tags */
function ControlsDemo() {
  const id = useId()
  return (
    <div className="grid gap-3 rounded-card bg-brand-surface p-3">
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm">保存</Button>
        <Button size="sm" disabled>
          保存
        </Button>
        <Button size="sm" variant="outline">
          取消
        </Button>
        <Button size="sm" variant="ghost">
          更多
        </Button>
      </div>
      <div className="flex flex-wrap items-center gap-3 text-body">
        <label htmlFor={`${id}-off`} className="flex items-center gap-2">
          <Checkbox id={`${id}-off`} /> 未勾选
        </label>
        <label htmlFor={`${id}-on`} className="flex items-center gap-2">
          <Checkbox id={`${id}-on`} defaultChecked /> 已勾选
        </label>
      </div>
      <div className="flex flex-wrap items-center gap-2 text-caption text-brand-label">
        {(['action', 'running', 'done', 'error', 'neutral'] as const).map(
          (tone) => (
            <span key={tone} className="flex items-center gap-1">
              {tone}
              <CountBadge n={3} tone={tone} />
            </span>
          ),
        )}
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <SessionTag>标签</SessionTag>
        <SessionTag tone="waiting">待跟进</SessionTag>
        <SessionTag tone="done">已合并</SessionTag>
        <SessionTag tone="accent">强调</SessionTag>
      </div>
    </div>
  )
}

function UxKit() {
  return (
    <div className="grid gap-4">
      <ListDemo />
      <ControlsDemo />
      <SettingsDemo />
      <LoadingDemo />
    </div>
  )
}

const THEMES: Array<[ScopedTheme, string]> = [
  ['light', '浅色'],
  ['dark', '暗色'],
]

/** the kit in both themes: side by side when the stage is wide, else one
 * under the other — palette changes compared without switching the page */
function UxKitDemo() {
  return (
    <div data-testid="ux-kit" className="@container">
      <div className="grid gap-4 @2xl:grid-cols-2">
        {THEMES.map(([theme, label]) => (
          <ThemeScope
            key={theme}
            theme={theme}
            className="grid content-start gap-2 rounded-panel p-3"
          >
            <span
              data-ux-theme={theme}
              className="text-meta font-semibold text-brand-label"
            >
              {label}
            </span>
            <UxKit />
          </ThemeScope>
        ))}
      </div>
    </div>
  )
}

/** the page-level patterns of docs/web-ux.md */
export function uxSections(): Array<Omit<Section, 'group'>> {
  return [
    {
      id: 'ux-kit',
      tags: ['common'],
      title: { zh: '界面规范组件', en: 'Interface patterns' },
      source: {
        zh: '浅色、暗色两份并排渲染（窄屏上下排），改配色不用切主题就能对比。docs/web-ux.md：列表头（填充搜索、无边图标、唯一实心主操作、筛选在顶部且计数为不占宽的角标）、Telegram 实心选中行、统一详情头、设置行 + 开关（乐观切换、失败回滚并在行下提示）、与内容同尺寸的骨架。页面逐个迁移到这些组件，改规范先改这里',
        en: 'Rendered in light and dark side by side (stacked when narrow), to compare a palette change without switching themes. docs/web-ux.md: list header (filled search, ghost icons, one solid create action, filter on top with corner count badges), Telegram-solid selected row, one detail header, setting rows with a switch (optimistic, rolled back with an inline error), skeletons at the content’s size. Pages move onto these one by one; change a pattern here first',
      },
      keys: {
        zh: '「收件箱 +7 / 清零」改计数：标签和滑块不动；点行切换选中；开关可模拟失败',
        en: '“收件箱 +7 / 清零” change the count: labels and thumb stay put; tap a row to select; the switch can simulate a failure',
      },
      demo: <UxKitDemo />,
    },
    {
      id: 'ux-roll',
      tags: ['common'],
      title: { zh: '数字滚动与文字换态', en: 'Rolling numbers and labels' },
      source: {
        zh: 'components/ui/roll.tsx（参考 motion-craft-lab 的 RollingNumber / BlurSwap）：计数、百分比逐位滚动，增大向上、减小向下；短标签换字时新字从下方滚入。只动 top、不做淡入淡出也不用 transform，高分屏不会生出 GPU 图层。用在导航与筛选角标、状态栏 git 计数、上下文百分比、「转到后台」',
        en: 'components/ui/roll.tsx (after motion-craft-lab’s RollingNumber / BlurSwap): counts and percentages roll digit by digit, up when they grow and down when they shrink; a short label rolls its new text up. It moves `top` only — no fade, no transform — so fractional-DPR screens grow no GPU layer. Used by nav and filter badges, the status bar’s git counts, the context percentage and “Run in background”',
      },
      keys: {
        zh: '按钮各改一次值；上方「慢放 0.4×」可逐帧看',
        en: 'Each button changes one value; “Slow 0.4×” above lets you watch frame by frame',
      },
      demo: <RollDemo />,
    },
  ]
}
