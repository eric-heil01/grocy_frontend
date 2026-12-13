import { useCallback, useEffect, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import {
  applyPreferencesToDocument,
  DEFAULT_DASHBOARD_SECTIONS,
  DEFAULT_PREFERENCES,
  loadPreferences,
  MAX_SAVED_LIST_DASHBOARD_SECTIONS,
  normalizePreferences,
  parseSavedListSectionId,
  resolveEffectiveAppearance,
  resolveEffectiveTheme,
  savedListSectionId,
  savePreferences,
} from './preferences'
import type {
  DashboardSectionId,
  SavedListDashboardSectionId,
  SavedListDisplayMode,
  UserPreferences,
} from './preferences'
import { PreferencesContext } from './usePreferences'

function getSystemPrefersDark(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-color-scheme: dark)').matches
    : false
}

export function PreferencesProvider({ children }: { children: ReactNode }) {
  const [preferences, setPreferences] = useState<UserPreferences>(() => loadPreferences())
  const [systemDark, setSystemDark] = useState<boolean>(getSystemPrefersDark)

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const onChange = (event: MediaQueryListEvent) => setSystemDark(event.matches)
    if (typeof media.addEventListener === 'function') {
      media.addEventListener('change', onChange)
      return () => media.removeEventListener('change', onChange)
    }
    media.addListener(onChange)
    return () => media.removeListener(onChange)
  }, [])

  useEffect(() => {
    applyPreferencesToDocument(preferences, systemDark)
  }, [preferences, systemDark])

  useEffect(() => {
    savePreferences(preferences)
  }, [preferences])

  const updatePreferences = useCallback((patch: Partial<UserPreferences>) => {
    setPreferences(previous => normalizePreferences({ ...previous, ...patch }))
  }, [])

  const moveDashboardSection = useCallback((id: DashboardSectionId, direction: -1 | 1) => {
    setPreferences(previous => {
      const list = [...previous.dashboardSections]
      const index = list.findIndex(item => item.id === id)
      const target = index + direction
      if (index < 0 || target < 0 || target >= list.length) return previous
      ;[list[index], list[target]] = [list[target], list[index]]
      return { ...previous, dashboardSections: list }
    })
  }, [])

  const toggleDashboardSection = useCallback((id: DashboardSectionId) => {
    setPreferences(previous => ({
      ...previous,
      dashboardSections: previous.dashboardSections.map(item =>
        item.id === id ? { ...item, visible: !item.visible } : item
      ),
    }))
  }, [])

  const addSavedListSection = useCallback((listId: string, mode: SavedListDisplayMode = 'all') => {
    const canonicalId = savedListSectionId(listId)
    if (!parseSavedListSectionId(canonicalId)) return
    setPreferences(previous => {
      const existingSaved = previous.dashboardSections.filter(
        item => parseSavedListSectionId(item.id) !== null,
      )
      if (existingSaved.some(item => item.id === canonicalId)) return previous
      if (existingSaved.length >= MAX_SAVED_LIST_DASHBOARD_SECTIONS) return previous
      return {
        ...previous,
        dashboardSections: [
          ...previous.dashboardSections,
          { id: canonicalId, visible: true, mode },
        ],
      }
    })
  }, [])

  const removeSavedListSection = useCallback((id: SavedListDashboardSectionId) => {
    if (!parseSavedListSectionId(id)) return
    setPreferences(previous => ({
      ...previous,
      dashboardSections: previous.dashboardSections.filter(item => item.id !== id),
    }))
  }, [])

  const setSavedListSectionMode = useCallback(
    (id: SavedListDashboardSectionId, mode: SavedListDisplayMode) => {
      if (!parseSavedListSectionId(id)) return
      setPreferences(previous => ({
        ...previous,
        dashboardSections: previous.dashboardSections.map(item =>
          item.id === id ? { ...item, mode } : item
        ),
      }))
    },
    [],
  )

  const resetPreferences = useCallback(() => {
    setPreferences({
      ...DEFAULT_PREFERENCES,
      customTheme: { ...DEFAULT_PREFERENCES.customTheme },
      dashboardSections: DEFAULT_DASHBOARD_SECTIONS.map(item => ({ ...item })),
    })
  }, [])

  const effectiveTheme = resolveEffectiveTheme(preferences, systemDark)
  const effectiveAppearance = resolveEffectiveAppearance(
    preferences.theme,
    preferences.appearance,
    systemDark,
    preferences.customTheme,
    preferences.autoLightTheme,
    preferences.autoDarkTheme,
  )

  const value = useMemo(
    () => ({
      preferences,
      effectiveTheme,
      effectiveAppearance,
      updatePreferences,
      moveDashboardSection,
      toggleDashboardSection,
      addSavedListSection,
      removeSavedListSection,
      setSavedListSectionMode,
      resetPreferences,
    }),
    [
      preferences,
      effectiveTheme,
      effectiveAppearance,
      updatePreferences,
      moveDashboardSection,
      toggleDashboardSection,
      addSavedListSection,
      removeSavedListSection,
      setSavedListSectionMode,
      resetPreferences,
    ]
  )

  return <PreferencesContext.Provider value={value}>{children}</PreferencesContext.Provider>
}
