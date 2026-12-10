// 我的 › 仓库 › 头像: how a repository shows as a session row's avatar
// (repo-avatar.tsx). Its own icon is found by the host (repo_look.go); here
// you replace it with an upload or go back to it, and set the two-line
// text and the colour. `repo.look.set` writes wezterm-x/local/repos.json —
// the file a human edits too — and the next sessions / repos reply carries
// the new look.
import { useLingui } from '@lingui/react/macro'
import { useQueryClient } from '@tanstack/react-query'
import { Check, ImagePlus, RotateCcw, Type } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'

import { Button } from '#/components/ui/button'
import { Input } from '#/components/ui/input'
import { Sheet } from '#/components/ui/sheet'
import { trace } from '#/lib/client-trace'
import { hostWrite } from '#/lib/runtime-client'
import { cn } from '#/lib/utils'
import type { Repository } from './repo-agent-settings'
import { REPO_PALETTE, RepoAvatar, repoColor } from './repo-avatar'
import { useRepoLook } from './repo-looks'

/** auto: the repo's own icon (else the name); upload: an image you pick
 *  (kept if one is set and none is picked); text: the name, always */
type IconMode = 'auto' | 'upload' | 'text'
type Upload = { mime: string; data: string; url: string }

const MAX_TEXT = 8

function readIcon(file: File): Promise<Upload> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const url = String(reader.result)
      resolve({
        mime: file.type,
        data: url.slice(url.indexOf(',') + 1),
        url,
      })
    }
    reader.onerror = () => reject(reader.error ?? new Error('read failed'))
    reader.readAsDataURL(file)
  })
}

export function RepoLookSheet({
  repo,
  open,
  onOpenChange,
}: {
  repo: Repository
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const { t } = useLingui()
  const look = useRepoLook(repo.label)
  const source = repo.look?.icon_source
  const configured = source === 'config'
  const [mode, setMode] = useState<IconMode>(
    configured ? 'upload' : source === 'text' ? 'text' : 'auto',
  )
  const [upload, setUpload] = useState<Upload | null>(null)
  const icon = mode === 'upload' ? (upload ? 'upload' : 'keep') : mode
  const [text, setText] = useState(repo.look?.text ?? '')
  const [color, setColor] = useState(repo.look?.color ?? '')
  const [saving, setSaving] = useState(false)
  const queryClient = useQueryClient()
  // the repo's own icon is known only while it is the one shown
  const previewIcon =
    mode === 'upload'
      ? (upload?.url ?? (configured ? look.icon : undefined))
      : mode === 'auto' && !configured && source !== 'text'
        ? look.icon
        : undefined
  const save = async () => {
    setSaving(true)
    const started = performance.now()
    try {
      await hostWrite('repo.look.set', {
        repo: repo.root,
        text,
        color,
        icon,
        ...(icon === 'upload' && upload
          ? { icon_mime: upload.mime, icon_data: upload.data }
          : {}),
      })
      trace('repo-look', {
        outcome: 'saved',
        icon,
        ms: Math.round(performance.now() - started),
      })
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['remote', 'repos'] }),
        queryClient.invalidateQueries({ queryKey: ['remote', 'sessions'] }),
      ])
      onOpenChange(false)
    } catch (cause) {
      trace('repo-look', { outcome: 'error' })
      toast.error(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setSaving(false)
    }
  }
  const choice =
    'flex min-h-11 items-center justify-center gap-1.5 rounded-card bg-brand-surface px-2 text-body text-brand-text aria-checked:bg-brand-soft aria-checked:font-medium aria-checked:ring-2 aria-checked:ring-brand-running/50'
  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      title={t`Avatar`}
      subtitle={repo.label}
      testId="repo-look-sheet"
      write
    >
      <form
        className="grid gap-4 px-3 pb-3"
        onSubmit={(event) => {
          event.preventDefault()
          void save()
        }}
      >
        <div className="flex justify-center py-2">
          <RepoAvatar
            repo={repo.label}
            icon={previewIcon}
            text={text || undefined}
            color={color || undefined}
            size={64}
            tone="idle"
          />
        </div>
        <div className="grid gap-1.5">
          <span className="px-0.5 text-caption text-brand-muted">{t`Icon`}</span>
          <div
            role="radiogroup"
            aria-label={t`Icon`}
            className="grid grid-cols-3 gap-2"
          >
            <Button
              variant="plain"
              type="button"
              role="radio"
              data-testid="repo-look-auto"
              aria-checked={mode === 'auto'}
              onClick={() => setMode('auto')}
              className={choice}
            >
              <RotateCcw size={18} aria-hidden className="text-brand-muted" />
              {t`Repository's own`}
            </Button>
            <label
              role="radio"
              aria-checked={mode === 'upload'}
              className={cn(choice, 'cursor-pointer focus-within:ring-2')}
              data-testid="repo-look-upload"
            >
              <ImagePlus size={18} aria-hidden className="text-brand-muted" />
              {upload || configured ? t`Replace image` : t`Upload image`}
              <Input
                variant="bare"
                type="file"
                accept="image/png,image/jpeg,image/svg+xml,image/webp"
                className="sr-only"
                onChange={(event) => {
                  const file = event.target.files?.[0]
                  event.target.value = ''
                  if (file)
                    void readIcon(file).then((next) => {
                      setUpload(next)
                      setMode('upload')
                    })
                }}
              />
            </label>
            <Button
              variant="plain"
              type="button"
              role="radio"
              data-testid="repo-look-text-mode"
              aria-checked={mode === 'text'}
              onClick={() => setMode('text')}
              className={choice}
            >
              <Type size={18} aria-hidden className="text-brand-muted" />
              {t`Text only`}
            </Button>
          </div>
          <span className="px-0.5 text-meta text-brand-label">
            {t`Without an icon the text below shows, in two lines.`}
          </span>
        </div>
        <label className="grid gap-1.5">
          <span className="px-0.5 text-caption text-brand-muted">{t`Text`}</span>
          <Input
            data-testid="repo-look-text"
            value={text}
            maxLength={MAX_TEXT}
            placeholder={repo.label}
            onChange={(event) => setText(event.target.value)}
          />
        </label>
        <div className="grid gap-1.5">
          <span className="px-0.5 text-caption text-brand-muted">
            {t`Colour`}
          </span>
          <div
            role="radiogroup"
            aria-label={t`Colour`}
            className="flex flex-wrap gap-2"
          >
            {['', ...REPO_PALETTE].map((value) => (
              <Button
                key={value || 'auto'}
                variant="plain"
                type="button"
                role="radio"
                aria-checked={color === value}
                aria-label={value || t`Automatic`}
                title={value || t`Automatic`}
                onClick={() => setColor(value)}
                className="grid size-9 place-items-center rounded-full text-white ring-offset-2 ring-offset-(--brand-surface) aria-checked:ring-2 aria-checked:ring-brand-text"
                style={{ background: value || repoColor(repo.label) }}
              >
                {color === value ? <Check size={16} aria-hidden /> : null}
                {value ? null : <span className="sr-only">{t`Automatic`}</span>}
              </Button>
            ))}
          </div>
        </div>
        <Button
          type="submit"
          data-testid="repo-look-save"
          disabled={saving}
          className="min-h-11"
        >
          {t`Save`}
        </Button>
      </form>
    </Sheet>
  )
}
