// Claude's replies and host Markdown documents, rendered with Vercel's
// Streamdown. `variant="chat"` keeps compact bubble typography with streaming
// reveal; `variant="document"` renders spacious long-form Markdown with clear
// heading hierarchy, Shiki code blocks, responsive tables and fit-to-width
// Mermaid diagrams.
import {
  isValidElement,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import type React from 'react'
import { Check, Copy } from 'lucide-react'
import { toast } from 'sonner'
import { useLingui } from '@lingui/react/macro'
import { Streamdown, defaultRehypePlugins } from 'streamdown'
import type { Components, StreamdownProps } from 'streamdown'

import { Button } from '#/components/ui/button'
import { trace } from '#/lib/client-trace'
import { copyText } from '#/lib/clipboard'
import { decodeHostFileHash, rehypeHostFileLinks } from '#/lib/host-file-link'
import { cn } from '#/lib/utils'
import { DocCodeBlock } from './doc-code-block'
import { HostFileLink } from './host-file-context'
import { MermaidBlock } from './mermaid-block'

const hardenEntry = defaultRehypePlugins.harden as [
  unknown,
  Record<string, unknown>,
]
// Rewrite valid `file://` links to `#wd-file:...` before sanitize/harden so
// SessionDetail can open host plans & source files via `session.file`, while
// keeping dangerous protocols (`javascript:`, `data:`, raw `file:`) blocked.
const rehypePlugins = [
  defaultRehypePlugins.raw,
  rehypeHostFileLinks,
  defaultRehypePlugins.sanitize,
  [hardenEntry[0], { ...hardenEntry[1], linkBlockPolicy: 'text-only' }],
] as StreamdownProps['rehypePlugins']

// A reply made of one block (a single paragraph, list, heading or quote)
// would offer two copy buttons for the same text: the bubble's and the
// block's. The block yields to the bubble; tables keep their own TSV copy.
// chat.css hides the yielding block's button with the same selector.
const OWNING_BLOCK =
  '.copyable-block:not(.copyable-block .markdown-prose > div > .copyable-block-text:only-child)'

export function CopyableBlock({
  children,
  className,
  table = false,
  ...props
}: React.HTMLAttributes<HTMLDivElement> & {
  children: React.ReactNode
  table?: boolean
}) {
  const { t } = useLingui()
  const [active, setActive] = useState(false)
  const [copied, setCopied] = useState(false)
  const content = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!active) return
    const block = content.current?.parentElement
    const close = () => setActive(false)
    const outside = (event: PointerEvent) => {
      const target =
        event.target instanceof Element
          ? event.target
          : event.target instanceof Node
            ? event.target.parentElement
            : null
      if (target?.closest(OWNING_BLOCK) !== block) close()
    }
    document.addEventListener('pointerdown', outside, true)
    window.addEventListener('scroll', close, { capture: true, passive: true })
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      window.removeEventListener('scroll', close, true)
    }
  }, [active])

  const copy = () => {
    const element = content.current
    if (!element) return
    let value = element.innerText
    if (table) {
      const rows = [...element.querySelectorAll('tr')]
      value = rows
        .map((row) =>
          [...row.querySelectorAll('th,td')]
            .map((cell) =>
              (cell as HTMLElement).innerText.replace(/[\t\r\n]+/g, ' ').trim(),
            )
            .join('\t'),
        )
        .join('\n')
    }
    void copyText(value)
      .then(() => {
        trace('chat-copy', {
          format: table ? 'tsv' : 'text',
          outcome: 'copied',
        })
        setCopied(true)
        window.setTimeout(() => {
          setCopied(false)
          setActive(false)
        }, 1_200)
      })
      .catch(() => {
        trace('chat-copy', {
          format: table ? 'tsv' : 'text',
          outcome: 'failed',
        })
        toast.error(t`Copy failed`)
      })
  }

  return (
    <div
      {...props}
      className={cn(
        'copyable-block relative min-w-0 max-w-full overflow-wrap-anywhere',
        !table && 'copyable-block-text',
        active && 'copyable-block-active',
        className,
      )}
      onClick={(event) => {
        const target =
          event.target instanceof Element
            ? event.target
            : event.target instanceof Node
              ? event.target.parentElement
              : null
        if (
          !target ||
          target.closest(OWNING_BLOCK) !== event.currentTarget ||
          target.closest('a,button,input,summary,[role="button"]') ||
          !window.matchMedia('(hover: none)').matches ||
          window.getSelection()?.isCollapsed === false
        )
          return
        setActive((open) => !open)
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          setActive(false)
        }
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') setActive(false)
      }}
    >
      <Button
        variant="plain"
        size="none"
        type="button"
        aria-label={t`Copy`}
        title={t`Copy`}
        className="copyable-block-action absolute right-1 top-1 z-10 grid size-11 place-items-center rounded-lg bg-transparent text-brand-muted shadow-none hover:text-brand-text"
        onClick={(event) => {
          event.stopPropagation()
          copy()
        }}
      >
        <span className="grid size-7 place-items-center rounded-lg border border-brand-edge bg-brand-deck shadow-sm">
          {copied ? (
            <Check size={15} className="text-status-done" aria-hidden />
          ) : (
            <Copy size={15} aria-hidden />
          )}
        </span>
      </Button>
      <div ref={content} className="min-w-0 max-w-full overflow-wrap-anywhere">
        {children}
      </div>
    </div>
  )
}

const renderLink: Components['a'] = ({ children, href }) => {
  const hostFile = decodeHostFileHash(href)
  if (hostFile) {
    return <HostFileLink target={hostFile}>{children}</HostFileLink>
  }
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="text-status-running underline underline-offset-2"
    >
      {children}
    </a>
  )
}

function extractFenceCode(children: React.ReactNode): {
  lang?: string
  code: string
} | null {
  if (!isValidElement<{ className?: string; children?: unknown }>(children)) {
    return null
  }
  const className = children.props.className ?? ''
  const langMatch = /\blanguage-([a-zA-Z0-9_+-]+)\b/.exec(className)
  const raw = children.props.children
  const code = Array.isArray(raw) ? raw.join('') : String(raw ?? '')
  return { lang: langMatch?.[1], code }
}

const chatComponents: Components = {
  p: ({ children }) => (
    <CopyableBlock>
      <p className="my-1.5 first:mt-0 last:mb-0">{children}</p>
    </CopyableBlock>
  ),
  h1: ({ children }) => (
    <CopyableBlock>
      <h3 className="mt-3 mb-1 text-title font-semibold first:mt-0">
        {children}
      </h3>
    </CopyableBlock>
  ),
  h2: ({ children }) => (
    <CopyableBlock>
      <h3 className="mt-3 mb-1 text-title font-semibold first:mt-0">
        {children}
      </h3>
    </CopyableBlock>
  ),
  h3: ({ children }) => (
    <CopyableBlock>
      <h4 className="mt-2.5 mb-1 text-body font-semibold first:mt-0">
        {children}
      </h4>
    </CopyableBlock>
  ),
  h4: ({ children }) => (
    <CopyableBlock>
      <h4 className="mt-2 mb-1 text-body font-semibold first:mt-0">
        {children}
      </h4>
    </CopyableBlock>
  ),
  ul: ({ children }) => (
    <CopyableBlock>
      <ul className="my-1.5 list-disc space-y-0.5 pl-5">{children}</ul>
    </CopyableBlock>
  ),
  ol: ({ children }) => (
    <CopyableBlock>
      <ol className="my-1.5 list-decimal space-y-0.5 pl-5">{children}</ol>
    </CopyableBlock>
  ),
  li: ({ children }) => (
    <li className="pl-0.5 marker:text-brand-label">{children}</li>
  ),
  strong: ({ children }) => (
    <strong className="font-semibold">{children}</strong>
  ),
  a: renderLink,
  blockquote: ({ children }) => (
    <CopyableBlock>
      <blockquote className="my-1.5 border-l-2 border-brand-edge pl-3 text-brand-muted">
        {children}
      </blockquote>
    </CopyableBlock>
  ),
  hr: () => <hr className="my-3 border-brand-edge" />,
  code: ({ children, className }) =>
    className ? (
      <code className={className}>{children}</code>
    ) : (
      <code className="rounded-lg bg-brand-soft px-1 py-px font-mono text-caption">
        {children}
      </code>
    ),
  pre: ({ children }) => {
    const fence = extractFenceCode(children)
    if (fence?.lang?.toLowerCase() === 'mermaid') {
      return <MermaidBlock code={fence.code} />
    }
    return (
      <CopyableBlock>
        <pre className="my-2 overflow-x-auto rounded-xl border border-brand-edge bg-brand-deck p-2.5 font-mono text-meta leading-snug">
          {children}
        </pre>
      </CopyableBlock>
    )
  },
  table: ({ children }) => (
    <CopyableBlock table className="my-2">
      <div className="overflow-x-auto rounded-xl border border-brand-edge">
        <table className="w-max min-w-full border-collapse text-caption">
          {children}
        </table>
      </div>
    </CopyableBlock>
  ),
  // the row draws the rule, in the edge colour, none under the last row:
  // Streamdown's own row border has no colour (currentColor, black), and it
  // showed through wherever a cell dropped its border — `last:` on a cell
  // meant the last column, so a black line ran under every last cell
  tr: ({ children }) => (
    <tr className="border-b border-brand-edge [tbody>&:last-child]:border-b-0">
      {children}
    </tr>
  ),
  th: ({ children }) => (
    <th className="bg-brand-deck px-2.5 py-1.5 text-left font-semibold">
      {children}
    </th>
  ),
  td: ({ children }) => <td className="px-2.5 py-1.5 align-top">{children}</td>,
}

const documentComponents: Components = {
  p: ({ children }) => (
    <p className="my-3 leading-7 text-brand-text first:mt-0 last:mb-0">
      {children}
    </p>
  ),
  h1: ({ children }) => (
    <h1
      data-doc-heading
      className="mt-0 mb-5 scroll-mt-4 border-b border-brand-edge pb-3 text-heading font-semibold tracking-tight text-brand-text"
    >
      {children}
    </h1>
  ),
  h2: ({ children }) => (
    <h2
      data-doc-heading
      className="mt-8 mb-3 scroll-mt-4 border-b border-brand-edge/70 pb-1.5 text-title font-semibold text-brand-text first:mt-0"
    >
      {children}
    </h2>
  ),
  h3: ({ children }) => (
    <h3
      data-doc-heading
      className="mt-6 mb-2 scroll-mt-4 text-body font-semibold text-brand-text first:mt-0"
    >
      {children}
    </h3>
  ),
  h4: ({ children }) => (
    <h4
      data-doc-heading
      className="mt-4 mb-1.5 scroll-mt-4 text-caption font-semibold text-brand-muted first:mt-0"
    >
      {children}
    </h4>
  ),
  ul: ({ children }) => (
    <ul className="my-3 list-disc space-y-1.5 pl-5 leading-7">{children}</ul>
  ),
  ol: ({ children }) => (
    <ol className="my-3 list-decimal space-y-1.5 pl-5 leading-7">{children}</ol>
  ),
  li: ({ children }) => (
    <li className="pl-1 marker:text-brand-label [&>ol]:my-1.5 [&>p]:my-1 [&>ul]:my-1.5">
      {children}
    </li>
  ),
  strong: ({ children }) => (
    <strong className="font-semibold text-brand-text">{children}</strong>
  ),
  a: renderLink,
  blockquote: ({ children }) => (
    <blockquote className="my-4 rounded-r-xl border-l-4 border-brand-running/55 bg-brand-deck/80 px-4 py-3 text-caption leading-relaxed text-brand-muted [&>p]:my-1.5 [&>p:first-child]:mt-0 [&>p:last-child]:mb-0">
      {children}
    </blockquote>
  ),
  hr: () => <hr className="my-7 border-brand-edge" />,
  code: ({ children, className }) =>
    className ? (
      <code className={className}>{children}</code>
    ) : (
      <code className="rounded-md border border-brand-edge/70 bg-brand-deck px-1.5 py-0.5 font-mono text-caption text-brand-text break-words">
        {children}
      </code>
    ),
  pre: ({ children }) => {
    const fence = extractFenceCode(children)
    if (fence?.lang?.toLowerCase() === 'mermaid') {
      return <MermaidBlock code={fence.code} />
    }
    if (fence) {
      return <DocCodeBlock code={fence.code} lang={fence.lang} />
    }
    return (
      <pre className="my-4 min-w-0 max-w-full overflow-x-auto rounded-xl border border-brand-edge bg-brand-deck p-3.5 font-mono text-meta leading-relaxed">
        {children}
      </pre>
    )
  },
  table: ({ children }) => (
    <div className="my-4 w-full min-w-0 max-w-full overflow-x-auto rounded-xl border border-brand-edge bg-brand-surface">
      <table className="w-full min-w-[30rem] border-collapse text-caption leading-relaxed">
        {children}
      </table>
    </div>
  ),
  tr: ({ children }) => (
    <tr className="border-b border-brand-edge transition-colors [tbody>&:hover]:bg-brand-soft/60 [tbody>&:last-child]:border-b-0">
      {children}
    </tr>
  ),
  th: ({ children }) => (
    <th className="bg-brand-deck/90 px-3 py-2 text-left text-meta font-semibold text-brand-muted">
      {children}
    </th>
  ),
  td: ({ children }) => (
    <td className="px-3 py-2.5 align-top text-brand-text">{children}</td>
  ),
}

/**
 * New text inks in (2026-12-03, the Google AI search feel the user picked):
 * each character shows pale — a quarter of its own colour — and darkens to
 * it over INK_MS, a batch's characters staggered over one batch interval so
 * a pale front runs on, each line left to right, top to bottom.
 *
 * Streamdown only wraps the characters (`sep: 'char'`); its own animation is
 * off (chat.css `[data-ink]`) because it marks every earlier character shown
 * (duration 0) whenever the text grows: a batch every 120 ms cut each fade
 * short, at most ~11 characters were ever mid-fade and batches just popped
 * in. Here each character's birth time is kept by its index and its Web
 * Animation started at that time, so a re-render — new span nodes —
 * continues the same fade instead of ending or restarting it.
 */
const wrapChars = {
  animation: 'fadeIn',
  duration: 0,
  sep: 'char',
  stagger: 0,
} as const

export const INK_MS = 600
/** a batch's characters start across this (one batch interval, chat-stream.ts) */
const INK_SPREAD_MS = 120
const PALE = 'color-mix(in oklab, currentColor 25%, transparent)'

const reducedMotion = () =>
  typeof matchMedia !== 'undefined' &&
  matchMedia('(prefers-reduced-motion: reduce)').matches

function useInk(
  root: React.RefObject<HTMLDivElement | null>,
  on: boolean,
  text: string,
) {
  // birth time of the character at each index (document timeline, ms)
  const born = useRef<Array<number>>([])
  const inked = useRef(new WeakSet<Element>())
  useLayoutEffect(() => {
    const el = root.current
    if (!on || !el || reducedMotion()) {
      born.current = []
      return
    }
    const chars = el.querySelectorAll<HTMLElement>('[data-sd-animate]')
    const now = Number(document.timeline.currentTime ?? performance.now())
    if (chars.length < born.current.length) born.current = []
    const first = born.current.length
    const step = INK_SPREAD_MS / Math.max(1, chars.length - first)
    for (let k = first; k < chars.length; k++)
      born.current.push(now + (k - first) * step)
    chars.forEach((char, k) => {
      const at = born.current[k] ?? now
      if (now - at >= INK_MS || inked.current.has(char)) return
      inked.current.add(char)
      const ink = char.animate([{ color: PALE, offset: 0 }], {
        duration: INK_MS,
        easing: 'cubic-bezier(0.25, 0.1, 0.25, 1)',
        fill: 'backwards',
      })
      ink.startTime = at
    })
  }, [root, on, text])
}

export function ChatMarkdown({
  text,
  streaming = false,
  variant = 'chat',
  className,
}: {
  text: string
  streaming?: boolean
  variant?: 'chat' | 'document'
  className?: string
}) {
  const isDoc = variant === 'document'
  const root = useRef<HTMLDivElement>(null)
  const ink = !isDoc && streaming
  useInk(root, ink, text)
  return (
    <div
      ref={root}
      data-ink={ink ? '' : undefined}
      className={cn(
        'markdown-prose min-w-0 max-w-full text-body break-words',
        isDoc ? 'leading-7' : 'leading-relaxed',
        className,
      )}
    >
      <Streamdown
        components={isDoc ? documentComponents : chatComponents}
        rehypePlugins={rehypePlugins}
        animated={isDoc ? false : wrapChars}
        isAnimating={isDoc ? false : streaming}
      >
        {text}
      </Streamdown>
    </div>
  )
}
