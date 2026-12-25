import { useLingui } from '@lingui/react/macro'
import { ArrowRight, LoaderCircle } from 'lucide-react'

import { Button } from '#/components/ui/button'

import { AgentAvatar } from './agent-avatar'
import type { SearchDetail } from './session-global-search-types'
import { ListSkeleton } from '#/components/deck/list-skeleton'

export function GlobalSearchPreview({
  item,
  pending,
  loadError,
  actionError,
  opening,
  onOpen,
}: {
  item?: SearchDetail
  pending: boolean
  loadError?: string
  actionError: string
  opening: boolean
  onOpen: (item: SearchDetail, fork?: boolean) => void
}) {
  const { t } = useLingui()
  return (
    <div className="px-4 pb-5">
      {pending ? (
        <ListSkeleton rows={3} lines={2} className="py-4" rowClassName="px-0" />
      ) : loadError || !item ? (
        <p role="alert" className="py-6 text-caption text-status-error">
          {loadError || t`The requested conversation did not start`}
        </p>
      ) : (
        <>
          <div className="flex items-center gap-3 py-3">
            <AgentAvatar
              agent={item.agent}
              profile={item.profile}
              size={36}
              tone="idle"
            />
            <div className="min-w-0">
              <h2 className="text-body font-semibold break-words">
                {item.title || item.prompt || t`Untitled session`}
              </h2>
              <p className="truncate text-caption text-brand-muted">
                {item.repo_label} · {item.worktree}
              </p>
            </div>
          </div>
          {item.prompt ? (
            <p className="border-t border-brand-edge py-3 text-caption break-words text-brand-muted">
              {item.prompt}
            </p>
          ) : null}
          {item.tasks.length ? (
            <section className="border-t border-brand-edge py-3">
              <h3 className="text-caption font-semibold">
                {item.task_kind === 'titles'
                  ? t`Task timeline`
                  : t`Recent requests`}
              </h3>
              <ol className="mt-3 grid gap-3 border-l border-brand-edge pl-3">
                {item.tasks.map((task, index) => (
                  <li
                    key={`${task.at ?? index}-${index}`}
                    className="text-caption leading-relaxed break-words"
                  >
                    {task.text}
                  </li>
                ))}
              </ol>
            </section>
          ) : null}
          {actionError ? (
            <p role="alert" className="py-2 text-caption text-status-error">
              {actionError}
            </p>
          ) : null}
          {item.can_fork ? (
            <p className="pt-2 text-caption text-brand-muted">
              {t`This session has moved on to another conversation. Hand this one off, with its full history, to a new session in its own worktree; uncommitted changes are not copied.`}
            </p>
          ) : null}
          <Button
            variant="solid"
            type="button"
            disabled={opening || (!item.open && !item.can_resume)}
            onClick={() => onOpen(item, item.can_fork)}
            className="mt-4 inline-flex min-h-11 w-full items-center justify-center gap-2"
          >
            {opening ? (
              <LoaderCircle size={16} className="animate-spin" aria-hidden />
            ) : (
              <ArrowRight size={16} aria-hidden />
            )}
            {opening
              ? t`Resuming conversation…`
              : item.can_fork
                ? t`Hand off to a new session`
                : item.open
                  ? t`Open conversation`
                  : t`Resume this conversation`}
          </Button>
          {item.can_fork ? (
            <Button
              variant="ghost"
              size="md"
              type="button"
              disabled={opening}
              onClick={() => onOpen(item)}
              className="mt-2 w-full"
            >
              {t`Open the current conversation`}
            </Button>
          ) : null}
          {!item.open && !item.can_resume ? (
            <p className="pt-2 text-caption text-brand-muted">
              {t`Agent unavailable`}
            </p>
          ) : null}
        </>
      )}
    </div>
  )
}
