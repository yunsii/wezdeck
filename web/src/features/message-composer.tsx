// Reusable rich message composer primitive shared across the session chat box,
// quick ticket composer, and future multi-attachment inputs:
//   - multi-line auto-growing Textarea
//   - clipboard image paste + file picker + host-uploaded image reuse (0 re-upload)
//   - [图片N] atomic token editing and merge renumbering
//   - per-key localStorage + IndexedDB draft persistence
import { useLingui } from '@lingui/react/macro'
import { Maximize2, SendHorizontal } from 'lucide-react'
import { useLayoutEffect, useRef, useState } from 'react'
import type { CSSProperties, KeyboardEvent, ReactNode, RefObject } from 'react'
import { toast } from 'sonner'

import { Button } from '#/components/ui/button'
import { Textarea } from '#/components/ui/textarea'
import { trace } from '#/lib/client-trace'
import { restoreDraft, useDraft } from '#/lib/use-draft'
import { useInputProvenance } from '#/lib/input-provenance'
import { queueWebInputMetrics } from '#/lib/web-input-metrics'
import { isSoftKeyboardOpen } from './composer-enter'
import { useComposerKeys } from './message-composer-keys'
import {
  MAX_IMAGES,
  forgetPicks,
  isDataFile,
  isFileEntry,
  isPickable,
  MAX_DATA_FILE_BYTES,
  materializeAttachments,
  restorePicks,
  revokeComposerImages,
  usePickedImages,
} from './composer-images'
import type { ComposerImage, MessagePayload } from './composer-images'
import { PickedImages } from './composer-picked'
import { cn } from '#/lib/utils'
import {
  ComposerEditorHeader,
  useComposerExpansion,
} from './composer-expansion'
import { mergePayloads } from './composer-tokens'

export type Outgoing = MessagePayload & {
  /** shown on the queued bubble, e.g. "2 images" */
  note: string
  /** local object URLs shown on the optimistic bubble while uploading */
  localPreviews?: Array<string>
  /** when deferUpload is enabled, resolves uploaded attachment names inside send() */
  materialize?: (onProgress: (label: string) => void) => Promise<Array<string>>
  /** How this message should reach the agent. */
  deliveryPolicy?: 'immediate' | 'after_turn' | 'after_review'
  clientOp?: string
}

export function useRichDraft({
  storageKey,
  imageKey,
  onSend,
  deferUpload = false,
  metricsScope,
}: {
  /** localStorage key for text draft */
  storageKey: string
  /** IndexedDB key suffix for image picks */
  imageKey: string
  onSend: (message: Outgoing) => Promise<boolean>
  /** if true, call onSend immediately with materialize() so bubbles render at 0ms */
  deferUpload?: boolean
  metricsScope: 'session' | 'ticket'
}) {
  const { t } = useLingui()
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  const [text, setText] = useDraft(storageKey)
  const provenance = useInputProvenance(storageKey)
  const [progress, setProgress] = useState('')
  const {
    images,
    setImages,
    pick,
    remove,
    insertToken,
    appendUploaded,
    replaceUploaded,
    toSaved,
  } = usePickedImages(imageKey, text, setText, textareaRef)

  const trackedPick = (
    files: Iterable<File> | null,
    source: 'paste' | 'file' = 'file',
  ) => {
    const all = [...(files ?? [])]
    const accepted = all.filter(isPickable).slice(0, MAX_IMAGES - images.length)
    const tooBig = all.filter(
      (file) => isDataFile(file) && file.size > MAX_DATA_FILE_BYTES,
    ).length
    const limitMb = MAX_DATA_FILE_BYTES >> 20
    if (tooBig) toast(t`Files over ${limitMb} MB cannot be attached`)
    else if (all.some((file) => !isPickable(file)))
      toast(
        t`Only images and zip, csv, tsv, txt, json, xml, gpx, fit, tcx files can be attached`,
      )
    provenance.addImages(source, accepted.length)
    pick(accepted)
  }

  const ready = Boolean(text.trim() || images.length)

  const focusEnd = () => {
    setTimeout(() => {
      const box = textareaRef.current
      if (!box) return
      box.focus()
      const end = box.value.length
      box.setSelectionRange(end, end)
    }, 60)
  }

  /** Append a structured payload (sent record, ticket, etc.), renumbering [图片N]. */
  const appendPayload = (payload: MessagePayload) => {
    const merged = mergePayloads(
      text,
      images.length,
      payload.text,
      payload.attachments,
      MAX_IMAGES,
      images.filter((image) => !isFileEntry(image)).length,
    )
    setText(merged.text)
    provenance.setBaseline(merged.text)
    if (merged.addedAttachments.length) appendUploaded(merged.addedAttachments)
    if (merged.droppedCount > 0) {
      toast(t`Only up to ${MAX_IMAGES} images fit in one message`)
    }
    trace('composer-payload', {
      mode: 'append',
      attachments: merged.addedAttachments.length,
      dropped: merged.droppedCount,
      renumbered: merged.renumbered,
    })
    focusEnd()
  }

  /** Replace the current draft with a structured payload (recall / edit). */
  const replacePayload = (payload: MessagePayload) => {
    provenance.clear()
    setText(payload.text)
    provenance.setBaseline(payload.text)
    replaceUploaded(payload.attachments)
    trace('composer-payload', {
      mode: 'replace',
      attachments: Math.min(payload.attachments.length, MAX_IMAGES),
    })
    focusEnd()
  }

  const submit = async () => {
    if (!ready || progress) return
    const typed = text
    const inputCounts = provenance.take()
    const picked: Array<ComposerImage> = images
    const savedPicks = toSaved()
    setText('')
    setImages([])
    void forgetPicks(imageKey)
    const giveBack = () => {
      restoreDraft(storageKey, typed)
      void restorePicks(imageKey, savedPicks)
      provenance.restore(inputCounts)
    }
    const hasLocal = picked.some((img) => img.kind === 'local')
    if (deferUpload && hasLocal) {
      const count = picked.length
      const note = count ? t`${count} images` : ''
      const localPreviews = picked.flatMap((img) =>
        img.kind === 'local' ? [img.url] : [],
      )
      const ok = await onSend({
        text: typed.trim(),
        attachments: [],
        note,
        localPreviews,
        materialize: (onProgress) =>
          materializeAttachments(picked, (step, total) => {
            onProgress(t`Uploading ${step}/${total}…`)
          }),
      })
      if (!ok) giveBack()
      else await queueWebInputMetrics(metricsScope, inputCounts)
      revokeComposerImages(picked)
      return
    }
    let attachments: Array<string> = []
    try {
      attachments = await materializeAttachments(picked, (step, total) => {
        setProgress(t`Uploading ${step}/${total}…`)
      })
    } catch (error) {
      setProgress('')
      giveBack()
      throw error
    }
    setProgress('')
    const count = attachments.length
    const note = count ? t`${count} images` : ''
    const ok = await onSend({ text: typed.trim(), attachments, note })
    if (!ok) giveBack()
    else await queueWebInputMetrics(metricsScope, inputCounts)
    revokeComposerImages(picked)
  }

  const clear = (via: string) => {
    const typed = text
    const picked = images
    if (!typed && !picked.length) return
    setText('')
    const inputCounts = provenance.clear()
    setImages([])
    void forgetPicks(imageKey)
    trace('composer-clear', { via, chars: typed.length, images: picked.length })
    toast(t`Input cleared`, {
      action: {
        label: t`Undo`,
        onClick: () => {
          setText((current) => current || typed)
          setImages((current) => (current.length ? current : picked))
          provenance.restore(inputCounts)
          provenance.setBaseline(typed)
        },
      },
    })
  }

  return {
    text,
    setText,
    images,
    pick: trackedPick,
    recordInput: provenance.recordChange,
    compositionStart: provenance.compositionStart,
    compositionEnd: provenance.compositionEnd,
    remove,
    insertToken,
    appendPayload,
    replacePayload,
    clear,
    progress,
    ready,
    submit,
    textareaRef,
  }
}

function handleComposerPaste(
  event: React.ClipboardEvent<HTMLTextAreaElement>,
  draft: ReturnType<typeof useRichDraft>,
  writable: boolean,
) {
  if (!writable) return
  const files = [...event.clipboardData.files].filter(isPickable)
  if (!files.length) return
  if (event.clipboardData.types.includes('text/plain'))
    setTimeout(() => draft.pick(files, 'paste'))
  else {
    event.preventDefault()
    draft.pick(files, 'paste')
  }
}

export type RichDraft = ReturnType<typeof useRichDraft>

export function MessageComposer({
  draft,
  inputId,
  label,
  placeholder,
  submitLabel,
  expandable = false,
  writable,
  blocked = false,
  leadingSlot,
  picker,
  inputProps,
  onChangeTrack,
  onExtraKeyDown,
  onRecallLatest,
  onSubmitForm,
  textareaRef: externalRef,
}: {
  draft: RichDraft
  inputId: string
  label: string
  placeholder: string
  submitLabel?: string
  expandable?: boolean
  writable: boolean
  blocked?: boolean
  leadingSlot?: ReactNode
  picker?: ReactNode
  inputProps?: Record<string, unknown>
  onChangeTrack?: (caret: number) => void
  onExtraKeyDown?: (event: KeyboardEvent<HTMLTextAreaElement>) => boolean
  /** Triggered on ArrowUp in an empty composer (recalls the latest sent message). */
  onRecallLatest?: () => void
  /** Optional direct submit handler when not wrapped in an outer <form>. */
  onSubmitForm?: () => void
  textareaRef?: RefObject<HTMLTextAreaElement | null>
}) {
  const { t } = useLingui()
  const canSend = !draft.progress && draft.ready && !blocked

  const fieldRef = useRef<HTMLDivElement>(null)
  const textareaRef = draft.textareaRef
  const { expanded, multiline, measure, toggle } =
    useComposerExpansion(textareaRef)
  const showExpand = expandable && multiline && !expanded
  const submit = () => {
    if (onSubmitForm) onSubmitForm()
    else textareaRef.current?.form?.requestSubmit()
    if (expanded) toggle(false)
  }
  const keys = useComposerKeys({
    draft,
    expanded,
    onExtraKeyDown,
    onRecallLatest,
    onCollapse: () => toggle(false),
    onSend: () => {
      if (canSend) submit()
    },
  })
  useLayoutEffect(() => {
    const field = fieldRef.current
    const textarea = textareaRef.current
    if (
      expanded ||
      !field ||
      !textarea ||
      typeof ResizeObserver === 'undefined'
    )
      return
    // Measured in the observer's callbacks only — its first one comes after
    // the browser's own layout, before paint. Reading offsetHeight here, in
    // the layout effect, forced the whole new pane's layout early on every
    // session switch, and the write after it forced another (~10 ms of the
    // switch's long task, 2026-12-03). Read first, then write if changed.
    let last = ''
    const observer = new ResizeObserver(([entry]) => {
      if (expandable) measure(textarea)
      const box = entry.borderBoxSize[0] as ResizeObserverSize | undefined
      const height = `${Math.round(box ? box.blockSize : textarea.offsetHeight)}px`
      if (height === last) return
      last = height
      field.style.setProperty('--composer-text-height', height)
    })
    observer.observe(textarea, { box: 'border-box' })
    return () => observer.disconnect()
  }, [expandable, expanded, measure, textareaRef])

  const assignRef = (node: HTMLTextAreaElement | null) => {
    draft.textareaRef.current = node
    if (externalRef) externalRef.current = node
  }

  return (
    <div
      data-composer-expanded={expanded ? '' : undefined}
      className={
        expanded
          ? 'fixed inset-0 z-50 flex flex-col gap-2 bg-brand-deck px-4 pt-[max(env(safe-area-inset-top),1rem)] pb-[max(env(safe-area-inset-bottom),1rem)]'
          : 'contents'
      }
    >
      {expanded ? (
        <ComposerEditorHeader
          textarea={textareaRef}
          onClose={() => toggle(false)}
        />
      ) : null}
      <PickedImages composer={draft} />
      {draft.progress ? (
        <p role="status" className="px-1 text-meta text-brand-muted">
          {draft.progress}
        </p>
      ) : null}
      <div
        ref={fieldRef}
        data-text-field={expanded ? undefined : true}
        data-composer-expandable={showExpand ? '' : undefined}
        style={
          {
            '--composer-picker-offset': draft.images.length ? '4.5rem' : '0px',
          } as CSSProperties
        }
        // Dedicated static GPU layer (`transform-gpu`): isolates the textarea's
        // 530 ms blinking caret and focus-ring repaints from the <form> and
        // SessionStatusBar below so Chromium/Skia Graphite dirty-rect tracking
        // never strobes the status bar on focus.
        className={
          expanded
            ? 'relative flex min-h-0 flex-1 flex-col pb-12'
            : 'composer-field relative flex min-h-12 transform-gpu rounded-sheet bg-brand-soft p-1'
        }
      >
        {picker}
        {leadingSlot}
        <label htmlFor={inputId} className="sr-only">
          {label}
        </label>
        <div
          className={cn(
            'flex min-w-0 flex-1',
            expanded ? 'min-h-0' : showExpand ? 'items-start' : 'items-end',
          )}
        >
          <Textarea
            ref={assignRef}
            variant="bare"
            id={inputId}
            {...inputProps}
            value={draft.text}
            onFocus={(event) => {
              onChangeTrack?.(event.currentTarget.selectionStart)
              if (expanded) return
              if (keys.wide && !isSoftKeyboardOpen()) return
              const form = event.currentTarget.form
              setTimeout(() => form?.scrollIntoView({ block: 'end' }), 300)
            }}
            onChange={(event) => {
              const input = event.nativeEvent as Event & Partial<InputEvent>
              draft.recordInput(
                event.target.value,
                typeof input.inputType === 'string' ? input.inputType : '',
                typeof input.data === 'string' ? input.data : null,
                input.isComposing === true,
              )
              draft.setText(event.target.value)
              onChangeTrack?.(event.target.selectionStart)
            }}
            onCompositionStart={draft.compositionStart}
            onCompositionEnd={(event) => draft.compositionEnd(event.data)}
            onKeyDown={keys.onKeyDown}
            onPaste={(event) => handleComposerPaste(event, draft, writable)}
            enterKeyHint={keys.enterKeyHint}
            rows={1}
            placeholder={placeholder}
            className={
              expanded
                ? 'h-full w-full resize-none overflow-y-auto bg-transparent px-1 py-2 text-body outline-none placeholder:text-brand-label'
                : leadingSlot
                  ? 'w-full max-h-40 min-h-10 min-w-0 resize-none bg-transparent py-2 pl-11 pr-14 text-body outline-none [field-sizing:content] placeholder:text-brand-label'
                  : 'w-full max-h-40 min-h-10 min-w-0 resize-none bg-transparent py-2 pl-3 pr-14 text-body outline-none [field-sizing:content] placeholder:text-brand-label'
            }
          />
        </div>
        {showExpand ? (
          <Button
            variant="plain"
            size="round"
            type="button"
            aria-label={t`Expand message editor`}
            title={t`Expand message editor`}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => toggle(true)}
            className="absolute right-1.5 bottom-[3.25rem] inline-flex h-6 w-10 items-center justify-center rounded-full text-brand-muted"
          >
            <Maximize2 size={16} aria-hidden />
          </Button>
        ) : null}
        <Button
          variant="submit"
          size="round"
          type={onSubmitForm || expanded ? 'button' : 'submit'}
          onClick={onSubmitForm || expanded ? submit : undefined}
          aria-label={submitLabel ?? t`Send`}
          aria-keyshortcuts="Control+Enter Meta+Enter"
          title={`${submitLabel ?? t`Send`} · Ctrl/⌘+Enter`}
          disabled={!canSend}
          className="absolute right-1.5 bottom-1 inline-flex size-10 items-center justify-center rounded-full disabled:opacity-30"
        >
          <SendHorizontal
            size={20}
            strokeWidth={2.25}
            aria-hidden
            className="shrink-0"
          />
        </Button>
      </div>
    </div>
  )
}
