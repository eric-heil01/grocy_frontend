export type BuiltInThemeId = 'everyday' | 'family-planner' | 'cookbook' | 'blush' | 'midnight'
export type ThemeId = BuiltInThemeId | 'custom'

export interface ThemeDefinition {
  id: BuiltInThemeId
  name: string
  description: string
  modeBadge: 'Light' | 'Dark'
  defaultDark: boolean
  swatches: {
    background: string
    surface: string
    primary: string
    text: string
    accent: string
  }
  themeColor: string
}

export const THEMES: ThemeDefinition[] = [
  {
    id: 'everyday',
    name: 'Everyday',
    description: 'Calm, airy blue-slate canvas with crisp white cards and clear navy text.',
    modeBadge: 'Light',
    defaultDark: false,
    swatches: {
      background: '#F5F7FA',
      surface: '#FFFFFF',
      primary: '#315C95',
      text: '#26374D',
      accent: '#DCE8F6',
    },
    themeColor: '#F5F7FA',
  },
  {
    id: 'family-planner',
    name: 'Family Planner',
    description: 'Soft lavender paper backdrop with approachable plum accents.',
    modeBadge: 'Light',
    defaultDark: false,
    swatches: {
      background: '#F5F2FA',
      surface: '#FFFFFF',
      primary: '#7564A5',
      text: '#3C344A',
      accent: '#E8DFF6',
    },
    themeColor: '#F5F2FA',
  },
  {
    id: 'cookbook',
    name: 'Cookbook',
    description: 'Warm parchment background with terracotta highlights and charcoal ink.',
    modeBadge: 'Light',
    defaultDark: false,
    swatches: {
      background: '#FAF6F2',
      surface: '#FFFFFF',
      primary: '#A24E34',
      text: '#37332F',
      accent: '#F2DCD0',
    },
    themeColor: '#FAF6F2',
  },
  {
    id: 'blush',
    name: 'Blush',
    description: 'Gentle rose-tinted canvas with berry primary actions and deep plum text.',
    modeBadge: 'Light',
    defaultDark: false,
    swatches: {
      background: '#FFF3F7',
      surface: '#FFFFFF',
      primary: '#B43E72',
      text: '#482838',
      accent: '#F8D8E7',
    },
    themeColor: '#FFF3F7',
  },
  {
    id: 'midnight',
    name: 'Midnight',
    description: 'Comfortable low-glare dark mode with soft sky-blue highlights.',
    modeBadge: 'Dark',
    defaultDark: true,
    swatches: {
      background: '#141922',
      surface: '#222A36',
      primary: '#90B9F4',
      text: '#EDF2F9',
      accent: '#33445C',
    },
    themeColor: '#141922',
  },
]

export const DEFAULT_THEME_ID: BuiltInThemeId = 'everyday'

export const LEGACY_THEME_MAP: Record<string, BuiltInThemeId> = {
  'slate-cobalt': 'everyday',
  'graphite-copper': 'cookbook',
  'midnight-pantry': 'midnight',
}

export function isBuiltInThemeId(value: unknown): value is BuiltInThemeId {
  return typeof value === 'string' && THEMES.some(theme => theme.id === value)
}

export function isThemeId(value: unknown): value is ThemeId {
  return value === 'custom' || isBuiltInThemeId(value)
}

export function migrateThemeId(value: unknown): ThemeId {
  if (isThemeId(value)) return value
  if (typeof value === 'string' && Object.hasOwn(LEGACY_THEME_MAP, value)) {
    return LEGACY_THEME_MAP[value]
  }
  return DEFAULT_THEME_ID
}

export function getTheme(id: ThemeId): ThemeDefinition {
  if (id === 'custom') return THEMES[0]
  return THEMES.find(theme => theme.id === id) ?? THEMES[0]
}
