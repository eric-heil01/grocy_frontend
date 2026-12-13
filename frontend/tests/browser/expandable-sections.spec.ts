import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import { SECTION_STORAGE_KEY } from '../../src/theme/sectionExpansion.ts'

async function grocyWrites(page: Page) {
  const current = await (await page.request.get('/_test/state')).json()
  return current.requests.filter(([method]: string[]) => method !== 'GET')
}

test.beforeEach(async ({ request }) => {
  expect((await request.post('/_test/reset')).ok()).toBeTruthy()
})

test('Settings: categories default to collapsed with summaries, support multi-expand, keyboard, ARIA, reload persistence, and corrupt-storage recovery', async ({ page }) => {
  await page.goto('/#settings')
  await expect(page.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible()

  const categories = [
    { id: 'settings.appearance', name: /Appearance/i, summary: /Everyday · Comfortable · Standard text/i },
    { id: 'settings.household', name: /Household preferences/i, summary: /My Household · 5 of 5 Home sections shown/i },
    { id: 'settings.pantry', name: /Pantry preferences & measurements/i, summary: /Food catalog & shared measurement units/i },
    { id: 'settings.saved-lists', name: /Saved lists & backups/i, summary: /0 saved lists/i },
    { id: 'settings.about', name: /About Pantrybox/i, summary: /Grocy connection & local device privacy/i },
  ]

  // All 5 categories start collapsed on first visit with concise summaries and valid ARIA wiring.
  for (const cat of categories) {
    const wrapper = page.locator(`[data-section-id="${cat.id}"]`)
    const trigger = wrapper.locator('.ui-collapsible-trigger')
    await expect(trigger).toHaveAttribute('aria-expanded', 'false')
    await expect(trigger).toContainText(cat.summary)
    const controlsId = await trigger.getAttribute('aria-controls')
    expect(controlsId).toBeTruthy()
    const region = page.locator(`#${controlsId}`)
    await expect(region).toHaveAttribute('role', 'region')
    await expect(region).toBeHidden()
    // Panel collapsible headers maintain >= 48px touch target height.
    const box = await trigger.boundingBox()
    expect(box!.height).toBeGreaterThanOrEqual(48)
  }

  // Keyboard interactions (Enter and Space) expand multiple categories simultaneously.
  const appearanceBtn = page.locator('[data-section-id="settings.appearance"] .ui-collapsible-trigger')
  const aboutBtn = page.locator('[data-section-id="settings.about"] .ui-collapsible-trigger')
  await appearanceBtn.focus()
  await page.keyboard.press('Enter')
  await expect(appearanceBtn).toHaveAttribute('aria-expanded', 'true')
  await expect(page.getByRole('region', { name: 'Appearance', exact: true })).toBeVisible()

  await aboutBtn.focus()
  await page.keyboard.press('Space')
  await expect(aboutBtn).toHaveAttribute('aria-expanded', 'true')
  await expect(page.getByRole('region', { name: 'About Pantrybox', exact: true })).toBeVisible()
  // Appearance stayed expanded simultaneously.
  await expect(appearanceBtn).toHaveAttribute('aria-expanded', 'true')

  // Persistence survives an actual browser reload.
  await page.reload()
  await expect(appearanceBtn).toHaveAttribute('aria-expanded', 'true')
  await expect(aboutBtn).toHaveAttribute('aria-expanded', 'true')
  await expect(page.locator('[data-section-id="settings.household"] .ui-collapsible-trigger')).toHaveAttribute('aria-expanded', 'false')
  await expect(page.locator('[data-section-id="settings.pantry"] .ui-collapsible-trigger')).toHaveAttribute('aria-expanded', 'false')
  await expect(page.locator('[data-section-id="settings.saved-lists"] .ui-collapsible-trigger')).toHaveAttribute('aria-expanded', 'false')

  // Corrupted section storage falls back safely to defaults on reload.
  await page.evaluate(key => localStorage.setItem(key, '{bad-json'), SECTION_STORAGE_KEY)
  await page.reload()
  await expect(appearanceBtn).toHaveAttribute('aria-expanded', 'false')
  await expect(aboutBtn).toHaveAttribute('aria-expanded', 'false')
  expect(await grocyWrites(page)).toEqual([])
})

test('Home: built-in and UUID saved-list sections default to expanded, persist collapse across reload, and stay distinct from hiding', async ({ page, request }) => {
  const created = await (await request.post('/api/saved-lists', { data: { name: 'Morning basics' } })).json()
  expect((await request.post(`/api/saved-lists/${created.id}/products`, { data: { grocy_product_id: 10 } })).ok()).toBeTruthy()

  // Add the saved list to Home via Settings.
  await page.goto('/#settings')
  await page.locator('[data-section-id="settings.household"] .ui-collapsible-trigger').click()
  await page.getByLabel('Add a saved list to this dashboard', { exact: true }).selectOption(created.id)
  await page.getByRole('button', { name: 'Add to dashboard', exact: true }).click()

  await page.goto('/#')
  const dinnerTrigger = page.locator('[data-section-id="home.dinner"] .ui-collapsible-trigger')
  const actionsTrigger = page.locator('[data-section-id="home.actions"] .ui-collapsible-trigger')
  const savedTrigger = page.locator(`[data-section-id="home.saved-list:${created.id.toLowerCase()}"] .ui-collapsible-trigger`)

  // Default expanded on Home.
  await expect(dinnerTrigger).toHaveAttribute('aria-expanded', 'true')
  await expect(actionsTrigger).toHaveAttribute('aria-expanded', 'true')
  await expect(savedTrigger).toHaveAttribute('aria-expanded', 'true')

  // Collapse Dinner tonight and the dynamic saved-list section; headers remain visible with summaries.
  await dinnerTrigger.click()
  await savedTrigger.click()
  await expect(dinnerTrigger).toHaveAttribute('aria-expanded', 'false')
  await expect(dinnerTrigger).toContainText('Nothing planned for tonight')
  await expect(savedTrigger).toHaveAttribute('aria-expanded', 'false')
  await expect(savedTrigger).toContainText(/1 product/i)
  await expect(actionsTrigger).toHaveAttribute('aria-expanded', 'true')

  // Reload preserves collapse state for both built-in and UUID saved-list sections.
  await page.reload()
  await expect(dinnerTrigger).toHaveAttribute('aria-expanded', 'false')
  await expect(savedTrigger).toHaveAttribute('aria-expanded', 'false')
  await expect(actionsTrigger).toHaveAttribute('aria-expanded', 'true')

  // Collapsing is distinct from hiding: Settings still reports both sections as "Shown".
  await page.goto('/#settings')
  const householdRegion = page.getByRole('region', { name: 'Household preferences', exact: true })
  const dinnerRow = householdRegion.locator('.dash-section-row', { hasText: "Tonight's dinner" })
  const savedRow = householdRegion.locator('.dash-section-row', { hasText: 'Morning basics' })
  await expect(dinnerRow.getByRole('button', { name: 'Shown', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect(savedRow.getByRole('button', { name: 'Shown', exact: true })).toHaveAttribute('aria-pressed', 'true')
  expect(await grocyWrites(page)).toEqual([])
})

test('Shopping: completed items default collapsed, search reveals collapsed matches, Add item stays accessible, and collapsing preserves edit drafts', async ({ page }) => {
  await page.goto('/#groceries')
  // Unpurchased section starts expanded.
  const remainingTrigger = page.locator('[data-section-id="shopping.remaining"] .ui-collapsible-trigger')
  await expect(remainingTrigger).toHaveAttribute('aria-expanded', 'true')

  // Start editing Milk, collapse Still needed, re-expand -> draft edit is preserved!
  const milkRow = page.locator('.grocery-row', { hasText: 'Milk' })
  await milkRow.getByRole('button', { name: 'Edit Milk', exact: true }).click()
  await milkRow.getByLabel('Note', { exact: true }).fill('Organic whole milk')
  await remainingTrigger.click()
  await expect(remainingTrigger).toHaveAttribute('aria-expanded', 'false')
  // Primary Add item form & FAB remain accessible even when list groups are collapsed.
  await expect(page.getByRole('region', { name: 'Add an item', exact: true })).toBeVisible()
  await expect(page.locator('.screen:not([hidden]) .ui-fab')).toBeVisible()

  await remainingTrigger.click()
  await expect(remainingTrigger).toHaveAttribute('aria-expanded', 'true')
  await expect(milkRow.getByLabel('Note', { exact: true })).toHaveValue('Organic whole milk')

  // Switch to list 3 (contains pre-completed "Paper bags"): Checked off starts collapsed.
  await page.getByRole('combobox', { name: 'Shopping list', exact: true }).selectOption('3')
  const completedTrigger = page.locator('[data-section-id="shopping.completed"] .ui-collapsible-trigger')
  await expect(completedTrigger).toHaveAttribute('aria-expanded', 'false')
  await expect(page.getByRole('checkbox', { name: 'Mark Paper bags incomplete' })).toBeHidden()

  // Search reveals matches inside collapsed sections automatically.
  await page.getByLabel('Search items on this list').fill('Paper')
  await expect(completedTrigger).toHaveAttribute('aria-expanded', 'true')
  await expect(page.getByRole('checkbox', { name: 'Mark Paper bags incomplete' })).toBeVisible()

  // Clearing search restores collapsed preference.
  await page.getByRole('button', { name: 'Clear', exact: true }).click()
  await expect(completedTrigger).toHaveAttribute('aria-expanded', 'false')
  expect(await grocyWrites(page)).toEqual([])
})

test('Pantry: groups products without duplicates, collapses batch details cleanly, and search auto-reveals collapsed groups', async ({ page }) => {
  await page.goto('/#inventory')

  // Milk has batches in both Fridge and Cupboard -> grouped under "Multiple locations" with ZERO duplicates.
  await expect(page.locator('.canister')).toHaveCount(1)
  const groupTrigger = page.locator('[data-section-id="pantry.location.multiple-locations"] > .ui-collapsible-heading > .ui-collapsible-trigger')
  await expect(groupTrigger).toHaveAttribute('aria-expanded', 'true')

  // Inline batch details disclosure collapses while keeping name, total, badges, and primary actions visible.
  const batchTrigger = page.locator('[data-section-id="pantry.batches.10"] > .ui-collapsible-heading > .ui-collapsible-trigger')
  await expect(batchTrigger).toHaveAttribute('aria-expanded', 'true')
  await batchTrigger.click()
  await expect(batchTrigger).toHaveAttribute('aria-expanded', 'false')
  await expect(page.getByRole('heading', { name: 'Milk', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Bought more Milk', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Use some Milk', exact: true })).toBeVisible()

  // Collapse the location group, then search "Milk" -> auto-expands so result is discoverable.
  await groupTrigger.click()
  await expect(groupTrigger).toHaveAttribute('aria-expanded', 'false')
  await expect(page.getByRole('heading', { name: 'Milk', exact: true })).toBeHidden()

  await page.getByLabel('Search pantry').fill('Milk')
  await expect(groupTrigger).toHaveAttribute('aria-expanded', 'true')
  await expect(page.getByRole('heading', { name: 'Milk', exact: true })).toBeVisible()

  // Clearing search restores the user's collapsed preference.
  await page.getByRole('button', { name: 'Clear', exact: true }).click()
  await expect(groupTrigger).toHaveAttribute('aria-expanded', 'false')
  expect(await grocyWrites(page)).toEqual([])
})

test('Meals: today defaults expanded, other days default collapsed with summaries, contextual workflow auto-expands, and collapse preserves drafts', async ({ page }) => {
  await page.goto('/#meals')
  const days = page.locator('.meal-day')
  await expect(days).toHaveCount(7)

  // Today expanded by default; other 6 days collapsed with summaries.
  await expect(days.nth(0).locator('.ui-collapsible-trigger')).toHaveAttribute('aria-expanded', 'true')
  for (let i = 1; i < 7; i++) {
    const trigger = days.nth(i).locator('.ui-collapsible-trigger')
    await expect(trigger).toHaveAttribute('aria-expanded', 'false')
    await expect(trigger).toContainText('Nothing planned')
  }

  // Verify keyboard Tab moves directly between collapsed day headers without entering hidden day content.
  const day1Trigger = days.nth(1).locator('.ui-collapsible-trigger')
  const day2Trigger = days.nth(2).locator('.ui-collapsible-trigger')
  await day1Trigger.focus()
  await page.keyboard.press('Tab')
  await expect(day2Trigger).toBeFocused()

  // Draft preservation: start typing a note on today, collapse today, re-expand -> draft survives.
  await days.nth(0).getByRole('button', { name: 'Add dinner', exact: true }).click()
  await page.getByRole('button', { name: 'Enter a dinner note', exact: true }).click()
  await page.getByLabel('Dinner note').fill('Homemade ramen')
  await days.nth(0).locator('.ui-collapsible-trigger').click()
  await expect(days.nth(0).locator('.ui-collapsible-trigger')).toHaveAttribute('aria-expanded', 'false')
  await days.nth(0).locator('.ui-collapsible-trigger').click()
  await expect(page.getByLabel('Dinner note')).toHaveValue('Homemade ramen')

  // Save to tomorrow -> tomorrow automatically expands and displays the meal, and collapsed header summarizes it.
  const tomorrow = (await days.nth(1).locator('time').getAttribute('datetime'))!
  await page.getByLabel('Dinner date').fill(tomorrow)
  await page.getByRole('button', { name: 'Save dinner', exact: true }).click()
  await expect(day1Trigger).toHaveAttribute('aria-expanded', 'true')
  await expect(page.getByRole('region', { name: tomorrow })).toContainText('Homemade ramen')

  await day1Trigger.click()
  await expect(day1Trigger).toHaveAttribute('aria-expanded', 'false')
  await expect(day1Trigger).toContainText('Homemade ramen')

  // Reload retains collapsed state with planned meal summary in the header.
  await page.reload()
  await expect(days.nth(1).locator('.ui-collapsible-trigger')).toHaveAttribute('aria-expanded', 'false')
  await expect(days.nth(1).locator('.ui-collapsible-trigger')).toContainText('Homemade ramen')
})

test('Recipes, Cooking Mode, and Editors: active cooking instructions never hide, validation auto-expands collapsed options, and drafts survive collapse', async ({ page }) => {
  // 1. Recipe details: Ingredients and Instructions default expanded and toggle independently.
  await page.goto('/#recipes/20')
  const ingTrigger = page.locator('[data-section-id="recipe.ingredients"] .ui-collapsible-trigger')
  const instTrigger = page.locator('[data-section-id="recipe.instructions"] .ui-collapsible-trigger')
  await expect(ingTrigger).toHaveAttribute('aria-expanded', 'true')
  await expect(instTrigger).toHaveAttribute('aria-expanded', 'true')
  await ingTrigger.click()
  await expect(ingTrigger).toHaveAttribute('aria-expanded', 'false')
  await expect(instTrigger).toHaveAttribute('aria-expanded', 'true')

  // 2. Cooking Mode: active instructions remain visible when Ingredients is collapsed; invalid servings auto-expands Ingredients to show alert.
  await page.getByRole('button', { name: 'Start cooking', exact: true }).click()
  await expect(page.locator('.cooking-instructions-panel')).toBeVisible()
  const cookIngTrigger = page.locator('[data-section-id="cooking.ingredients"] .ui-collapsible-trigger')
  await expect(cookIngTrigger).toHaveAttribute('aria-expanded', 'true')
  await cookIngTrigger.click()
  await expect(cookIngTrigger).toHaveAttribute('aria-expanded', 'false')
  await expect(page.locator('.cooking-instructions-panel')).toBeVisible()

  // Trigger validation error on servings -> Ingredients automatically re-expands so the error alert is visible.
  await page.getByLabel('Cooking servings').fill('0')
  await expect(cookIngTrigger).toHaveAttribute('aria-expanded', 'true')
  await expect(page.getByRole('alert')).toContainText('positive serving')

  // 3. RecipeEditor: collapsing More options preserves draft & auto-expands on servings validation error.
  await page.goto('/#recipes/new')
  await page.getByLabel('Recipe name').fill('Tomato Soup')
  const optionsTrigger = page.locator('[data-section-id="recipe.editor.options"] .ui-collapsible-trigger')
  await expect(optionsTrigger).toHaveAttribute('aria-expanded', 'false')
  await optionsTrigger.click()
  await page.getByLabel('Base servings').fill('0')
  await optionsTrigger.click()
  await expect(optionsTrigger).toHaveAttribute('aria-expanded', 'false')
  await page.getByRole('button', { name: 'Save recipe', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText(/servings/i)
  await expect(optionsTrigger).toHaveAttribute('aria-expanded', 'true')
  await expect(page.getByLabel('Recipe name')).toHaveValue('Tomato Soup')
  expect(await grocyWrites(page)).toEqual([])
})

test('Expandable sections maintain clean responsive layout without horizontal overflow across all built-in and custom themes', async ({ page }) => {
  await page.goto('/#settings')
  const appearanceTrigger = page.locator('[data-section-id="settings.appearance"] .ui-collapsible-trigger')
  await appearanceTrigger.click()

  const builtInThemes = [/Everyday/i, /Family Planner/i, /Cookbook/i, /Blush/i, /Midnight/i, /Custom theme/i]
  for (const label of builtInThemes) {
    await page.getByRole('radio', { name: label }).check()
    const overflowSettings = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)
    expect(overflowSettings, `Overflow on Settings in theme ${label}`).toBe(false)
  }

  // Verify zero overflow on Home, Shopping, Pantry, and Meals under Custom theme as well.
  for (const hash of ['#', '#groceries', '#inventory', '#meals']) {
    await page.goto(`/${hash}`)
    await expect(page.getByRole('main')).toBeVisible()
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)
    expect(overflow, `Overflow on ${hash} in custom theme`).toBe(false)
  }
  expect(await grocyWrites(page)).toEqual([])
})
