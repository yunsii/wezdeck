import { cn } from '#/lib/utils'

/**
 * One setting, one row (docs/web-ux.md §6, Telegram settings): name and a
 * one-line hint on the left, the control on the right — a `Switch` for two
 * states, an inline `Segmented` for up to three choices, a value + › for
 * more. A failed change shows its message under the row (`error`), never
 * the host's raw output; raw details go in `details` (quiet, under the
 * hint). Works alone, in a `ListGroup`, or in a `FieldList` (spans its
 * columns on a wide screen).
 */
export function SettingRow({
  label,
  hint,
  control,
  error,
  details,
  className,
  id,
}: {
  label: React.ReactNode
  hint?: React.ReactNode
  control: React.ReactNode
  error?: React.ReactNode
  details?: React.ReactNode
  className?: string
  /** the control's id: the name labels it */
  id?: string
}) {
  return (
    <div
      data-setting-row
      className={cn(
        'grid min-h-12 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-0.5 px-4 py-2.5 md:col-span-full',
        className,
      )}
    >
      <label htmlFor={id} className="min-w-0 text-body text-brand-text">
        {label}
      </label>
      <div className="row-span-2 flex items-center justify-end self-center">
        {control}
      </div>
      {hint ? (
        <div className="min-w-0 text-caption text-brand-muted">{hint}</div>
      ) : null}
      {details ? (
        <div className="col-span-2 min-w-0 font-mono text-meta break-all text-brand-label">
          {details}
        </div>
      ) : null}
      {error ? (
        <div role="alert" className="col-span-2 text-caption text-status-error">
          {error}
        </div>
      ) : null}
    </div>
  )
}
