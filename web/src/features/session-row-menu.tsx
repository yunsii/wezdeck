// One context menu for every session row in a list (right click, long
// press, the ContextMenu key / Shift+F10). Each row used to carry its own
// Base UI ContextMenu root plus the archive, clear and copy hooks: ~107 ms of
// a 4x-throttled switch to 会话 (2026-12-03), for menus nobody had opened.
// A row now arms the menu with what it is (`useArmRowMenu`, on contextmenu /
// touchstart, before the trigger around the list opens it), and only the row
// whose menu is open re-renders for its highlight.
import { ContextMenu } from '@base-ui/react/context-menu'
import { useLingui } from '@lingui/react/macro'
import {
  ArrowUpDown,
  ExternalLink,
  Hash,
  Pencil,
  Plus,
  Trash2,
} from 'lucide-react'
import {
  createContext,
  useCallback,
  useContext,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'

import type { SessionCard } from './console-sessions'
import { useCopySessionReference } from './copy-reference'
import { useDeviceState } from './device-state'
import { openRepoLinks, repoLinksTargetOf } from './repo-links-open'
import { useSessions } from './session-delete-state'
import { useDeleteSession } from './session-delete'
import { InboxMenuItems } from './session-inbox-menu'
import { SessionRowManageItems } from './session-row-manage'

const menuItemClass =
  'flex cursor-default items-center gap-2 rounded-control px-3 py-2 outline-none data-[highlighted]:bg-brand-soft'

export type RowMenuSpec = {
  session: SessionCard
  selected: boolean
  /** 'chat': a one-session row; 'session': a row inside a group */
  kind: 'chat' | 'session'
  startSibling: () => void
  onEditGroupName?: () => void
  /** dragged into place (拖动排序): 恢复自动排序 puts it back in time order */
  onUnplace?: () => void
}

/** which session's menu is open: rows subscribe for their highlight only */
function createOpenStore() {
  let openId: string | null = null
  const listeners = new Set<() => void>()
  return {
    get: () => openId,
    set(next: string | null) {
      if (next === openId) return
      openId = next
      for (const listener of listeners) listener()
    },
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
}

type MenuContext = {
  arm: (spec: RowMenuSpec) => void
  store: ReturnType<typeof createOpenStore>
  close: () => void
}

const RowMenuContext = createContext<MenuContext | null>(null)

/**
 * Props for a row's wrapper: arm the shared menu with this row before the
 * list's trigger handles the same event. Outside a SessionRowMenu: no menu.
 */
export function useArmRowMenu(spec: () => RowMenuSpec) {
  const menu = useContext(RowMenuContext)
  const open = useSyncExternalStore(
    menu?.store.subscribe ?? noopSubscribe,
    () => (menu ? menu.store.get() : null),
    () => null,
  )
  const arm = () => menu?.arm(spec())
  return {
    menuOpen: open !== null && open === spec().session.id,
    armProps: { onContextMenu: arm, onTouchStart: arm },
  }
}

const noopSubscribe = () => () => {}
const noop = () => {}

/** close the row menu: a touch hold that turns into a drag (session-placement) */
export function useCloseRowMenu() {
  return useContext(RowMenuContext)?.close ?? noop
}

export function SessionRowMenu({ children }: { children: React.ReactNode }) {
  // what the last row press armed, and when: a touch that scrolled instead
  // of holding must not open a later right click on a gap for that row
  const armed = useRef<{ spec: RowMenuSpec; at: number } | null>(null)
  const [store] = useState(createOpenStore)
  const [spec, setSpec] = useState<RowMenuSpec | null>(null)
  const [open, setOpen] = useState(false)
  const { ask: deleteSession, confirmation } = useDeleteSession()
  const arm = useCallback((next: RowMenuSpec) => {
    armed.current = { spec: next, at: Date.now() }
  }, [])
  const [context] = useState<MenuContext>(() => ({
    arm,
    store,
    close: () => {
      store.set(null)
      setOpen(false)
    },
  }))
  return (
    <RowMenuContext.Provider value={context}>
      <ContextMenu.Root
        open={open}
        onOpenChange={(next) => {
          if (next) {
            // opened off a row (a gap): nothing to show. A long press opens
            // 500 ms after its touchstart armed it
            const row =
              armed.current && Date.now() - armed.current.at < 1_000
                ? armed.current.spec
                : null
            armed.current = null
            if (!row) return
            setSpec(row)
            store.set(row.session.id)
          } else store.set(null)
          armed.current = null
          setOpen(next)
        }}
      >
        <ContextMenu.Trigger render={<div className="contents" />}>
          {children}
        </ContextMenu.Trigger>
        {spec ? <RowMenuItems spec={spec} onArchive={deleteSession} /> : null}
      </ContextMenu.Root>
      {confirmation}
    </RowMenuContext.Provider>
  )
}

function RowMenuItems({
  spec,
  onArchive,
}: {
  spec: RowMenuSpec
  onArchive: (session: SessionCard, selected: boolean) => void
}) {
  const { t } = useLingui()
  const device = useDeviceState()
  const copyReference = useCopySessionReference()
  const sessions = useSessions()
  const { session, kind } = spec
  const approved = device.state === 'approved'
  const canStart = approved && Boolean(session.tmux_pane)
  const canArchive =
    approved && (Boolean(session.tmux_pane) || session.transcript)
  // the test ids each row kind always had
  const prefix = kind === 'chat' ? 'chat-row' : 'session-row'
  return (
    <ContextMenu.Portal>
      <ContextMenu.Positioner className="z-[60]">
        <ContextMenu.Popup
          data-deck
          data-testid={`${prefix}-context-menu`}
          className="motion-pop min-w-44 rounded-card border border-brand-edge bg-brand-surface p-1 text-body text-brand-text shadow-lg outline-none"
        >
          <ContextMenu.Item
            data-testid={`${prefix}-copy-reference`}
            onClick={() => void copyReference(session.id)}
            className={menuItemClass}
          >
            <Hash size={14} aria-hidden />
            {t`Copy reference`}
          </ContextMenu.Item>
          {spec.onEditGroupName ? (
            <ContextMenu.Item
              className={menuItemClass}
              onClick={spec.onEditGroupName}
            >
              <Pencil size={14} aria-hidden />
              {t`Edit group name`}
            </ContextMenu.Item>
          ) : null}
          {approved ? (
            <InboxMenuItems row={session} className={menuItemClass} />
          ) : null}
          {approved ? (
            <SessionRowManageItems row={session} className={menuItemClass} />
          ) : null}
          {approved && spec.onUnplace ? (
            <ContextMenu.Item
              data-testid={`${prefix}-unplace`}
              className={menuItemClass}
              onClick={spec.onUnplace}
            >
              <ArrowUpDown size={14} aria-hidden />
              {t`Back to time order`}
            </ContextMenu.Item>
          ) : null}
          {canStart ? (
            <ContextMenu.Item
              className={menuItemClass}
              onClick={spec.startSibling}
            >
              <Plus size={14} aria-hidden />
              {t`New session in this group`}
            </ContextMenu.Item>
          ) : null}
          {/* the repository's links (was the repo section header's menu) */}
          <ContextMenu.Item
            data-testid={`${prefix}-repo-links`}
            className={menuItemClass}
            onClick={() =>
              openRepoLinks(
                repoLinksTargetOf(session, sessions.data?.repo_capacity),
                'row-menu',
              )
            }
          >
            <ExternalLink size={14} aria-hidden />
            {t`Repository links`}
          </ContextMenu.Item>
          {canArchive ? (
            <ContextMenu.Item
              className={menuItemClass}
              onClick={() => onArchive(session, spec.selected)}
            >
              <Trash2 size={14} aria-hidden className="text-status-error" />
              {t`Archive session`}
            </ContextMenu.Item>
          ) : null}
        </ContextMenu.Popup>
      </ContextMenu.Positioner>
    </ContextMenu.Portal>
  )
}
