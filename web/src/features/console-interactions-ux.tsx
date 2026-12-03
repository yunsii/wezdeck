// 交互调试 › 界面规范: the page-level patterns of docs/web-ux.md drawn with
// the real components — list header, Telegram-solid selection, detail
// header, settings rows with a switch, count badges, skeleton → content.
// Pages migrate onto these one by one; change a pattern here first.
import { Info, PanelsTopLeft, Tag } from 'lucide-react'
import { useState } from 'react'

import { DetailHeader } from '#/components/deck/detail-header'
import { Led } from '#/components/deck/led'
import type { LedTone } from '#/components/deck/led'
import {
  HeaderIconButton,
  ListHeader,
  PrimaryAction,
  SearchField,
} from '#/components/deck/list-header'
import { Segmented } from '#/components/deck/segmented'
import { Button } from '#/components/ui/button'
import { ContentReveal } from '#/components/ui/content-reveal'
import { CountBadge } from '#/components/ui/count-badge'
import { SettingRow } from '#/components/ui/setting-row'
import { Skeleton, SkeletonGroup } from '#/components/ui/skeleton'
import { Switch } from '#/components/ui/switch'
import type { Section } from './console-interactions-sections'

type Filter = 'inbox' | 'running' | 'all'

const ROWS: Array<{
  id: string
  title: string
  preview: string
  tone: LedTone
  unread?: number
}> = [
  {
    id: 'a',
    title: '工单流程图 + 节点交互',
    preview: '正在运行 Bash · pnpm test',
    tone: 'running',
  },
  {
    id: 'b',
    title: 'R2 直传自动重试',
    preview: '等你确认：允许执行 git push？',
    tone: 'waiting',
    unread: 2,
  },
  {
    id: 'c',
    title: '周报读哪张表',
    preview: '已完成：两张表合并统计',
    tone: 'done',
    unread: 1,
  },
  {
    id: 'd',
    title: '迁移 skills 到内网',
    preview: '失败：npm 403',
    tone: 'error',
  },
]

function ListDemo() {
  const [filter, setFilter] = useState<Filter>('inbox')
  const [waiting, setWaiting] = useState(3)
  const [selected, setSelected] = useState('b')
  const [query, setQuery] = useState('')
  return (
    <div className="overflow-hidden rounded-card bg-brand-surface">
      <ListHeader
        title="会话"
        search={
          <SearchField
            value={query}
            onChange={setQuery}
            placeholder="搜索会话"
            label="搜索会话"
          />
        }
        actions={
          <>
            <HeaderIconButton label="标签">
              <Tag size={17} aria-hidden />
            </HeaderIconButton>
            <HeaderIconButton label="终端窗口">
              <PanelsTopLeft size={17} aria-hidden />
            </HeaderIconButton>
          </>
        }
        primary={<PrimaryAction label="新会话" />}
        filter={
          <Segmented
            label="视图"
            value={filter}
            onChange={setFilter}
            options={[
              {
                value: 'inbox',
                label: '收件箱',
                count: waiting,
                countTone: 'action',
              },
              { value: 'running', label: '进行中', count: 2 },
              { value: 'all', label: '全部' },
            ]}
          />
        }
      />
      <ul data-testid="ux-rows">
        {ROWS.map((row) => (
          <li key={row.id}>
            <Button
              variant="plain"
              type="button"
              data-selected={selected === row.id ? '' : undefined}
              onClick={() => setSelected(row.id)}
              className="list-row flex h-16 w-full items-center gap-3 px-3 text-left"
            >
              <Led tone={row.tone} size={12} />
              <span className="grid min-w-0 flex-1">
                <span className="truncate text-body font-medium text-brand-text">
                  {row.title}
                </span>
                <span className="truncate text-caption text-brand-muted">
                  {row.preview}
                </span>
              </span>
              <span className="grid justify-items-end gap-1">
                <span className="text-meta text-brand-label tabular-nums">
                  12:40
                </span>
                <CountBadge
                  n={row.unread ?? 0}
                  tone={row.tone === 'done' ? 'done' : 'action'}
                />
              </span>
            </Button>
          </li>
        ))}
      </ul>
      <div className="flex gap-2 px-3 py-2">
        <Button
          size="sm"
          variant="ghost"
          onClick={() => setWaiting((n) => n + 7)}
        >
          收件箱 +7
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setWaiting(0)}>
          清零
        </Button>
      </div>
    </div>
  )
}

function SettingsDemo() {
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
        id="ux-warp"
        label="One Client (WARP)"
        hint={
          pending ? (on ? '正在连接…' : '正在断开…') : on ? '已连接' : '已断开'
        }
        control={
          <Switch
            id="ux-warp"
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

function LoadingDemo() {
  const [loading, setLoading] = useState(false)
  const reload = () => {
    setLoading(true)
    setTimeout(() => setLoading(false), 1_500)
  }
  const skeleton = (
    <SkeletonGroup className="grid gap-3 p-3">
      {[0, 1, 2].map((i) => (
        <span key={i} className="flex h-10 items-center gap-3">
          <Skeleton className="size-10 rounded-full" />
          <span className="grid flex-1 gap-1.5">
            <Skeleton className="h-3.5 w-2/5" />
            <Skeleton className="h-3 w-3/4" />
          </span>
        </span>
      ))}
    </SkeletonGroup>
  )
  return (
    <div className="grid gap-2">
      <div className="overflow-hidden rounded-card bg-brand-surface">
        <ContentReveal loading={loading} skeleton={skeleton}>
          <div className="grid gap-3 p-3">
            {ROWS.slice(0, 3).map((row) => (
              <span key={row.id} className="flex h-10 items-center gap-3">
                <span className="flex size-10 items-center justify-center rounded-full bg-brand-soft">
                  <Led tone={row.tone} />
                </span>
                <span className="grid min-w-0 flex-1">
                  <span className="truncate text-body">{row.title}</span>
                  <span className="truncate text-caption text-brand-muted">
                    {row.preview}
                  </span>
                </span>
              </span>
            ))}
          </div>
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

function DetailDemo() {
  return (
    <div className="overflow-hidden rounded-card bg-brand-deck">
      <DetailHeader
        back={{ label: '工单', onClick: () => {} }}
        lead={<Led tone="running" />}
        title="R2 直传遇 500/502/503 自动重试一次"
        subtitle="进行中 · ai-video-collection"
        onTitleClick={() => {}}
        titleLabel="工单信息"
        actions={
          <HeaderIconButton label="工单信息">
            <Info size={18} aria-hidden />
          </HeaderIconButton>
        }
      />
      <div className="grid gap-2 p-3">
        <div className="rounded-card bg-brand-surface p-3 text-body">
          摘要：卡片扁平，无描边
        </div>
        <div className="rounded-card bg-brand-surface p-3 text-body">
          流程时间线
        </div>
      </div>
    </div>
  )
}

function UxKitDemo() {
  return (
    <div data-testid="ux-kit" className="grid gap-4">
      <ListDemo />
      <DetailDemo />
      <SettingsDemo />
      <LoadingDemo />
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
        zh: 'docs/web-ux.md：列表头（填充搜索、无边图标、唯一实心主操作、筛选在顶部且计数为不占宽的角标）、Telegram 实心选中行、统一详情头、设置行 + 开关（乐观切换、失败回滚并在行下提示）、与内容同尺寸的骨架。页面逐个迁移到这些组件，改规范先改这里',
        en: 'docs/web-ux.md: list header (filled search, ghost icons, one solid create action, filter on top with corner count badges), Telegram-solid selected row, one detail header, setting rows with a switch (optimistic, rolled back with an inline error), skeletons at the content’s size. Pages move onto these one by one; change a pattern here first',
      },
      keys: {
        zh: '「收件箱 +7 / 清零」改计数：标签和滑块不动；点行切换选中；开关可模拟失败',
        en: '“收件箱 +7 / 清零” change the count: labels and thumb stay put; tap a row to select; the switch can simulate a failure',
      },
      demo: <UxKitDemo />,
    },
  ]
}
