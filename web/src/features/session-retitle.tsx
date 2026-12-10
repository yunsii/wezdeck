// 会话信息 › 任务轨迹 › 重新命名: asks the host's auto-titler for 3 title
// candidates drawn from the latest activity (session.autotitle.update
// {op:suggest}), optionally steered by a one-shot guidance line, and applies
// the one picked ({op:apply}). The pick is not a lock: auto-titling goes on
// from it. Keyboard: the input is focused on open, Enter regenerates with the
// guidance, Tab reaches the candidates, Esc closes.
import { useLingui } from '@lingui/react/macro'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Loader2, RefreshCw, Wand2, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'

import { Button } from '#/components/ui/button'
import { Input } from '#/components/ui/input'
import { trace } from '#/lib/client-trace'
import { hostWrite } from '#/lib/runtime-client'

type Suggestion = { candidates: Array<string>; current?: string }

const SAMPLE: Suggestion = {
  candidates: [
    '推进上传重试热修上线',
    '盘点并上线待发分支',
    '核实测试环境上传指标',
  ],
}

export function SessionRetitle({
  sessionId,
  sample = false,
}: {
  sessionId: string
  /** 交互调试: no host write */
  sample?: boolean
}) {
  const { t } = useLingui()
  const [open, setOpen] = useState(false)
  if (!open) {
    return (
      <Button
        type="button"
        variant="link"
        size="none"
        data-testid="retitle-open"
        onClick={() => setOpen(true)}
        className="inline-flex min-h-8 items-center gap-1 justify-self-start px-1 text-meta"
      >
        <Wand2 size={14} aria-hidden />
        {t`Re-title from recent work`}
      </Button>
    )
  }
  return (
    <RetitlePanel
      sessionId={sessionId}
      sample={sample}
      onClose={() => setOpen(false)}
    />
  )
}

function RetitlePanel({
  sessionId,
  sample,
  onClose,
}: {
  sessionId: string
  sample: boolean
  onClose: () => void
}) {
  const { t } = useLingui()
  const client = useQueryClient()
  const [hint, setHint] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)

  const suggest = useMutation({
    mutationFn: async (guidance: string): Promise<Suggestion> => {
      trace('session-title', {
        action: 'suggest',
        hint: guidance.trim() !== '',
        sample,
      })
      if (sample) return SAMPLE
      return (await hostWrite('session.autotitle.update', {
        op: 'suggest',
        session_id: sessionId,
        hint: guidance.trim(),
      })) as Suggestion
    },
  })

  const apply = useMutation({
    mutationFn: async (title: string) => {
      trace('session-title', { action: 'apply', sample })
      if (sample) return
      await hostWrite('session.autotitle.update', {
        op: 'apply',
        session_id: sessionId,
        title,
      })
    },
    onSuccess: (_, title) => {
      toast(t`Title set: ${title}`)
      void client.invalidateQueries({ queryKey: ['remote'] })
      onClose()
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : String(err))
    },
  })

  // open = ask once from the latest activity, no guidance
  const { mutate } = suggest
  useEffect(() => {
    mutate('')
    inputRef.current?.focus()
  }, [mutate])

  const regenerate = () => {
    if (!suggest.isPending) suggest.mutate(hint)
  }
  const candidates = suggest.data?.candidates ?? []

  return (
    <div
      data-testid="retitle-panel"
      className="grid gap-2 rounded-card bg-brand-surface px-3 py-2.5"
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return
        event.preventDefault()
        event.stopPropagation()
        onClose()
      }}
    >
      <div className="flex items-center justify-between gap-2">
        <p className="text-meta text-brand-label">
          {t`Pick a title, or add guidance and regenerate. Auto-titling continues from the pick.`}
        </p>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label={t`Close`}
          onClick={onClose}
          className="shrink-0 text-brand-muted"
        >
          <X size={14} aria-hidden />
        </Button>
      </div>

      <div className="flex items-center gap-2">
        <Input
          ref={inputRef}
          data-testid="retitle-hint"
          value={hint}
          maxLength={200}
          placeholder={t`Guidance (optional), e.g. focus on the upload fix`}
          aria-label={t`Title guidance`}
          onChange={(event) => setHint(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
            event.preventDefault()
            regenerate()
          }}
        />
        <Button
          type="button"
          variant="ghost"
          size="sm"
          data-testid="retitle-regenerate"
          disabled={suggest.isPending}
          onClick={regenerate}
          className="shrink-0 gap-1 text-meta"
        >
          <RefreshCw size={14} aria-hidden />
          {t`Regenerate`}
        </Button>
      </div>

      {suggest.isPending ? (
        <p
          role="status"
          className="flex items-center gap-1.5 text-meta text-brand-label"
        >
          <Loader2 size={14} className="animate-spin" aria-hidden />
          {t`Reading the latest work…`}
        </p>
      ) : suggest.isError ? (
        <p role="alert" className="text-meta text-status-error">
          {suggest.error instanceof Error
            ? suggest.error.message
            : String(suggest.error)}
        </p>
      ) : candidates.length ? (
        <ol className="grid gap-1" aria-label={t`Suggested titles`}>
          {candidates.map((title) => (
            <li key={title}>
              <Button
                type="button"
                variant="plain"
                size="none"
                data-testid="retitle-candidate"
                disabled={apply.isPending}
                onClick={() => apply.mutate(title)}
                className="min-h-9 w-full rounded-control px-2 text-left text-caption text-brand-text hover:bg-brand-soft focus-visible:bg-brand-soft disabled:opacity-50"
              >
                {title}
              </Button>
            </li>
          ))}
        </ol>
      ) : null}
    </div>
  )
}
