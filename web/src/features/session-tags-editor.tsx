import { useLingui } from '@lingui/react/macro'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Plus, X } from 'lucide-react'
import { createContext, useContext, useState } from 'react'
import { toast } from 'sonner'

import { Button } from '#/components/ui/button'
import { Input } from '#/components/ui/input'
import { Sheet } from '#/components/ui/sheet'
import { trace } from '#/lib/client-trace'
import { hostWrite } from '#/lib/runtime-client'
import { cn } from '#/lib/utils'
import type { AgentUpgrade, SessionCard } from './session-card'
import type { SessionsReply } from './session-delete-state'
import {
  TagColorPicker,
  UserTag,
  useSetTagColor,
  useTagColors,
} from './session-tag-colors'

const sessionsKey = ['remote', 'sessions']
const action = 'session.tags.update'
const maxTags = 8
const TagsContext = createContext<(row: SessionCard) => void>(() => {})

export function SessionTagsProvider({
  children,
}: {
  children: React.ReactNode
}) {
  const [row, setRow] = useState<SessionCard | null>(null)
  return (
    <TagsContext.Provider value={setRow}>
      {children}
      {row ? (
        <SessionTagsEditor
          row={row}
          open
          onOpenChange={(open) => {
            if (!open) setRow(null)
          }}
        />
      ) : null}
    </TagsContext.Provider>
  )
}

export function useOpenSessionTags() {
  return useContext(TagsContext)
}

export function SessionTagsEditor({
  row,
  open,
  onOpenChange,
}: {
  row: SessionCard
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const { t } = useLingui()
  const client = useQueryClient()
  const [tags, setTags] = useState<string[]>(row.tags ?? [])
  const [draft, setDraft] = useState('')
  const mutation = useMutation({
    mutationFn: (next: string[]) =>
      hostWrite(action, { id: row.id, tags: next }) as Promise<{
        id: string
        tags: string[]
      }>,
    onMutate: async (next) => {
      // Close and project the tags at 0 ms; a failed save rolls the list back.
      onOpenChange(false)
      await client.cancelQueries({ queryKey: sessionsKey })
      const previous = client.getQueryData<SessionsReply>(sessionsKey)
      client.setQueryData<SessionsReply>(
        sessionsKey,
        (current) =>
          current && {
            ...current,
            sessions: current.sessions.map((session) =>
              session.id === row.id ? { ...session, tags: next } : session,
            ),
          },
      )
      return { previous }
    },
    onSuccess: (reply) => {
      client.setQueryData<SessionsReply>(
        sessionsKey,
        (current) =>
          current && {
            ...current,
            sessions: current.sessions.map((session) =>
              session.id === reply.id
                ? { ...session, tags: reply.tags }
                : session,
            ),
          },
      )
      trace('web-write', { action, id: reply.id, stage: 'host-accepted' })
      void client.invalidateQueries({ queryKey: sessionsKey })
    },
    onError: (error, _next, context) => {
      if (context?.previous) client.setQueryData(sessionsKey, context.previous)
      trace('web-write', { action, id: row.id, stage: 'failed' })
      toast.error(
        error instanceof Error ? error.message : t`Could not save session tags`,
      )
    },
  })
  const colors = useTagColors()
  const setColor = useSetTagColor()
  const [coloring, setColoring] = useState<string | null>(null)
  // every tag in use on another session, most used first: pick, not retype
  const known = knownTags(client)
  const query = draft.trim().toLowerCase()
  const suggestions = known.filter(
    (tag) => !tags.includes(tag) && tag.toLowerCase().includes(query),
  )
  const full = tags.length >= maxTags
  const withDraft = (value = draft.trim()) => {
    // an existing tag keeps its spelling (and colour)
    const tag =
      known.find((item) => item.toLowerCase() === value.toLowerCase()) ?? value
    if (!tag || tags.includes(tag) || full) return tags
    return [...tags, tag]
  }
  const add = (value?: string) => {
    setTags(withDraft(value))
    setDraft('')
  }
  return (
    <Sheet
      open={open}
      write
      title={t`Session tags`}
      onOpenChange={onOpenChange}
    >
      <form
        className="grid gap-3 px-4 pb-4"
        onSubmit={(event) => {
          event.preventDefault()
          add()
        }}
      >
        {/* the whole box is the field (field-box.ts): a tap beside the
            chips focuses the input */}
        <div
          data-text-field
          data-testid="session-tags-field"
          className="flex min-h-12 cursor-text flex-wrap items-center gap-1.5 rounded-card bg-brand-surface p-2"
        >
          {tags.map((tag) => (
            <EditableTag
              key={tag}
              tag={tag}
              color={colors[tag]}
              coloring={coloring === tag}
              onColor={() => setColoring(coloring === tag ? null : tag)}
              onRemove={() => {
                setTags(tags.filter((item) => item !== tag))
                if (coloring === tag) setColoring(null)
              }}
            />
          ))}
          <Input
            variant="bare"
            value={draft}
            maxLength={24}
            disabled={full}
            aria-label={t`Add a tag`}
            placeholder={full ? t`Tag limit reached` : t`Add a tag`}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') onOpenChange(false)
              if (event.key === 'Backspace' && !draft && tags.length)
                setTags(tags.slice(0, -1))
            }}
            className="h-8 min-w-24 flex-1 px-1 text-body"
          />
          <Button
            type="submit"
            variant="plain"
            size="none"
            disabled={!draft.trim() || full}
            aria-label={t`Add a tag`}
            title={t`Add a tag`}
            className="flex size-8 shrink-0 items-center justify-center rounded-control text-brand-muted hover:bg-brand-soft"
          >
            <Plus size={16} aria-hidden />
          </Button>
        </div>
        {tags.length && !coloring ? (
          <p className="text-meta text-brand-label">
            {t`Tap the dot on a tag to set its colour`}
          </p>
        ) : null}
        {coloring && tags.includes(coloring) ? (
          <section className="grid gap-2">
            <h3 className="text-meta text-brand-label">
              {t`Colour of ${coloring} · every session with this tag`}
            </h3>
            <TagColorPicker
              tag={coloring}
              color={colors[coloring]}
              onPick={(color) => setColor.mutate({ tag: coloring, color })}
            />
          </section>
        ) : null}
        {suggestions.length && !full ? (
          <section className="grid gap-2" data-testid="session-tag-suggestions">
            <h3 className="text-meta text-brand-label">{t`Existing tags`}</h3>
            <div className="flex flex-wrap gap-1.5">
              {suggestions.map((tag) => (
                <Button
                  key={tag}
                  type="button"
                  variant="plain"
                  size="none"
                  aria-label={t`Add ${tag}`}
                  onClick={() => add(tag)}
                  className="key-press min-h-8 max-w-full rounded-full"
                >
                  <UserTag tag={tag} color={colors[tag]} className="py-1">
                    <Plus size={12} aria-hidden className="shrink-0" />
                  </UserTag>
                </Button>
              ))}
            </div>
          </section>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button
            type="button"
            variant="plain"
            onClick={() => onOpenChange(false)}
          >
            {t`Cancel`}
          </Button>
          <Button
            type="button"
            variant="solid"
            onClick={() => mutation.mutate(withDraft())}
          >
            {t`Save`}
          </Button>
        </div>
      </form>
    </Sheet>
  )
}

/** a chosen tag: its colour dot opens the picker, × removes it */
function EditableTag({
  tag,
  color,
  coloring,
  onColor,
  onRemove,
}: {
  tag: string
  color?: string
  coloring: boolean
  onColor: () => void
  onRemove: () => void
}) {
  const { t } = useLingui()
  return (
    <UserTag tag={tag} color={color} className="py-0 pr-0.5">
      <Button
        variant="plain"
        size="none"
        type="button"
        aria-pressed={coloring}
        aria-label={t`Colour of ${tag}`}
        title={t`Colour of ${tag}`}
        onClick={onColor}
        className="-order-1 -ml-1 flex size-6 items-center justify-center rounded-full"
      >
        <span
          aria-hidden
          className="size-2.5 rounded-full bg-current opacity-80"
        />
      </Button>
      <Button
        variant="plain"
        size="none"
        type="button"
        aria-label={t`Remove ${tag}`}
        title={t`Remove ${tag}`}
        onClick={onRemove}
        className="flex size-6 items-center justify-center rounded-full opacity-70 hover:opacity-100"
      >
        <X size={13} aria-hidden />
      </Button>
    </UserTag>
  )
}

/** every user tag on the session list, most used first */
function knownTags(client: ReturnType<typeof useQueryClient>) {
  const sessions =
    client.getQueryData<SessionsReply>(sessionsKey)?.sessions ?? []
  const counts = new Map<string, number>()
  for (const session of sessions) {
    if (session.ticket_id) continue
    for (const tag of session.tags ?? [])
      counts.set(tag, (counts.get(tag) ?? 0) + 1)
  }
  return [...counts]
    .sort(([a, x], [b, y]) => y - x || a.localeCompare(b))
    .map(([tag]) => tag)
}

export function SessionTagsInline({ tags }: { tags?: string[] }) {
  const colors = useTagColors()
  if (!tags?.length) return null
  const visible = tags.slice(0, 2)
  return (
    <span
      data-testid="session-user-tags"
      className="flex min-w-0 max-w-full items-center gap-1"
    >
      {visible.map((tag, index) => (
        // the wrapper hides the second on a phone: the pill's own display
        // (deck.css) would beat a `hidden` on it
        <span
          key={tag}
          className={cn('min-w-0', index > 0 ? 'hidden sm:flex' : 'flex')}
        >
          <UserTag
            tag={tag}
            color={colors[tag]}
            className="max-w-20 py-px text-meta leading-4 sm:max-w-24"
          />
        </span>
      ))}
      {tags.length > visible.length ? (
        <span
          className="hidden shrink-0 text-meta text-brand-label sm:inline"
          title={tags.slice(2).join(', ')}
        >
          +{tags.length - visible.length}
        </span>
      ) : null}
      {tags.length > 1 ? (
        <span className="shrink-0 text-meta text-brand-label sm:hidden">
          +{tags.length - 1}
        </span>
      ) : null}
    </span>
  )
}

export function SessionTagsSlot({
  tags,
  upgrade,
}: {
  tags?: string[]
  upgrade?: AgentUpgrade
}) {
  if (!tags?.length && !upgrade) return null
  return (
    <span className="flex h-[18px] min-w-0 items-center gap-1">
      {upgrade ? <UpgradeTag upgrade={upgrade} /> : null}
      <SessionTagsInline tags={tags} />
    </span>
  )
}

/** 可升级 / 升级失败: the host restarts the agent once the session is idle. */
function UpgradeTag({ upgrade }: { upgrade: AgentUpgrade }) {
  const { t } = useLingui()
  const failed = upgrade.failed
  const versions =
    upgrade.running && upgrade.installed
      ? `${upgrade.running} → ${upgrade.installed}`
      : upgrade.installed || ''
  return (
    <span
      data-testid="session-upgrade-tag"
      data-upgrade-state={upgrade.failed ? 'failed' : 'pending'}
      title={
        upgrade.failed
          ? t`Automatic update restart failed: ${failed}`
          : upgrade.reason === 'otel'
            ? t`The agent started without output-rate telemetry; the session restarts with it once idle`
            : t`A newer agent is installed (${versions}); the session restarts on it once idle`
      }
      className={cn(
        'shrink-0 rounded px-1.5 py-px text-meta leading-4',
        upgrade.failed
          ? 'bg-brand-soft text-brand-danger'
          : 'bg-brand-soft text-brand-label',
      )}
    >
      {upgrade.failed ? t`Update failed` : t`Update pending`}
    </span>
  )
}

export function sessionRowTracks(
  tags?: ReadonlyArray<string>,
  upgrade?: AgentUpgrade,
) {
  return tags?.length || upgrade
    ? 'grid-rows-[24px_20px_18px]'
    : 'grid-rows-[24px_20px]'
}
