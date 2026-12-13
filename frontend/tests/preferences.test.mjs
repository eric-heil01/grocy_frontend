import assert from 'node:assert/strict'
import test from 'node:test'
import {
  DEFAULT_PREFERENCES,
  loadPreferences,
  normalizeDashboardSections,
  normalizePreferences,
  parseSavedListSectionId,
  resolveEffectiveAppearance,
  savedListSectionId,
  savePreferences,
  STORAGE_KEY,
} from '../src/theme/preferences.ts'
import { THEMES } from '../src/theme/themes.ts'

test('built-in themes include Slate & Cobalt, Graphite & Copper, and Midnight Pantry', () => {
  assert.deepEqual(
    THEMES.map(theme => theme.id),
    ['slate-cobalt', 'graphite-copper', 'midnight-pantry']
  )
})

test('normalizePreferences falls back safely on invalid or partial input', () => {
  const normalized = normalizePreferences({
    theme: 'unknown-theme',
    appearance: 'neon',
    textSize: 'huge',
    density: 'micro',
    householdName: '   ',
    landingScreen: '#invalid',
    dashboardSections: [{ id: 'groceries', visible: false }, { id: 'bogus', visible: true }],
  })
  assert.equal(normalized.theme, DEFAULT_PREFERENCES.theme)
  assert.equal(normalized.appearance, DEFAULT_PREFERENCES.appearance)
  assert.equal(normalized.textSize, DEFAULT_PREFERENCES.textSize)
  assert.equal(normalized.density, DEFAULT_PREFERENCES.density)
  assert.equal(normalized.householdName, DEFAULT_PREFERENCES.householdName)
  assert.equal(normalized.landingScreen, '#')
  assert.equal(normalized.dashboardSections[0].id, 'groceries')
  assert.equal(normalized.dashboardSections[0].visible, false)
  assert.equal(normalized.dashboardSections.length, DEFAULT_PREFERENCES.dashboardSections.length)
})

test('normalizeDashboardSections deduplicates and preserves missing default sections', () => {
  const sections = normalizeDashboardSections([
    { id: 'lowstock', visible: true },
    { id: 'lowstock', visible: false },
    { id: 'dinner', visible: false },
  ])
  assert.deepEqual(
    sections.map(item => item.id),
    ['lowstock', 'dinner', 'groceries', 'week', 'actions']
  )
  assert.equal(sections[0].visible, true)
  assert.equal(sections[1].visible, false)
})

test('resolveEffectiveAppearance pairs Slate & Cobalt with dark mode and keeps Midnight Pantry dark', () => {
  assert.equal(resolveEffectiveAppearance('slate-cobalt', 'light', true), 'light')
  assert.equal(resolveEffectiveAppearance('slate-cobalt', 'dark', false), 'dark')
  assert.equal(resolveEffectiveAppearance('slate-cobalt', 'system', true), 'dark')
  assert.equal(resolveEffectiveAppearance('slate-cobalt', 'system', false), 'light')
  assert.equal(resolveEffectiveAppearance('midnight-pantry', 'light', false), 'dark')
})

test('loadPreferences and savePreferences round-trip safely through storage without failing on bad JSON', () => {
  const store = new Map()
  const mockStorage = {
    getItem: key => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, value),
  }
  const custom = normalizePreferences({
    theme: 'graphite-copper',
    appearance: 'dark',
    textSize: 'large',
    density: 'compact',
    householdName: 'The Heil Kitchen',
    landingScreen: '#groceries',
  })
  savePreferences(custom, mockStorage)
  assert.deepEqual(loadPreferences(mockStorage), custom)

  store.set(STORAGE_KEY, '{not-valid-json')
  assert.deepEqual(loadPreferences(mockStorage), DEFAULT_PREFERENCES)
})

test('normalizeDashboardSections supports saved-list:<uuid> sections while keeping them disabled by default', () => {
  const listA = '11111111-2222-4333-8444-555555555555'
  const listB = '22222222-3333-4444-8555-666666666666'
  assert.equal(DEFAULT_PREFERENCES.dashboardSections.some(s => parseSavedListSectionId(s.id) !== null), false)

  const sections = normalizeDashboardSections([
    { id: 'dinner', visible: true },
    { id: savedListSectionId(listA), visible: true, mode: 'attention' },
    { id: `saved-list:${listA.toUpperCase()}`, visible: false, mode: 'all' }, // duplicate
    { id: savedListSectionId(listB), visible: true, mode: 'invalid-mode' },
    { id: 'saved-list:not-a-uuid', visible: true, mode: 'all' },
  ])

  const savedEntries = sections.filter(s => parseSavedListSectionId(s.id) !== null)
  assert.deepEqual(savedEntries, [
    { id: `saved-list:${listA}`, visible: true, mode: 'attention' },
    { id: `saved-list:${listB}`, visible: true, mode: 'all' },
  ])

  // Over-limit stored configurations are preserved (never silently discarded) so UI can warn the user.
  const twentySix = Array.from({ length: 26 }, (_, idx) => ({
    id: `saved-list:00000000-0000-4000-8000-${String(idx + 1).padStart(12, '0')}`,
    visible: true,
    mode: 'all',
  }))
  const normalizedOver = normalizeDashboardSections(twentySix)
  assert.equal(normalizedOver.filter(s => parseSavedListSectionId(s.id) !== null).length, 26)
})
