// 我的 › 仓库, below the list: repositories deleted from disk that still have
// sessions (host checkout_gone.go). 归档全部 closes their panes and keeps the
// transcripts; the repository leaves the page with its last session. It
// deletes no files.
import { useLingui } from '@lingui/react/macro'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { toast } from 'sonner'

import { Button } from '#/components/ui/button'
import { Sheet } from '#/components/ui/sheet'
import { trace } from '#/lib/client-trace'
import { hostWrite } from '#/lib/runtime-client'
import type { GoneRepository } from './repo-agent-settings'
import { RepoLeadAvatar } from './session-row-lead'

type RetireReply = { archived: number; failed: number }

export function GoneRepositories({
  repos,
  writable,
}: {
  repos: Array<GoneRepository>
  writable: boolean
}) {
  const { t } = useLingui()
  const client = useQueryClient()
  // kept while the sheet animates out
  const [asked, setAsked] = useState<GoneRepository>()
  const [open, setOpen] = useState(false)
  const retire = useMutation({
    mutationFn: (repo: GoneRepository) =>
      hostWrite('repo.retire', {
        repo: repo.root,
        confirm: true,
      }) as Promise<RetireReply>,
    retry: false,
    onSuccess: ({ archived, failed }) => {
      setOpen(false)
      trace('repo-retire', { outcome: 'done', archived, failed })
      if (failed)
        toast.warning(t`Archived ${archived}; ${failed} could not be archived.`)
      else toast(t`Sessions archived`)
    },
    onError: (error) => {
      trace('repo-retire', { outcome: 'error' })
      toast.error(error.message)
    },
    onSettled: () =>
      Promise.all([
        client.invalidateQueries({ queryKey: ['remote', 'repos'] }),
        client.invalidateQueries({ queryKey: ['remote', 'sessions'] }),
      ]),
  })
  const label = asked?.label ?? ''
  return (
    <>
      {repos.length ? (
        <section data-testid="gone-repositories">
          <h2 className="px-3 pt-5 pb-2 text-caption text-brand-muted">
            {t`Deleted from disk`}
          </h2>
          <ul className="border-t border-brand-edge bg-brand-surface">
            {repos.map(({ sessions: count, ...repo }) => (
              <li
                key={repo.root}
                className="flex items-center gap-2.5 border-b border-brand-edge px-3 py-3"
              >
                <RepoLeadAvatar repo={repo.label} size={40} />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-body font-medium text-brand-text">
                    {repo.label}
                  </div>
                  <div
                    className="truncate font-mono text-meta text-brand-label"
                    title={repo.root}
                  >
                    {repo.root}
                  </div>
                  <div className="mt-0.5 text-caption text-brand-muted">
                    {t`Sessions left: ${count}`}
                  </div>
                </div>
                <Button
                  type="button"
                  variant="key"
                  size="md"
                  className="shrink-0 px-3"
                  aria-label={`${repo.label} · ${t`Archive all`}`}
                  disabled={!writable || retire.isPending}
                  onClick={() => {
                    setAsked({ ...repo, sessions: count })
                    setOpen(true)
                  }}
                >
                  {t`Archive all`}
                </Button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <Sheet
        open={open}
        write
        title={t`Archive all sessions?`}
        testId="repo-retire-confirm"
        onOpenChange={(next) => {
          if (!next && !retire.isPending) setOpen(false)
        }}
      >
        <div className="grid gap-4 px-4">
          <p className="text-body text-brand-muted">
            {t`“${label}” no longer exists on this computer. This closes the terminals of all its sessions, including any agent still running. Conversations stay searchable for up to 30 days. No files are deleted.`}
          </p>
          <div
            aria-busy={retire.isPending}
            className="flex flex-col-reverse gap-2.5 md:flex-row md:justify-end"
          >
            <Button
              type="button"
              variant="key"
              size="md"
              className="inline-flex w-full items-center justify-center px-4 font-medium md:w-auto"
              disabled={retire.isPending}
              onClick={() => setOpen(false)}
            >
              {t`Cancel`}
            </Button>
            <Button
              type="button"
              variant="solid"
              size="md"
              className="inline-flex w-full items-center justify-center bg-brand-error px-4 text-on-error md:w-auto"
              disabled={retire.isPending}
              onClick={() => asked && retire.mutate(asked)}
            >
              {t`Archive all`}
            </Button>
          </div>
        </div>
      </Sheet>
    </>
  )
}
