import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'

const state = async (page: Page) => (await page.request.get('/_test/state')).json()

async function openLocationManager(page: Page) {
  await page.goto('/#settings')
  const pantrySection = page.locator('[data-section-id="settings.pantry"]')
  const trigger = pantrySection.locator('> .ui-collapsible-heading > .ui-collapsible-trigger')
  if ((await trigger.getAttribute('aria-expanded')) !== 'true') {
    await trigger.click()
  }
  await page.getByRole('button', { name: 'Manage storage locations', exact: true }).click()
  const manager = page.getByRole('region', { name: 'Household storage locations', exact: true })
  await expect(manager).toBeVisible()
  return manager
}

test.beforeEach(async ({ request }) => {
  expect((await request.post('/_test/reset')).ok()).toBeTruthy()
})

test('Settings location management: list (including inactive), create, rename preserving ID, edit/clear description, toggle freezer, validation/duplicate errors, and zero delete controls', async ({
  page,
  request,
}) => {
  expect((await request.post('/_test/locations/scenario', { data: { scenario: 'inactive-location' } })).ok()).toBeTruthy()

  const manager = await openLocationManager(page)

  // Lists existing active and inactive locations cleanly with no delete or activate/deactivate buttons.
  const list = manager.getByRole('list', { name: 'Storage locations list', exact: true })
  await expect(list).toContainText('Fridge')
  await expect(list).toContainText('Cupboard')
  const inactiveRow = list.locator('.location-row', { hasText: 'Old Cellar' })
  await expect(inactiveRow).toContainText('Inactive')
  await expect(inactiveRow).toContainText('Retired storage room')
  await expect(manager.getByRole('button', { name: /delete|remove|deactivate|archive/i })).toHaveCount(0)

  // Create a new freezer location with description.
  await manager.getByRole('button', { name: 'Add storage location', exact: true }).click()
  const createPanel = manager.getByRole('region', { name: 'Add storage location', exact: true })

  // Client-side validation rejects whitespace-only name without network writes.
  await createPanel.getByLabel('Location name', { exact: true }).fill('   ')
  await createPanel.getByRole('button', { name: 'Save location', exact: true }).click()
  await expect(createPanel.getByRole('alert')).toContainText('Enter a storage location name')

  // Duplicate against existing active and inactive locations rejected while preserving draft.
  await createPanel.getByLabel('Location name', { exact: true }).fill('old   cellar')
  await createPanel.getByLabel('Description (optional)', { exact: true }).fill('Keep my draft note')
  await createPanel.getByRole('button', { name: 'Save location', exact: true }).click()
  await expect(createPanel.getByRole('alert')).toContainText('inactive storage location named "Old Cellar" already exists')
  await expect(createPanel.getByLabel('Description (optional)', { exact: true })).toHaveValue('Keep my draft note')

  // Valid creation succeeds and appears in list with freezer badge.
  await createPanel.getByLabel('Location name', { exact: true }).fill('Garage Freezer')
  await createPanel.getByLabel('Description (optional)', { exact: true }).fill('Chest freezer by door')
  await createPanel.getByLabel('This is a freezer', { exact: true }).check()
  await createPanel.getByRole('button', { name: 'Save location', exact: true }).click()
  await expect(manager.getByRole('status')).toContainText('Saved Garage Freezer.')

  const garageRow = list.locator('.location-row', { hasText: 'Garage Freezer' })
  await expect(garageRow).toContainText('Freezer')
  await expect(garageRow).toContainText('Chest freezer by door')

  // Rename Fridge (id=1), add description, enable freezer, verify ID remains 1.
  const fridgeRow = list.locator('[data-location-id="1"]')
  await fridgeRow.getByRole('button', { name: 'Edit Fridge', exact: true }).click()
  const editForm = fridgeRow.getByRole('form', { name: 'Edit Fridge', exact: true })
  await editForm.getByLabel('Location name', { exact: true }).fill('Kitchen Fridge')
  await editForm.getByLabel('Description (optional)', { exact: true }).fill('Main kitchen unit')
  await editForm.getByLabel('This is a freezer', { exact: true }).check()
  await editForm.getByRole('button', { name: 'Save changes', exact: true }).click()
  await expect(manager.getByRole('status')).toContainText('Saved Kitchen Fridge.')

  await expect(fridgeRow).toContainText('Kitchen Fridge')
  await expect(fridgeRow).toContainText('Main kitchen unit')
  await expect(fridgeRow).toContainText('Freezer')

  // Clear description and turn off freezer designation.
  await fridgeRow.getByRole('button', { name: 'Edit Kitchen Fridge', exact: true }).click()
  const editAgain = fridgeRow.getByRole('form', { name: 'Edit Kitchen Fridge', exact: true })
  await editAgain.getByLabel('Description (optional)', { exact: true }).fill('')
  await editAgain.getByLabel('This is a freezer', { exact: true }).uncheck()
  await editAgain.getByRole('button', { name: 'Save changes', exact: true }).click()
  await expect(manager.getByRole('status')).toContainText('Saved Kitchen Fridge.')
  await expect(fridgeRow.locator('.location-row-desc')).toHaveCount(0)
  await expect(fridgeRow).not.toContainText('Freezer')

  const current = await state(page)
  const fridge = current.locations.find((l: { id: string | number }) => String(l.id) === '1')
  expect(fridge).toMatchObject({ name: 'Kitchen Fridge', description: '', is_freezer: 0 })
  expect(current.requests.filter(([method]: string[]) => method === 'DELETE')).toEqual([])
})

test('Stale-version and uncertain-write recovery preserve unfinished edits without silent overwrite or automatic retries', async ({
  page,
  request,
}) => {
  const manager = await openLocationManager(page)
  const fridgeRow = manager.locator('[data-location-id="1"]')

  // 1. Stale version recovery on PATCH: external Grocy edit happens while edit form is open.
  await fridgeRow.getByRole('button', { name: 'Edit Fridge', exact: true }).click()
  const editForm = fridgeRow.getByRole('form', { name: 'Edit Fridge', exact: true })
  await editForm.getByLabel('Location name', { exact: true }).fill('My Renamed Fridge')

  expect((await request.post('/_test/locations/scenario', { data: { scenario: 'external-edit-fridge' } })).ok()).toBeTruthy()
  await editForm.getByRole('button', { name: 'Save changes', exact: true }).click()

  // Stale conflict preserves user's unfinished edit and blocks Save until explicit refresh.
  await expect(editForm.getByRole('alert')).toContainText('changed since you opened it')
  await expect(editForm.getByLabel('Location name', { exact: true })).toHaveValue('My Renamed Fridge')
  await expect(editForm.getByRole('button', { name: 'Save changes', exact: true })).toBeDisabled()

  // Explicit refresh displays latest saved Grocy record while keeping unfinished edit intact.
  await editForm.getByRole('button', { name: 'Refresh location', exact: true }).click()
  const latest = editForm.getByRole('complementary', { name: 'Latest saved location details', exact: true })
  await expect(latest).toContainText('Edited directly in Grocy')
  await expect(latest).toContainText('Yes')
  await expect(editForm.getByLabel('Location name', { exact: true })).toHaveValue('My Renamed Fridge')
  await expect(editForm.getByRole('button', { name: 'Save changes', exact: true })).toBeEnabled()

  // Reapplying after review succeeds cleanly.
  await editForm.getByRole('button', { name: 'Save changes', exact: true }).click()
  await expect(manager.getByRole('status')).toContainText('Saved My Renamed Fridge.')

  // 2. Uncertain POST recovery: read-back fails after upstream commits; zero automatic retries.
  await manager.getByRole('button', { name: 'Add storage location', exact: true }).click()
  const createPanel = manager.getByRole('region', { name: 'Add storage location', exact: true })
  await createPanel.getByLabel('Location name', { exact: true }).fill('Hall Closet')

  const writesBefore = (await state(page)).requests.filter(
    ([m, p]: string[]) => m === 'POST' && p === 'objects/locations',
  ).length
  expect((await request.post('/_test/failure/reload')).ok()).toBeTruthy()
  await createPanel.getByRole('button', { name: 'Save location', exact: true }).click()

  await expect(createPanel.getByRole('alert')).toContainText('may have been saved')
  await expect(createPanel.getByRole('button', { name: 'Save location', exact: true })).toBeDisabled()
  const writesAfter = (await state(page)).requests.filter(
    ([m, p]: string[]) => m === 'POST' && p === 'objects/locations',
  ).length
  expect(writesAfter - writesBefore).toBe(1)

  // Explicit Refresh locations shows saved list without assuming success from name alone.
  await createPanel.getByRole('button', { name: 'Refresh locations', exact: true }).click()
  await expect(createPanel.getByRole('status')).toContainText('matching name alone does not confirm')
  await expect(createPanel.getByRole('complementary', { name: 'Refreshed storage locations', exact: true })).toContainText('Hall Closet')
  await expect(createPanel.getByLabel('Location name', { exact: true })).toHaveValue('Hall Closet')
})

test('Contextual location creation preserves parent drafts across product create, product edit, recipe product dialog, and purchased inventory additions', async ({
  page,
  request,
}) => {
  expect((await request.post('/_test/locations/scenario', { data: { scenario: 'inactive-location' } })).ok()).toBeTruthy()

  // 1. Existing product editing: Tea is assigned to inactive "Old Cellar" — preserved cleanly;
  //    cancel contextual creation preserves edit draft; creating a new location selects it by ID.
  await page.goto('/#products')
  await page.getByRole('region', { name: 'Browse products', exact: true }).getByRole('button', { name: 'Tea', exact: false }).click()
  await page.getByRole('button', { name: 'Edit product', exact: true }).click()
  const editProductForm = page.getByRole('form', { name: 'Edit product', exact: true })
  await expect(editProductForm.getByLabel('Where do you normally keep it?')).toHaveValue('9')
  await expect(editProductForm).toContainText('Old Cellar (inactive)')

  // Modify name draft, open contextual location form, then cancel -> draft preserved unchanged.
  await editProductForm.getByLabel('What is it called?').fill('Green Tea')
  await editProductForm.getByRole('button', { name: 'Add a storage location', exact: true }).click()
  const inlineCreate = page.getByRole('region', { name: 'Add a storage location', exact: true })
  await inlineCreate.getByLabel('Location name', { exact: true }).fill('Temporary Name')
  await inlineCreate.getByRole('button', { name: 'Return to product', exact: true }).click()
  await expect(editProductForm.getByLabel('What is it called?')).toHaveValue('Green Tea')
  await expect(editProductForm.getByLabel('Where do you normally keep it?')).toHaveValue('9')

  // Duplicate in contextual creation offers explicit selection of existing active location.
  await editProductForm.getByRole('button', { name: 'Add a storage location', exact: true }).click()
  await inlineCreate.getByLabel('Location name', { exact: true }).fill('Cupboard')
  await inlineCreate.getByRole('button', { name: 'Save location', exact: true }).click()
  await expect(inlineCreate.getByRole('alert')).toContainText('Cupboard')
  await inlineCreate.getByRole('button', { name: 'Use Cupboard', exact: true }).click()
  await expect(editProductForm.getByLabel('What is it called?')).toHaveValue('Green Tea')
  await expect(editProductForm.getByLabel('Where do you normally keep it?')).toHaveValue('2')
  await expect(editProductForm.getByLabel('Where do you normally keep it?')).toBeFocused()

  // Create brand-new location from product edit, verify selected by ID and product saves.
  await editProductForm.getByRole('button', { name: 'Add a storage location', exact: true }).click()
  await inlineCreate.getByLabel('Location name', { exact: true }).fill('Tea Drawer')
  await inlineCreate.getByRole('button', { name: 'Save location', exact: true }).click()
  const teaDrawer = (await state(page)).locations.find((l: { name: string }) => l.name === 'Tea Drawer')
  expect(teaDrawer).toBeTruthy()
  await expect(editProductForm.getByLabel('What is it called?')).toHaveValue('Green Tea')
  await expect(editProductForm.getByLabel('Where do you normally keep it?')).toHaveValue(String(teaDrawer.id))
  await editProductForm.getByRole('button', { name: 'Save product', exact: true }).click()
  await expect(page.getByRole('region', { name: 'Product details', exact: true })).toContainText('Usually kept in: Tea Drawer')

  // 2. Contextual location creation inside ProductCreationDialog opened from Recipe creation (no nested modal).
  await page.goto('/#recipes/new')
  await page.getByLabel('Recipe name').fill('Pantry Chili')
  const ingredient = page.getByRole('group', { name: 'Ingredient 1', exact: true })
  await ingredient.getByLabel('Find a product').fill('Black Beans')
  await ingredient.getByRole('button', { name: 'Create new product', exact: true }).click()
  const dialog = page.getByRole('dialog')
  await expect(page.locator('dialog[open]')).toHaveCount(1)
  await expect(dialog.getByLabel('What is it called?')).toHaveValue('Black Beans')
  await dialog.getByLabel('How do you count or measure it?').selectOption('5')
  await dialog.getByRole('button', { name: 'Add a storage location', exact: true }).click()
  // Still exactly 1 open dialog — no nested native modal.
  await expect(page.locator('dialog[open]')).toHaveCount(1)
  await dialog.getByLabel('Location name', { exact: true }).fill('Spice Shelf')
  await dialog.getByRole('button', { name: 'Save location', exact: true }).click()
  const spiceShelf = (await state(page)).locations.find((l: { name: string }) => l.name === 'Spice Shelf')
  await expect(dialog.getByLabel('What is it called?')).toHaveValue('Black Beans')
  await expect(dialog.getByLabel('How do you count or measure it?')).toHaveValue('5')
  await expect(dialog.getByLabel('Where do you normally keep it?')).toHaveValue(String(spiceShelf.id))
  await dialog.getByRole('button', { name: 'Save product', exact: true }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByLabel('Recipe name')).toHaveValue('Pantry Chili')
  await expect(ingredient).toContainText('Selected: Black Beans')

  // 3. Contextual location creation during purchased-stock additions in Pantry (Inventory).
  await page.goto('/#inventory')
  await page.getByRole('button', { name: 'Bought some', exact: true }).click()
  const addPanel = page.getByRole('region', { name: 'Add what you bought', exact: true })
  await addPanel.getByLabel('Find a product', { exact: true }).fill('Milk')
  await addPanel.getByRole('list', { name: 'Product results' }).getByRole('button', { name: 'Milk', exact: false }).click()
  await addPanel.getByLabel(/^Quantity bought/).fill('3')
  await addPanel.getByLabel('This has no expiry date', { exact: true }).check()
  await addPanel.getByLabel('Note (optional)', { exact: true }).fill('Organic jugs')

  await addPanel.getByRole('button', { name: 'Add a storage location', exact: true }).click()
  await addPanel.getByLabel('Location name', { exact: true }).fill('Basement Fridge')
  await addPanel.getByRole('button', { name: 'Save location', exact: true }).click()

  const basementFridge = (await state(page)).locations.find((l: { name: string }) => l.name === 'Basement Fridge')
  expect(basementFridge).toBeTruthy()
  await expect(addPanel.getByLabel(/^Quantity bought/)).toHaveValue('3')
  await expect(addPanel.getByLabel('Note (optional)', { exact: true })).toHaveValue('Organic jugs')
  await expect(addPanel.getByLabel("Where it's stored")).toHaveValue(String(basementFridge.id))
  await expect(addPanel.getByLabel("Where it's stored")).toBeFocused()

  await addPanel.getByRole('button', { name: 'Review addition', exact: true }).click()
  const reviewPanel = addPanel.getByRole('region', { name: 'Review inventory change', exact: true })
  await expect(reviewPanel).toContainText('Basement Fridge')
  await reviewPanel.getByRole('button', { name: 'Confirm addition', exact: true }).click()
  await expect(page.locator('.inventory-status')).toContainText('Added 3 bottle of Milk')
})

test('Pantry location grouping uses stable IDs: identical slugs stay distinct, rename preserves collapse state, multi-location avoids duplicates, and unavailable stays visible', async ({
  page,
  request,
}) => {
  expect(
    (await request.post('/_test/locations/scenario', { data: { scenario: 'duplicate-slug-and-unavailable' } })).ok(),
  ).toBeTruthy()

  await page.goto('/#inventory')

  // Distinct location IDs 30 ("Garage-Freezer") and 31 ("Garage Freezer") stay separate despite identical slugs.
  const group30 = page.locator('[data-section-id="pantry.location.id:30"]')
  const group31 = page.locator('[data-section-id="pantry.location.id:31"]')
  const multiGroup = page.locator('[data-section-id="pantry.location.special:multiple"]')
  const unavailableGroup = page.locator('[data-section-id="pantry.location.special:unavailable"]')

  await expect(group30).toBeVisible()
  await expect(group31).toBeVisible()
  await expect(multiGroup).toBeVisible()
  await expect(unavailableGroup).toBeVisible()

  await expect(group30).toContainText('Frozen Berries')
  await expect(group30).not.toContainText('Ice Packs')
  await expect(group31).toContainText('Ice Packs')
  await expect(group31).not.toContainText('Frozen Berries')
  await expect(multiGroup.locator('.canister')).toHaveCount(1)
  await expect(multiGroup).toContainText('Milk')
  await expect(unavailableGroup).toContainText('Mystery Jar')

  // ID-based filter chips distinguish ID 30 and ID 31 cleanly.
  await page.locator('[data-location-filter-key="id:30"]').click()
  await expect(page.locator('.canister')).toHaveCount(1)
  await expect(page.getByRole('heading', { name: 'Frozen Berries', exact: true })).toBeVisible()
  await page.locator('[data-location-filter-key="id:30"]').click()

  // Collapse ID 30, then rename location 30 in Settings -> expansion preference stays collapsed on return!
  const group30Trigger = group30.locator('> .ui-collapsible-heading > .ui-collapsible-trigger')
  await group30Trigger.click()
  await expect(group30Trigger).toHaveAttribute('aria-expanded', 'false')

  const manager = await openLocationManager(page)
  const row30 = manager.locator('[data-location-id="30"]')
  await row30.getByRole('button', { name: 'Edit Garage-Freezer', exact: true }).click()
  const edit30 = row30.getByRole('form', { name: 'Edit Garage-Freezer', exact: true })
  await edit30.getByLabel('Location name', { exact: true }).fill('North Deep Freeze')
  await edit30.getByRole('button', { name: 'Save changes', exact: true }).click()
  await expect(manager.getByRole('status')).toContainText('Saved North Deep Freeze.')

  await page.goto('/#inventory')
  const renamedGroup30 = page.locator('[data-section-id="pantry.location.id:30"]')
  const renamedTrigger30 = renamedGroup30.locator('> .ui-collapsible-heading > .ui-collapsible-trigger')
  await expect(renamedTrigger30).toContainText('North Deep Freeze')
  await expect(renamedTrigger30).toHaveAttribute('aria-expanded', 'false')
})

test('Storage location manager renders cleanly without horizontal overflow across Blush, Midnight, and Custom themes', async ({
  page,
}) => {
  await page.goto('/#settings')
  await page.locator('[data-section-id="settings.appearance"] > .ui-collapsible-heading > .ui-collapsible-trigger').click()

  for (const themeLabel of [/Blush/i, /Midnight/i, /Custom theme/i]) {
    await page.getByRole('radio', { name: themeLabel }).check()
    const pantryTrigger = page.locator('[data-section-id="settings.pantry"] > .ui-collapsible-heading > .ui-collapsible-trigger')
    if ((await pantryTrigger.getAttribute('aria-expanded')) !== 'true') {
      await pantryTrigger.click()
    }
    const manageBtn = page.getByRole('button', { name: 'Manage storage locations', exact: true })
    if ((await manageBtn.getAttribute('aria-expanded')) !== 'true') {
      await manageBtn.click()
    }
    await expect(page.getByRole('region', { name: 'Household storage locations', exact: true })).toBeVisible()
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)
    expect(overflow, `Horizontal overflow in theme ${themeLabel}`).toBe(false)
  }
})
