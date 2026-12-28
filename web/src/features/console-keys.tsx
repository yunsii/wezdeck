// Every keyboard shortcut of the console in one list, shown by `?` and the
// sidebar's 快捷键 entry (desktop). The listeners stay with their pages
// (console-jump-keys.ts, session-split.tsx, session-switcher.tsx,
// session-new.tsx, composer-keys.ts, …); a key added there is added here
// too.
import { useLingui } from '@lingui/react/macro'
import { Keyboard } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'

import { useConsoleMode } from './console-mode'
import { Button } from '#/components/ui/button'
import { Sheet } from '#/components/ui/sheet'

type Key = { keys: Array<string>; what: string }
type Group = { title: string; items: Array<Key> }

function useKeyGroups(): Array<Group> {
  const { t } = useLingui()
  // `o` reaches the loopback Runtime (session-focus.tsx): this computer only
  const local = useConsoleMode() === 'local'
  return [
    {
      title: t`Anywhere`,
      items: [
        {
          keys: ['g', t`letter`],
          what: t`Go to a section: s Sessions, c Tickets, h Host, a Activity, x Diagnostics, m Me`,
        },
        { keys: ['/'], what: t`Search or filter the list` },
        { keys: ['?'], what: t`This list of shortcuts` },
        {
          keys: ['Esc'],
          what: t`Close a sheet, or let go of a focused button`,
        },
      ],
    },
    {
      title: t`Session pages`,
      items: [
        {
          keys: ['Esc'],
          what: t`Interrupt the running session after closing open controls`,
        },
        { keys: ['j', 'k'], what: t`Next / previous session in the list` },
        { keys: ['y'], what: t`Copy the open session's reference` },
        {
          keys: ['l'],
          what: t`Repository links (GitHub / CNB and project links)`,
        },
        ...(local
          ? [
              {
                keys: ['o'],
                what: t`Open this session in the selected terminal`,
              },
            ]
          : []),
        {
          keys: ['Alt+J'],
          what: t`Next session waiting on you`,
        },
        { keys: ['Alt+K'], what: t`Next finished session` },
        {
          keys: ['Alt+L', 'Alt+Shift+L'],
          what: t`Next / previous running session`,
        },
        {
          keys: ['Alt+G', 'Alt+X', 'Alt+/'],
          what: t`Focus session search or return to list`,
        },
        {
          keys: ['Alt+N'],
          what: t`Start /new in the current agent (also in the composer)`,
        },
        {
          keys: ['c'],
          what: t`New session (a worktree and an agent)`,
        },
        {
          keys: ['p'],
          what: t`Go to the split proposal (↑ ↓ Space e, Ctrl+Enter starts)`,
        },
        {
          keys: ['s'],
          what: t`Show or hide the running task list`,
        },
        {
          keys: ['h'],
          what: t`Sent messages history`,
        },
        {
          keys: ['t'],
          what: t`Repo tickets & quick ticket`,
        },
      ],
    },
    {
      title: t`Composer`,
      items: [
        { keys: ['Space'], what: t`Put the caret in the composer` },
        { keys: ['↑'], what: t`Recall the last sent message (when empty)` },
        { keys: ['Tab'], what: t`Accept the top input suggestion` },
        { keys: ['#'], what: t`Mention an open repo ticket` },
        { keys: ['Enter'], what: t`Send` },
        { keys: ['Shift+Enter'], what: t`New line` },
        {
          keys: ['Ctrl+Enter'],
          what: t`Send (also on a touch screen, where Enter is a new line)`,
        },
      ],
    },
    {
      title: t`Ticket pages`,
      items: [
        { keys: ['j', 'k'], what: t`Next / previous ticket` },
        { keys: ['y'], what: t`Copy the open ticket's reference` },
        { keys: ['n'], what: t`New ticket` },
      ],
    },
    {
      title: t`Me › Agents`,
      items: [
        { keys: ['j', 'k'], what: t`Next / previous agent` },
        { keys: ['y'], what: t`Copy the open agent's reference` },
      ],
    },
    {
      title: t`Image viewer`,
      items: [
        { keys: ['←', '→'], what: t`Previous / next image` },
        { keys: ['Esc'], what: t`Close the viewer` },
      ],
    },
  ]
}

/**
 * Esc lets go of a focused button or link (no sheet open): closing a sheet
 * hands focus back to what opened it, which then stayed lit and kept Space
 * (it pressed the button again) from reaching the composer.
 */
function useEscBlur() {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      if (document.querySelector('[role=dialog], [role=alertdialog]')) return
      const active = document.activeElement
      if (
        active instanceof HTMLElement &&
        active !== document.body &&
        !active.closest('input, textarea, select, [contenteditable="true"]')
      )
        active.blur()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
}

/** `?` (not while typing) opens the list */
function useHelpKey(open: () => void) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      if (
        event.key !== '?' ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        target?.closest('input, textarea, select, [contenteditable="true"]')
      )
        return
      event.preventDefault()
      open()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])
}

function Keys({ keys }: { keys: Array<string> }) {
  return (
    <span className="flex shrink-0 flex-wrap justify-end gap-1">
      {keys.map((key) => (
        <kbd
          key={key}
          className="rounded-md border border-brand-border bg-brand-deck px-1.5 py-0.5 font-mono text-meta text-brand-text"
        >
          {key}
        </kbd>
      ))}
    </span>
  )
}

function KeysSheet({
  open,
  onOpenChange,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const { t } = useLingui()
  const groups = useKeyGroups()
  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      title={t`Keyboard shortcuts`}
      testId="keys-sheet"
      className="md:max-w-4xl"
    >
      <div className="grid gap-4 px-4">
        <p className="text-meta text-brand-label">
          {t`Letter keys work when the caret is not in a text box. Alt+N works from the composer too; Ctrl+N does the same where the browser does not keep it for a new window.`}
        </p>
        {/* two columns on a desk-sized window: the whole list without scrolling */}
        <div className="gap-4 md:columns-2">
          {groups.map((group) => (
            <section
              key={group.title}
              className="mb-4 grid break-inside-avoid gap-1.5 last:mb-0"
            >
              {/* stays on top while its group scrolls under it (phone) */}
              <h3 className="sticky top-0 z-10 bg-brand-deck px-1 py-1 text-caption font-semibold text-brand-muted">
                {group.title}
              </h3>
              <ul className="overflow-hidden rounded-card bg-brand-surface">
                {group.items.map((item) => (
                  <li
                    key={item.what}
                    className="flex items-center gap-3 border-b border-brand-edge px-3 py-2 last:border-b-0"
                  >
                    <span className="grid min-w-0 flex-1 justify-items-start gap-0.5">
                      <span className="text-body">{item.what}</span>
                    </span>
                    <Keys keys={item.keys} />
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      </div>
    </Sheet>
  )
}

/**
 * The sidebar's 快捷键 row (wide screens) and the `?` key (anywhere, a
 * keyboard on a phone too): both open the list.
 */
export function KeysEntry() {
  const { t } = useLingui()
  const [open, setOpen] = useState(false)
  const show = useCallback(() => setOpen(true), [])
  useHelpKey(show)
  useEscBlur()
  return (
    <>
      <Button
        variant="plain"
        size="none"
        type="button"
        onClick={show}
        data-testid="keys-entry"
        title={`${t`Keyboard shortcuts`} (?)`}
        aria-label={t`Keyboard shortcuts`}
        className="flex min-h-11 w-full min-w-0 flex-col items-center justify-center gap-0.5 rounded-card px-0.5 py-1.5 text-center text-brand-muted transition-colors outline-none hover:bg-brand-soft hover:text-brand-text focus-visible:ring-2 focus-visible:ring-brand-running"
      >
        <Keyboard size={18} aria-hidden />
        <span className="max-w-full truncate text-meta leading-tight">
          {t`Shortcuts`}
        </span>
      </Button>
      <KeysSheet open={open} onOpenChange={setOpen} />
    </>
  )
}
