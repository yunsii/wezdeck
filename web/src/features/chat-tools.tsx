// Runs of tool calls in the conversation: one collapsed line saying what the
// run did (files changed with +/- lines, commands run, files read), each call
// expandable to its diff / preview / command and result. The newest run while
// the agent works is open, shows its last calls and a light per call.
import { useLingui } from '@lingui/react/macro'
import { memo, useEffect, useRef, useState } from 'react'
import { Check } from 'lucide-react'

import { Led } from '#/components/deck/led'
import { cn } from '#/lib/utils'
import { TranscriptImages } from './chat-images'
import type { Message } from './chat-thread'
import { Disclosure } from '#/components/ui/disclosure'
import { ToolBody } from './chat-diff'
import { Button } from '#/components/ui/button'
import { TextSwap } from '#/components/ui/roll'
import { trace } from '#/lib/client-trace'
import { useHostFileViewer } from './host-file-context'

/** While a run is live: a breathing light for the call in flight, a check once it returned. */
/**
 * Icons in a tool row sit in a box one text line tall (LINE), so they stay
 * centred on the first line however many lines the description wraps to.
 */
const LINE = 'inline-flex h-5 shrink-0 items-center'

/** Claude Code tools that Ctrl+B moves to the background while they run. */
const BACKGROUNDABLE = new Set(['Bash', 'Agent', 'Task'])

/** Agy's task list; the running one stands above the composer (session-steps.tsx) */
export const STEPS_TOOL = 'update_steps'

/** Agy's update_steps carries the whole list: only the newest call says anything. */
export function latestSteps(messages: Array<Message>) {
  for (let i = messages.length - 1; i >= 0; i -= 1)
    if (messages[i].tool === STEPS_TOOL) return messages[i]
  return undefined
}

/** A run without the task-list updates a newer one replaced. */
export const currentTools = (tools: Array<Message>, latest?: Message) =>
  tools.some((tool) => tool.tool === STEPS_TOOL && tool !== latest)
    ? tools.filter((tool) => tool.tool !== STEPS_TOOL || tool === latest)
    : tools

/**
 * A call Ctrl+B can move to the background: still out, a Bash command or a
 * subagent, and not one that asked to run there already.
 */
export const canBackground = (tool: Message) =>
  tool.role === 'tool' &&
  Boolean(tool.pending) &&
  !tool.background &&
  BACKGROUNDABLE.has(tool.tool ?? '')

/** Ctrl+B for the running call; resolves false when the key did not reach the host */
export type BackgroundAction = () => Promise<boolean> | void

/**
 * 转到后台 on the running call itself: Claude Code's Ctrl+B — the command or
 * subagent keeps going in the background and the agent carries on.
 * Optimistic: the pill reads 已转到后台 at 0 ms and stays until the call
 * returns (the row then drops it); a failed send restores it — the write
 * runner already toasts the error.
 */
function ToBackground({
  onClick,
  sent,
  onSent,
}: {
  onClick: BackgroundAction
  sent: boolean
  onSent: (sent: boolean) => void
}) {
  const { t } = useLingui()
  return (
    <Button
      variant="plain"
      type="button"
      data-write
      data-testid="to-background"
      data-sent={sent ? '' : undefined}
      disabled={sent}
      title={t`Send Ctrl+B: the running command keeps going in the background and the agent carries on`}
      onClick={() => {
        onSent(true)
        trace('session-controls', { action: 'to-background' })
        void Promise.resolve(onClick()).then(
          (ok) => {
            if (ok === false) onSent(false)
          },
          () => onSent(false),
        )
      }}
      // stays at full strength while sent: disabled here means done, not unavailable
      className={cn(
        BG_PILL,
        sent && 'gap-1 text-brand-muted disabled:opacity-100',
      )}
    >
      {sent ? <Check size={11} aria-hidden /> : null}
      <TextSwap>
        {sent ? t`Moved to background` : t`Run in background`}
      </TextSwap>
    </Button>
  )
}

// the row is h-5 (leading-5) and its panel clips: stay within it
const BG_PILL =
  'inline-flex h-5 shrink-0 items-center rounded-full bg-brand-surface px-2 font-sans text-meta leading-none text-brand-text'

/**
 * The corner 转到后台 sits on (Disclosure pins it top-right): an invisible
 * float of the same size inside the command text, so the first line stops
 * short of it and later lines run the full width.
 */
function BackgroundSpace({ sent }: { sent: boolean }) {
  const { t } = useLingui()
  return (
    <span
      aria-hidden
      className={cn(BG_PILL, 'invisible float-right ml-2', sent && 'gap-1')}
    >
      {sent ? (
        <>
          <Check size={11} />
          {t`Moved to background`}
        </>
      ) : (
        t`Run in background`
      )}
    </span>
  )
}

/**
 * The host writes "<tool name> <target>" (toolSummary); show the two parts
 * apart — name quiet, target in text colour — split by a hairline.
 */
function splitTool(tool: Message) {
  const name = tool.tool ?? ''
  const prefix = `${name} `
  return name && tool.text.startsWith(prefix)
    ? { name, target: tool.text.slice(prefix.length) }
    : { name, target: '' }
}

function ToolStatus({ status }: { status?: 'running' | 'done' }) {
  const { t } = useLingui()
  if (!status) return null
  return (
    <span className={LINE}>
      {status === 'running' ? (
        <Led
          tone="running"
          size={9}
          className="led-running"
          label={t`Running`}
        />
      ) : (
        <Led tone="done" size={9} label={t`Done`} />
      )}
    </span>
  )
}

function ToolRow({
  tool,
  status,
  onBackground,
}: {
  tool: Message
  status?: 'running' | 'done'
  /** this running call can go to the background: 转到后台 at the row's end */
  onBackground?: BackgroundAction
}) {
  const { t } = useLingui()
  // which call 转到后台 was sent for: rows are keyed by position, so a newer
  // call landing in this row must not inherit the sent state
  const [sentFor, setSentFor] = useState<string | null>(null)
  const callKey = `${tool.ts ?? ''}\u0000${tool.text}`
  const sent = sentFor === callKey
  const details = Boolean(tool.body || tool.result || tool.images?.length)
  const { name, target } = splitTool(tool)
  // images load only once the call is opened (a run can hold many screenshots)
  const [opened, setOpened] = useState(false)
  return (
    <Disclosure
      className="min-w-0 rounded-control"
      onOpenChange={setOpened}
      chevron={false}
      // 转到后台 pinned top-right; the command text flows around it
      aside={
        onBackground ? (
          <ToBackground
            onClick={onBackground}
            sent={sent}
            onSent={(next) => setSentFor(next ? callKey : null)}
          />
        ) : undefined
      }
      triggerClassName="flex min-w-0 items-start gap-1 px-1 font-mono text-meta leading-5 text-brand-muted"
      title={
        <>
          <span aria-hidden className={LINE}>
            <span className="transition group-data-[panel-open]:rotate-90">
              ›
            </span>
          </span>
          <ToolStatus status={status} />
          {target ? (
            <>
              <span className="shrink-0 text-brand-label">{name}</span>
              <span aria-hidden className={cn(LINE, 'px-1')}>
                <span className="h-3.5 w-px bg-brand-label/50" />
              </span>
              <span className="min-w-0 flex-1 truncate text-brand-text group-data-[panel-open]:break-all group-data-[panel-open]:whitespace-pre-wrap">
                {onBackground ? <BackgroundSpace sent={sent} /> : null}
                {target}
              </span>
            </>
          ) : (
            <span className="min-w-0 flex-1 truncate group-data-[panel-open]:break-all group-data-[panel-open]:whitespace-pre-wrap">
              {onBackground ? <BackgroundSpace sent={sent} /> : null}
              {tool.text}
            </span>
          )}
        </>
      }
    >
      {details ? (
        <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-1.5 py-1.5 pl-3">
          {tool.body ? (
            <ToolBody
              text={tool.body}
              file={tool.file}
              // an Edit's numbered hunks: lines can carry a review comment
              review={tool.file ? { path: tool.file } : undefined}
            />
          ) : null}
          {tool.result ? (
            <div className="grid gap-0.5">
              <span className="text-meta text-brand-label">{t`Result`}</span>
              <ToolBody text={tool.result} />
            </div>
          ) : null}
          {opened ? <TranscriptImages refs={tool.images} /> : null}
        </div>
      ) : null}
    </Disclosure>
  )
}

/** a live run shows only its newest calls */
const LIVE_ROWS = 3

function ToolGroupView({
  tools,
  fresh,
  stream,
  live,
  onBackground,
  onShown,
}: {
  tools: Array<Message>
  fresh: boolean
  stream: boolean
  /** the newest run while the agent works: open, newest calls, status lights */
  live: boolean
  /** Claude, writable, this run live: Ctrl+B for its running foreground call */
  onBackground?: BackgroundAction
  onShown?: () => void
}) {
  const { t } = useLingui()
  // decided once at mount, as a message's entrance is (chat-thread.tsx): a
  // later render must not start the veil over a run already on screen
  const [entering] = useState(fresh)
  // open while live, collapsed once the run is over (a tap still opens it)
  const [opened, setOpened] = useState(false)
  const open = live || opened
  // A run seen live shows its newest calls and an "N earlier" line that
  // opens the rest — also once it ends, so nothing above an open call
  // appears or goes under the reader. A run that was over when the page
  // opened lists every call.
  const [seenLive, setSeenLive] = useState(live)
  if (live && !seenLive) setSeenLive(true)
  const [all, setAll] = useState(false)
  const extra = seenLive ? Math.max(0, tools.length - LIVE_ROWS) : 0
  const rows = extra && !all ? tools.slice(-LIVE_ROWS) : tools
  const earlier = tools.length - rows.length
  const count = tools.length
  const { files, edited, added, removed, commands, reads } = toolDigest(tools)
  const summaryParts = [
    edited ? t`changed ${edited} files +${added} −${removed}` : '',
    commands ? t`ran ${commands} commands` : '',
    reads ? t`read ${reads} files` : '',
    t`${count} tool calls`,
  ].filter(Boolean)
  const shown = useRef(onShown)
  shown.current = onShown
  useEffect(() => {
    if (!stream) return
    const timer = setTimeout(() => shown.current?.(), 160)
    return () => clearTimeout(timer)
  }, [stream])
  return (
    <Disclosure
      open={open}
      onOpenChange={(next) => {
        // tapped while live: the reader wants it open, keep it once it ends
        setOpened(live ? true : next)
      }}
      className={cn('tool-run min-w-0 px-1', entering && 'chat-reveal')}
      chevron={false}
      triggerClassName="grid min-w-0 gap-1 py-1 text-meta text-brand-label"
      // outside the trigger: a chip opens its file, it does not fold the run
      under={files.length ? <FileChips files={files} /> : undefined}
      title={
        <>
          <span className="flex flex-wrap items-center gap-x-1.5">
            {summaryParts.join('，')}
            <span
              aria-hidden
              // turns at once: a rotate transition is a GPU layer in the
              // thread scroller, beside the newest row (chat.css chat-reveal)
              className="inline-block group-data-[panel-open]:rotate-90"
            >
              ›
            </span>
          </span>
        </>
      }
    >
      <div
        className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-1 pt-1"
        // a call opened while the run is live keeps the run open once it
        // ends: collapsing took the reader's open output away under their
        // finger, and the held row (unmounted) dragged the thread up ~2000 px
        // (phone, 2026-12-04)
        onClickCapture={() => {
          if (live) setOpened(true)
        }}
      >
        {extra ? (
          <Button
            variant="plain"
            size="none"
            aria-expanded={all}
            onClick={() => setAll((was) => !was)}
            className="justify-self-start px-1 py-1 text-left text-meta text-brand-label"
          >
            {all ? t`Hide earlier calls` : t`${extra} earlier calls`} ›
          </Button>
        ) : null}
        {rows.map((tool, index) => (
          <ToolRow
            key={earlier + index}
            tool={tool}
            status={live ? (tool.pending ? 'running' : 'done') : undefined}
            onBackground={
              live && index === rows.length - 1 && canBackground(tool)
                ? onBackground
                : undefined
            }
          />
        ))}
      </div>
    </Disclosure>
  )
}

/**
 * The files a run changed, one chip each: a tap opens the file in the host
 * file viewer (`session.file`, traced `host-file-open`). Outside a session
 * (previews) a chip is plain text.
 */
function FileChips({
  files,
}: {
  files: Array<{ path: string; name: string; added: number; removed: number }>
}) {
  const viewer = useHostFileViewer()
  const chip =
    'inline-flex max-w-full min-w-0 items-center gap-1 rounded-full bg-brand-surface px-2 py-0.5 font-mono text-meta'
  return (
    <span className="flex min-w-0 flex-wrap gap-1 pb-1">
      {files.map((file) => {
        const body = (
          <>
            <span className="truncate text-brand-muted">{file.name}</span>
            {file.added ? (
              <span className="text-status-done">+{file.added}</span>
            ) : null}
            {file.removed ? (
              <span className="text-status-error">−{file.removed}</span>
            ) : null}
          </>
        )
        if (!viewer?.sessionId)
          return (
            <span key={file.path} className={chip}>
              {body}
            </span>
          )
        const target = { path: file.path, label: file.name }
        return (
          <Button
            key={file.path}
            variant="plain"
            size="none"
            type="button"
            title={file.path}
            data-tool-file={file.path}
            onPointerEnter={() => viewer.prefetchFile?.(target)}
            onClick={() => viewer.openFile(target)}
            className={cn(chip, 'hover:bg-brand-soft')}
          >
            {body}
          </Button>
        )
      })}
    </span>
  )
}

/** What a run of tool calls did, readable without expanding it. */
/** Claude tool names, for hosts older than the shared `kind` field. */
const LEGACY_KINDS: Partial<Record<string, string>> = {
  Bash: 'command',
  Read: 'read',
  Edit: 'edit',
  MultiEdit: 'edit',
  Write: 'write',
}

/** The shared tool kind from the host's agent adapter (agent_adapter.go). */
const kindOf = (tool: Message) =>
  tool.kind ?? LEGACY_KINDS[tool.tool ?? ''] ?? 'other'

function toolDigest(tools: Array<Message>) {
  const byFile = new Map<
    string,
    { path: string; name: string; added: number; removed: number }
  >()
  let commands = 0
  let reads = 0
  for (const tool of tools) {
    const kind = kindOf(tool)
    if (kind === 'command') commands++
    else if (kind === 'read') reads++
    else if (tool.file && (kind === 'edit' || kind === 'write')) {
      const entry = byFile.get(tool.file) ?? {
        path: tool.file,
        name: tool.file.split('/').at(-1) ?? tool.file,
        added: 0,
        removed: 0,
      }
      entry.added += tool.added ?? 0
      entry.removed += tool.removed ?? 0
      byFile.set(tool.file, entry)
    }
  }
  const files = [...byFile.values()]
  return {
    files,
    edited: files.length,
    added: files.reduce((sum, file) => sum + file.added, 0),
    removed: files.reduce((sum, file) => sum + file.removed, 0),
    commands,
    reads,
  }
}

type ToolGroupProps = Parameters<typeof ToolGroupView>[0]

/**
 * A run re-renders only when one of its calls changed (a result came in):
 * the thread builds a new `tools` array on every poll, but merged messages
 * keep their identity (lib/session-cache), so compare the calls one by one.
 */
export const ToolGroup = memo(
  ToolGroupView,
  (a: ToolGroupProps, b: ToolGroupProps) =>
    a.fresh === b.fresh &&
    a.stream === b.stream &&
    a.live === b.live &&
    // the callback is rebuilt every render but always sends Ctrl+B to this
    // session: only whether it is offered matters
    Boolean(a.onBackground) === Boolean(b.onBackground) &&
    a.onShown === b.onShown &&
    a.tools.length === b.tools.length &&
    a.tools.every((tool, i) => tool === b.tools[i]),
)
