import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  buildCustomTheme,
  contrastRatio,
  DEFAULT_CUSTOM_COLORS,
  ensureContrast,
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
  resolveEffectiveTheme,
  savedListSectionId,
  savePreferences,
  STORAGE_KEY,
} from '../src/theme/preferences.ts'
import { DEFAULT_THEME_ID, migrateThemeId, THEMES } from '../src/theme/themes.ts'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const THEMES_DIR = path.resolve(__dirname, '../src/styles/themes')

function parseThemeCss(themeId) {
  const css = fs.readFileSync(path.join(THEMES_DIR, `${themeId}.css`), 'utf8')
  const tokens = {}
  for (const match of css.matchAll(/(--[\w-]+):\s*(#[0-9a-fA-F]{6})\s*;/g)) {
    tokens[match[1]] = match[2].toUpperCase()
  }
  return { css, tokens }
}

function assertCustomThemeContrast(label, result) {
  const t = result.tokens
  const textPairs = [
    ['--ink on --bg-surface', t['--ink'], t['--bg-surface']],
    ['--ink on --bg-canvas', t['--ink'], t['--bg-canvas']],
    ['--ink on --bg-subtle', t['--ink'], t['--bg-subtle']],
    ['--ink on --bg-bar', t['--ink'], t['--bg-bar']],
    ['--ink-muted on --bg-surface', t['--ink-muted'], t['--bg-surface']],
    ['--ink-muted on --bg-canvas', t['--ink-muted'], t['--bg-canvas']],
    ['--accent-ink on --accent', t['--accent-ink'], t['--accent']],
    ['--accent-ink on --accent-hover', t['--accent-ink'], t['--accent-hover']],
    ['--accent-soft-ink on --accent-soft', t['--accent-soft-ink'], t['--accent-soft']],
    ['--bar-featured-ink on --bar-featured-bg', t['--bar-featured-ink'], t['--bar-featured-bg']],
    ['--bar-alert-ink on --bar-alert-bg', t['--bar-alert-ink'], t['--bar-alert-bg']],
  ]
  for (const [pair, fg, bg] of textPairs) {
    const ratio = contrastRatio(fg, bg)
    assert.ok(
      ratio >= 4.5,
      `${label}: ${pair} (${fg} on ${bg}) contrast ${ratio.toFixed(2)} < 4.5`,
    )
  }

  const uiPairs = [
    ['--accent on --bg-surface', t['--accent'], t['--bg-surface']],
    ['--accent on --bg-canvas', t['--accent'], t['--bg-canvas']],
    ['--accent-hover on --bg-surface', t['--accent-hover'], t['--bg-surface']],
    ['--border-strong on --bg-surface', t['--border-strong'], t['--bg-surface']],
    ['--border-strong on --bg-canvas', t['--border-strong'], t['--bg-canvas']],
    ['--focus-ring on --bg-surface', t['--focus-ring'], t['--bg-surface']],
    ['--focus-ring on --bg-canvas', t['--focus-ring'], t['--bg-canvas']],
    ['--focus-ring on --accent-soft', t['--focus-ring'], t['--accent-soft']],
  ]
  for (const [pair, fg, bg] of uiPairs) {
    const ratio = contrastRatio(fg, bg)
    assert.ok(
      ratio >= 3.0,
      `${label}: ${pair} (${fg} on ${bg}) contrast ${ratio.toFixed(2)} < 3.0`,
    )
  }
}

test('built-in themes include Everyday (default), Family Planner, Cookbook, Blush, and Midnight', () => {
  assert.equal(DEFAULT_THEME_ID, 'everyday')
  assert.deepEqual(
    THEMES.map(theme => theme.id),
    ['everyday', 'family-planner', 'cookbook', 'blush', 'midnight'],
  )
})

test('all five built-in theme CSS files expose preview selectors, match metadata, and meet WCAG 2.2 AA contrast', () => {
  for (const theme of THEMES) {
    const { css, tokens } = parseThemeCss(theme.id)
    assert.ok(
      css.includes(`:root[data-theme="${theme.id}"]`),
      `${theme.id}.css missing :root[data-theme="${theme.id}"]`,
    )
    assert.ok(
      css.includes(`[data-theme-preview="${theme.id}"]`),
      `${theme.id}.css missing [data-theme-preview="${theme.id}"]`,
    )
    assert.equal(
      theme.themeColor.toUpperCase(),
      tokens['--bg-canvas'],
      `${theme.id} themeColor metadata must match applied CSS --bg-canvas`,
    )

    const textChecks = [
      ['--ink on --bg-canvas', tokens['--ink'], tokens['--bg-canvas']],
      ['--ink on --bg-surface', tokens['--ink'], tokens['--bg-surface']],
      ['--ink-muted on --bg-canvas', tokens['--ink-muted'], tokens['--bg-canvas']],
      ['--ink-muted on --bg-surface', tokens['--ink-muted'], tokens['--bg-surface']],
      ['--accent-ink on --accent', tokens['--accent-ink'], tokens['--accent']],
      ['--accent-ink on --accent-hover', tokens['--accent-ink'], tokens['--accent-hover']],
      ['--accent-soft-ink on --accent-soft', tokens['--accent-soft-ink'], tokens['--accent-soft']],
      ['--nav-active-ink on --nav-active-bg', tokens['--nav-active-ink'], tokens['--nav-active-bg']],
      ['--bar-featured-ink on --bar-featured-bg', tokens['--bar-featured-ink'], tokens['--bar-featured-bg']],
      ['--bar-alert-ink on --bar-alert-bg', tokens['--bar-alert-ink'], tokens['--bar-alert-bg']],
      ['--status-ok on --status-ok-bg', tokens['--status-ok'], tokens['--status-ok-bg']],
      ['--status-warn on --status-warn-bg', tokens['--status-warn'], tokens['--status-warn-bg']],
      ['--status-danger on --status-danger-bg', tokens['--status-danger'], tokens['--status-danger-bg']],
      ['--status-info on --status-info-bg', tokens['--status-info'], tokens['--status-info-bg']],
    ]
    for (const [label, fg, bg] of textChecks) {
      const ratio = contrastRatio(fg, bg)
      assert.ok(ratio >= 4.5, `${theme.id} ${label} (${fg} on ${bg}) contrast ${ratio.toFixed(2)} < 4.5`)
    }

    const uiChecks = [
      ['--accent on --bg-surface', tokens['--accent'], tokens['--bg-surface']],
      ['--border-strong on --bg-surface', tokens['--border-strong'], tokens['--bg-surface']],
      ['--border-strong on --bg-canvas', tokens['--border-strong'], tokens['--bg-canvas']],
      ['--focus-ring on --bg-surface', tokens['--focus-ring'], tokens['--bg-surface']],
      ['--focus-ring on --bg-canvas', tokens['--focus-ring'], tokens['--bg-canvas']],
    ]
    for (const [label, fg, bg] of uiChecks) {
      const ratio = contrastRatio(fg, bg)
      assert.ok(ratio >= 3.0, `${theme.id} ${label} (${fg} on ${bg}) contrast ${ratio.toFixed(2)} < 3.0`)
    }
  }
})

test('ensureContrast evaluates both light and dark poles and never silently claims failure as success', () => {
  // White on #808080 is ~3.95:1 (< 4.5), so ensureContrast must switch to the dark pole and satisfy >= 4.5:1.
  const midGray = ensureContrast('#FFFFFF', ['#808080'], 4.5, true)
  assert.equal(midGray.met, true)
  assert.ok(midGray.ratio >= 4.5, `Expected >= 4.5 on #808080, got ${midGray.ratio.toFixed(2)}`)
  assert.ok(contrastRatio(midGray.color, '#808080') >= 4.5)

  // Mathematically impossible simultaneous constraint (#333333 + #CCCCCC at 4.5:1) reports met: false honestly.
  const impossible = ensureContrast('#808080', ['#333333', '#CCCCCC'], 4.5, true)
  assert.equal(impossible.met, false)
  assert.ok(impossible.ratio < 4.5)
})

test('custom theme builder guarantees WCAG 2.2 AA contrast on medium gray, extreme colors, polarity conflicts, and low-contrast accents', () => {
  assert.equal(normalizeHex('#315c95'), '#315C95')
  assert.equal(normalizeHex('315c95'), null)
  assert.deepEqual(sanitizeCustomColors({ accent: 'bad', background: '#FAF6F2', surface: '#FFFFFF' }), {
    accent: DEFAULT_CUSTOM_COLORS.accent,
    background: '#FAF6F2',
    surface: '#FFFFFF',
  })

  const scenarios = [
    {
      name: 'medium gray #808080 reproduction',
      colors: { accent: '#808080', background: '#808080', surface: '#808080' },
      expectWarnings: true,
    },
    {
      name: 'medium-light gray #909090',
      colors: { accent: '#909090', background: '#909090', surface: '#909090' },
      expectWarnings: true,
    },
    {
      name: 'all white extreme',
      colors: { accent: '#FFFFFF', background: '#FFFFFF', surface: '#FFFFFF' },
      expectWarnings: true,
    },
    {
      name: 'all black extreme',
      colors: { accent: '#000000', background: '#000000', surface: '#000000' },
      expectWarnings: true,
    },
    {
      name: 'conflicting light background + dark surface',
      colors: { accent: '#FACC15', background: '#FFFFFF', surface: '#111827' },
      expectWarnings: true,
    },
    {
      name: 'conflicting dark background + light surface',
      colors: { accent: '#1E293B', background: '#0F172A', surface: '#FFFFFF' },
      expectWarnings: true,
    },
    {
      name: 'low-contrast yellow accent on white',
      colors: { accent: '#FACC15', background: '#FFFFFF', surface: '#FFFFFF' },
      expectWarnings: true,
    },
    {
      name: 'low-contrast navy accent on dark slate',
      colors: { accent: '#1E3A8A', background: '#0F172A', surface: '#1E293B' },
      expectWarnings: true,
    },
    {
      name: 'neon green on mid-gray conflict',
      colors: { accent: '#00FF00', background: '#777777', surface: '#888888' },
      expectWarnings: true,
    },
    {
      name: 'well-contrasted dark custom theme',
      colors: { accent: '#60A5FA', background: '#0F172A', surface: '#1E293B' },
      expectWarnings: false,
    },
  ]

  for (const scenario of scenarios) {
    const built = buildCustomTheme(scenario.colors)
    assertCustomThemeContrast(scenario.name, built)
    if (scenario.expectWarnings) {
      assert.ok(built.warnings.length > 0, `${scenario.name}: expected contrast adjustment warning`)
    }
  }
})

test('legacy theme and system appearance preferences migrate cleanly without losing household or layout settings', () => {
  assert.equal(migrateThemeId('slate-cobalt'), 'everyday')
  assert.equal(migrateThemeId('graphite-copper'), 'cookbook')
  assert.equal(migrateThemeId('midnight-pantry'), 'midnight')

  const listSection = savedListSectionId('11111111-2222-4333-8444-555555555555')

  // v1 system appearance with legacy light theme preserves automatic mode & inherits preferred light theme
  const migratedSystem = normalizePreferences({
    version: 1,
    theme: 'graphite-copper',
    appearance: 'system',
    textSize: 'large',
    density: 'compact',
    householdName: 'Heil Home',
    landingScreen: '#meals',
    dashboardSections: [
      { id: 'dinner', visible: false },
      { id: listSection, visible: true, mode: 'attention' },
    ],
  })
  assert.equal(migratedSystem.appearance, 'system')
  assert.equal(migratedSystem.autoLightTheme, 'cookbook')
  assert.equal(migratedSystem.autoDarkTheme, 'midnight')
  assert.equal(migratedSystem.textSize, 'large')
  assert.equal(migratedSystem.density, 'compact')
  assert.equal(migratedSystem.householdName, 'Heil Home')
  assert.equal(migratedSystem.landingScreen, '#meals')
  assert.equal(migratedSystem.dashboardSections[0].visible, false)
  assert.deepEqual(migratedSystem.dashboardSections[1], {
    id: listSection,
    visible: true,
    mode: 'attention',
  })

  // v1 explicit dark appearance with legacy light theme migrates to fixed Midnight
  const migratedDark = normalizePreferences({
    version: 1,
    theme: 'slate-cobalt',
    appearance: 'dark',
    textSize: 'large',
    householdName: 'Heil Home',
  })
  assert.equal(migratedDark.theme, 'midnight')
  assert.equal(migratedDark.appearance, 'dark')
  assert.equal(migratedDark.autoLightTheme, 'everyday')
  assert.equal(migratedDark.autoDarkTheme, 'midnight')

  const migratedLight = normalizePreferences({
    version: 1,
    theme: 'graphite-copper',
    appearance: 'light',
  })
  assert.equal(migratedLight.theme, 'cookbook')
  assert.equal(migratedLight.appearance, 'light')
  assert.equal(migratedLight.autoLightTheme, 'cookbook')
  assert.equal(migratedLight.autoDarkTheme, 'midnight')
})

test('resolveEffectiveTheme and resolveEffectiveAppearance support fixed themes and automatic system switching', () => {
  // Fixed themes
  assert.equal(resolveEffectiveAppearance('everyday', 'light', true), 'light')
  assert.equal(resolveEffectiveAppearance('family-planner', 'light', true), 'light')
  assert.equal(resolveEffectiveAppearance('cookbook', 'light', true), 'light')
  assert.equal(resolveEffectiveAppearance('blush', 'light', true), 'light')
  assert.equal(resolveEffectiveAppearance('midnight', 'dark', false), 'dark')

  // Automatic system switching (defaults: Everyday light, Midnight dark)
  const autoDefaults = normalizePreferences({ appearance: 'system' })
  assert.equal(resolveEffectiveTheme(autoDefaults, false), 'everyday')
  assert.equal(resolveEffectiveTheme(autoDefaults, true), 'midnight')
  assert.equal(
    resolveEffectiveAppearance(
      autoDefaults.theme,
      autoDefaults.appearance,
      false,
      autoDefaults.customTheme,
      autoDefaults.autoLightTheme,
      autoDefaults.autoDarkTheme,
    ),
    'light',
  )
  assert.equal(
    resolveEffectiveAppearance(
      autoDefaults.theme,
      autoDefaults.appearance,
      true,
      autoDefaults.customTheme,
      autoDefaults.autoLightTheme,
      autoDefaults.autoDarkTheme,
    ),
    'dark',
  )

  // Automatic switching with user-chosen light theme (Blush) and custom dark theme
  const autoCustom = normalizePreferences({
    appearance: 'system',
    autoLightTheme: 'blush',
    autoDarkTheme: 'custom',
    customTheme: { accent: '#90B9F4', background: '#141922', surface: '#222A36' },
  })
  assert.equal(resolveEffectiveTheme(autoCustom, false), 'blush')
  assert.equal(resolveEffectiveTheme(autoCustom, true), 'custom')
  assert.equal(
    resolveEffectiveAppearance(
      autoCustom.theme,
      autoCustom.appearance,
      true,
      autoCustom.customTheme,
      autoCustom.autoLightTheme,
      autoCustom.autoDarkTheme,
    ),
    'dark',
  )
})

test('normalizePreferences falls back safely on invalid or partial input', () => {
  const normalized = normalizePreferences({
    theme: 'unknown-theme',
    autoLightTheme: 'bogus',
    autoDarkTheme: 123,
    appearance: 'neon',
    textSize: 'huge',
    density: 'micro',
    householdName: '   ',
    landingScreen: '#invalid',
    customTheme: { accent: 'not-a-hex', background: '#123', surface: null },
    dashboardSections: [{ id: 'groceries', visible: false }, { id: 'bogus', visible: true }],
  })
  assert.equal(normalized.theme, 'everyday')
  assert.equal(normalized.autoLightTheme, 'everyday')
  assert.equal(normalized.autoDarkTheme, 'midnight')
  assert.equal(normalized.appearance, 'light')
  assert.equal(normalized.textSize, DEFAULT_PREFERENCES.textSize)
  assert.equal(normalized.density, DEFAULT_PREFERENCES.density)
  assert.equal(normalized.householdName, DEFAULT_PREFERENCES.householdName)
  assert.equal(normalized.landingScreen, '#')
  assert.deepEqual(normalized.customTheme, DEFAULT_CUSTOM_COLORS)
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
    ['lowstock', 'dinner', 'groceries', 'week', 'actions'],
  )
  assert.equal(sections[0].visible, true)
  assert.equal(sections[1].visible, false)
})

test('loadPreferences and savePreferences round-trip safely through storage without failing on bad JSON', () => {
  const store = new Map()
  const mockStorage = {
    getItem: key => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, value),
  }
  const custom = normalizePreferences({
    theme: 'custom',
    appearance: 'system',
    autoLightTheme: 'cookbook',
    autoDarkTheme: 'midnight',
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
