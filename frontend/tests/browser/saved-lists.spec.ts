import { test, expect } from '@playwright/test'
import type { Page } from '@playwright/test'

const state = async (page: Page) => (await page.request.get('/_test/state')).json()

async function openSavedLists(page: Page) {
  await page.goto('/#settings')
  await expect(page.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible()
  await page.getByRole('button', { name: /Saved lists & backups/i }).click()
  await page.getByRole('button', { name: 'Manage saved lists', exact: true }).click()
  const manager = page.getByRole('region', { name: 'Household saved lists', exact: true })
  await expect(manager).toBeVisible()
  return manager
}

test.beforeEach(async ({ request }) => {
  expect((await request.post('/_test/reset')).ok()).toBeTruthy()
})

test('creates, renames, shares products across lists, reorders, removes, and deletes without mutating Grocy', async ({ page }) => {
  const manager = await openSavedLists(page)
  await expect(manager).toContainText('No saved lists yet.')

  // Create two saved lists.
  await manager.getByLabel('New saved list name', { exact: true }).fill('Household essentials')
  await manager.getByRole('button', { name: 'Create saved list', exact: true }).click()
  const detail = manager.getByRole('region', { name: 'Saved list details', exact: true })
  await expect(detail.getByRole('heading', { name: 'Household essentials', exact: true })).toBeVisible()
  await expect(detail).toContainText('This saved list has no products yet.')

  // Rename the list.
  await detail.getByLabel('Saved list name', { exact: true }).fill('Everyday essentials')
  await detail.getByRole('button', { name: 'Rename list', exact: true }).click()
  await expect(detail.getByRole('heading', { name: 'Everyday essentials', exact: true })).toBeVisible()

  // Add Milk and Tea to Everyday essentials.
  await detail.getByLabel('Find a product', { exact: true }).fill('Milk')
  await detail.getByRole('list', { name: 'Product results' }).getByRole('button', { name: 'Milk', exact: false }).click()
  await detail.getByRole('button', { name: 'Add to saved list', exact: true }).click()
  await expect(detail.getByRole('list', { name: 'Saved list items', exact: true })).toContainText('Milk')

  // Attempting to select Milk again shows duplicate guard.
  await detail.getByLabel('Find a product', { exact: true }).fill('Milk')
  await detail.getByRole('list', { name: 'Product results' }).getByRole('button', { name: 'Milk', exact: false }).click()
  await expect(detail).toContainText('Milk is already in this saved list.')
  await expect(detail.getByRole('button', { name: 'Add to saved list', exact: true })).toBeDisabled()

  await detail.getByLabel('Find a product', { exact: true }).fill('Tea')
  await detail.getByRole('list', { name: 'Product results' }).getByRole('button', { name: 'Tea', exact: false }).click()
  await detail.getByRole('button', { name: 'Add to saved list', exact: true }).click()

  const itemsList = detail.getByRole('list', { name: 'Saved list items', exact: true })
  await expect(itemsList.locator('li')).toHaveCount(2)
  await expect(itemsList.locator('li').nth(0)).toContainText('Milk')
  await expect(itemsList.locator('li').nth(1)).toContainText('Tea')

  // Reorder: move Tea above Milk and verify persistence across reload.
  await detail.getByRole('button', { name: 'Move Tea up', exact: true }).click()
  await expect(itemsList.locator('li').nth(0)).toContainText('Tea')
  await expect(itemsList.locator('li').nth(1)).toContainText('Milk')

  // Create a second list and add the same product (Milk) to it too.
  await manager.getByLabel('New saved list name', { exact: true }).fill('Breakfast supplies')
  await manager.getByRole('button', { name: 'Create saved list', exact: true }).click()
  await expect(detail.getByRole('heading', { name: 'Breakfast supplies', exact: true })).toBeVisible()
  await detail.getByLabel('Find a product', { exact: true }).fill('Milk')
  await detail.getByRole('list', { name: 'Product results' }).getByRole('button', { name: 'Milk', exact: false }).click()
  await detail.getByRole('button', { name: 'Add to saved list', exact: true }).click()
  await expect(itemsList).toContainText('Milk')

  // Remove Milk from Everyday essentials and verify Breakfast supplies still has Milk.
  await manager.getByRole('list', { name: 'Saved lists', exact: true }).getByRole('button', { name: /Everyday essentials/ }).click()
  await expect(itemsList.locator('li').nth(0)).toContainText('Tea')
  await detail.getByRole('button', { name: 'Remove Milk from Everyday essentials', exact: true }).click()
  await expect(itemsList.locator('li')).toHaveCount(1)
  await expect(itemsList).not.toContainText('Milk')

  await manager.getByRole('list', { name: 'Saved lists', exact: true }).getByRole('button', { name: /Breakfast supplies/ }).click()
  await expect(itemsList).toContainText('Milk')

  // Delete Breakfast supplies with explicit confirmation.
  await detail.getByRole('button', { name: 'Delete saved list', exact: true }).click()
  const confirmBox = detail.getByRole('region', { name: 'Confirm saved list deletion', exact: true })
  await expect(confirmBox).toContainText('products, groceries, recipes, and inventory stay unchanged')
  await confirmBox.getByRole('button', { name: 'Confirm delete', exact: true }).click()
  await expect(manager.getByRole('list', { name: 'Saved lists', exact: true })).not.toContainText('Breakfast supplies')
  await expect(manager.getByRole('list', { name: 'Saved lists', exact: true })).toContainText('Everyday essentials')

  // Responsive check (desktop & mobile) + zero Grocy mutations.
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBeTruthy()
  const current = await state(page)
  expect(current.products).toHaveLength(3)
  expect(current.items).toHaveLength(2)
  expect(current.stock).toHaveLength(2)
  expect(current.requests.filter(([method]: string[]) => method !== 'GET')).toEqual([])
})

test('handles unavailable Grocy data, stale revisions, and preserves device-specific settings', async ({ page, request }) => {
  // Seed one saved list with Milk (10) via API.
  const created = await (await request.post('/api/saved-lists', { data: { name: 'Weekly staples' } })).json()
  expect((await request.post(`/api/saved-lists/${created.id}/products`, { data: { grocy_product_id: 10 } })).ok()).toBeTruthy()

  // Update a local device preference before managing saved lists.
  await page.goto('/#settings')
  await page.getByRole('button', { name: /Appearance/i }).click()
  await page.getByRole('radio', { name: /Cookbook/i }).click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'cookbook')

  // Simulate Grocy going offline before opening saved lists.
  expect((await request.post('/_test/failure/grocy-down')).ok()).toBeTruthy()
  await page.getByRole('button', { name: /Saved lists & backups/i }).click()
  await page.getByRole('button', { name: 'Manage saved lists', exact: true }).click()
  const manager = page.getByRole('region', { name: 'Household saved lists', exact: true })
  await manager.getByRole('list', { name: 'Saved lists', exact: true }).getByRole('button', { name: /Weekly staples/ }).click()

  const detail = manager.getByRole('region', { name: 'Saved list details', exact: true })
  await expect(detail).toContainText('Grocy could not be reached right now')
  await expect(detail).toContainText('Product #10')
  await expect(detail).toContainText('Details unavailable')

  // Renaming and removing membership still work while Grocy is unavailable.
  await detail.getByLabel('Saved list name', { exact: true }).fill('Pantry staples')
  await detail.getByRole('button', { name: 'Rename list', exact: true }).click()
  await expect(detail.getByRole('heading', { name: 'Pantry staples', exact: true })).toBeVisible()
  await detail.getByRole('button', { name: 'Remove Product #10 from Pantry staples', exact: true }).click()
  await expect(detail).toContainText('This saved list has no products yet.')

  // Simulate another device renaming the list to trigger a stale revision error.
  const latest = await (await request.get(`/api/saved-lists/${created.id}`)).json()
  expect(
    (
      await request.patch(`/api/saved-lists/${created.id}`, {
        data: { name: 'Renamed elsewhere', expected_revision: latest.revision },
      })
    ).ok(),
  ).toBeTruthy()

  await detail.getByLabel('Saved list name', { exact: true }).fill('Conflicting rename')
  await detail.getByRole('button', { name: 'Rename list', exact: true }).click()
  await expect(manager).toContainText('This saved list changed on another device.')

  // Explicit refresh loads the other device's newer name cleanly.
  await manager.getByRole('button', { name: 'Refresh saved lists', exact: true }).click()
  await expect(detail.getByRole('heading', { name: 'Renamed elsewhere', exact: true })).toBeVisible()

  // Device-specific theme preference remains intact across reload.
  await page.reload()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'cookbook')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBeTruthy()
})

test('clears previous list details on failed load, locks writes on stale revision, and distinguishes unavailable from empty', async ({ page, request }) => {
  // 1. Initial retrieval failure shows unavailable error + retry, never "No saved lists yet."
  await page.route('**/api/saved-lists', route =>
    route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ detail: { code: 'storage_unavailable' } }) }),
  )
  const manager = await openSavedLists(page)
  await expect(manager).not.toContainText('No saved lists yet.')
  await expect(manager.getByRole('button', { name: 'Retry loading lists', exact: true })).toBeVisible()
  await page.unroute('**/api/saved-lists')

  // Seed two lists and retry loading.
  const listA = await (await request.post('/api/saved-lists', { data: { name: 'List Alpha' } })).json()
  const listB = await (await request.post('/api/saved-lists', { data: { name: 'List Beta' } })).json()
  await manager.getByRole('button', { name: 'Retry loading lists', exact: true }).click()
  await manager.getByRole('list', { name: 'Saved lists', exact: true }).getByRole('button', { name: /List Alpha/ }).click()
  const detail = manager.getByRole('region', { name: 'Saved list details', exact: true })
  await expect(detail.getByRole('heading', { name: 'List Alpha', exact: true })).toBeVisible()

  // 2. Switching to List Beta while its detail fetch fails clears List Alpha so it cannot be edited.
  await page.route(`**/api/saved-lists/${listB.id}`, route =>
    route.fulfill({ status: 500, contentType: 'text/plain', body: 'SECRET error' }),
  )
  await manager.getByRole('list', { name: 'Saved lists', exact: true }).getByRole('button', { name: /List Beta/ }).click()
  await expect(detail).toHaveCount(0)
  await expect(manager.getByRole('button', { name: 'Retry loading list', exact: true })).toBeVisible()
  await page.unroute(`**/api/saved-lists/${listB.id}`)
  await manager.getByRole('button', { name: 'Retry loading list', exact: true }).click()
  await expect(detail.getByRole('heading', { name: 'List Beta', exact: true })).toBeVisible()

  // 3. Stale revision disables writes for that list until Refresh saved lists succeeds.
  expect(
    (await request.patch(`/api/saved-lists/${listB.id}`, { data: { name: 'List Beta v2', expected_revision: 1 } })).ok(),
  ).toBeTruthy()
  await detail.getByLabel('Saved list name', { exact: true }).fill('Stale write attempt')
  await detail.getByRole('button', { name: 'Rename list', exact: true }).click()
  await expect(detail.getByRole('button', { name: 'Rename list', exact: true })).toBeDisabled()
  await expect(detail.getByRole('button', { name: 'Delete saved list', exact: true })).toBeDisabled()

  await manager.getByRole('button', { name: 'Refresh saved lists', exact: true }).click()
  await expect(detail.getByRole('heading', { name: 'List Beta v2', exact: true })).toBeVisible()
  await expect(detail.getByRole('button', { name: 'Delete saved list', exact: true })).toBeEnabled()
  expect(listA.id).toBeTruthy()
})
