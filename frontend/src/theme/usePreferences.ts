import { createContext, useContext } from 'react'
import type {
  DashboardSectionId,
  SavedListDashboardSectionId,
  SavedListDisplayMode,
  UserPreferences,
} from './preferences'
import type { ThemeId } from './themes'

export interface PreferencesContextValue {
  preferences: UserPreferences
  effectiveTheme: ThemeId
  effectiveAppearance: 'light' | 'dark'
  sectionExpansion: Record<string, boolean>
  getSectionExpanded: (id: string, defaultExpanded: boolean) => boolean
  setSectionExpanded: (id: string, expanded: boolean) => void
  migratePantryLocations: (locations: ReadonlyArray<{ id: number; name: string }>) => void
  resetSectionExpansion: () => void
  updatePreferences: (patch: Partial<UserPreferences>) => void
  moveDashboardSection: (id: DashboardSectionId, direction: -1 | 1) => void
  toggleDashboardSection: (id: DashboardSectionId) => void
  addSavedListSection: (listId: string, mode?: SavedListDisplayMode) => void
  removeSavedListSection: (id: SavedListDashboardSectionId) => void
  setSavedListSectionMode: (id: SavedListDashboardSectionId, mode: SavedListDisplayMode) => void
  resetPreferences: () => void
}

export const PreferencesContext = createContext<PreferencesContextValue | null>(null)

export function usePreferences(): PreferencesContextValue {
  const ctx = useContext(PreferencesContext)
  if (!ctx) throw new Error('usePreferences must be used within PreferencesProvider')
  return ctx
}

export function useOptionalPreferences(): PreferencesContextValue | null {
  return useContext(PreferencesContext)
}
