import {
  createContext,
  useContext,
  useEffect,
  useState,
  useSyncExternalStore,
} from 'react'

import { caretBootstrap } from './caret-pref'

export type ThemeMode = 'light' | 'dark' | 'system'

export const themeBootstrapScript = `(function(){try{var k='wezdeck-theme',m=localStorage.getItem(k);if(m!=='light'&&m!=='dark'&&m!=='system')m='system';var t=m==='system'?(matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light'):m;document.documentElement.dataset.theme=t;document.documentElement.dataset.themeMode=m;${caretBootstrap}}catch(e){document.documentElement.dataset.theme='dark';document.documentElement.dataset.themeMode='system';}})()`

function resolveTheme(mode: ThemeMode) {
  if (mode !== 'system') return mode
  return window.matchMedia('(prefers-color-scheme: dark)').matches
    ? 'dark'
    : 'light'
}

function applyTheme(mode: ThemeMode) {
  document.documentElement.dataset.theme = resolveTheme(mode)
  document.documentElement.dataset.themeMode = mode
}

const noopSubscribe = () => () => undefined

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [mode, setMode] = useState<ThemeMode>(() => {
    if (typeof window === 'undefined') return 'system'
    const bootstrapped = document.documentElement.dataset.themeMode
    if (
      bootstrapped === 'light' ||
      bootstrapped === 'dark' ||
      bootstrapped === 'system'
    )
      return bootstrapped
    const stored = window.localStorage.getItem('wezdeck-theme')
    return stored === 'light' || stored === 'dark' || stored === 'system'
      ? stored
      : 'system'
  })

  useEffect(() => {
    applyTheme(mode)
    window.localStorage.setItem('wezdeck-theme', mode)
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const onChange = () => mode === 'system' && applyTheme(mode)
    media.addEventListener('change', onChange)
    return () => media.removeEventListener('change', onChange)
  }, [mode])

  // The server renders 'system'; the stored mode (read above so the effect
  // never writes 'system' back) is exposed only after hydration, or every
  // load with a stored light/dark theme failed hydration (React #418) on the
  // mode labels.
  const hydrated = useSyncExternalStore(
    noopSubscribe,
    () => true,
    () => false,
  )

  return (
    <ThemeContext.Provider
      value={{ mode: hydrated ? mode : 'system', setMode }}
    >
      {children}
    </ThemeContext.Provider>
  )
}

const ThemeContext = createContext<{
  mode: ThemeMode
  setMode: (mode: ThemeMode) => void
} | null>(null)

export function useTheme() {
  const context = useContext(ThemeContext)
  if (!context) throw new Error('useTheme must be used within ThemeProvider')
  return context
}
