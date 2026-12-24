// The composer's file inputs, kept mounted outside the ＋ sheet. Android
// Chrome gives the page its focus back first and reads the picked files
// after that, so `change` can come seconds later; while the inputs lived in
// the sheet, closing it in between unmounted them and the pick was lost
// without a word (2026-12-25).
// A pick can also never arrive: Chrome 159 on that phone gave two images
// picked together back as neither `change` nor `cancel`, and the unfinished
// input then swallowed every further tap. So a silent pick is said out loud
// after STALL_MS, and the next tap starts over on a new, single-pick input.
import { useLingui } from '@lingui/react/macro'
import { LoaderCircle } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { toast } from 'sonner'

import { Input } from '#/components/ui/input'
import { trace } from '#/lib/client-trace'
import { DATA_FILE_ACCEPT } from './composer-images'

export type PickKind = 'image' | 'file'

/** back on the page this long without files: say so (a pick that works
 * delivered ~30 ms after the focus came back) */
const STALL_MS = 3_000

export function useFilePicker(
  id: string,
  onPick: (files: FileList | null) => void,
) {
  const { t } = useLingui()
  const image = useRef<HTMLInputElement>(null)
  const file = useRef<HTMLInputElement>(null)
  /** the chooser that has neither delivered nor been cancelled yet */
  const [pending, setPending] = useState<{
    id: string
    kind: PickKind
    at: number
  } | null>(null)
  const waiting = pending?.id === id ? pending.kind : null
  const [stalled, setStalled] = useState(false)
  /** taps over an unfinished pick: each is a new input, one file at a time */
  const [retry, setRetry] = useState(0)

  const settle = (kind: PickKind, action: 'change' | 'cancel', count = 0) => {
    trace('file-pick', {
      action,
      kind,
      count,
      ms: pending ? Date.now() - pending.at : null,
    })
    setPending(null)
    setStalled(false)
    setRetry(0)
  }
  const settleRef = useRef(settle)
  settleRef.current = settle

  // React only listens for `cancel` on dialogs
  useEffect(() => {
    const onImage = () => settleRef.current('image', 'cancel')
    const onFile = () => settleRef.current('file', 'cancel')
    const [a, b] = [image.current, file.current]
    a?.addEventListener('cancel', onImage)
    b?.addEventListener('cancel', onFile)
    return () => {
      a?.removeEventListener('cancel', onImage)
      b?.removeEventListener('cancel', onFile)
    }
  }, [id, retry])

  useEffect(() => {
    if (!pending) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const onFocus = () => {
      clearTimeout(timer)
      timer = setTimeout(() => {
        trace('file-pick', { action: 'stalled', kind: pending.kind })
        setStalled(true)
      }, STALL_MS)
    }
    window.addEventListener('focus', onFocus)
    return () => {
      clearTimeout(timer)
      window.removeEventListener('focus', onFocus)
    }
  }, [pending])

  const open = (kind: PickKind) => {
    trace('file-pick', { action: 'open', kind, pending: waiting })
    // now, not after the render: the click must stay inside the tap
    flushSync(() => {
      setPending({ id, kind, at: Date.now() })
      setStalled(false)
      if (waiting) setRetry((n) => n + 1)
    })
    if (waiting)
      // a chooser the browser still counts as open can block the new one too;
      // only a reload ends that, and the draft survives it
      toast(t`Picking one at a time now. If nothing opens, reload.`, {
        action: { label: t`Reload`, onClick: () => location.reload() },
      })
    ;(kind === 'image' ? image : file).current?.click()
  }

  const input = (kind: PickKind) => (
    <Input
      key={`${id}:${kind}:${retry}`}
      ref={kind === 'image' ? image : file}
      variant="bare"
      type="file"
      data-testid={`composer-pick-${kind}`}
      accept={kind === 'image' ? 'image/*' : DATA_FILE_ACCEPT}
      multiple={retry === 0}
      tabIndex={-1}
      aria-hidden
      className="hidden"
      onChange={(event) => {
        settle(kind, 'change', event.target.files?.length ?? 0)
        onPick(event.target.files)
        event.target.value = ''
      }}
    />
  )

  return {
    open,
    waiting,
    inputs: (
      <>
        {input('image')}
        {input('file')}
      </>
    ),
    hint: waiting ? (
      <p
        role="status"
        data-testid="composer-pick-waiting"
        className="mb-1 inline-flex min-h-7 items-center gap-1.5 self-start px-1 text-meta text-brand-muted"
      >
        <LoaderCircle
          size={14}
          aria-hidden
          className="animate-spin motion-reduce:animate-none"
        />
        {stalled
          ? t`The browser has not handed over the files. Pick again, one at a time.`
          : t`Waiting for the picked files…`}
      </p>
    ) : null,
  }
}
