import {
  buildCustomTheme,
  CUSTOM_TOKEN_KEYS,
  DEFAULT_CUSTOM_COLORS,
  sanitizeCustomColors,
} from './colorContrast.ts'
import type { CustomThemeColors } from './colorContrast.ts'
import {
  DEFAULT_DARK_THEME_ID,
  DEFAULT_LIGHT_THEME_ID,
  DEFAULT_THEME_ID,
  getTheme,
  isThemeId,
  LEGACY_THEME_MAP,
  migrateThemeId,
} from './themes.ts'
import type { ThemeId } from './themes.ts'

export type AppearanceMode = 'light' | 'dark' | 'system'
export type TextSize = 'standard' | 'large' | 'larger'
export type Density = 'comfortable' | 'compact'
export type LandingRoute = '#' | '#groceries' | '#inventory' | '#meals' | '#recipes' | '#products'
export type BuiltInDashboardSectionId = 'dinner' | 'groceries' | 'week' | 'lowstock' | 'actions'
export type SavedListDashboardSectionId = `saved-list:${string}`
export type DashboardSectionId = BuiltInDashboardSectionId | SavedListDashboardSectionId
export type SavedListDisplayMode = 'all' | 'attention'

export const SAVED_LIST_SECTION_PREFIX = 'saved-list:'
export const MAX_SAVED_LIST_DASHBOARD_SECTIONS = 25

const SAVED_LIST_SECTION_RE =
  /^saved-list:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i

export interface DashboardSectionPref {
  id: DashboardSectionId
  visible: boolean
  mode?: SavedListDisplayMode
}

export function savedListSectionId(listId: string): SavedListDashboardSectionId {
  return `${SAVED_LIST_SECTION_PREFIX}${listId.toLowerCase()}`
}

export function parseSavedListSectionId(id: string): string | null {
  const match = SAVED_LIST_SECTION_RE.exec(id)
  return match ? match[1].toLowerCase() : null
}

export function isBuiltInDashboardSectionId(id: string): id is BuiltInDashboardSectionId {
  return VALID_SECTIONS.includes(id as BuiltInDashboardSectionId)
}

export interface UserPreferences {
  version: 2
  theme: ThemeId
  autoLightTheme: ThemeId
  autoDarkTheme: ThemeId
  customTheme: CustomThemeColors
  appearance: AppearanceMode
  textSize: TextSize
  density: Density
  householdName: string
  landingScreen: LandingRoute
  dashboardSections: DashboardSectionPref[]
}

export const STORAGE_KEY = 'pantrybox.preferences.v1'

export const DEFAULT_DASHBOARD_SECTIONS: DashboardSectionPref[] = [
  { id: 'dinner', visible: true },
  { id: 'groceries', visible: true },
  { id: 'lowstock', visible: true },
  { id: 'week', visible: true },
  { id: 'actions', visible: true },
]

export const DEFAULT_PREFERENCES: UserPreferences = {
  version: 2,
  theme: DEFAULT_THEME_ID,
  autoLightTheme: DEFAULT_LIGHT_THEME_ID,
  autoDarkTheme: DEFAULT_DARK_THEME_ID,
  customTheme: { ...DEFAULT_CUSTOM_COLORS },
  appearance: 'light',
  textSize: 'standard',
  density: 'comfortable',
  householdName: 'My Household',
  landingScreen: '#',
  dashboardSections: DEFAULT_DASHBOARD_SECTIONS,
}

const VALID_APPEARANCES: AppearanceMode[] = ['light', 'dark', 'system']
const VALID_TEXT_SIZES: TextSize[] = ['standard', 'large', 'larger']
const VALID_DENSITIES: Density[] = ['comfortable', 'compact']
const VALID_LANDINGS: LandingRoute[] = ['#', '#groceries', '#inventory', '#meals', '#recipes', '#products']
const VALID_SECTIONS: BuiltInDashboardSectionId[] = ['dinner', 'groceries', 'week', 'lowstock', 'actions']
const VALID_SAVED_LIST_MODES: SavedListDisplayMode[] = ['all', 'attention']

function migrateOptionalThemeId(value: unknown): ThemeId | null {
  if (isThemeId(value)) return value
  if (typeof value === 'string' && Object.hasOwn(LEGACY_THEME_MAP, value)) {
    return LEGACY_THEME_MAP[value]
  }
  return null
}

export function normalizeDashboardSections(input: unknown): DashboardSectionPref[] {
  const seen = new Set<string>()
  const result: DashboardSectionPref[] = []
  if (Array.isArray(input)) {
    for (const item of input) {
      if (item && typeof item === 'object' && 'id' in item) {
        const rawId = (item as { id: unknown }).id
        if (typeof rawId !== 'string') continue
        if (VALID_SECTIONS.includes(rawId as BuiltInDashboardSectionId) && !seen.has(rawId)) {
          seen.add(rawId)
          result.push({
            id: rawId as BuiltInDashboardSectionId,
            visible: Boolean((item as { visible?: unknown }).visible ?? true),
          })
          continue
        }
        const savedListUuid = parseSavedListSectionId(rawId)
        if (savedListUuid) {
          const canonicalId = savedListSectionId(savedListUuid)
          if (!seen.has(canonicalId)) {
            seen.add(canonicalId)
            const rawMode = (item as { mode?: unknown }).mode
            const mode: SavedListDisplayMode = VALID_SAVED_LIST_MODES.includes(rawMode as SavedListDisplayMode)
              ? (rawMode as SavedListDisplayMode)
              : 'all'
            result.push({
              id: canonicalId,
              visible: Boolean((item as { visible?: unknown }).visible ?? true),
              mode,
            })
          }
        }
      }
    }
  }
  for (const fallback of DEFAULT_DASHBOARD_SECTIONS) {
    if (!seen.has(fallback.id)) result.push({ ...fallback })
  }
  return result
}

export function normalizePreferences(raw: unknown): UserPreferences {
  if (!raw || typeof raw !== 'object') {
    return {
      ...DEFAULT_PREFERENCES,
      customTheme: { ...DEFAULT_CUSTOM_COLORS },
      dashboardSections: DEFAULT_DASHBOARD_SECTIONS.map(s => ({ ...s })),
    }
  }
  const data = raw as Record<string, unknown>
  const name = typeof data.householdName === 'string' ? data.householdName.trim().slice(0, 60) : ''
  const rawTheme = data.theme
  let theme = migrateThemeId(rawTheme)
  const appearance = VALID_APPEARANCES.includes(data.appearance as AppearanceMode)
    ? (data.appearance as AppearanceMode)
    : DEFAULT_PREFERENCES.appearance

  // Migrate v1 users who explicitly chose fixed dark appearance with a legacy light theme into Midnight.
  if (
    data.version === 1 &&
    (rawTheme === 'slate-cobalt' || rawTheme === 'graphite-copper') &&
    appearance === 'dark'
  ) {
    theme = 'midnight'
  }

  const customTheme = sanitizeCustomColors(data.customTheme)

  const explicitAutoLight = migrateOptionalThemeId(data.autoLightTheme)
  const explicitAutoDark = migrateOptionalThemeId(data.autoDarkTheme)

  const derivedAutoLight: ThemeId =
    theme !== 'custom' && !getTheme(theme).defaultDark ? theme : DEFAULT_LIGHT_THEME_ID
  const derivedAutoDark: ThemeId =
    theme !== 'custom' && getTheme(theme).defaultDark ? theme : DEFAULT_DARK_THEME_ID

  const autoLightTheme = explicitAutoLight ?? derivedAutoLight
  const autoDarkTheme = explicitAutoDark ?? derivedAutoDark

  return {
    version: 2,
    theme,
    autoLightTheme,
    autoDarkTheme,
    customTheme,
    appearance,
    textSize: VALID_TEXT_SIZES.includes(data.textSize as TextSize) ? (data.textSize as TextSize) : DEFAULT_PREFERENCES.textSize,
    density: VALID_DENSITIES.includes(data.density as Density) ? (data.density as Density) : DEFAULT_PREFERENCES.density,
    householdName: name || DEFAULT_PREFERENCES.householdName,
    landingScreen: VALID_LANDINGS.includes(data.landingScreen as LandingRoute) ? (data.landingScreen as LandingRoute) : DEFAULT_PREFERENCES.landingScreen,
    dashboardSections: normalizeDashboardSections(data.dashboardSections),
  }
}

export function resolveEffectiveTheme(
  prefs: Pick<UserPreferences, 'theme' | 'appearance' | 'autoLightTheme' | 'autoDarkTheme'>,
  systemPrefersDark = false,
): ThemeId {
  if (prefs.appearance === 'system') {
    return systemPrefersDark ? prefs.autoDarkTheme : prefs.autoLightTheme
  }
  return prefs.theme
}

export function resolveEffectiveAppearance(
  theme: ThemeId,
  appearance: AppearanceMode = 'light',
  systemPrefersDark = false,
  customTheme?: CustomThemeColors,
  autoLightTheme: ThemeId = DEFAULT_LIGHT_THEME_ID,
  autoDarkTheme: ThemeId = DEFAULT_DARK_THEME_ID,
): 'light' | 'dark' {
  const effectiveTheme =
    appearance === 'system'
      ? systemPrefersDark
        ? autoDarkTheme
        : autoLightTheme
      : theme

  if (effectiveTheme === 'custom') {
    return buildCustomTheme(customTheme ?? DEFAULT_CUSTOM_COLORS).isDark ? 'dark' : 'light'
  }
  return getTheme(effectiveTheme).defaultDark ? 'dark' : 'light'
}

export function loadPreferences(storage?: Pick<Storage, 'getItem'>): UserPreferences {
  try {
    const source = storage ?? (typeof window !== 'undefined' ? window.localStorage : undefined)
    const raw = source?.getItem(STORAGE_KEY)
    if (!raw) return normalizePreferences(null)
    return normalizePreferences(JSON.parse(raw))
  } catch {
    return normalizePreferences(null)
  }
}

export function savePreferences(prefs: UserPreferences, storage?: Pick<Storage, 'setItem'>): void {
  try {
    const target = storage ?? (typeof window !== 'undefined' ? window.localStorage : undefined)
    target?.setItem(STORAGE_KEY, JSON.stringify(prefs))
  } catch {
    // Ignore storage quota or private-mode failures cleanly.
  }
}

export function applyPreferencesToDocument(prefs: UserPreferences, systemPrefersDark: boolean): void {
  if (typeof document === 'undefined') return
  const effectiveTheme = resolveEffectiveTheme(prefs, systemPrefersDark)
  const effectiveAppearance = resolveEffectiveAppearance(
    prefs.theme,
    prefs.appearance,
    systemPrefersDark,
    prefs.customTheme,
    prefs.autoLightTheme,
    prefs.autoDarkTheme,
  )
  const root = document.documentElement
  root.dataset.theme = effectiveTheme
  root.dataset.appearance = effectiveAppearance
  root.dataset.textSize = prefs.textSize
  root.dataset.density = prefs.density

  let customBuilt: ReturnType<typeof buildCustomTheme> | null = null
  if (effectiveTheme === 'custom') {
    customBuilt = buildCustomTheme(prefs.customTheme)
    for (const key of CUSTOM_TOKEN_KEYS) {
      const value = customBuilt.tokens[key]
      if (value) root.style.setProperty(key, value)
    }
  } else {
    for (const key of CUSTOM_TOKEN_KEYS) {
      root.style.removeProperty(key)
    }
  }

  const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')
  if (meta) {
    meta.content =
      customBuilt
        ? customBuilt.tokens['--bg-canvas']
        : getTheme(effectiveTheme).themeColor
  }
}
