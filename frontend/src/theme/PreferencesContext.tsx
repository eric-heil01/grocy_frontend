import { useCallback, useEffect, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import {
  applyPreferencesToDocument,
  DEFAULT_DASHBOARD_SECTIONS,
  DEFAULT_PREFERENCES,
  loadPreferences,
  normalizePreferences,
  resolveEffectiveAppearance,
  savePreferences,
} from './preferences'
import type { DashboardSectionId, UserPreferences } from './preferences'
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
    media.addEventListener('change', onChange)
    return () => media.removeEventListener('change', onChange)
  }, [])

  useEffect(() => {
    applyPreferencesToDocument(preferences, systemDark)
    savePreferences(preferences)
  }, [preferences, systemDark])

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

  const resetPreferences = useCallback(() => {
    setPreferences({
      ...DEFAULT_PREFERENCES,
      dashboardSections: DEFAULT_DASHBOARD_SECTIONS.map(item => ({ ...item })),
    })
  }, [])

  const effectiveAppearance = resolveEffectiveAppearance(preferences.theme, preferences.appearance, systemDark)

  const value = useMemo(
    () => ({
      preferences,
      effectiveAppearance,
      updatePreferences,
      moveDashboardSection,
      toggleDashboardSection,
      resetPreferences,
    }),
    [preferences, effectiveAppearance, updatePreferences, moveDashboardSection, toggleDashboardSection, resetPreferences]
  )

  return <PreferencesContext.Provider value={value}>{children}</PreferencesContext.Provider>
}
