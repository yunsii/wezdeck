import { useState } from 'react'

import { Button } from '#/components/ui/button'
import { CountBadge } from '#/components/ui/count-badge'
import { RollingNumber, TextSwap } from '#/components/ui/roll'
import { useLocale } from '#/lib/locale-context'

/**
 * 交互调试 › 数字滚动与文字换态: a count, a percentage and a label changing
 * in place (components/ui/roll.tsx). Each button is one change; the slow
 * switch above the stage stretches them to watch frame by frame.
 */
export function RollDemo() {
  const { locale } = useLocale()
  const zh = locale === 'zh'
  const [count, setCount] = useState(8)
  const [percent, setPercent] = useState(42)
  const [copied, setCopied] = useState(false)
  const step = (by: number) => setCount((n) => Math.max(0, n + by))
  return (
    <div data-testid="roll-demo" className="grid gap-3">
      <div className="flex flex-wrap items-center gap-4 text-body">
        <span className="relative flex items-center gap-1.5">
          {zh ? '收件箱' : 'Inbox'}
          <CountBadge n={count} tone="action" />
        </span>
        <span className="tabular-nums" data-testid="roll-percent">
          {zh ? '上下文 ' : 'Context '}
          <RollingNumber value={percent} />%
        </span>
        <span
          data-testid="roll-label"
          className="inline-flex h-6 items-center rounded-full bg-brand-surface px-2.5 text-meta"
        >
          <TextSwap>
            {copied ? (zh ? '已复制' : 'Copied') : zh ? '复制' : 'Copy'}
          </TextSwap>
        </span>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button
          variant="key"
          type="button"
          data-roll="up"
          onClick={() => step(1)}
        >
          +1
        </Button>
        <Button
          variant="key"
          type="button"
          data-roll="down"
          onClick={() => step(-1)}
        >
          −1
        </Button>
        <Button
          variant="key"
          type="button"
          data-roll="jump"
          onClick={() => step(95)}
        >
          +95
        </Button>
        <Button
          variant="key"
          type="button"
          data-roll="percent"
          onClick={() => setPercent((n) => (n + 17) % 100)}
        >
          {zh ? '上下文 +17%' : 'Context +17%'}
        </Button>
        <Button
          variant="key"
          type="button"
          data-roll="label"
          onClick={() => setCopied((value) => !value)}
        >
          {zh ? '复制 ↔ 已复制' : 'Copy ↔ Copied'}
        </Button>
      </div>
    </div>
  )
}
