import { createContext, useContext } from 'react'

export type ThemeMode = 'light' | 'dark'

const storageKey = 'x2.theme'

export function initialTheme(): ThemeMode {
  try {
    const stored = window.localStorage.getItem(storageKey)
    if (stored === 'light' || stored === 'dark') return stored
  } catch {
    // Storage can be unavailable; fall back to the system preference.
  }
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

export function storeTheme(mode: ThemeMode) {
  try {
    window.localStorage.setItem(storageKey, mode)
  } catch {
    // The choice only lasts for this page when storage is unavailable.
  }
}

export const ThemeContext = createContext<{
  mode: ThemeMode
  setMode: (mode: ThemeMode) => void
}>({ mode: 'light', setMode: () => undefined })

export const useTheme = () => useContext(ThemeContext)

// Dialog widths: form for a few fields, wide for long text or multi-select.
export const dialogWidth = { form: 480, wide: 640, editor: 1160 } as const
