// The top of every list column (docs/web-ux.md §2): title and actions, one
// search field, one filter — the same on 会话, 工单, 主机, 我的 and 诊断.
// Icon actions are ghost squares, the list's one create action is solid.
import { useLingui } from '@lingui/react/macro'
import { Plus, Search, X } from 'lucide-react'
import type { ComponentProps } from 'react'

import { Button } from '#/components/ui/button'
import { Input } from '#/components/ui/input'
import { cn } from '#/lib/utils'

const searchLook =
  'h-9 min-h-9 w-full rounded-control bg-brand-soft text-caption text-brand-text'

/** a ghost 36 px icon action of a list header (no border, Edges / flat) */
export function HeaderIconButton({
  label,
  className,
  children,
  ...props
}: Omit<ComponentProps<typeof Button>, 'variant' | 'size'> & {
  label: string
}) {
  return (
    <Button
      variant="ghost"
      size="none"
      type="button"
      aria-label={label}
      title={label}
      className={cn('size-9 shrink-0 rounded-control', className)}
      {...props}
    >
      {children}
    </Button>
  )
}

/**
 * The list's one create action (新会话, 新工单): solid in the action colour,
 * 36 px high; `＋ label` on a wide screen, the same 36 px square `＋` on a
 * phone (the label stays for screen readers).
 */
export function PrimaryAction({
  label,
  className,
  icon,
  ...props
}: Omit<ComponentProps<typeof Button>, 'variant' | 'size' | 'children'> & {
  label: string
  icon?: React.ReactNode
}) {
  return (
    <Button
      variant="plain"
      type="button"
      title={props.title ?? label}
      className={cn(
        'key-press inline-flex h-9 min-w-9 shrink-0 items-center justify-center gap-1.5 rounded-control bg-(--submit-button-bg) px-0 text-caption font-semibold text-(color:--submit-button-text) outline-none focus-visible:ring-2 focus-visible:ring-brand-running disabled:opacity-40 md:px-3',
        className,
      )}
      {...props}
    >
      {icon ?? <Plus size={18} aria-hidden />}
      <span className="sr-only md:not-sr-only">{label}</span>
    </Button>
  )
}

/** the list's search, filled and borderless, filtering as you type */
export function SearchField({
  value,
  onChange,
  placeholder,
  label,
  autoFocus,
}: {
  value: string
  onChange: (value: string) => void
  placeholder: string
  label: string
  autoFocus?: boolean
}) {
  const { t } = useLingui()
  return (
    <label className="relative min-w-0 flex-1">
      <Search
        size={16}
        aria-hidden
        className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-brand-label"
      />
      <Input
        variant="bare"
        data-text-field
        data-search
        type="search"
        autoFocus={autoFocus}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        aria-label={label}
        // the clear button's room only once there is text to clear
        className={cn(searchLook, 'pl-8', value ? 'pr-8' : 'pr-2.5')}
      />
      {value ? (
        <Button
          type="button"
          variant="plain"
          size="none"
          aria-label={t`Clear search`}
          onClick={() => onChange('')}
          className="absolute top-1/2 right-1 inline-flex size-7 -translate-y-1/2 items-center justify-center rounded-full text-brand-muted"
        >
          <X size={14} aria-hidden />
        </Button>
      ) : null}
    </label>
  )
}

/** the same field as a button that opens a search dialog (会话's global search) */
export function SearchTrigger({
  label,
  onOpen,
  className,
  ...props
}: Omit<ComponentProps<typeof Button>, 'variant' | 'size' | 'children'> & {
  label: string
  onOpen: () => void
}) {
  return (
    <Button
      variant="plain"
      type="button"
      data-search
      aria-haspopup="dialog"
      title={label}
      onClick={onOpen}
      className={cn(
        searchLook,
        'flex min-w-0 flex-1 items-center gap-2 px-2.5 text-left text-brand-label',
        className,
      )}
      {...props}
    >
      <Search size={16} aria-hidden className="shrink-0" />
      <span className="truncate">{label}</span>
    </Button>
  )
}

/**
 * Title row (wide; a phone's shell shows the page title), then search and
 * actions on one line, then the filter — always on top, every width.
 */
export function ListHeader({
  title,
  search,
  actions,
  primary,
  filter,
  className,
}: {
  title?: React.ReactNode
  search?: React.ReactNode
  /** HeaderIconButton(s) */
  actions?: React.ReactNode
  /** PrimaryAction */
  primary?: React.ReactNode
  filter?: React.ReactNode
  className?: string
}) {
  return (
    <div
      data-list-header
      className={cn('grid gap-2 px-[var(--split-pad,0.75rem)] py-2', className)}
    >
      <div className="flex min-w-0 items-center gap-1.5">
        {title ? (
          <h1 className="mr-1 hidden shrink-0 text-body font-semibold md:block">
            {title}
          </h1>
        ) : null}
        {search ?? <span className="flex-1" />}
        {actions}
        {primary}
      </div>
      {filter}
    </div>
  )
}
