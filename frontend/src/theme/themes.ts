export type ThemeId = 'slate-cobalt' | 'graphite-copper' | 'midnight-pantry'

export interface ThemeDefinition {
  id: ThemeId
  name: string
  description: string
  modeBadge: 'LIGHT / AUTO DARK' | 'DARK'
  defaultDark: boolean
  swatches: {
    canvas: string
    accent: string
    border: string
    warn: string
    ink: string
  }
  themeColor: {
    light: string
    dark: string
  }
}

export const THEMES: ThemeDefinition[] = [
  {
    id: 'slate-cobalt',
    name: 'Slate & Cobalt',
    description: 'Cool light-slate, pure white panels, cobalt primary, and restrained amber alerts.',
    modeBadge: 'LIGHT / AUTO DARK',
    defaultDark: false,
    swatches: { canvas: '#edf1f5', accent: '#1d4ed8', border: '#1e293b', warn: '#c2410c', ink: '#0f172a' },
    themeColor: { light: '#edf1f5', dark: '#101318' },
  },
  {
    id: 'graphite-copper',
    name: 'Graphite & Copper',
    description: 'Neutral gray canvas, near-black structural borders, and burnt-orange copper accents.',
    modeBadge: 'LIGHT / AUTO DARK',
    defaultDark: false,
    swatches: { canvas: '#eceeef', accent: '#c2410c', border: '#181b1f', warn: '#1d4ed8', ink: '#121417' },
    themeColor: { light: '#eceeef', dark: '#131416' },
  },
  {
    id: 'midnight-pantry',
    name: 'Midnight Pantry',
    description: 'Layered dark charcoal surfaces with bright sky-blue and coral-amber accents.',
    modeBadge: 'DARK',
    defaultDark: true,
    swatches: { canvas: '#101318', accent: '#38bdf8', border: '#404c5e', warn: '#fb923c', ink: '#f1f5f9' },
    themeColor: { light: '#101318', dark: '#101318' },
  },
]

export const DEFAULT_THEME_ID: ThemeId = 'slate-cobalt'

export function isThemeId(value: unknown): value is ThemeId {
  return typeof value === 'string' && THEMES.some(theme => theme.id === value)
}

export function getTheme(id: ThemeId): ThemeDefinition {
  return THEMES.find(theme => theme.id === id) ?? THEMES[0]
}
