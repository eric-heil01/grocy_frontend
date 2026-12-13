import { test, expect } from '@playwright/test'
import type { Page } from '@playwright/test'

const state = async (page: Page) => (await page.request.get('/_test/state')).json()
const browse = (page: Page) => page.getByRole('region', { name: 'Browse products', exact: true })
const productDetails = (page: Page) => page.getByRole('region', { name: 'Product details', exact: true }).last()
const inventoryOverview = (page: Page) => page.getByRole('region', { name: 'What you have', exact: true })

test.beforeEach(async ({ request }) => {
  expect((await request.post('/_test/reset')).ok()).toBeTruthy()
})

test('Products: filters by saved list + search, manages overlapping memberships, creates a list contextually, and handles deleted lists', async ({ page, request }) => {
  const essentials = await (await request.post('/api/saved-lists', { data: { name: 'Essentials' } })).json()
  const morning = await (await request.post('/api/saved-lists', { data: { name: 'Morning' } })).json()
  expect((await request.post(`/api/saved-lists/${essentials.id}/products`, { data: { grocy_product_id: 10 } })).ok()).toBeTruthy()
  expect((await request.post(`/api/saved-lists/${morning.id}/products`, { data: { grocy_product_id: 10 } })).ok()).toBeTruthy()
  expect((await request.post(`/api/saved-lists/${morning.id}/products`, { data: { grocy_product_id: 11 } })).ok()).toBeTruthy()

  await page.goto('/#products')
  await expect(browse(page).getByLabel('Filter by saved list', { exact: true })).toBeVisible()

  // Filter by Essentials -> shows Milk only; combine with search "Tea" -> empty state + return to All products.
  await browse(page).getByLabel('Filter by saved list', { exact: true }).selectOption(essentials.id)
  await expect(browse(page).getByRole('status', { name: 'Active saved-list filter', exact: true })).toContainText('Essentials')
  await expect(browse(page).locator('.catalog-list li')).toHaveCount(1)
  await expect(browse(page)).toContainText('Milk')

  await browse(page).getByLabel('Search products', { exact: true }).fill('Tea')
  await expect(browse(page)).toContainText('No products in "Essentials" match "Tea".')
  await browse(page).getByRole('button', { name: 'Show all products', exact: true }).first().click()
  await expect(browse(page).locator('.catalog-list li')).toHaveCount(1)
  await expect(browse(page)).toContainText('Tea')
  await browse(page).getByLabel('Search products', { exact: true }).fill('')

  // Open Milk details -> sees both memberships, removes Essentials without affecting Morning, creates a new list contextually.
  await browse(page).getByRole('button', { name: 'Milk', exact: false }).click()
  const membership = productDetails(page).getByRole('region', { name: 'Product saved lists', exact: true })
  await expect(membership).toContainText('Essentials')
  await expect(membership).toContainText('Morning')
  await membership.getByRole('button', { name: 'Remove Milk from Essentials', exact: true }).click()
  await expect(membership.getByRole('list', { name: 'Saved lists containing this product', exact: true })).not.toContainText('Essentials')
  await expect(membership.getByRole('list', { name: 'Saved lists containing this product', exact: true })).toContainText('Morning')

  // Contextual list creation keeps Milk open and offers an explicit add action.
  await membership.getByRole('button', { name: 'Create saved list', exact: true }).click()
  await membership.getByLabel('Saved list name', { exact: true }).fill('Baking supplies')
  await membership.getByRole('button', { name: 'Save new list', exact: true }).click()
  await expect(productDetails(page).getByRole('heading', { name: 'Milk', exact: true })).toBeVisible()
  await membership.getByRole('button', { name: 'Add Milk to Baking supplies', exact: true }).click()
  await expect(membership.getByRole('list', { name: 'Saved lists containing this product', exact: true })).toContainText('Baking supplies')

  // Shared sync: Settings sees Baking supplies immediately on navigation.
  await page.getByRole('link', { name: 'Settings', exact: true }).click()
  await page.getByRole('button', { name: 'Manage saved lists', exact: true }).click()
  await expect(page.getByRole('region', { name: 'Household saved lists', exact: true })).toContainText('Baking supplies')

  // Deleted selected list returns to All products cleanly on refresh.
  await page.getByRole('link', { name: 'Products', exact: true }).click()
  await browse(page).getByLabel('Filter by saved list', { exact: true }).selectOption(morning.id)
  const latestMorning = await (await request.get(`/api/saved-lists/${morning.id}`)).json()
  expect((await request.delete(`/api/saved-lists/${morning.id}?expected_revision=${latestMorning.revision}`)).ok()).toBeTruthy()
  await page.getByRole('button', { name: 'Refresh products', exact: true }).click()
  await expect(browse(page)).toContainText('That saved list was removed. Showing all products.')
  await expect(browse(page).getByLabel('Filter by saved list', { exact: true })).toHaveValue('')

  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBeTruthy()
  expect((await state(page)).requests.filter(([method]: string[]) => method !== 'GET')).toEqual([])
})

test('Inventory: filters by saved list including zero-min out-of-stock items, preserves drafts, and never shows unavailable stock as zero', async ({ page, request }) => {
  // Milk (10) has 3 bottles in stock (min 0 -> In stock); Tea (11) has 0 stock (min 0 -> Out of stock).
  const essentials = await (await request.post('/api/saved-lists', { data: { name: 'Essentials' } })).json()
  expect((await request.post(`/api/saved-lists/${essentials.id}/products`, { data: { grocy_product_id: 10 } })).ok()).toBeTruthy()
  expect((await request.post(`/api/saved-lists/${essentials.id}/products`, { data: { grocy_product_id: 11 } })).ok()).toBeTruthy()

  await page.goto('/#inventory')
  // Start an unfinished purchase draft to verify filtering does not overwrite it.
  await page.getByRole('button', { name: 'I bought some', exact: true }).click()
  await page.getByLabel('Find a product', { exact: true }).fill('Milk')
  await page.getByRole('list', { name: 'Product results' }).getByRole('button', { name: 'Milk', exact: false }).click()
  await page.getByLabel(/^Quantity bought/).fill('4')

  await inventoryOverview(page).getByLabel('Filter by saved list', { exact: true }).selectOption(essentials.id)
  await expect(inventoryOverview(page)).toContainText('Milk')
  await expect(inventoryOverview(page)).toContainText('In stock')
  await expect(inventoryOverview(page)).toContainText('Tea')
  await expect(inventoryOverview(page)).toContainText('Out of stock')
  await expect(inventoryOverview(page)).toContainText('0 bottle')

  // Unfinished inventory draft stayed completely intact.
  await expect(page.getByLabel(/^Quantity bought/)).toHaveValue('4')

  // Combine search + saved-list filter.
  await inventoryOverview(page).getByLabel('Search inventory', { exact: true }).fill('Tea')
  await expect(inventoryOverview(page).locator('.inventory-cards > li')).toHaveCount(1)
  await expect(inventoryOverview(page)).toContainText('Tea')
  await inventoryOverview(page).getByLabel('Search inventory', { exact: true }).fill('')

  // Unavailable stock must display Stock unavailable, never 0.
  await page.route(`**/api/saved-lists/${essentials.id}?include_stock=true`, async route => {
    const response = await route.fetch()
    const data = await response.json()
    data.stock_available = false
    data.items = data.items.map((item: Record<string, unknown>) => ({
      ...item,
      current_stock: null,
      stock_status: 'unavailable',
      needs_attention: null,
    }))
    await route.fulfill({ response, json: data })
  })
  await page.getByRole('button', { name: 'Refresh inventory', exact: true }).click()
  await expect(inventoryOverview(page)).toContainText('Stock information is temporarily unavailable.')
  await expect(inventoryOverview(page)).toContainText('Stock unavailable')
  await expect(inventoryOverview(page)).not.toContainText('0 bottle')
  await page.unroute(`**/api/saved-lists/${essentials.id}?include_stock=true`)

  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBeTruthy()
  expect((await state(page)).requests.filter(([method]: string[]) => method !== 'GET')).toEqual([])
})
