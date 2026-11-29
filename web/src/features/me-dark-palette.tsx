import { useLingui } from '@lingui/react/macro'
import { Segmented } from '#/components/deck/segmented'
import { useDarkPalette } from '#/lib/dark-palette-pref'

export function DarkPaletteSetting() {
  const { t } = useLingui()
  const [palette, setPalette] = useDarkPalette()
  return (
    <div className="grid gap-1.5">
      <span className="text-caption text-brand-muted">{t`Dark palette`}</span>
      <Segmented
        label={t`Dark palette`}
        value={palette}
        onChange={setPalette}
        options={[
          { value: 'original', label: t`Original` },
          { value: 'soft', label: t`Soft` },
        ]}
      />
    </div>
  )
}
