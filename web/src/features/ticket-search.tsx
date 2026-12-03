// 工单's search box: the list header's SearchField (docs/web-ux.md §2),
// filled and borderless like 会话's, with a clear button when text is entered.
import { useLingui } from '@lingui/react/macro'

import { SearchField } from '#/components/deck/list-header'

export function SearchBox({
  value,
  onChange,
  autoFocus = false,
}: {
  value: string
  onChange: (value: string) => void
  autoFocus?: boolean
}) {
  const { t } = useLingui()
  return (
    <SearchField
      value={value}
      onChange={onChange}
      autoFocus={autoFocus}
      placeholder={t`Search tickets`}
      label={t`Filter tickets`}
    />
  )
}
