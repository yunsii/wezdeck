// Copy actions on chat bubbles and the blocks inside a reply (paragraph,
// list, quote, heading, table). A copy button tints what it copies. Within
// one reply a run of units — top-level blocks, and each item of a top-level
// list — can be copied together: Shift+click (pointer), tap one then another
// (touch), or Shift+↑ / ↓ on a focused copy button (keyboard). Esc or a
// press outside clears the run; a list's own button still copies all of it.
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import type React from 'react'
import { Check, Copy } from 'lucide-react'
import { toast } from 'sonner'
import { useLingui } from '@lingui/react/macro'

import { Button } from '#/components/ui/button'
import { trace } from '#/lib/client-trace'
import { copyText } from '#/lib/clipboard'
import { cn } from '#/lib/utils'

// A reply made of one block (a single paragraph, list, heading or quote)
// would offer two copy buttons for the same text: the bubble's and the
// block's. The block yields to the bubble; tables keep their own TSV copy.
// chat.css hides the yielding block's button with the same selector.
const OWNING_BLOCK =
  '.copyable-block:not(.copyable-block .markdown-prose > div > .copyable-block-text:only-child)'
/** what a run is made of, in reading order */
const UNITS = [
  '.markdown-prose > div > .copyable-block:not(:has(> div > :is(ol, ul)))',
  '.markdown-prose > div > .copyable-block > div > :is(ol, ul) > li',
].join(', ')
const INTERACTIVE = 'a,button,input,summary,[role="button"]'

const elementOf = (target: EventTarget | null) =>
  target instanceof Element
    ? target
    : target instanceof Node
      ? target.parentElement
      : null

/** the text a block copies: its visible text, a table as TSV */
function blockText(block: Element) {
  const content = block.lastElementChild
  if (!(content instanceof HTMLElement)) return ''
  if (block.classList.contains('copyable-block-text')) return content.innerText
  return [...content.querySelectorAll('tr')]
    .map((row) =>
      [...row.querySelectorAll('th,td')]
        .map((cell) =>
          (cell as HTMLElement).innerText.replace(/[\t\r\n]+/g, ' ').trim(),
        )
        .join('\t'),
    )
    .join('\n')
}

/** a list item keeps its marker: "3. …" in an ordered list, "- …" else */
function unitText(unit: Element) {
  if (!(unit instanceof HTMLLIElement)) return blockText(unit)
  const list = unit.parentElement
  const at = list ? [...list.children].indexOf(unit) : 0
  const marker = list instanceof HTMLOListElement ? `${list.start + at}.` : '-'
  return `${marker} ${unit.innerText.trim()}`
}

/** items of one list join line by line; blocks with a blank line */
function runText(units: Array<Element>) {
  return units
    .map((unit, i) => {
      const text = unitText(unit)
      if (i === 0) return text
      const before = units[i - 1]
      const sameList =
        unit instanceof HTMLLIElement &&
        before instanceof HTMLLIElement &&
        unit.parentElement === before.parentElement
      return `${sameList ? '\n' : '\n\n'}${text}`
    })
    .join('')
}

function useCopyFeedback(onDone: () => void) {
  const { t } = useLingui()
  const [copied, setCopied] = useState(false)
  const copy = (value: string, format: 'text' | 'tsv', units: number) => {
    void copyText(value)
      .then(() => {
        trace('chat-copy', { format, outcome: 'copied', units })
        setCopied(true)
        window.setTimeout(() => {
          setCopied(false)
          onDone()
        }, 1_200)
      })
      .catch(() => {
        trace('chat-copy', { format, outcome: 'failed', units })
        toast.error(t`Copy failed`)
      })
  }
  return { copied, copy }
}

type Run = { anchor: Element; focus: Element }

type RangeApi = {
  /** the units in the run, in reading order */
  units: Array<Element>
  /** where the run ends: that unit carries the run's button */
  end: Element | null
  copied: boolean
  /** extend the run to this unit (start it if none); false: no unit here */
  extend: (from: Element) => boolean
  step: (from: Element, by: 1 | -1) => boolean
  clear: () => void
  copy: () => void
}

const RangeContext = createContext<RangeApi | null>(null)

/** the run of units inside one reply bubble */
function useUnitRange(host: HTMLElement | null) {
  const [run, setRun] = useState<Run | null>(null)
  const refocus = useRef(false)
  const all = useCallback(
    () => [...(host?.querySelectorAll(UNITS) ?? [])],
    [host],
  )
  const unitOf = useCallback(
    (from: Element) => {
      const units = all()
      // one unit yields to the bubble: no run to build
      if (units.length < 2) return undefined
      // a list's own block starts at its first item
      return (
        units.find((unit) => unit === from || unit.contains(from)) ??
        units.find((unit) => from.contains(unit))
      )
    },
    [all],
  )
  const units = useMemo(() => {
    if (!run) return []
    const list = all()
    const from = list.indexOf(run.anchor)
    const to = list.indexOf(run.focus)
    if (from < 0 || to < 0) return []
    return list.slice(Math.min(from, to), Math.max(from, to) + 1)
  }, [run, all])
  const clear = useCallback(() => setRun(null), [])
  const { copied, copy } = useCopyFeedback(clear)

  useEffect(() => {
    if (!run) return
    const outside = (event: PointerEvent) => {
      const target = elementOf(event.target)
      if (!all().some((unit) => target && unit.contains(target))) setRun(null)
    }
    // Esc anywhere puts the run out (the session's interrupt key skips
    // while one is up: session-interrupt-key.ts), so the next Esc reaches it
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setRun(null)
    }
    document.addEventListener('pointerdown', outside, true)
    window.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      window.removeEventListener('keydown', escape)
    }
  }, [run, all])

  useEffect(() => {
    if (!refocus.current || !run) return
    refocus.current = false
    const button = run.focus.querySelector(':scope > .copyable-block-action')
    if (button instanceof HTMLElement) button.focus()
  }, [run])

  return useMemo<RangeApi>(
    () => ({
      units,
      end: units.length ? (run?.focus ?? null) : null,
      copied,
      clear,
      extend: (from) => {
        const unit = unitOf(from)
        if (!unit) return false
        setRun((current) =>
          !current
            ? { anchor: unit, focus: unit }
            : current.anchor === unit && current.focus === unit
              ? null
              : { anchor: current.anchor, focus: unit },
        )
        return true
      },
      step: (from, by) => {
        const unit = unitOf(from)
        if (!unit) return false
        const list = all()
        setRun((current) => {
          const anchor = current?.anchor ?? unit
          const at = list.indexOf(current?.focus ?? unit) + by
          const focus = list.at(Math.max(0, Math.min(list.length - 1, at)))
          return focus ? { anchor, focus } : current
        })
        refocus.current = true
        return true
      },
      copy: () => {
        const tsv =
          units.length === 1 &&
          !units.some(
            (unit) =>
              unit instanceof HTMLLIElement ||
              unit.matches('.copyable-block-text'),
          )
        copy(runText(units), tsv ? 'tsv' : 'text', units.length)
      },
    }),
    [units, run, copied, clear, copy, unitOf, all],
  )
}

/** pointer and key handling shared by blocks and list items */
function useRunInput(
  parent: RangeApi | null,
  owns: (target: Element, current: Element) => boolean,
  fallback?: () => void,
) {
  const mine = (event: React.SyntheticEvent) => {
    const target = elementOf(event.target)
    return Boolean(
      target &&
      owns(target, event.currentTarget) &&
      !target.closest(INTERACTIVE),
    )
  }
  return {
    onMouseDown: (event: React.MouseEvent) => {
      // Shift+click builds a run: keep the browser from extending a text
      // selection across the reply at the same time
      if (event.shiftKey && parent && mine(event)) event.preventDefault()
    },
    onClick: (event: React.MouseEvent) => {
      if (!mine(event) || window.getSelection()?.isCollapsed === false) return
      if (window.matchMedia('(hover: none)').matches) {
        if (parent?.extend(event.currentTarget)) event.stopPropagation()
        else fallback?.()
        return
      }
      if (!parent) return
      if (event.shiftKey) {
        if (parent.extend(event.currentTarget)) event.stopPropagation()
      } else if (parent.units.length) parent.clear()
    },
    onKeyDown: (event: React.KeyboardEvent) => {
      if (event.key === 'Escape') {
        parent?.clear()
        return
      }
      const by =
        event.shiftKey && event.key === 'ArrowDown'
          ? 1
          : event.shiftKey && event.key === 'ArrowUp'
            ? -1
            : 0
      if (by && parent?.step(event.currentTarget, by)) {
        event.preventDefault()
        event.stopPropagation()
      }
    },
  }
}

function CopyButton({
  count,
  copied,
  onCopy,
}: {
  count: number
  copied: boolean
  onCopy: () => void
}) {
  const { t } = useLingui()
  const label = count > 1 ? t`Copy ${count} items` : t`Copy`
  return (
    <Button
      variant="plain"
      size="none"
      type="button"
      aria-label={label}
      title={label}
      className={cn(
        'copyable-block-action absolute right-1 top-1 z-10 grid h-11 place-items-center rounded-control bg-transparent text-brand-muted shadow-none hover:text-brand-text',
        count > 1 ? 'w-auto min-w-11' : 'w-11',
      )}
      onClick={(event) => {
        event.stopPropagation()
        onCopy()
      }}
    >
      {/* the count is drawn by CSS (attr): the button sits inside what it
          copies, and innerText would pick up a text node */}
      <span
        data-label={count > 1 ? label : undefined}
        className={cn(
          'copy-run-label flex h-7 items-center justify-center gap-1 rounded-control border border-brand-edge bg-brand-deck shadow-sm',
          count > 1 ? 'px-2 text-meta whitespace-nowrap' : 'w-7',
        )}
      >
        {copied ? (
          <Check size={15} className="text-status-done" aria-hidden />
        ) : (
          <Copy size={15} aria-hidden />
        )}
      </span>
    </Button>
  )
}

/** an item of a reply's list: a unit of a run, with the run's button at its end */
export function RunItem({ children }: { children?: React.ReactNode }) {
  const parent = useContext(RangeContext)
  const [self, setSelf] = useState<HTMLLIElement | null>(null)
  const inRun = Boolean(self && parent?.units.includes(self))
  const isEnd = Boolean(self && parent?.end === self)
  const input = useRunInput(
    parent,
    (target, current) => target.closest('li') === current,
  )
  return (
    <li
      ref={setSelf}
      className={cn(
        'copy-unit relative isolate pl-0.5 marker:text-brand-label',
        inRun && 'copyable-block-ranged',
        isEnd && 'copyable-block-active',
      )}
      {...(parent ? input : {})}
    >
      {isEnd && parent ? (
        <CopyButton
          count={parent.units.length}
          copied={parent.copied}
          onCopy={parent.copy}
        />
      ) : null}
      {children}
    </li>
  )
}

type BlockProps = React.HTMLAttributes<HTMLDivElement> & {
  children: React.ReactNode
  table?: boolean
  /** a reply bubble: its blocks and list items can be copied as a run */
  range?: boolean
}

export function CopyableBlock({ range = false, ...props }: BlockProps) {
  return range ? <RangeHost {...props} /> : <Block {...props} />
}

function RangeHost(props: BlockProps) {
  const [host, setHost] = useState<HTMLDivElement | null>(null)
  const api = useUnitRange(host)
  return (
    <RangeContext.Provider value={api}>
      <Block {...props} onElement={setHost} />
    </RangeContext.Provider>
  )
}

function Block({
  children,
  className,
  table = false,
  onElement,
  ...props
}: BlockProps & { onElement?: (element: HTMLDivElement | null) => void }) {
  // a bubble hosting a run reads its own context too: it is never a top
  // block of itself, so extend / step leave it out
  const parent = useContext(RangeContext)
  const [self, setSelf] = useState<HTMLDivElement | null>(null)
  const attach = useCallback(
    (element: HTMLDivElement | null) => {
      setSelf(element)
      onElement?.(element)
    },
    [onElement],
  )
  const [active, setActive] = useState(false)
  const own = useCopyFeedback(() => setActive(false))
  const inRun = Boolean(self && parent?.units.includes(self))
  const isEnd = Boolean(self && parent?.end === self)

  useEffect(() => {
    if (!active) return
    const block = self
    const close = () => setActive(false)
    const outside = (event: PointerEvent) => {
      if (elementOf(event.target)?.closest(OWNING_BLOCK) !== block) close()
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close()
    }
    document.addEventListener('pointerdown', outside, true)
    window.addEventListener('scroll', close, { capture: true, passive: true })
    window.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      window.removeEventListener('scroll', close, true)
      window.removeEventListener('keydown', escape)
    }
  }, [active, self])

  const input = useRunInput(
    parent,
    (target, current) => target.closest(OWNING_BLOCK) === current,
    () => setActive((open) => !open),
  )

  return (
    <div
      {...props}
      ref={attach}
      className={cn(
        'copyable-block relative isolate min-w-0 max-w-full overflow-wrap-anywhere',
        !table && 'copyable-block-text',
        (active || isEnd) && 'copyable-block-active',
        inRun && 'copyable-block-ranged',
        className,
      )}
      onMouseDown={input.onMouseDown}
      onClick={input.onClick}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          setActive(false)
        }
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') setActive(false)
        input.onKeyDown(event)
      }}
    >
      <CopyButton
        count={isEnd ? (parent?.units.length ?? 0) : 0}
        copied={isEnd ? Boolean(parent?.copied) : own.copied}
        onCopy={() => {
          if (isEnd && parent) parent.copy()
          else if (self) own.copy(blockText(self), table ? 'tsv' : 'text', 1)
        }}
      />
      <div className="min-w-0 max-w-full overflow-wrap-anywhere">
        {children}
      </div>
    </div>
  )
}
