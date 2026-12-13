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
  await page.getByRole('button', { name: /Saved lists & backups/i }).click()
  await page.getByRole('button', { name: 'Manage saved lists', exact: true }).click()
  await expect(page.getByRole('region', { name: 'Saved lists & backups', exact: true })).toContainText('Baking supplies')

  // Deleted selected list returns to All products cleanly on refresh.
  await page.goto('/#products')
  await browse(page).getByLabel('Filter by saved list', { exact: true }).selectOption(morning.id)
  const latestMorning = await (await request.get(`/api/saved-lists/${morning.id}`)).json()
  expect((await request.delete(`/api/saved-lists/${morning.id}?expected_revision=${latestMorning.revision}`)).ok()).toBeTruthy()
  await page.getByRole('button', { name: 'Refresh', exact: true }).click()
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
  await page.getByRole('button', { name: 'Bought some', exact: true }).click()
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
  await inventoryOverview(page).getByLabel('Search pantry', { exact: true }).fill('Tea')
  await expect(inventoryOverview(page).locator('.inventory-cards > li')).toHaveCount(1)
  await expect(inventoryOverview(page)).toContainText('Tea')
  await inventoryOverview(page).getByLabel('Search pantry', { exact: true }).fill('')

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
  await page.getByRole('button', { name: 'Refresh', exact: true }).click()
  await expect(inventoryOverview(page)).toContainText('Stock information is temporarily unavailable.')
  await expect(inventoryOverview(page)).toContainText('Stock unavailable')
  await expect(inventoryOverview(page)).not.toContainText('0 bottle')
  await page.unroute(`**/api/saved-lists/${essentials.id}?include_stock=true`)

  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBeTruthy()
  expect((await state(page)).requests.filter(([method]: string[]) => method !== 'GET')).toEqual([])
})

test('Inventory: reconciles contradictory snapshots, preserves known stock when minimum is unknown, and separates linked aggregate stock', async ({ page, request }) => {
  const essentials = await (await request.post('/api/saved-lists', { data: { name: 'Essentials' } })).json()
  expect((await request.post(`/api/saved-lists/${essentials.id}/products`, { data: { grocy_product_id: 10 } })).ok()).toBeTruthy()
  expect((await request.post(`/api/saved-lists/${essentials.id}/products`, { data: { grocy_product_id: 11 } })).ok()).toBeTruthy()

  await page.goto('/#inventory')
  await expect(inventoryOverview(page)).toContainText('Milk')

  // 1. Snapshot contradiction: inventory says Milk has 3 bottles, saved-list detail claims out_of_stock (0).
  //    Must NOT display "Out of stock" alongside "3 bottle"; must prompt refresh.
  await page.route(`**/api/saved-lists/${essentials.id}?include_stock=true`, async route => {
    const response = await route.fetch()
    const data = await response.json()
    data.items = data.items.map((item: Record<string, unknown>) =>
      item.grocy_product_id === 10
        ? { ...item, current_stock: 0, stock_status: 'out_of_stock', needs_attention: true, is_aggregated_stock: false }
        : item,
    )
    await route.fulfill({ response, json: data })
  })
  await inventoryOverview(page).getByLabel('Filter by saved list', { exact: true }).selectOption(essentials.id)
  const milkCard = inventoryOverview(page).locator('.canister', { hasText: 'Milk' })
  await expect(milkCard).toContainText('Inventory quantities changed between views.')
  await expect(milkCard).toContainText('Stock unavailable')
  await expect(milkCard).not.toContainText('Out of stock')
  await expect(milkCard).not.toContainText('3 bottle')

  // 1b. Mismatched canonical stock unit_id across snapshots (even with equal amount 3) prompts refresh.
  await page.unroute(`**/api/saved-lists/${essentials.id}?include_stock=true`)
  await page.route(`**/api/saved-lists/${essentials.id}?include_stock=true`, async route => {
    const response = await route.fetch()
    const data = await response.json()
    data.items = data.items.map((item: Record<string, unknown>) =>
      item.grocy_product_id === 10
        ? { ...item, unit_id: 6, current_stock: 3, stock_status: 'in_stock', needs_attention: false, is_aggregated_stock: false }
        : item,
    )
    await route.fulfill({ response, json: data })
  })
  await milkCard.getByRole('button', { name: 'Refresh inventory', exact: true }).click()
  await expect(milkCard).toContainText('Inventory units or quantities changed between views.')
  await expect(milkCard).toContainText('Stock unavailable')

  // 2. Known stock with unknown minimum (Milk) + linked aggregated stock without own batches (Tea).
  await page.unroute(`**/api/saved-lists/${essentials.id}?include_stock=true`)
  await page.route(`**/api/saved-lists/${essentials.id}?include_stock=true`, async route => {
    const response = await route.fetch()
    const data = await response.json()
    data.items = data.items.map((item: Record<string, unknown>) => {
      if (item.grocy_product_id === 10) {
        return { ...item, current_stock: 3, min_stock_amount: null, stock_status: 'unavailable', needs_attention: null, is_aggregated_stock: false }
      }
      if (item.grocy_product_id === 11) {
        return { ...item, current_stock: 5, min_stock_amount: 2, stock_status: 'in_stock', needs_attention: false, is_aggregated_stock: true }
      }
      return item
    })
    await route.fulfill({ response, json: data })
  })
  await milkCard.getByRole('button', { name: 'Refresh inventory', exact: true }).click()
  await expect(milkCard).toContainText('Status unavailable')
  await expect(milkCard).toContainText('3')
  await expect(milkCard).toContainText('Minimum stock level is unavailable')
  await expect(milkCard.getByRole('button', { name: 'Use some Milk', exact: true })).toBeVisible()

  const teaCard = inventoryOverview(page).locator('.canister', { hasText: 'Tea' })
  await expect(teaCard).toContainText('Linked stock')
  await expect(teaCard).toContainText('5')
  await expect(teaCard).toContainText('Includes linked sub-product stock.')
  await expect(teaCard.getByRole('button', { name: 'Use some Tea', exact: true })).toHaveCount(0)

  // Existing inventory workflow remains usable for verified own stock.
  await milkCard.getByRole('button', { name: 'Use some Milk', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Used some', exact: true })).toBeVisible()

  await page.unroute(`**/api/saved-lists/${essentials.id}?include_stock=true`)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBeTruthy()
  expect((await state(page)).requests.filter(([method]: string[]) => method !== 'GET')).toEqual([])
})
