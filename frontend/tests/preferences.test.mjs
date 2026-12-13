import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildCustomTheme,
  contrastRatio,
  DEFAULT_CUSTOM_COLORS,
  normalizeHex,
  sanitizeCustomColors,
} from '../src/theme/colorContrast.ts'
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
import { DEFAULT_THEME_ID, migrateThemeId, THEMES } from '../src/theme/themes.ts'

test('built-in themes include Everyday (default), Family Planner, Cookbook, Blush, and Midnight', () => {
  assert.equal(DEFAULT_THEME_ID, 'everyday')
  assert.deepEqual(
    THEMES.map(theme => theme.id),
    ['everyday', 'family-planner', 'cookbook', 'blush', 'midnight'],
  )
})

test('all five built-in themes meet WCAG 2.2 AA contrast targets', () => {
  for (const theme of THEMES) {
    const { background, surface, primary, text } = theme.swatches
    assert.ok(
      contrastRatio(text, surface) >= 4.5,
      `${theme.id} text on surface contrast ${contrastRatio(text, surface).toFixed(2)} < 4.5`,
    )
    assert.ok(
      contrastRatio(text, background) >= 4.5,
      `${theme.id} text on background contrast ${contrastRatio(text, background).toFixed(2)} < 4.5`,
    )
    const buttonInk = theme.defaultDark ? '#0F172A' : '#FFFFFF'
    assert.ok(
      contrastRatio(buttonInk, primary) >= 4.5,
      `${theme.id} button label on primary contrast ${contrastRatio(buttonInk, primary).toFixed(2)} < 4.5`,
    )
  }
})

test('legacy theme preferences migrate cleanly without losing other user settings', () => {
  assert.equal(migrateThemeId('slate-cobalt'), 'everyday')
  assert.equal(migrateThemeId('graphite-copper'), 'cookbook')
  assert.equal(migrateThemeId('midnight-pantry'), 'midnight')

  const migratedDark = normalizePreferences({
    version: 1,
    theme: 'slate-cobalt',
    appearance: 'dark',
    textSize: 'large',
    householdName: 'Heil Home',
  })
  assert.equal(migratedDark.theme, 'midnight')
  assert.equal(migratedDark.textSize, 'large')
  assert.equal(migratedDark.householdName, 'Heil Home')

  const migratedLight = normalizePreferences({
    version: 1,
    theme: 'graphite-copper',
    appearance: 'light',
  })
  assert.equal(migratedLight.theme, 'cookbook')
})

test('normalizePreferences falls back safely on invalid or partial input', () => {
  const normalized = normalizePreferences({
    theme: 'unknown-theme',
    appearance: 'neon',
    textSize: 'huge',
    density: 'micro',
    householdName: '   ',
    landingScreen: '#invalid',
    customTheme: { accent: 'not-a-hex', background: '#123', surface: null },
    dashboardSections: [{ id: 'groceries', visible: false }, { id: 'bogus', visible: true }],
  })
  assert.equal(normalized.theme, 'everyday')
  assert.equal(normalized.textSize, DEFAULT_PREFERENCES.textSize)
  assert.equal(normalized.density, DEFAULT_PREFERENCES.density)
  assert.equal(normalized.householdName, DEFAULT_PREFERENCES.householdName)
  assert.equal(normalized.landingScreen, '#')
  assert.deepEqual(normalized.customTheme, DEFAULT_CUSTOM_COLORS)
  assert.equal(normalized.dashboardSections[0].id, 'groceries')
  assert.equal(normalized.dashboardSections[0].visible, false)
  assert.equal(normalized.dashboardSections.length, DEFAULT_PREFERENCES.dashboardSections.length)
})

test('custom theme builder validates hex values, derives readable text, and enforces WCAG AA contrast', () => {
  assert.equal(normalizeHex('#315c95'), '#315C95')
  assert.equal(normalizeHex('315c95'), null)
  assert.deepEqual(sanitizeCustomColors({ accent: 'bad', background: '#FAF6F2', surface: '#FFFFFF' }), {
    accent: DEFAULT_CUSTOM_COLORS.accent,
    background: '#FAF6F2',
    surface: '#FFFFFF',
  })

  // Low-contrast yellow accent on white surface should be adjusted automatically
  const lowContrast = buildCustomTheme({
    accent: '#FACC15',
    background: '#FFFFFF',
    surface: '#FFFFFF',
  })
  assert.ok(lowContrast.warnings.length > 0)
  assert.ok(contrastRatio(lowContrast.tokens['--ink'], lowContrast.tokens['--bg-surface']) >= 4.5)
  assert.ok(contrastRatio(lowContrast.tokens['--ink-muted'], lowContrast.tokens['--bg-surface']) >= 4.5)
  assert.ok(contrastRatio(lowContrast.tokens['--accent-ink'], lowContrast.tokens['--accent']) >= 4.5)
  assert.ok(contrastRatio(lowContrast.tokens['--focus-ring'], lowContrast.tokens['--bg-surface']) >= 3.0)

  // Dark custom surface automatically derives light readable text
  const darkCustom = buildCustomTheme({
    accent: '#60A5FA',
    background: '#0F172A',
    surface: '#1E293B',
  })
  assert.equal(darkCustom.isDark, true)
  assert.ok(contrastRatio(darkCustom.tokens['--ink'], darkCustom.tokens['--bg-surface']) >= 4.5)
  assert.ok(contrastRatio(darkCustom.tokens['--accent-ink'], darkCustom.tokens['--accent']) >= 4.5)
})

test('normalizeDashboardSections deduplicates and preserves missing default sections', () => {
  const sections = normalizeDashboardSections([
    { id: 'lowstock', visible: true },
    { id: 'lowstock', visible: false },
    { id: 'dinner', visible: false },
  ])
  assert.deepEqual(
    sections.map(item => item.id),
    ['lowstock', 'dinner', 'groceries', 'week', 'actions'],
  )
  assert.equal(sections[0].visible, true)
  assert.equal(sections[1].visible, false)
})

test('resolveEffectiveAppearance resolves light, dark, and custom themes accurately', () => {
  assert.equal(resolveEffectiveAppearance('everyday'), 'light')
  assert.equal(resolveEffectiveAppearance('family-planner'), 'light')
  assert.equal(resolveEffectiveAppearance('cookbook'), 'light')
  assert.equal(resolveEffectiveAppearance('blush'), 'light')
  assert.equal(resolveEffectiveAppearance('midnight'), 'dark')
  assert.equal(
    resolveEffectiveAppearance('custom', 'light', false, {
      accent: '#90B9F4',
      background: '#141922',
      surface: '#222A36',
    }),
    'dark',
  )
})

test('loadPreferences and savePreferences round-trip safely through storage without failing on bad JSON', () => {
  const store = new Map()
  const mockStorage = {
    getItem: key => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, value),
  }
  const custom = normalizePreferences({
    theme: 'custom',
    customTheme: { accent: '#2563EB', background: '#F8FAFC', surface: '#FFFFFF' },
    textSize: 'large',
    density: 'compact',
    householdName: 'The Heil Kitchen',
    landingScreen: '#recipes',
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
    { id: `saved-list:${listA.toUpperCase()}`, visible: false, mode: 'all' },
    { id: savedListSectionId(listB), visible: true, mode: 'invalid-mode' },
    { id: 'saved-list:not-a-uuid', visible: true, mode: 'all' },
  ])

  const savedEntries = sections.filter(s => parseSavedListSectionId(s.id) !== null)
  assert.deepEqual(savedEntries, [
    { id: `saved-list:${listA}`, visible: true, mode: 'attention' },
    { id: `saved-list:${listB}`, visible: true, mode: 'all' },
  ])

  const twentySix = Array.from({ length: 26 }, (_, idx) => ({
    id: `saved-list:00000000-0000-4000-8000-${String(idx + 1).padStart(12, '0')}`,
    visible: true,
    mode: 'all',
  }))
  const normalizedOver = normalizeDashboardSections(twentySix)
  assert.equal(normalizedOver.filter(s => parseSavedListSectionId(s.id) !== null).length, 26)
})
