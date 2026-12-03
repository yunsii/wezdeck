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
  const withDraft = () => {
    const value = draft.trim()
    if (!value || tags.includes(value) || tags.length >= maxTags) return tags
    return [...tags, value]
  }
  const add = () => {
    setTags(withDraft())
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
        <div className="flex min-h-11 flex-wrap items-center gap-1.5 rounded-card bg-brand-surface p-2">
          {tags.map((tag) => (
            <span
              key={tag}
              className="inline-flex items-center gap-1 rounded-md bg-brand-soft px-2 py-1 text-meta text-brand-text"
            >
              {tag}
              <Button
                variant="plain"
                size="none"
                type="button"
                aria-label={t`Remove ${tag}`}
                title={t`Remove ${tag}`}
                onClick={() => setTags(tags.filter((item) => item !== tag))}
                className="text-brand-label hover:text-brand-text"
              >
                <X size={13} aria-hidden />
              </Button>
            </span>
          ))}
          <Input
            variant="bare"
            value={draft}
            maxLength={24}
            disabled={tags.length >= maxTags}
            aria-label={t`Add a tag`}
            placeholder={
              tags.length >= maxTags ? t`Tag limit reached` : t`Add a tag`
            }
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') onOpenChange(false)
              if (event.key === 'Backspace' && !draft && tags.length)
                setTags(tags.slice(0, -1))
            }}
            className="min-w-24 flex-1 px-1 text-meta"
          />
          <Button
            type="submit"
            variant="plain"
            size="none"
            disabled={!draft.trim() || tags.length >= maxTags}
            aria-label={t`Add a tag`}
            title={t`Add a tag`}
            className="flex size-8 shrink-0 items-center justify-center rounded-md text-brand-muted hover:bg-brand-soft"
          >
            <Plus size={16} aria-hidden />
          </Button>
        </div>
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

export function SessionTagsInline({ tags }: { tags?: string[] }) {
  if (!tags?.length) return null
  const visible = tags.slice(0, 2)
  return (
    <span
      data-testid="session-user-tags"
      className="flex min-w-0 max-w-full items-center gap-1"
    >
      {visible.map((tag, index) => (
        <span
          key={tag}
          className={cn(
            'max-w-20 truncate rounded bg-brand-soft px-1.5 py-px text-meta leading-4 text-brand-label sm:max-w-24',
            index > 0 && 'hidden sm:inline',
          )}
        >
          {tag}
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
