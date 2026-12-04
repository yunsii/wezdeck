// User tag colours (docs/remote-sessions.md): one colour per tag, shared by
// every session carrying it, kept by the host (`session.tag_color.update`,
// sessions.json `tag_colors`) and sent with every `sessions` reply — so a
// colour set on the phone shows on the desk. No entry = neutral.
import { useLingui } from '@lingui/react/macro'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Check } from 'lucide-react'
import { toast } from 'sonner'

import { Button } from '#/components/ui/button'
import { trace } from '#/lib/client-trace'
import { hostRead, hostWrite } from '#/lib/runtime-client'
import { cn } from '#/lib/utils'
import type { SessionsReply } from './session-delete-state'

export const TAG_COLORS = [
  'blue',
  'green',
  'amber',
  'red',
  'violet',
  'teal',
  'pink',
] as const
export type TagColor = (typeof TAG_COLORS)[number]
export type TagColors = Record<string, string>

const sessionsKey = ['remote', 'sessions']
const action = 'session.tag_color.update'
const EMPTY: TagColors = {}
const pickColors = (reply: SessionsReply) => reply.tag_colors ?? EMPTY

/** the tag colours from the session list's cache (useSessions fetches it;
 * this only reads, so a row never starts a request) */
export function useTagColors(): TagColors {
  const { data } = useQuery({
    queryKey: sessionsKey,
    queryFn: () => hostRead('sessions', {}) as Promise<SessionsReply>,
    select: pickColors,
    enabled: false,
  })
  return data ?? EMPTY
}

const NO_TAGS: Array<string> = []
const pickInbox = (reply: SessionsReply) => reply.inbox_tags ?? NO_TAGS

/** tags whose sessions show in 收件箱's 待跟进 group (read-only, like
 * useTagColors) */
export function useInboxTags(): Array<string> {
  const { data } = useQuery({
    queryKey: sessionsKey,
    queryFn: () => hostRead('sessions', {}) as Promise<SessionsReply>,
    select: pickInbox,
    enabled: false,
  })
  return data ?? NO_TAGS
}

/** one user tag, in its colour (`.session-tag[data-color]`, deck.css) */
export function UserTag({
  tag,
  color,
  className,
  children,
}: {
  tag: string
  color?: string
  className?: string
  children?: React.ReactNode
}) {
  return (
    <span
      data-user-tag={tag}
      data-color={color || undefined}
      className={cn('session-tag', className)}
    >
      <span className="min-w-0 truncate">{tag}</span>
      {children}
    </span>
  )
}

/** set one tag's colour at 0 ms; a failed write rolls it back */
export function useSetTagColor() {
  const { t } = useLingui()
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: { tag: string; color: string }) =>
      hostWrite(action, input) as Promise<{ tag_colors: TagColors }>,
    onMutate: async ({ tag, color }) => {
      await client.cancelQueries({ queryKey: sessionsKey })
      const previous = client.getQueryData<SessionsReply>(sessionsKey)
      client.setQueryData<SessionsReply>(sessionsKey, (current) => {
        if (!current) return current
        const next = { ...current.tag_colors }
        if (color) next[tag] = color
        else delete next[tag]
        return { ...current, tag_colors: next }
      })
      return { previous }
    },
    onSuccess: (reply, { color }) => {
      client.setQueryData<SessionsReply>(
        sessionsKey,
        (current) => current && { ...current, tag_colors: reply.tag_colors },
      )
      trace('web-write', { action, color, stage: 'host-accepted' })
    },
    onError: (error, { color }, context) => {
      if (context?.previous) client.setQueryData(sessionsKey, context.previous)
      trace('web-write', { action, color, stage: 'failed' })
      toast.error(
        error instanceof Error ? error.message : t`Could not save the colour`,
      )
    },
  })
}

/**
 * The colours one tag may take, as a radio group: arrows move and pick
 * (the default "none" first). Picking writes at once — the colour belongs
 * to the tag, not to this session.
 */
export function TagColorPicker({
  tag,
  color,
  onPick,
}: {
  tag: string
  color?: string
  onPick: (color: string) => void
}) {
  const { t } = useLingui()
  const names: Record<string, string> = {
    '': t`No colour`,
    blue: t`Blue`,
    green: t`Green`,
    amber: t`Amber`,
    red: t`Red`,
    violet: t`Violet`,
    teal: t`Teal`,
    pink: t`Pink`,
  }
  const options = ['', ...TAG_COLORS]
  const current = color ?? ''
  const move = (from: number, step: number) => {
    const next = options[(from + step + options.length) % options.length]
    onPick(next)
    requestAnimationFrame(() =>
      document
        .querySelector<HTMLElement>(`[data-tag-swatch="${next || 'none'}"]`)
        ?.focus(),
    )
  }
  return (
    <div
      role="radiogroup"
      aria-label={t`Colour of ${tag}`}
      data-testid="tag-color-picker"
      className="flex flex-wrap items-center gap-2"
    >
      {options.map((option, index) => {
        const checked = option === current
        return (
          <Button
            key={option || 'none'}
            type="button"
            variant="plain"
            size="none"
            role="radio"
            aria-checked={checked}
            aria-label={names[option]}
            title={names[option]}
            tabIndex={checked ? 0 : -1}
            data-tag-swatch={option || 'none'}
            data-color={option || undefined}
            onClick={() => onPick(option)}
            onKeyDown={(event) => {
              if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
                event.preventDefault()
                move(index, 1)
              } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
                event.preventDefault()
                move(index, -1)
              }
            }}
            className="tag-swatch flex size-8 items-center justify-center rounded-full"
          >
            {checked ? <Check size={15} aria-hidden /> : null}
          </Button>
        )
      })}
    </div>
  )
}

/**
 * Rename or delete a tag on every session (the title bar's tag panel) at
 * 0 ms: the list's tags and colours change at once; a failed write rolls
 * them back. A rename onto a tag a session has merges the two, like the
 * host (session_annotations.go manageSessionTag).
 */
/** the newest tag write: an older one settling must not undo it */
let manageSeq = 0

export function useManageTag() {
  const { t } = useLingui()
  const client = useQueryClient()
  const name = 'session.tag.manage'
  return useMutation({
    mutationFn: (input: {
      tag: string
      action: 'rename' | 'delete' | 'inbox'
      to?: string
      inbox?: boolean
    }) =>
      hostWrite(name, input) as Promise<{
        tag_colors?: TagColors
        inbox_tags?: Array<string>
      }>,
    onMutate: async ({ tag, action: kind, to = '', inbox }) => {
      trace('web-write', { action: name, kind, stage: 'requested' })
      await client.cancelQueries({ queryKey: sessionsKey })
      const previous = client.getQueryData<SessionsReply>(sessionsKey)
      client.setQueryData<SessionsReply>(sessionsKey, (current) => {
        if (!current) return current
        // the 收件箱 flag: set here, or moved / dropped with the tag
        const flagged = (current.inbox_tags ?? []).filter(
          (item) => item !== tag,
        )
        const had = (current.inbox_tags ?? []).includes(tag)
        if (kind === 'inbox')
          return { ...current, inbox_tags: inbox ? [...flagged, tag] : flagged }
        if (kind === 'rename' && had && !flagged.includes(to)) flagged.push(to)
        const swap = (tags: Array<string>) => [
          ...new Set(
            tags
              .map((item) =>
                item === tag ? (kind === 'rename' ? to : '') : item,
              )
              .filter(Boolean),
          ),
        ]
        const colors = { ...current.tag_colors }
        const color = colors[tag]
        delete colors[tag]
        if (kind === 'rename' && color && !colors[to]) colors[to] = color
        return {
          ...current,
          tag_colors: colors,
          inbox_tags: flagged,
          sessions: current.sessions.map((session) =>
            session.tags?.includes(tag)
              ? { ...session, tags: swap(session.tags) }
              : session,
          ),
        }
      })
      return { previous, seq: ++manageSeq }
    },
    onSuccess: (reply, { action: kind }, context) => {
      // a quick second flip is already on screen: the first reply (its
      // older state) and its refetch would flip the switch back under the
      // finger (2026-12-04, writes take 0.5–1.9 s over the relay)
      const latest = context.seq === manageSeq
      trace('web-write', {
        action: name,
        kind,
        stage: 'host-accepted',
        stale: latest ? undefined : true,
      })
      if (!latest) return
      client.setQueryData<SessionsReply>(
        sessionsKey,
        (current) =>
          current && {
            ...current,
            tag_colors: reply.tag_colors ?? current.tag_colors,
            inbox_tags: reply.inbox_tags ?? current.inbox_tags,
          },
      )
      void client.invalidateQueries({ queryKey: sessionsKey })
    },
    onError: (error, { action: kind }, context) => {
      // only the newest write rolls back; a newer intent owns the screen
      if (context?.previous && context.seq === manageSeq)
        client.setQueryData(sessionsKey, context.previous)
      else void client.invalidateQueries({ queryKey: sessionsKey })
      trace('web-write', { action: name, kind, stage: 'failed' })
      toast.error(
        error instanceof Error ? error.message : t`Could not update the tag`,
      )
    },
  })
}
