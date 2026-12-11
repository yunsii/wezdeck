// Image body for `FileViewerSheet` (session.file kind "image",
// session_file_image.go): an SVG from the text the host already sent, a
// raster image's bytes read in 48 KB chunks (loadImageOriginal). Drawn with
// <img>, so an SVG's scripts never run. An SVG also offers its source, the
// code view it used to be.
import { useLingui } from '@lingui/react/macro'
import { useEffect, useState } from 'react'

import { Segmented } from '#/components/deck/segmented'
import { Skeleton, SkeletonGroup } from '#/components/ui/skeleton'
import { loadImageOriginal } from '#/lib/upload-image'
import { CodeFileBody } from './host-file-body'

const SVG = 'image/svg+xml'

function useImageUrl(
  sessionId: string,
  file: { path: string; mime: string; content: string; mtime?: number },
) {
  const [state, setState] = useState<{ url?: string; error?: string }>({})
  const { path, mime, content, mtime } = file
  useEffect(() => {
    if (mime === SVG) {
      const url = URL.createObjectURL(new Blob([content], { type: mime }))
      setState({ url })
      return () => URL.revokeObjectURL(url)
    }
    let live = true
    setState({})
    loadImageOriginal({ kind: 'file', id: sessionId, path, mtime }).then(
      (url) => live && setState({ url }),
      (error: Error) => live && setState({ error: error.message }),
    )
    return () => {
      live = false
    }
  }, [sessionId, path, mime, content, mtime])
  return state
}

export function ImageFileBody({
  sessionId,
  path,
  mime,
  content,
  size,
  mtime,
}: {
  sessionId: string
  path: string
  mime: string
  content: string
  size: number
  mtime?: number
}) {
  const { t } = useLingui()
  const svg = mime === SVG
  const [view, setView] = useState<'image' | 'source'>('image')
  const [dims, setDims] = useState<{ w: number; h: number } | null>(null)
  const { url, error } = useImageUrl(sessionId, { path, mime, content, mtime })
  const kb = size < 1024 ? `${size} B` : `${Math.round(size / 102.4) / 10} KB`
  return (
    <div className="mx-auto flex w-full max-w-4xl min-w-0 flex-col gap-3 px-3 py-4 sm:px-6 md:py-6">
      {svg ? (
        <Segmented
          label={t`View as`}
          value={view}
          onChange={setView}
          className="self-start"
          options={[
            { value: 'image', label: t`Image` },
            { value: 'source', label: t`Source code` },
          ]}
        />
      ) : null}
      {view === 'source' && svg ? (
        // html: its grammar reads SVG's tags; no extra XML bundle
        <CodeFileBody content={content} path={path} langHint="html" />
      ) : (
        <figure
          data-testid="host-file-image"
          className="m-0 flex flex-col items-center gap-2 rounded-panel bg-brand-surface p-4 sm:p-6"
        >
          {url ? (
            <img
              src={url}
              alt={path.split('/').pop() ?? ''}
              onLoad={(event) =>
                setDims({
                  w: event.currentTarget.naturalWidth,
                  h: event.currentTarget.naturalHeight,
                })
              }
              // an SVG has no pixel size of its own: draw it large and
              // sharp; a raster image no larger than its pixels
              className={
                svg
                  ? 'w-full max-w-[480px] object-contain'
                  : 'max-h-[70vh] max-w-full object-contain'
              }
            />
          ) : error ? (
            <p className="m-0 py-12 text-caption text-brand-muted">{error}</p>
          ) : (
            <SkeletonGroup className="w-full max-w-[480px]">
              <Skeleton className="aspect-square w-full rounded-card" />
            </SkeletonGroup>
          )}
          <figcaption className="text-meta text-brand-muted tabular-nums">
            {dims && !svg ? `${dims.w}×${dims.h} · ` : ''}
            {kb}
          </figcaption>
        </figure>
      )}
    </div>
  )
}
