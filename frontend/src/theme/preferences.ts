import { DEFAULT_THEME_ID, getTheme, isThemeId } from './themes.ts'
import type { ThemeId } from './themes.ts'

export type AppearanceMode = 'light' | 'dark' | 'system'
export type TextSize = 'standard' | 'large' | 'larger'
export type Density = 'comfortable' | 'compact'
export type LandingRoute = '#' | '#groceries' | '#inventory' | '#meals' | '#products'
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
  version: 1
  theme: ThemeId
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
  { id: 'week', visible: true },
  { id: 'lowstock', visible: true },
  { id: 'actions', visible: true },
]

export const DEFAULT_PREFERENCES: UserPreferences = {
  version: 1,
  theme: DEFAULT_THEME_ID,
  appearance: 'system',
  textSize: 'standard',
  density: 'comfortable',
  householdName: 'My Household',
  landingScreen: '#',
  dashboardSections: DEFAULT_DASHBOARD_SECTIONS,
}

const VALID_APPEARANCES: AppearanceMode[] = ['light', 'dark', 'system']
const VALID_TEXT_SIZES: TextSize[] = ['standard', 'large', 'larger']
const VALID_DENSITIES: Density[] = ['comfortable', 'compact']
const VALID_LANDINGS: LandingRoute[] = ['#', '#groceries', '#inventory', '#meals', '#products']
const VALID_SECTIONS: BuiltInDashboardSectionId[] = ['dinner', 'groceries', 'week', 'lowstock', 'actions']
const VALID_SAVED_LIST_MODES: SavedListDisplayMode[] = ['all', 'attention']

export function normalizeDashboardSections(input: unknown): DashboardSectionPref[] {
  const seen = new Set<string>()
  const result: DashboardSectionPref[] = []
  let savedListCount = 0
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
        if (savedListUuid && savedListCount < MAX_SAVED_LIST_DASHBOARD_SECTIONS) {
          const canonicalId = savedListSectionId(savedListUuid)
          if (!seen.has(canonicalId)) {
            seen.add(canonicalId)
            savedListCount += 1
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
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_PREFERENCES, dashboardSections: DEFAULT_DASHBOARD_SECTIONS.map(s => ({ ...s })) }
  const data = raw as Record<string, unknown>
  const name = typeof data.householdName === 'string' ? data.householdName.trim().slice(0, 60) : ''
  return {
    version: 1,
    theme: isThemeId(data.theme) ? data.theme : DEFAULT_PREFERENCES.theme,
    appearance: VALID_APPEARANCES.includes(data.appearance as AppearanceMode) ? (data.appearance as AppearanceMode) : DEFAULT_PREFERENCES.appearance,
    textSize: VALID_TEXT_SIZES.includes(data.textSize as TextSize) ? (data.textSize as TextSize) : DEFAULT_PREFERENCES.textSize,
    density: VALID_DENSITIES.includes(data.density as Density) ? (data.density as Density) : DEFAULT_PREFERENCES.density,
    householdName: name || DEFAULT_PREFERENCES.householdName,
    landingScreen: VALID_LANDINGS.includes(data.landingScreen as LandingRoute) ? (data.landingScreen as LandingRoute) : DEFAULT_PREFERENCES.landingScreen,
    dashboardSections: normalizeDashboardSections(data.dashboardSections),
  }
}

export function resolveEffectiveAppearance(theme: ThemeId, appearance: AppearanceMode, systemPrefersDark: boolean): 'light' | 'dark' {
  if (getTheme(theme).defaultDark) return 'dark'
  if (appearance === 'dark') return 'dark'
  if (appearance === 'light') return 'light'
  return systemPrefersDark ? 'dark' : 'light'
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
  const effective = resolveEffectiveAppearance(prefs.theme, prefs.appearance, systemPrefersDark)
  const root = document.documentElement
  root.dataset.theme = prefs.theme
  root.dataset.appearance = effective
  root.dataset.textSize = prefs.textSize
  root.dataset.density = prefs.density
  const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')
  if (meta) {
    const def = getTheme(prefs.theme)
    meta.content = effective === 'dark' ? def.themeColor.dark : def.themeColor.light
  }
}
