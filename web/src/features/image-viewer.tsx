// Full-screen image preview shared by the composer (local picks) and the
// conversation (phone attachments read back from the host). Fits the screen;
// pinch, wheel, + / - or the toolbar button zoom, then drag or the arrow keys
// pan (0 fits again, 1 is actual size). Tap / Esc / × close it, and so does
// the phone's back gesture (it owns a history entry while open); while fitted,
// ← / →, a sideways swipe or the side buttons step through a message's images.
// The controls float on the picture, so they are dark chips with white icons:
// readable on a white screenshot and on a black one.
// Portalled to <body> so a blurred header can't become its containing block.
import { useLingui } from '@lingui/react/macro'
import {
  ChevronLeft,
  ChevronRight,
  Maximize2,
  Minimize2,
  X,
} from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

import { cn } from '#/lib/utils'
import { useBackLayer } from '#/lib/back-layer'
import { Button } from '#/components/ui/button'
import { useImageZoom } from './use-image-zoom'

const CHIP =
  'inline-flex size-10 items-center justify-center rounded-full bg-black/60 text-white hover:bg-black/75'

export type ViewerImage = {
  key: string
  /** ready URL (object / data URL), or */
  src?: string
  /** a loader for the full image (resolves to a URL) */
  load?: () => Promise<string>
  /** shown while the full image loads */
  placeholder?: string
}

export function ImageViewer({
  images,
  index,
  onIndex,
  onClose,
}: {
  images: Array<ViewerImage>
  index: number
  onIndex: (index: number) => void
  onClose: () => void
}) {
  const { t } = useLingui()
  const [loaded, setLoaded] = useState<Record<string, string>>({})
  const [error, setError] = useState('')
  const image = images[index] as ViewerImage | undefined
  const src = image ? (image.src ?? loaded[image.key]) : undefined

  const key = image?.key
  const loaderKey = useRef(key)
  const have = Boolean(image?.src || (key && loaded[key]))
  // load is recreated per render for the same target: hold the first one
  const loader = useRef(image?.load)
  if (key !== loaderKey.current) {
    loaderKey.current = key
    loader.current = image?.load
  }
  const load = loader.current
  // keyed on the image, not the array: the thread re-renders on every poll
  useEffect(() => {
    setError('')
  }, [key])
  useEffect(() => {
    if (!key || have || !load) return
    let live = true
    load().then(
      (url) => live && setLoaded((m) => ({ ...m, [key]: url })),
      (e: unknown) => live && setError((e as Error).message),
    )
    return () => {
      live = false
    }
  }, [key, have, load])

  // back closes the preview, not the page (lib/back-layer.ts)
  useBackLayer(true, onClose)

  const {
    view,
    zoomed,
    larger,
    imgRef,
    stageProps,
    onLoad,
    toggle,
    onZoomKey,
  } = useImageZoom({
    imageKey: key,
    // the blurred stand-in is not worth a closer look
    enabled: Boolean(src),
    onSwipe: (delta) => {
      const next = index + delta
      if (next >= 0 && next < images.length) onIndex(next)
    },
  })

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // Ctrl/⌘ +, - and 0 stay the browser's
      if (event.ctrlKey || event.metaKey || event.altKey) return
      if (event.key === 'Escape') onClose()
      else if (onZoomKey.current(event.key)) event.preventDefault()
      else if (event.key === 'ArrowLeft' && index > 0) onIndex(index - 1)
      else if (event.key === 'ArrowRight' && index < images.length - 1)
        onIndex(index + 1)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [index, images.length, onClose, onIndex])

  if (!image || typeof document === 'undefined') return null
  const shown = src ?? image.placeholder
  const status = [
    images.length > 1 ? `${index + 1} / ${images.length}` : '',
    !src && !error ? t`Loading original…` : '',
    error,
  ]
    .filter(Boolean)
    .join(' ')
  const step = (delta: number) => (event: React.MouseEvent) => {
    event.stopPropagation()
    onIndex(index + delta)
  }
  return createPortal(
    <div
      role="dialog"
      aria-label={t`Image preview`}
      data-testid="image-viewer"
      className="fixed inset-0 z-[60] bg-black"
      onClick={onClose}
    >
      <div
        {...stageProps}
        data-testid="image-viewer-stage"
        className={cn(
          'absolute inset-0 flex touch-none items-center justify-center overflow-hidden',
          zoomed ? 'cursor-grab active:cursor-grabbing' : 'cursor-pointer',
        )}
      >
        {shown ? (
          <img
            ref={imgRef}
            src={shown}
            alt=""
            draggable={false}
            onLoad={onLoad}
            style={{
              transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})`,
            }}
            className={cn(
              'max-h-full max-w-full object-contain select-none',
              !src && 'blur-sm',
            )}
          />
        ) : null}
      </div>
      <div className="pointer-events-none absolute inset-x-0 top-0 flex items-center justify-between p-[max(env(safe-area-inset-top),0.75rem)] px-3 text-white">
        {status ? (
          <span className="rounded-full bg-black/60 px-3 py-1 text-caption">
            {status}
          </span>
        ) : (
          <span />
        )}
        <div className="pointer-events-auto flex gap-2">
          {src ? (
            <Button
              variant="plain"
              type="button"
              aria-label={
                zoomed ? t`Fit to screen` : larger ? t`Actual size` : t`Zoom in`
              }
              onClick={(event) => {
                event.stopPropagation()
                toggle()
              }}
              className={CHIP}
            >
              {zoomed ? (
                <Minimize2 size={20} aria-hidden />
              ) : (
                <Maximize2 size={20} aria-hidden />
              )}
            </Button>
          ) : null}
          <Button
            variant="plain"
            type="button"
            aria-label={t`Close`}
            className={CHIP}
          >
            <X size={20} aria-hidden />
          </Button>
        </div>
      </div>
      {index > 0 ? (
        <Button
          variant="plain"
          type="button"
          aria-label={t`Previous image`}
          onClick={step(-1)}
          className={cn(CHIP, 'absolute top-1/2 left-2 -translate-y-1/2')}
        >
          <ChevronLeft size={22} aria-hidden />
        </Button>
      ) : null}
      {index < images.length - 1 ? (
        <Button
          variant="plain"
          type="button"
          aria-label={t`Next image`}
          onClick={step(1)}
          className={cn(CHIP, 'absolute top-1/2 right-2 -translate-y-1/2')}
        >
          <ChevronRight size={22} aria-hidden />
        </Button>
      ) : null}
    </div>,
    document.body,
  )
}
