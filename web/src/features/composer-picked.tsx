// Picked images, a row of their own above the composer toolbar. Supports both
// local File picks (object URL) and reused host-uploaded attachments (fetched
// through useImageThumb / loadImageOriginal with zero re-upload). A data
// file (zip, csv …) shows as a name-and-size tile instead of a thumbnail.
import { useLingui } from '@lingui/react/macro'
import { useQueryClient } from '@tanstack/react-query'
import { FileArchive, FileText, X } from 'lucide-react'
import { useState } from 'react'

import { Button } from '#/components/ui/button'
import {
  isGone,
  loadImageOriginal,
  thumbQueryKey,
  useImageThumb,
} from '#/lib/upload-image'
import { imageNumber, isFileEntry } from './composer-images'
import type { ComposerImage } from './composer-images'
import { ImageViewer } from './image-viewer'

function UploadedPreview({ name }: { name: string }) {
  const { t } = useLingui()
  const thumb = useImageThumb({ kind: 'upload', name })
  const gone = thumb.isError && isGone(thumb.error)
  if (thumb.data) {
    return (
      <img
        src={thumb.data.url}
        alt=""
        className="size-16 rounded-card object-cover"
      />
    )
  }
  return (
    <span className="flex size-16 items-center justify-center rounded-card bg-brand-soft text-meta text-brand-muted">
      {gone ? t`Expired` : thumb.isError ? t`Retry` : t`Image`}
    </span>
  )
}

const sizeLabel = (bytes: number) =>
  bytes >= 1 << 20
    ? `${(bytes / (1 << 20)).toFixed(1)} MB`
    : `${Math.max(1, Math.round(bytes / 1024))} KB`

/** file-<date>-<time>-<id>-<stem>.<ext> → <stem>.<ext> (remote_upload.go) */
const storedFileLabel = (name: string) =>
  /^file-\d{8}-\d{6}-[0-9a-f-]{8}-(.+)$/.exec(name)?.[1] ?? name

function FileTile({ image }: { image: ComposerImage }) {
  const name =
    image.kind === 'local' ? image.file.name : storedFileLabel(image.name)
  const Icon = /\.zip$/i.test(name) ? FileArchive : FileText
  return (
    <span
      title={name}
      className="flex size-16 flex-col items-center justify-center gap-0.5 rounded-card bg-brand-soft px-1 text-brand-muted"
    >
      <Icon size={18} aria-hidden />
      <span className="w-full truncate text-center text-meta leading-4">
        {name}
      </span>
      {image.kind === 'local' ? (
        <span className="text-meta leading-4">
          {sizeLabel(image.file.size)}
        </span>
      ) : null}
    </span>
  )
}

export function PickedImages({
  composer,
}: {
  composer: {
    images: Array<ComposerImage>
    remove: (key: string) => void
    insertToken: (n: number) => void
  }
}) {
  const { t } = useLingui()
  const client = useQueryClient()
  const [preview, setPreview] = useState<number | null>(null)
  if (composer.images.length === 0) return null
  // the viewer pages through images only
  const shown = composer.images.filter((image) => !isFileEntry(image))
  return (
    <div
      data-testid="composer-images"
      className="flex gap-2 overflow-x-auto px-0.5 py-1 [scrollbar-width:none]"
    >
      {composer.images.map((image, i) => {
        if (isFileEntry(image)) {
          return (
            <span
              key={image.key}
              data-testid="composer-file"
              className="relative size-16 shrink-0"
            >
              <FileTile image={image} />
              <Button
                variant="plain"
                size="none"
                type="button"
                aria-label={t`Remove file`}
                onClick={() => composer.remove(image.key)}
                className="absolute top-1 right-1 inline-flex size-6 items-center justify-center rounded-full bg-black/60 text-white"
              >
                <X
                  size={14}
                  strokeWidth={2.5}
                  aria-hidden
                  className="shrink-0"
                />
              </Button>
            </span>
          )
        }
        const n = imageNumber(composer.images, i)
        const label = `图片${n}`
        const at = shown.indexOf(image)
        return (
          <span key={image.key} className="relative size-16 shrink-0">
            <Button
              variant="plain"
              type="button"
              aria-label={t`Preview ${label}`}
              onClick={() => setPreview(at)}
              className="block size-16"
            >
              {image.kind === 'local' ? (
                <img
                  src={image.url}
                  alt=""
                  className="size-16 rounded-card object-cover"
                />
              ) : (
                <UploadedPreview name={image.name} />
              )}
            </Button>
            <Button
              variant="plain"
              size="none"
              type="button"
              title={t`Put [${label}] at the caret`}
              onClick={() => composer.insertToken(n)}
              className="absolute bottom-1 left-1 rounded-md bg-black/60 px-1 text-meta leading-4 font-medium text-white"
            >
              {label}
            </Button>
            <Button
              variant="plain"
              size="none"
              type="button"
              aria-label={t`Remove image`}
              onClick={() => composer.remove(image.key)}
              className="absolute top-1 right-1 inline-flex size-6 items-center justify-center rounded-full bg-black/60 text-white"
            >
              <X size={14} strokeWidth={2.5} aria-hidden className="shrink-0" />
            </Button>
          </span>
        )
      })}
      {preview !== null ? (
        <ImageViewer
          images={shown.map((image) =>
            image.kind === 'local'
              ? { key: image.key, src: image.url }
              : {
                  key: image.key,
                  load: () =>
                    loadImageOriginal({ kind: 'upload', name: image.name }),
                  placeholder: client.getQueryData<{ url: string }>(
                    thumbQueryKey({ kind: 'upload', name: image.name }),
                  )?.url,
                },
          )}
          index={Math.min(preview, shown.length - 1)}
          onIndex={setPreview}
          onClose={() => setPreview(null)}
        />
      ) : null}
    </div>
  )
}
