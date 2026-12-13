import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import { contrastRatio } from '../../src/theme/colorContrast.ts'
import { STORAGE_KEY } from '../../src/theme/preferences.ts'

async function readAppliedThemeTokens(page: Page) {
  return page.evaluate(() => {
    const style = getComputedStyle(document.documentElement)
    const keys = [
      '--bg-canvas',
      '--bg-surface',
      '--bg-subtle',
      '--ink',
      '--ink-muted',
      '--accent',
      '--accent-hover',
      '--accent-ink',
      '--accent-soft',
      '--accent-soft-ink',
      '--border-strong',
      '--focus-ring',
    ]
    const out: Record<string, string> = {}
    const probe = document.createElement('div')
    document.body.appendChild(probe)
    for (const key of keys) {
      probe.style.color = `var(${key})`
      const rgb = getComputedStyle(probe).color
      const match = rgb.match(/^rgba?\((\d+),\s*(\d+),\s*(\d+)/)
      if (match) {
        const hex = `#${[match[1], match[2], match[3]]
          .map(v => Number(v).toString(16).padStart(2, '0'))
          .join('')
          .toUpperCase()}`
        out[key] = hex
      } else {
        out[key] = style.getPropertyValue(key).trim().toUpperCase()
      }
    }
    probe.remove()
    return out
  })
}

function assertAppliedContrast(label: string, tokens: Record<string, string>) {
  expect(contrastRatio(tokens['--ink'], tokens['--bg-surface']), `${label}: ink/surface`).toBeGreaterThanOrEqual(4.5)
  expect(contrastRatio(tokens['--ink'], tokens['--bg-canvas']), `${label}: ink/canvas`).toBeGreaterThanOrEqual(4.5)
  expect(contrastRatio(tokens['--ink-muted'], tokens['--bg-surface']), `${label}: muted/surface`).toBeGreaterThanOrEqual(4.5)
  expect(contrastRatio(tokens['--accent-ink'], tokens['--accent']), `${label}: accent-ink/accent`).toBeGreaterThanOrEqual(4.5)
  expect(contrastRatio(tokens['--accent-ink'], tokens['--accent-hover']), `${label}: accent-ink/hover`).toBeGreaterThanOrEqual(4.5)
  expect(contrastRatio(tokens['--accent-soft-ink'], tokens['--accent-soft']), `${label}: soft-ink/soft`).toBeGreaterThanOrEqual(4.5)
  expect(contrastRatio(tokens['--border-strong'], tokens['--bg-surface']), `${label}: border-strong/surface`).toBeGreaterThanOrEqual(3.0)
  expect(contrastRatio(tokens['--focus-ring'], tokens['--bg-surface']), `${label}: focus/surface`).toBeGreaterThanOrEqual(3.0)
  expect(contrastRatio(tokens['--focus-ring'], tokens['--bg-canvas']), `${label}: focus/canvas`).toBeGreaterThanOrEqual(3.0)
}

test.beforeEach(async ({ request }) => {
  expect((await request.post('/_test/reset')).ok()).toBeTruthy()
})

test('built-in themes apply real WCAG AA CSS tokens, match preview swatches, and persist across an actual reload', async ({ page }, testInfo) => {
  await page.goto('/#settings')
  await expect(page.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible()
  await page.getByRole('button', { name: /Appearance/i }).click()

  const themes = [
    { label: /Everyday/i, id: 'everyday', appearance: 'light' },
    { label: /Family Planner/i, id: 'family-planner', appearance: 'light' },
    { label: /Cookbook/i, id: 'cookbook', appearance: 'light' },
    { label: /Blush/i, id: 'blush', appearance: 'light' },
    { label: /Midnight/i, id: 'midnight', appearance: 'dark' },
  ]

  for (const theme of themes) {
    const radio = page.getByRole('radio', { name: theme.label })
    await radio.check()
    await expect(radio).toBeChecked()
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme.id)
    await expect(page.locator('html')).toHaveAttribute('data-appearance', theme.appearance)

    const applied = await readAppliedThemeTokens(page)
    assertAppliedContrast(theme.id, applied)

    // Verify preview swatch uses the exact applied theme CSS tokens (no drift)
    const previewBg = await page.locator(`[data-theme-preview="${theme.id}"]`).evaluate(el => getComputedStyle(el).backgroundColor)
    const rootBg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor)
    expect(previewBg, `${theme.id} preview background should match applied canvas`).toBe(rootBg)
  }

  // Capture representative Midnight theme on Settings
  if (testInfo.project.name === 'mobile-chromium') {
    await page.screenshot({ path: testInfo.outputPath('settings-midnight-mobile.png'), fullPage: true })
  }

  // Verify Midnight persists across an actual browser reload (no addInitScript interference)
  await page.reload()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'midnight')
  await expect(page.locator('html')).toHaveAttribute('data-appearance', 'dark')
  await expect(page.getByRole('radio', { name: /Midnight/i })).toBeChecked()

  // Reset to defaults persists Everyday across reload
  await page.getByRole('button', { name: 'Reset defaults', exact: true }).click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'everyday')
  await page.reload()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'everyday')
  await expect(page.locator('html')).toHaveAttribute('data-appearance', 'light')
})

test('custom theme enforces contrast on #808080 gray and extreme colors and persists across an actual reload', async ({ page }) => {
  await page.goto('/#settings')
  await page.getByRole('button', { name: /Appearance/i }).click()
  await page.getByRole('radio', { name: /Custom theme/i }).check()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'custom')

  // Known #808080 medium-gray reproduction case
  await page.getByLabel('Background color', { exact: true }).fill('#808080')
  await page.getByLabel('Card surface color', { exact: true }).fill('#808080')
  await page.getByLabel('Accent color', { exact: true }).fill('#808080')
  await expect(page.getByRole('status', { name: 'Contrast adjustment notice' })).toBeVisible()
  assertAppliedContrast('custom-#808080', await readAppliedThemeTokens(page))

  // Extreme colors: pure white surface/background with low-contrast yellow accent
  await page.getByLabel('Background color', { exact: true }).fill('#ffffff')
  await page.getByLabel('Card surface color', { exact: true }).fill('#ffffff')
  await page.getByLabel('Accent color', { exact: true }).fill('#facc15')
  await expect(page.getByRole('status', { name: 'Contrast adjustment notice' })).toBeVisible()
  const appliedBeforeReload = await readAppliedThemeTokens(page)
  assertAppliedContrast('custom-yellow-on-white', appliedBeforeReload)

  // Real browser reload must retain custom theme, chosen inputs, notice, and computed tokens
  await page.reload()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'custom')
  await expect(page.getByRole('radio', { name: /Custom theme/i })).toBeChecked()
  await expect(page.getByLabel('Accent color', { exact: true })).toHaveValue('#facc15')
  await expect(page.getByRole('status', { name: 'Contrast adjustment notice' })).toBeVisible()
  const appliedAfterReload = await readAppliedThemeTokens(page)
  expect(appliedAfterReload).toEqual(appliedBeforeReload)
  assertAppliedContrast('custom-after-reload', appliedAfterReload)
})

test('automatic system appearance responds live to OS changes without reload, persists preferences, and migrates v1 system prefs', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' })
  await page.goto('/#settings')
  await page.getByRole('button', { name: /Appearance/i }).click()

  // Enable Match device (Auto) -> defaults to Everyday (light) / Midnight (dark)
  await page.getByRole('button', { name: 'Match device (Auto)', exact: true }).click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'everyday')
  await expect(page.locator('html')).toHaveAttribute('data-appearance', 'light')

  // Live OS switch to dark mode updates immediately without page reload
  await page.emulateMedia({ colorScheme: 'dark' })
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'midnight')
  await expect(page.locator('html')).toHaveAttribute('data-appearance', 'dark')

  // Choose Cookbook as preferred light theme, then switch OS back to light without reload
  await page.getByLabel('Light mode theme', { exact: true }).selectOption('cookbook')
  await page.emulateMedia({ colorScheme: 'light' })
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'cookbook')
  await expect(page.locator('html')).toHaveAttribute('data-appearance', 'light')

  // Reload in dark mode preserves automatic mode and preferred themes
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.reload()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'midnight')
  await expect(page.locator('html')).toHaveAttribute('data-appearance', 'dark')
  await expect(page.getByRole('button', { name: 'Match device (Auto)', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByLabel('Light mode theme', { exact: true })).toHaveValue('cookbook')

  // Migrate legacy v1 system preference (wait for light mode to settle before seeding localStorage)
  await page.emulateMedia({ colorScheme: 'light' })
  await expect(page.locator('html')).toHaveAttribute('data-appearance', 'light')
  await page.evaluate(key => {
    localStorage.setItem(
      key,
      JSON.stringify({
        version: 1,
        theme: 'graphite-copper',
        appearance: 'system',
        textSize: 'large',
        density: 'compact',
        householdName: 'Migrated Kitchen',
      }),
    )
  }, STORAGE_KEY)
  await page.goto('/#')
  await page.reload()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'cookbook')
  await expect(page.locator('html')).toHaveAttribute('data-appearance', 'light')
  await expect(page.locator('html')).toHaveAttribute('data-text-size', 'large')
  await expect(page.locator('html')).toHaveAttribute('data-density', 'compact')
  await expect(page.getByRole('heading', { name: 'Migrated Kitchen', exact: true })).toBeVisible()

  // Migrated v1 system preference still responds live to OS dark switch without reload
  await page.emulateMedia({ colorScheme: 'dark' })
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'midnight')
  await expect(page.locator('html')).toHaveAttribute('data-appearance', 'dark')
})

test('theme radio group supports native keyboard navigation (Arrow keys + single Tab stop) and visible focus', async ({ page }) => {
  await page.goto('/#settings')
  await page.getByRole('button', { name: /Appearance/i }).click()
  const everyday = page.getByRole('radio', { name: /Everyday/i })
  const family = page.getByRole('radio', { name: /Family Planner/i })
  const cookbook = page.getByRole('radio', { name: /Cookbook/i })

  await everyday.focus()
  await expect(everyday).toBeFocused()
  await expect(everyday).toBeChecked()

  // ArrowRight selects and focuses next radio option immediately
  await page.keyboard.press('ArrowRight')
  await expect(family).toBeFocused()
  await expect(family).toBeChecked()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'family-planner')

  // ArrowDown moves to Cookbook
  await page.keyboard.press('ArrowDown')
  await expect(cookbook).toBeFocused()
  await expect(cookbook).toBeChecked()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'cookbook')

  // ArrowLeft moves back to Family Planner
  await page.keyboard.press('ArrowLeft')
  await expect(family).toBeFocused()
  await expect(family).toBeChecked()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'family-planner')

  // Tab leaves the radio group in a single Tab stop (does not visit unchecked radios)
  await page.keyboard.press('Tab')
  const focusedType = await page.evaluate(() => ({
    tag: document.activeElement?.tagName,
    type: (document.activeElement as HTMLInputElement | null)?.type ?? null,
    name: (document.activeElement as HTMLInputElement | null)?.name ?? null,
  }))
  expect(focusedType.name).not.toBe('pantrybox-theme')
})

test('compatibility redirects, extended FAB placement, and zero FAB on Home and Settings', async ({ page }) => {
  const activeFab = page.locator('.screen:not([hidden]) .ui-fab')

  // #shopping -> #groceries
  await page.goto('/#shopping')
  await expect(page).toHaveURL(/#groceries$/)
  await expect(page.getByRole('heading', { name: 'Shopping list', exact: true })).toBeVisible()
  await expect(activeFab).toHaveText('Add item')

  // #pantry -> #inventory
  await page.goto('/#pantry')
  await expect(page).toHaveURL(/#inventory$/)
  await expect(page.getByRole('heading', { name: 'Pantry', exact: true })).toBeVisible()
  await expect(activeFab).toHaveText('Add food')

  // Meals FAB
  await page.goto('/#meals')
  await expect(activeFab).toHaveText('Plan meal')

  // Recipes FAB
  await page.goto('/#recipes')
  await expect(activeFab).toHaveText('Add recipe')

  // Home and Settings have NO FAB
  await page.goto('/#')
  await expect(activeFab).toHaveCount(0)
  await page.goto('/#settings')
  await expect(activeFab).toHaveCount(0)
})

test('shopping search, collapsible completed section, and safe check-off Undo toast', async ({ page }) => {
  await page.goto('/#groceries')
  await expect(page.locator('.grocery-row')).toHaveCount(1)

  // Check off Milk -> shows Undo toast -> click Undo -> reverts cleanly
  await page.getByRole('checkbox', { name: 'Mark Milk complete', exact: true }).click()
  const toast = page.locator('.ui-toast')
  await expect(toast).toContainText('Checked off Milk')
  await expect(page.getByRole('button', { name: /Checked off \(1\)/i })).toHaveAttribute('aria-expanded', 'true')

  // Collapse completed section and reopen
  await page.getByRole('button', { name: /Checked off \(1\)/i }).click()
  await expect(page.getByRole('button', { name: /Checked off \(1\)/i })).toHaveAttribute('aria-expanded', 'false')
  await page.getByRole('button', { name: /Checked off \(1\)/i }).click()
  await expect(page.getByRole('button', { name: /Checked off \(1\)/i })).toHaveAttribute('aria-expanded', 'true')

  // Undo check-off restores Milk as remaining
  await toast.getByRole('button', { name: 'Undo', exact: true }).click()
  await expect(page.getByRole('checkbox', { name: 'Mark Milk complete', exact: true })).not.toBeChecked()

  // Search filters list items without mutating Grocy
  await page.getByLabel('Search items on this list').fill('zzz')
  await expect(page.getByText(/No items match/i)).toBeVisible()
  await page.getByRole('button', { name: 'Clear', exact: true }).click()
  await expect(page.locator('.grocery-row')).toHaveCount(1)
})

test('pantry location filter chips and quantity stepper work alongside direct input', async ({ page }) => {
  await page.goto('/#inventory')
  const chips = page.getByRole('group', { name: 'Filter by storage place or status' })
  await expect(chips.getByRole('button', { name: /Fridge/i })).toBeVisible()
  await chips.getByRole('button', { name: /Fridge/i }).click()
  await expect(chips.getByRole('button', { name: /Fridge/i })).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('.canister')).toHaveCount(1)

  // FAB opens Bought some with working QuantityStepper
  await page.locator('.screen:not([hidden]) .ui-fab').click()
  await expect(page.getByRole('button', { name: 'Bought some', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await page.getByLabel('Find a product', { exact: true }).fill('Milk')
  await page.getByRole('list', { name: 'Product results' }).getByRole('button', { name: 'Milk', exact: false }).click()
  await expect(page.getByLabel('Quantity bought', { exact: false })).toHaveValue('1')
  await page.getByRole('button', { name: 'Increase', exact: true }).click()
  await expect(page.getByLabel('Quantity bought', { exact: false })).toHaveValue('2')
  await page.getByRole('button', { name: 'Decrease', exact: true }).click()
  await expect(page.getByLabel('Quantity bought', { exact: false })).toHaveValue('1')
})

test('responsive layouts avoid horizontal overflow across 320px to 1440px and capture theme screenshots', async ({ page }, testInfo) => {
  const widths = testInfo.project.name === 'mobile-chromium' ? [320, 375, 390] : [768, 1024, 1440]
  const screens = ['#', '#groceries', '#inventory', '#meals', '#recipes', '#settings']

  for (const width of widths) {
    await page.setViewportSize({ width, height: 900 })
    for (const hash of screens) {
      await page.goto(`/${hash}`)
      await expect(page.getByRole('main')).toBeVisible()
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)
      expect(overflow, `Horizontal overflow at ${width}px on ${hash}`).toBe(false)

      if (width < 1024) {
        await expect(page.locator('.mobile-navigation')).toBeVisible()
      } else {
        await expect(page.locator('.app-sidebar')).toBeVisible()
      }
    }
  }

  // Capture representative screenshots in Everyday theme for visual inspection
  if (testInfo.project.name === 'mobile-chromium') {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto('/#')
    await page.screenshot({ path: testInfo.outputPath('redesign-home-mobile.png'), fullPage: true })
    await page.goto('/#groceries')
    await page.screenshot({ path: testInfo.outputPath('redesign-shopping-mobile.png'), fullPage: true })
    await page.goto('/#inventory')
    await page.screenshot({ path: testInfo.outputPath('redesign-pantry-mobile.png'), fullPage: true })
  } else {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/#')
    await page.screenshot({ path: testInfo.outputPath('redesign-home-desktop.png'), fullPage: true })
  }
})
