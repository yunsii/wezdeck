// 交互调试 · 会话行状态: the real 会话 list row (ChatListItem → ChatRow /
// ChatGroupRow) in every state it renders, inside a repository section as
// the list shows it. Rows are inert here: a tap or menu does nothing, so the
// samples never reach the host.
import type { MouseEvent } from 'react'

import { useLocale } from '#/lib/locale-context'
import { useEffect, useState } from 'react'

import type { SessionActivity, SessionCard } from './session-card'
import type { SessionChat } from './session-chats'
import { chatPreview } from './session-chats'
import { ChatListItem } from './session-list-item'
import { useChatPreviewLabels } from './session-chat-badges'
import { useChatTimeLabel } from './chat-time-label'
import type { Section } from './console-interactions-sections'

export type Sample = {
  id: string
  zh: string
  en: string
  rows: Array<Partial<SessionCard>>
  unread?: number
  dimmed?: boolean
  selected?: boolean
  /** dragged into place (拖动排序): ↕ beside the time */
  placed?: boolean
}

const minute = 60_000
const SAMPLES: Array<Sample> = [
  {
    id: 'running',
    zh: '运行中（还没有动作：显示提示词）',
    en: 'Running (no step yet: the prompt)',
    rows: [{ status: 'running', last_prompt: '把会话列表改成按仓库分组' }],
  },
  {
    id: 'running-progress',
    zh: '运行中 · 最新动作滚动（每 2 秒换一条）',
    en: 'Running · newest step rolls in (a new one every 2 s)',
    rows: [{ status: 'running', last_prompt: '把会话列表改成按仓库分组' }],
  },
  {
    id: 'waiting-permission',
    zh: '等你 · 权限确认',
    en: 'Waiting · permission',
    rows: [
      {
        status: 'waiting',
        waiting_kind: 'permission',
        last_prompt: '清掉构建产物再跑一遍',
      },
    ],
  },
  {
    id: 'waiting-question',
    zh: '等你 · 提问（无提示词）',
    en: 'Waiting · question (no prompt)',
    rows: [{ status: 'waiting', waiting_kind: 'question', last_prompt: '' }],
  },
  {
    id: 'done-unread',
    zh: '已完成 · 2 条未读',
    en: 'Done · 2 unread',
    rows: [{ status: 'done', last_reply: '改好了，测试都过了' }],
    unread: 2,
  },
  {
    id: 'failed',
    zh: '失败',
    en: 'Failed',
    rows: [{ status: 'done', turn_failed: true, last_reply: '网络超时' }],
  },
  {
    id: 'idle',
    zh: '空闲',
    en: 'Idle',
    rows: [{ status: 'idle', last_reply: '已经合进主线' }],
  },
  {
    id: 'monitor',
    zh: '回合已读，Monitor 还在跑（蓝点，预览仍是回复）',
    en: 'Turn read, a Monitor still runs (running dot, the reply stays)',
    rows: [
      {
        status: 'idle',
        last_reply: '评审已跑完，还在等质量检查',
        background: [{ id: 'm1', type: 'monitor', summary: '' }],
      },
    ],
  },
  {
    id: 'restarting',
    zh: '重启中（升级后恢复）',
    en: 'Restarting (after an upgrade)',
    rows: [{ status: 'idle', restart_pending: true }],
  },
  {
    id: 'draft',
    zh: '有草稿',
    en: 'Draft',
    rows: [{ status: 'idle', draft: '下一步把…', last_reply: '要继续吗？' }],
  },
  {
    id: 'tags',
    zh: '带标签',
    en: 'Tags',
    rows: [
      { status: 'running', last_prompt: '修登录页', tags: ['web', '加急'] },
    ],
  },
  {
    id: 'handled',
    zh: '已处理（收件箱 / 进行中里变暗，重新进入视图后消失）',
    en: 'Handled (dimmed in a view until it is re-read)',
    rows: [{ status: 'idle', last_reply: '已确认' }],
    dimmed: true,
  },
  {
    id: 'placed',
    zh: '手动排序（拖到这里，下次有动静前不按时间排）',
    en: 'Placed by hand (out of time order until its next event)',
    rows: [{ status: 'idle', last_reply: '先放这儿' }],
    placed: true,
  },
  {
    id: 'selected',
    zh: '选中 / 上次打开（同一种高亮）',
    en: 'Selected / last opened (same mark)',
    rows: [{ status: 'done', last_reply: '已经推送' }],
    selected: true,
  },
  {
    id: 'group',
    zh: '一个工作站两个会话（可折叠）',
    en: 'Two sessions in one workstation (folds)',
    rows: [
      { status: 'waiting', waiting_kind: 'permission', last_prompt: '跑迁移' },
      { status: 'running', agent: 'codex', last_prompt: '写测试' },
    ],
  },
]

/** the steps the progress sample cycles through */
const STEPS: Array<SessionActivity> = [
  { role: 'assistant', text: '先看列表现在怎么按视图过滤' },
  { role: 'tool', tool: 'Read', text: 'Read session-list.tsx' },
  { role: 'tool', tool: 'Edit', text: 'Edit session-view-groups.ts' },
  { role: 'tool', tool: 'Bash', text: 'Bash pnpm -s test:unit', pending: true },
  { role: 'assistant', text: '单测都过了，接着跑浏览器用例' },
]

/** one step after another, so the roll can be watched */
function useCycledStep() {
  const [index, setIndex] = useState(0)
  useEffect(() => {
    const timer = setInterval(
      () => setIndex((i) => (i + 1) % STEPS.length),
      2000,
    )
    return () => clearInterval(timer)
  }, [])
  return STEPS[index]
}

export const card = (
  id: string,
  index: number,
  row: Partial<SessionCard>,
): SessionCard => ({
  id: `demo-row-${id}-${index}`,
  agent: 'claude',
  name: id,
  title: index ? '测试补齐' : '会话列表分组',
  window: '',
  cwd: `/demo/wezdeck/${id}`,
  worktree: `/demo/wezdeck/${id}`,
  branch: '',
  status: 'idle',
  last_prompt: '',
  ts: Date.now() - (index + 3) * minute,
  transcript: false,
  desk_idle_s: 0,
  ...row,
})

/** a sample's rows as one chat of the demo repository (also 界面规范组件) */
export const chatOf = (
  sample: Pick<Sample, 'id' | 'rows' | 'unread'>,
): SessionChat => {
  const sessions = sample.rows.map((row, index) => card(sample.id, index, row))
  return {
    key: `/demo/wezdeck/${sample.id}`,
    worktrees: [`/demo/wezdeck/${sample.id}`],
    title: sample.id,
    purpose: '',
    editable: false,
    repoKey: '/demo/wezdeck',
    repoLabel: 'wezdeck',
    sessions,
    focus: sessions[0],
    unread: sample.unread ?? 0,
    activity: sessions[0].ts,
  }
}

export const inert = (event: MouseEvent) => {
  event.preventDefault()
  event.stopPropagation()
}

export function SessionRowStatesDemo() {
  const { locale } = useLocale()
  const labels = useChatPreviewLabels()
  const timeOf = useChatTimeLabel()
  const step = useCycledStep()
  const chats = SAMPLES.map((sample) =>
    sample.id === 'running-progress'
      ? chatOf({ ...sample, rows: [{ ...sample.rows[0], activity: step }] })
      : { ...chatOf(sample), placed: sample.placed },
  )
  return (
    <div
      data-testid="session-row-states"
      onClickCapture={inert}
      onContextMenuCapture={inert}
      className="overflow-hidden rounded-card bg-brand-surface"
    >
      {SAMPLES.map((sample, index) => {
        const chat = chats[index]
        return (
          <div key={sample.id} data-row-state={sample.id}>
            <p className="px-3 pt-2 text-meta text-brand-label">
              {locale === 'zh' ? sample.zh : sample.en}
            </p>
            <ul className="chat-list">
              <ChatListItem
                chat={chat}
                selected={sample.selected ? chat.focus.id : undefined}
                replace={false}
                preview={chatPreview(chat.focus, labels)}
                timeOf={timeOf}
                dimmed={sample.dimmed}
              />
            </ul>
          </div>
        )
      })}
    </div>
  )
}

/** its entry in 交互调试 (console-interactions-chrome) */
export function sessionRowStatesSection(): Omit<Section, 'group'> {
  return {
    id: 'session-row-states',
    tags: ['common'],
    title: { zh: '会话行状态', en: 'Session row states' },
    source: {
      zh: '会话列表只有一种会话行（ChatListItem）；这里用真实组件逐个渲染每种状态，改会话行先在这里核对',
      en: 'The session list has one row (ChatListItem); every state renders here from the real component, so a row change is checked here first',
    },
    keys: { zh: '无（示例行不可点）', en: 'None (sample rows are inert)' },
    demo: <SessionRowStatesDemo />,
  }
}
