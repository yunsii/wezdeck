// Zoom and pan math of the image viewer. Points and offsets are CSS px from
// the centre of the stage; scale 1 is the image fitted to the screen.
export type View = { scale: number; x: number; y: number }
export type Point = { x: number; y: number }
export type Size = { w: number; h: number }

export const FIT: View = { scale: 1, x: 0, y: 0 }

/** No gap can open between an image edge and the screen edge it covers. */
export function clampView(view: View, image: Size, stage: Size): View {
  const limit = (value: number, size: number, room: number) => {
    const max = Math.max(0, (size * view.scale - room) / 2)
    return max === 0 ? 0 : Math.min(max, Math.max(-max, value))
  }
  return {
    scale: view.scale,
    x: limit(view.x, image.w, stage.w),
    y: limit(view.y, image.h, stage.h),
  }
}

/** Change the scale while the image point under `at` stays under it. */
export function zoomAt(
  view: View,
  scale: number,
  at: Point,
  image: Size,
  stage: Size,
  max: number,
): View {
  const next = Math.min(max, Math.max(1, scale))
  const ratio = next / view.scale
  return clampView(
    {
      scale: next,
      x: at.x - (at.x - view.x) * ratio,
      y: at.y - (at.y - view.y) * ratio,
    },
    image,
    stage,
  )
}
