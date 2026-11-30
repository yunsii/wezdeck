import { useLingui } from '@lingui/react/macro'
import { ArrowLeft, Redo2, Undo2 } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import type { RefObject } from 'react'

import { Button } from '#/components/ui/button'
import { trace } from '#/lib/client-trace'

export function useComposerExpansion(
  textarea: RefObject<HTMLTextAreaElement | null>,
) {
  const [expanded, setExpanded] = useState(false)
  const [multiline, setMultiline] = useState(false)
  const measure = useCallback((box: HTMLTextAreaElement) => {
    const style = getComputedStyle(box)
    const padding =
      parseFloat(style.paddingTop) + parseFloat(style.paddingBottom)
    setMultiline(
      box.clientHeight - padding > parseFloat(style.lineHeight) * 1.5,
    )
  }, [])
  const toggle = (open: boolean) => {
    setExpanded(open)
    textarea.current?.focus({ preventScroll: true })
    trace('composer-editor', { expanded: open })
  }
  useEffect(() => {
    if (!expanded) return
    const marker = crypto.randomUUID()
    window.history.pushState(
      { ...(window.history.state as object | null), composerEditor: marker },
      '',
    )
    let popped = false
    const onPop = () => {
      if (
        (window.history.state as { composerEditor?: string } | null)
          ?.composerEditor === marker
      )
        return
      popped = true
      setExpanded(false)
      trace('composer-editor', { expanded: false, source: 'history' })
    }
    window.addEventListener('popstate', onPop)
    return () => {
      window.removeEventListener('popstate', onPop)
      if (
        !popped &&
        (window.history.state as { composerEditor?: string } | null)
          ?.composerEditor === marker
      )
        window.history.back()
    }
  }, [expanded])
  return { expanded, multiline, measure, toggle }
}

export function ComposerEditorHeader({
  onClose,
  textarea,
}: {
  onClose: () => void
  textarea: RefObject<HTMLTextAreaElement | null>
}) {
  const { t } = useLingui()
  const edit = (command: 'undo' | 'redo') => {
    textarea.current?.focus({ preventScroll: true })
    document.execCommand(command)
  }
  return (
    <div className="flex shrink-0 items-center justify-between">
      <Button
        variant="ghost"
        size="round"
        type="button"
        aria-label={t`Collapse message editor`}
        onClick={onClose}
      >
        <ArrowLeft size={22} aria-hidden />
      </Button>
      <div className="flex gap-1">
        <Button
          variant="ghost"
          size="round"
          type="button"
          aria-label={t`Undo`}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => edit('undo')}
        >
          <Undo2 size={20} aria-hidden />
        </Button>
        <Button
          variant="ghost"
          size="round"
          type="button"
          aria-label={t`Redo`}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => edit('redo')}
        >
          <Redo2 size={20} aria-hidden />
        </Button>
      </div>
    </div>
  )
}
