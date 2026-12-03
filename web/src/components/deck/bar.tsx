// Bars (docs/web-ux.md §1 background levels, §2, §4): every title bar and
// tool bar of a list column or a detail page is the same container — the
// surface tone with one bottom hairline. The title bar is 56 px with its
// hairline on every page, so on a wide screen the list column's line and
// the detail header's line run as one; the tool bar (search, filter) sits
// under it. Section headings inside a list (repository, ticket bucket) are
// the one lower tier: 32 px, paper, a bottom hairline only.
import { cn } from '#/lib/utils'

/** a bar's tone and edge */
export const barTone = 'border-b border-brand-edge bg-brand-surface'

/** the title row: 55 px, so with the hairline a bar is 56 px */
export const BAR_ROW = 'flex h-[calc(3.5rem-1px)] min-w-0 items-center gap-1'

/** a section heading inside a list (会话's repository, 工单's bucket) */
export const sectionBar =
  'flex h-8 items-center border-b border-brand-edge bg-brand-deck px-3 text-meta font-medium text-brand-label'

/** a settings-style group of rows (主机, 我的): a hairline above and below,
 *  but none on top of the first group, whose top edge is the title bar's
 *  hairline — two stacked lines read as one thick rule */
export const groupEdge =
  'border-y border-brand-edge bg-brand-surface first-of-type:border-t-0'

/** a list column's title bar: title, search, icon actions, the create action */
export function ListBar({
  className,
  children,
  ref,
}: {
  className?: string
  children: React.ReactNode
  ref?: React.Ref<HTMLDivElement>
}) {
  return (
    <div
      ref={ref}
      data-testid="list-bar"
      // h-14: border-box, so the hairline is inside — 56 px, level with a
      // detail header's 55 px row under its own hairline
      className={cn(BAR_ROW, barTone, 'h-14 shrink-0 gap-1.5 px-3', className)}
    >
      {children}
    </div>
  )
}

/** the bar under it: search on a phone, the filter, a sync notice */
export function ToolBar({
  className,
  children,
}: {
  className?: string
  children: React.ReactNode
}) {
  return (
    <div
      data-testid="list-tools"
      className={cn('grid shrink-0 gap-2 px-3 py-2', barTone, className)}
    >
      {children}
    </div>
  )
}

/** a list page's heading in its title bar */
export function BarTitle({ children }: { children: React.ReactNode }) {
  return (
    <h1 className="min-w-0 truncate text-body font-semibold text-brand-text">
      {children}
    </h1>
  )
}
