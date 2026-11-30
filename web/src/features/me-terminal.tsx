import { useLingui } from '@lingui/react/macro'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { RotateCw } from 'lucide-react'
import { toast } from 'sonner'

import { Segmented } from '#/components/deck/segmented'
import { Button } from '#/components/ui/button'
import type { TerminalClientState } from '#/lib/terminal-client'
import { getTerminalClient, selectTerminalClient } from '#/lib/terminal-client'
import { trace } from '#/lib/client-trace'
import { useConsoleMode } from './console-mode'

export function TerminalClientControl() {
  const { t } = useLingui()
  const local = useConsoleMode() === 'local'
  const queryClient = useQueryClient()
  const state = useQuery({
    queryKey: ['terminal-client'],
    queryFn: getTerminalClient,
    enabled: local,
    staleTime: 5000,
  })
  const selection = useMutation({
    mutationFn: selectTerminalClient,
    onMutate: async (id) => {
      await queryClient.cancelQueries({ queryKey: ['terminal-client'] })
      const previous = queryClient.getQueryData<TerminalClientState>([
        'terminal-client',
      ])
      queryClient.setQueryData<TerminalClientState>(
        ['terminal-client'],
        (current) => (current ? { ...current, selected: id } : current),
      )
      return { previous }
    },
    onSuccess: (result) => {
      queryClient.setQueryData(['terminal-client'], result)
      trace('terminal-client', { selected: result.selected, ok: true })
      toast(t`Terminal changed`)
    },
    onError: (error, _id, context) => {
      if (context?.previous) {
        queryClient.setQueryData(['terminal-client'], context.previous)
      }
      trace('terminal-client', { ok: false, error: String(error) })
      toast(error instanceof Error ? error.message : t`Terminal change failed`)
    },
  })
  if (!local) return null
  return (
    <div className="grid gap-1.5">
      <span className="text-caption text-brand-muted">{t`Terminal app`}</span>
      {state.data ? (
        <Segmented
          label={t`Terminal app`}
          value={state.data.selected}
          onChange={(id) => {
            if (id !== state.data.selected) selection.mutate(id)
          }}
          options={state.data.options.map((option) => ({
            value: option.id,
            label:
              option.id === 'windows-terminal' ? (
                <>
                  <span className="sm:hidden">Windows</span>
                  <span className="hidden sm:inline">Windows Terminal</span>
                </>
              ) : (
                option.name
              ),
            ariaLabel: option.name,
            disabled: !option.available,
            title: option.available ? option.name : t`Not installed`,
          }))}
        />
      ) : (
        <div className="flex min-h-11 items-center justify-between gap-2 text-caption text-brand-muted">
          <span>
            {state.isPending
              ? t`Checking terminals…`
              : t`Terminal settings unavailable`}
          </span>
          {state.isError ? (
            <Button
              variant="plain"
              size="icon"
              type="button"
              title={t`Retry`}
              aria-label={t`Retry`}
              onClick={() => void state.refetch()}
            >
              <RotateCw size={16} aria-hidden />
            </Button>
          ) : null}
        </div>
      )}
    </div>
  )
}
