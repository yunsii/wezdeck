import { useLingui } from '@lingui/react/macro'
import { Timer } from 'lucide-react'
import { useState } from 'react'

import { Button } from '#/components/ui/button'
import { Sheet } from '#/components/ui/sheet'
import { SessionDeliveryOptions } from './session-delivery-options'
import type { DeliveryPolicy } from './session-delivery-options'

export function PendingTimingControl({
  policy,
  onChange,
}: {
  policy: 'after_turn' | 'after_review'
  onChange: (policy: DeliveryPolicy) => void
}) {
  const { t } = useLingui()
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button
        variant="link"
        size="none"
        onClick={() => setOpen(true)}
        className="inline-flex items-center gap-1 text-brand-text"
      >
        <Timer size={14} aria-hidden />
        {t`Send timing`}
      </Button>
      <Sheet
        open={open}
        onOpenChange={setOpen}
        title={t`Send timing`}
        testId="pending-send-timing"
        write
      >
        <SessionDeliveryOptions
          value={policy}
          onChange={(next) => {
            setOpen(false)
            onChange(next)
          }}
        />
      </Sheet>
    </>
  )
}
