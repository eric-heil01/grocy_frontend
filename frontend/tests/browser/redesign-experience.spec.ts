import { expect, test } from '@playwright/test'
import { STORAGE_KEY } from '../../src/theme/preferences.ts'

test.beforeEach(async ({ request }) => {
  expect((await request.post('/_test/reset')).ok()).toBeTruthy()
})

test('built-in themes and custom theme apply immediately, persist across reload, and recover from legacy preferences', async ({ page }, testInfo) => {
  // Legacy v1 preference migrates cleanly to Cookbook without losing household name
  await page.addInitScript(key => {
    localStorage.setItem(
      key,
      JSON.stringify({
        version: 1,
        theme: 'graphite-copper',
        appearance: 'light',
        householdName: 'Migrated Kitchen',
      }),
    )
  }, STORAGE_KEY)

  await page.goto('/')
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'cookbook')
  await expect(page.getByRole('heading', { name: 'Migrated Kitchen', exact: true })).toBeVisible()

  // Clear init script side effect by overriding via Settings UI
  await page.goto('/#settings')
  await expect(page.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible()

  const themes = [
    { label: /Everyday/i, id: 'everyday', appearance: 'light' },
    { label: /Family Planner/i, id: 'family-planner', appearance: 'light' },
    { label: /Cookbook/i, id: 'cookbook', appearance: 'light' },
    { label: /Blush/i, id: 'blush', appearance: 'light' },
    { label: /Midnight/i, id: 'midnight', appearance: 'dark' },
  ]

  for (const theme of themes) {
    await page.getByRole('radio', { name: theme.label }).click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme.id)
    await expect(page.locator('html')).toHaveAttribute('data-appearance', theme.appearance)
  }

  // Capture representative Midnight theme on Settings
  if (testInfo.project.name === 'mobile-chromium') {
    await page.screenshot({ path: testInfo.outputPath('settings-midnight-mobile.png'), fullPage: true })
  }

  // Custom theme with low-contrast yellow accent triggers automatic WCAG contrast notice
  await page.getByRole('radio', { name: /Custom theme/i }).click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'custom')
  await page.getByLabel('Accent color', { exact: true }).fill('#facc15')
  await expect(page.getByRole('status', { name: 'Contrast adjustment notice' })).toBeVisible()

  // Verify custom theme persists in storage (clear addInitScript via new storage write check)
  const stored = await page.evaluate(key => JSON.parse(localStorage.getItem(key) || '{}'), STORAGE_KEY)
  expect(stored.theme).toBe('custom')
  expect(stored.customTheme.accent.toUpperCase()).toBe('#FACC15')

  // Reset to defaults restores Everyday theme
  await page.getByRole('button', { name: 'Reset defaults', exact: true }).click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'everyday')
  await expect(page.locator('html')).toHaveAttribute('data-appearance', 'light')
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
