// Zoom and pan of the image viewer: pinch, wheel, drag and keys. While the
// image is fitted a sideways drag is a swipe to the next one. The math is in
// lib/image-zoom.ts.
import { useEffect, useLayoutEffect, useRef, useState } from 'react'

import { trace } from '#/lib/client-trace'
import { FIT, clampView, zoomAt } from '#/lib/image-zoom'
import type { Point, View } from '#/lib/image-zoom'

/** px a pointer may wander and still count as a tap */
const TAP_SLOP = 6
const SWIPE = 60
const PAN_STEP = 80
const KEY_ZOOM = 1.4

export function useImageZoom({
  imageKey,
  enabled,
  onSwipe,
}: {
  /** another image starts fitted */
  imageKey?: string
  enabled: boolean
  onSwipe: (delta: 1 | -1) => void
}) {
  const stageRef = useRef<HTMLDivElement>(null)
  const imgRef = useRef<HTMLImageElement>(null)
  const [view, setView] = useState<View>(FIT)
  // handlers fire several times between renders
  const viewRef = useRef(view)
  // the picture has more pixels than the fitted size shows
  const [larger, setLarger] = useState(false)
  const pointers = useRef(new Map<number, Point>())
  const gesture = useRef({ from: { x: 0, y: 0 }, moved: false, pinched: false })
  useLayoutEffect(() => {
    viewRef.current = FIT
    setView(FIT)
  }, [imageKey])

  const measure = () => {
    const img = imgRef.current
    const stage = stageRef.current
    if (!img || !stage || !img.offsetWidth) return null
    const actual = img.naturalWidth / img.offsetWidth
    return {
      image: { w: img.offsetWidth, h: img.offsetHeight },
      stage: { w: stage.clientWidth, h: stage.clientHeight },
      actual,
      max: Math.max(4, actual * 2),
    }
  }
  const apply = (next: View, how: string) => {
    // one row per zoom, not per frame
    if (viewRef.current.scale === 1 && next.scale > 1)
      trace('image-zoom', { how })
    viewRef.current = next
    setView(next)
  }
  const zoom = (scale: number, how: string, at: Point = { x: 0, y: 0 }) => {
    const m = measure()
    if (!m || !enabled) return
    apply(zoomAt(viewRef.current, scale, at, m.image, m.stage, m.max), how)
  }
  const pan = (dx: number, dy: number) => {
    const m = measure()
    if (!m) return
    const { scale, x, y } = viewRef.current
    apply(clampView({ scale, x: x + dx, y: y + dy }, m.image, m.stage), 'pan')
  }
  const toActual = (how: string) => {
    const actual = measure()?.actual ?? 1
    // a small picture is at actual size already: enlarge it instead
    zoom(actual > 1.05 ? actual : 2, how)
  }
  /** client coordinates → from the centre of the stage */
  const centred = (x: number, y: number): Point => {
    const box = stageRef.current?.getBoundingClientRect()
    return box
      ? { x: x - box.left - box.width / 2, y: y - box.top - box.height / 2 }
      : { x: 0, y: 0 }
  }

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return
    event.currentTarget.setPointerCapture(event.pointerId)
    const at = { x: event.clientX, y: event.clientY }
    if (pointers.current.size === 0)
      gesture.current = { from: at, moved: false, pinched: false }
    else gesture.current = { ...gesture.current, moved: true, pinched: true }
    pointers.current.set(event.pointerId, at)
  }
  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const before = pointers.current.get(event.pointerId)
    if (!before) return
    const now = { x: event.clientX, y: event.clientY }
    const other = [...pointers.current].find(
      ([id]) => id !== event.pointerId,
    )?.[1]
    if (other) {
      const gap = (p: Point) => Math.hypot(p.x - other.x, p.y - other.y)
      // the midpoint moves half as far as the one finger that moved
      pan((now.x - before.x) / 2, (now.y - before.y) / 2)
      zoom(
        (viewRef.current.scale * gap(now)) / Math.max(1, gap(before)),
        'pinch',
        centred((now.x + other.x) / 2, (now.y + other.y) / 2),
      )
    } else {
      const g = gesture.current
      if (!g.moved && Math.hypot(now.x - g.from.x, now.y - g.from.y) < TAP_SLOP)
        return
      g.moved = true
      if (viewRef.current.scale > 1) pan(now.x - before.x, now.y - before.y)
    }
    pointers.current.set(event.pointerId, now)
  }
  const onPointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!pointers.current.delete(event.pointerId)) return
    const g = gesture.current
    if (event.type === 'pointercancel' || g.pinched) return
    if (viewRef.current.scale > 1) return
    const dx = event.clientX - g.from.x
    const dy = event.clientY - g.from.y
    if (Math.abs(dx) < SWIPE || Math.abs(dx) < Math.abs(dy) * 1.5) return
    onSwipe(dx < 0 ? 1 : -1)
  }

  const onWheel = (event: WheelEvent) => {
    event.preventDefault()
    // a mouse notch is ~100 px (or 3 lines), a trackpad pinch a few px
    const px = event.deltaY * (event.deltaMode === 1 ? 33 : 1)
    const speed = event.ctrlKey ? 0.01 : 0.002
    const delta = Math.max(-150, Math.min(150, px))
    zoom(
      viewRef.current.scale * Math.exp(-delta * speed),
      'wheel',
      centred(event.clientX, event.clientY),
    )
  }
  const wheel = useRef(onWheel)
  wheel.current = onWheel
  useEffect(() => {
    const stage = stageRef.current
    if (!stage) return
    // React's onWheel is passive: the page would zoom on Ctrl+wheel
    const listener = (event: WheelEvent) => wheel.current(event)
    stage.addEventListener('wheel', listener, { passive: false })
    const onResize = () => {
      viewRef.current = FIT
      setView(FIT)
    }
    window.addEventListener('resize', onResize)
    return () => {
      stage.removeEventListener('wheel', listener)
      window.removeEventListener('resize', onResize)
    }
  }, [])

  const zoomKey = (pressed: string) => {
    const { scale } = viewRef.current
    if (pressed === '+' || pressed === '=') zoom(scale * KEY_ZOOM, 'key')
    else if (pressed === '-') zoom(scale / KEY_ZOOM, 'key')
    else if (pressed === '0') zoom(1, 'key')
    else if (pressed === '1') toActual('key')
    else if (scale === 1) return false
    else if (pressed === 'ArrowLeft') pan(PAN_STEP, 0)
    else if (pressed === 'ArrowRight') pan(-PAN_STEP, 0)
    else if (pressed === 'ArrowUp') pan(0, PAN_STEP)
    else if (pressed === 'ArrowDown') pan(0, -PAN_STEP)
    else return false
    return true
  }
  const onZoomKey = useRef(zoomKey)
  onZoomKey.current = zoomKey

  const zoomed = view.scale > 1
  return {
    view,
    zoomed,
    larger,
    imgRef,
    onLoad: () => setLarger((measure()?.actual ?? 1) > 1.05),
    toggle: () => (zoomed ? zoom(1, 'button') : toActual('button')),
    /** true when the key was used */
    onZoomKey,
    stageProps: {
      ref: stageRef,
      onPointerDown,
      onPointerMove,
      onPointerUp,
      onPointerCancel: onPointerUp,
      onClick: (event: React.MouseEvent) => {
        // the end of a drag or pinch is not a tap
        if (gesture.current.moved) event.stopPropagation()
      },
    },
  }
}
