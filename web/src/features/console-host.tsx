import { useLingui } from '@lingui/react/macro'

import { HostPage } from './me-host'

export function ConsoleHostPage() {
  const { t } = useLingui()
  return (
    <div
      data-testid="host-page"
      className="mx-auto grid w-full max-w-5xl gap-5 px-4 pb-6 md:px-6"
    >
      <h1 className="hidden text-heading font-semibold md:block">{t`Host`}</h1>
      <HostPage />
    </div>
  )
}
