import { useEffect, useState } from 'react'

type DarkPalette = 'original' | 'soft'

const KEY = 'wezdeck-dark-palette'

export const darkPaletteBootstrap = `if(localStorage.getItem('${KEY}')==='soft')document.documentElement.dataset.darkPalette='soft';`

export function useDarkPalette() {
  const [palette, setPalette] = useState<DarkPalette>('original')

  useEffect(() => {
    if (document.documentElement.dataset.darkPalette === 'soft') {
      setPalette('soft')
    }
  }, [])

  const select = (next: DarkPalette) => {
    document.documentElement.dataset.darkPalette = next
    setPalette(next)
    try {
      localStorage.setItem(KEY, next)
    } catch {
      // A browser that blocks storage can still preview the palette.
    }
  }

  return [palette, select] as const
}
