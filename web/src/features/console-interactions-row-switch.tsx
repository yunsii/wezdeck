// 交互调试 · 会话行切换: the open row's tint sliding from row to row
// (RowSelectionIndicator) and a row moving between sections (rowPresence:
// it fades out where it was, opens and fades in where it lands). The same
// ChatListItem and list markup as the 会话 list; slow motion stretches
// every duration ×4 to watch it frame by frame.
import { AnimatePresence } from 'motion/react'
import type { KeyboardEvent, MouseEvent } from 'react'
import { useState } from 'react'

import { Button } from '#/components/ui/button'
import { sectionBar } from '#/components/deck/bar'
import { useLocale } from '#/lib/locale-context'
import { cn } from '#/lib/utils'
import type { SessionCard } from './session-card'
import { chatPreview } from './session-chats'
import { ChatListItem } from './session-list-item'
import { useChatPreviewLabels, useChatTimeLabel } from './session-list'
import { RowMotionScale, RowSelectionIndicator } from './session-row-motion'
import { chatOf } from './console-interactions-session-rows'
import type { Section } from './console-interactions-sections'

const ROWS: Array<{ id: string; row: Partial<SessionCard> }> = [
  {
    id: 'switch-a',
    row: {
      title: '清理旧分支',
      status: 'waiting',
      last_prompt: '确认删除旧分支',
    },
  },
  {
    id: 'switch-b',
    row: {
      title: '仓库分组',
      status: 'running',
      last_prompt: '把列表改成按仓库分组',
    },
  },
  {
    id: 'switch-c',
    row: { title: '推送去重', status: 'done', last_prompt: '修好推送重复' },
  },
  {
    id: 'switch-d',
    row: { title: '动画规范', status: 'idle', last_prompt: '整理动画规范' },
  },
  {
    id: 'switch-e',
    row: { title: '依赖升级', status: 'idle', last_prompt: '升级依赖' },
  },
  {
    id: 'switch-f',
    row: { title: '翻译补齐', status: 'idle', last_prompt: '补齐翻译' },
  },
]

const sessionOf = (id: string) => `demo-row-${id}-0`
const SLOW = 4

export function RowSwitchDemo() {
  const { locale } = useLocale()
  const zh = locale === 'zh'
  const labels = useChatPreviewLabels()
  const timeOf = useChatTimeLabel()
  const [handled, setHandled] = useState<ReadonlySet<string>>(
    () => new Set(['switch-e', 'switch-f']),
  )
  const [selected, setSelected] = useState(sessionOf('switch-a'))
  const [slow, setSlow] = useState(false)
  const scale = slow ? SLOW : 1
  const chats = ROWS.map(({ id, row }) => ({
    id,
    chat: chatOf({ id, rows: [row] }),
  }))
  const live = chats.filter(({ id }) => !handled.has(id))
  const done = chats.filter(({ id }) => handled.has(id))
  // the order on screen: what ↑ ↓ walk
  const order = [...live, ...done].map(({ id }) => sessionOf(id))
  const move = (step: number) => {
    const at = order.indexOf(selected)
    setSelected(order[Math.min(order.length - 1, Math.max(0, at + step))])
  }
  const toggleHandled = () => {
    const id = ROWS.find((row) => sessionOf(row.id) === selected)?.id
    if (!id) return
    setHandled((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }
  const onKey = (event: KeyboardEvent) => {
    const act: Partial<Record<string, () => void>> = {
      ArrowDown: () => move(1),
      j: () => move(1),
      ArrowUp: () => move(-1),
      k: () => move(-1),
      G: () => setSelected(order[order.length - 1]),
      g: () => setSelected(order[0]),
      e: toggleHandled,
      s: () => setSlow((value) => !value),
    }
    const run = act[event.key]
    if (!run || event.altKey || event.ctrlKey || event.metaKey) return
    event.preventDefault()
    run()
  }
  // a row tap selects here instead of opening the demo session
  const onClick = (event: MouseEvent) => {
    const row = (event.target as Element).closest<HTMLElement>('[data-session]')
    if (!row) return
    event.preventDefault()
    event.stopPropagation()
    setSelected(row.dataset.session!)
  }
  const list = (items: typeof chats) => (
    <ul className="chat-list">
      <AnimatePresence initial={false}>
        {items.map(({ id, chat }) => (
          <ChatListItem
            key={id}
            chat={chat}
            selected={selected}
            replace={false}
            preview={chatPreview(chat.focus, labels)}
            timeOf={timeOf}
            dimmed={handled.has(id)}
          />
        ))}
      </AnimatePresence>
    </ul>
  )
  const isHandled = handled.has(
    ROWS.find((row) => sessionOf(row.id) === selected)?.id ?? '',
  )
  return (
    <RowMotionScale.Provider value={scale}>
      <div
        className="grid gap-2"
        data-testid="row-switch-demo"
        data-slow={slow ? '' : undefined}
      >
        <div className="flex flex-wrap gap-1.5">
          <Button variant="key" type="button" onClick={() => move(-1)}>
            {zh ? '上一行 ↑' : 'Up ↑'}
          </Button>
          <Button variant="key" type="button" onClick={() => move(1)}>
            {zh ? '下一行 ↓' : 'Down ↓'}
          </Button>
          <Button
            variant="key"
            type="button"
            data-row-switch="far"
            onClick={() => setSelected(order[order.length - 1])}
          >
            {zh ? '跳到最后 G' : 'Last G'}
          </Button>
          <Button
            variant="key"
            type="button"
            data-row-switch="move"
            onClick={toggleHandled}
          >
            {isHandled
              ? zh
                ? '移回列表 E'
                : 'Back to the list E'
              : zh
                ? '处理完 E'
                : 'Handled E'}
          </Button>
          <Button
            variant="key"
            type="button"
            role="switch"
            aria-checked={slow}
            data-row-switch="slow"
            onClick={() => setSlow((value) => !value)}
            className={cn(slow && 'ring-2 ring-brand-running ring-inset')}
          >
            {zh ? `慢放 ×${SLOW} S` : `Slow ×${SLOW} S`}
          </Button>
        </div>
        <div
          role="group"
          aria-label={zh ? '会话行切换演示' : 'Row switch demo'}
          tabIndex={0}
          onKeyDown={onKey}
          onClickCapture={onClick}
          onContextMenuCapture={(event) => event.preventDefault()}
          className="overflow-hidden rounded-card outline-none focus-visible:ring-2 focus-visible:ring-brand-running"
        >
          <div
            className="relative grid grid-cols-[minmax(0,1fr)] bg-brand-surface"
            data-testid="row-switch-list"
            data-row-indicator
          >
            <section className="bg-brand-surface">{list(live)}</section>
            <section className="bg-brand-surface">
              <h2 className={sectionBar}>
                {zh ? `已处理 ${done.length}` : `Handled ${done.length}`}
              </h2>
              {list(done)}
            </section>
            <RowSelectionIndicator value={selected} scale={scale} />
          </div>
        </div>
      </div>
    </RowMotionScale.Provider>
  )
}

/** its entry in 交互调试 (console-interactions-chrome) */
export function rowSwitchSection(): Omit<Section, 'group'> {
  return {
    id: 'row-switch',
    tags: ['common'],
    title: { zh: '会话行切换', en: 'Session row switch' },
    source: {
      zh: '会话列表的选中块：从旧行滑到新行（180ms），离得超过约三行就在新行原地淡入；它画在行的上面，滑动时不会把别的行提升成 GPU 图层。行换分区（处理完 / 移回）时在原处淡出、收起，在新位置展开、淡入，遮罩只改背景色。慢放把所有时长放大 4 倍，方便逐帧看',
      en: 'The session list’s selection block: it slides from the old row to the new (180 ms) and fades in on the row past about three rows; drawn above the rows, so sliding promotes no row to a GPU layer. A row changing section (handled / back) fades out and closes where it was, opens and fades in where it lands, the veil a background colour only. Slow motion stretches every duration ×4',
    },
    keys: {
      zh: '点演示区后：↑ ↓ / j k 换行，g G 第一行 / 最后一行，e 处理完 / 移回，s 慢放；也可以直接点行',
      en: 'Focus the demo: ↑ ↓ / j k move, g G first / last, e handled / back, s slow motion; or tap a row',
    },
    demo: <RowSwitchDemo />,
  }
}
