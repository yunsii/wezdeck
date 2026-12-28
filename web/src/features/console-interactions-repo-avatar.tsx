// 交互调试 · 仓库头像: the session row led by its repository
// (repo-avatar.tsx; the live list's lead since 2026-12-10). The repo's own
// icon first; else a configured icon or label; else its name, in two lines
// like Feishu's group avatars. The agent's brand bottom-right, its backend
// badge top-right off the family's own service. Left the old agent lead,
// right the list as it is — the same real ChatListItem under
// RowLeadContext; the looks here are fixed (RepoLooksContext), not the host's.
import type { ReactNode } from 'react'

import { useLocale } from '#/lib/locale-context'
import type { RepoLook } from './repo-avatar'
import { RepoAvatar, RepoLooksContext, RowLeadContext } from './repo-avatar'
import type { SessionCard } from './session-card'
import { chatPreview } from './session-chats'
import type { SessionChat } from './session-chats'
import { ChatListItem } from './session-list-item'
import { useChatPreviewLabels } from './session-chat-badges'
import { useChatTimeLabel } from './chat-time-label'
import { chatOf, inert } from './console-interactions-session-rows'
import type { Section } from './console-interactions-sections'

const GATEWAY = 'test-sub2api.pollodev.com'

/** demo repositories: one with its own icon, one with a configured label */
const LOOKS: Record<string, RepoLook> = {
  // its maskable app icon: full-bleed, made to be cut to a circle
  wezdeck: { icon: '/icons/icon-maskable-512.png' },
  'ai-video-collection': { text: '视频合集' },
}

const AVATARS: Array<{
  id: string
  zh: string
  en: string
  repo: string
  agent: string
  profile?: string
  backend?: string
  tone?: 'running' | 'waiting' | 'done'
}> = [
  {
    id: 'icon',
    zh: '仓库图标',
    en: 'Repo icon',
    repo: 'wezdeck',
    agent: 'claude',
    tone: 'done',
  },
  {
    id: 'label',
    zh: '配置名称',
    en: 'Set label',
    repo: 'ai-video-collection',
    agent: 'codex',
    backend: GATEWAY,
    tone: 'running',
  },
  {
    id: 'name',
    zh: '仓库名',
    en: 'Name',
    repo: 'fe1',
    agent: 'claude',
    profile: 'claude_kimi',
    tone: 'waiting',
  },
  {
    id: 'long',
    zh: '长名称',
    en: 'Long name',
    repo: 'Template 2.0',
    agent: 'grok',
  },
  {
    id: 'dash',
    zh: '带连字符',
    en: 'Hyphen',
    repo: 'coco-forge',
    agent: 'agy',
  },
  {
    id: 'words',
    zh: '多个单词',
    en: 'Several words',
    repo: 'wezterm-config',
    agent: 'codex',
  },
]

type RowSample = {
  id: string
  repo: string
  purpose?: string
  rows: Array<Partial<SessionCard>>
}

const ROWS: Array<RowSample> = [
  {
    id: 'icon',
    repo: 'wezdeck',
    rows: [{ status: 'done', last_reply: '已经推送到主线' }],
  },
  {
    id: 'gateway',
    repo: 'ai-video-collection',
    rows: [
      {
        status: 'running',
        agent: 'codex',
        backend: GATEWAY,
        last_prompt: '补齐首页埋点',
      },
    ],
  },
  {
    id: 'kimi',
    repo: 'fe1',
    rows: [
      {
        status: 'waiting',
        waiting_kind: 'permission',
        agent_profile: 'claude_kimi',
        last_prompt: '升级依赖',
      },
    ],
  },
  {
    id: 'group',
    repo: 'wezdeck',
    purpose: 'Web 调试验收',
    rows: [
      { status: 'done', last_reply: 'WEB_DEBUG_GROUP_OK_CLAUDE' },
      {
        status: 'idle',
        agent: 'codex',
        backend: GATEWAY,
        last_reply: 'WEB_DEBUG_GROUP_OK_CODEX',
      },
    ],
  },
]

const chatFor = (sample: RowSample): SessionChat => {
  const chat = chatOf({ id: `repo-${sample.id}`, rows: sample.rows })
  return { ...chat, repoLabel: sample.repo, purpose: sample.purpose ?? '' }
}

function Column({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <p className="px-3 pt-2 pb-1 text-meta text-brand-label">{title}</p>
      {children}
    </div>
  )
}

export function RepoAvatarDemo() {
  const { locale } = useLocale()
  const zh = locale === 'zh'
  const labels = useChatPreviewLabels()
  const timeOf = useChatTimeLabel()
  const chats = ROWS.map(chatFor)
  const list = (lead: 'agent' | 'repo') => (
    <RowLeadContext.Provider value={lead}>
      <ul className="chat-list" data-row-lead={lead}>
        {chats.map((chat) => (
          <ChatListItem
            key={chat.key}
            chat={chat}
            replace={false}
            preview={chatPreview(chat.focus, labels)}
            timeOf={timeOf}
          />
        ))}
      </ul>
    </RowLeadContext.Provider>
  )
  return (
    <RepoLooksContext.Provider value={LOOKS}>
      <div
        data-testid="repo-avatar-demo"
        onClickCapture={inert}
        onContextMenuCapture={inert}
        className="grid grid-cols-[minmax(0,1fr)] gap-3"
      >
        <div className="flex flex-wrap gap-x-6 gap-y-3 rounded-card bg-brand-surface p-3">
          {AVATARS.map((item) => (
            <div
              key={item.id}
              data-repo-avatar-variant={item.id}
              className="grid justify-items-center gap-1.5"
            >
              <div className="flex items-end gap-3">
                {[48, 40].map((size) => (
                  <RepoAvatar
                    key={size}
                    repo={item.repo}
                    {...LOOKS[item.repo]}
                    size={size}
                    tone={item.tone}
                    agent={item.agent}
                    profile={item.profile}
                    backend={item.backend}
                  />
                ))}
              </div>
              <span className="text-meta text-brand-muted">
                {zh ? item.zh : item.en}
              </span>
            </div>
          ))}
        </div>
        <div className="grid grid-cols-[minmax(0,1fr)] gap-3 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
          <Column title={zh ? '之前：智能体头像' : 'Before: agent avatar'}>
            <div className="overflow-hidden rounded-card bg-brand-surface">
              {list('agent')}
            </div>
          </Column>
          <Column title={zh ? '现在：仓库头像' : 'Now: repo avatar'}>
            <div className="overflow-hidden rounded-card bg-brand-surface">
              {list('repo')}
            </div>
          </Column>
        </div>
      </div>
    </RepoLooksContext.Provider>
  )
}

/** its entry in 交互调试 (console-interactions-chrome) */
export function repoAvatarSection(): Omit<Section, 'group'> {
  return {
    id: 'repo-avatar',
    tags: ['common'],
    title: { zh: '仓库头像', en: 'Repository avatar' },
    source: {
      zh: '会话行改用仓库做头像：仓库自带图标优先，没有就用配置的图标或名称，再没有用仓库名按飞书样式分两行；智能体品牌在右下角，Kimi / 网关等后端角标在右上角。左边是之前的智能体头像，右边是现在的列表，都是真实会话行组件；配置写在 wezterm-x/local/repos.json',
      en: 'Session rows led by the repository: its own icon first, else a configured icon or label, else its name in two lines (Feishu style); the agent brand bottom-right, a Kimi / gateway backend badge top-right. Left the old agent lead, right the list as it is, both the real row; configure in wezterm-x/local/repos.json',
    },
    keys: { zh: '无（示例行不可点）', en: 'None (sample rows are inert)' },
    demo: <RepoAvatarDemo />,
  }
}
