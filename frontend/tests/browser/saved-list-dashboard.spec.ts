import { test, expect } from '@playwright/test'
import type { Page, Route } from '@playwright/test'

const STORAGE_KEY = 'pantrybox.preferences.v1'
const DELETED_UUID = '00000000-0000-4000-8000-000000000099'

const state = async (page: Page) => (await page.request.get('/_test/state')).json()

test.beforeEach(async ({ request }) => {
  expect((await request.post('/_test/reset')).ok()).toBeTruthy()
})

test('Dashboard: saved-list sections are disabled by default and issue zero saved-list stock requests', async ({ page, request }) => {
  const created = await (await request.post('/api/saved-lists', { data: { name: 'Essentials' } })).json()
  expect((await request.post(`/api/saved-lists/${created.id}/products`, { data: { grocy_product_id: 10 } })).ok()).toBeTruthy()

  const bulkRequests: string[] = []
  page.on('request', req => {
    if (req.url().includes('/api/saved-lists/dashboard')) bulkRequests.push(req.url())
  })

  await page.goto('/#')
  await expect(page.getByRole('region', { name: 'Dinner tonight', exact: true })).toBeVisible()
  await expect(page.getByRole('region', { name: 'Restock alert · Running low', exact: true })).toBeVisible()
  expect(bulkRequests).toEqual([])
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBeTruthy()
  expect((await state(page)).requests.filter(([method]: string[]) => method !== 'GET')).toEqual([])
})

test('Dashboard: renders bulk saved-list sections in all & attention modes, warns on partial assessment, protects stale responses, refreshes after mutations, and isolates failures', async ({ page, request }) => {
  const morning = await (await request.post('/api/saved-lists', { data: { name: 'Morning' } })).json()
  const watch = await (await request.post('/api/saved-lists', { data: { name: 'Pantry watch' } })).json()
  const emptyList = await (await request.post('/api/saved-lists', { data: { name: 'Empty list' } })).json()

  // Milk (10: 3 bottles, min 0 -> In stock), Tea (11: 0 bottles, min 0 -> Out of stock).
  // Put Milk & Tea in opposite orders across Morning and Pantry watch to verify per-list ordering.
  expect((await request.post(`/api/saved-lists/${morning.id}/products`, { data: { grocy_product_id: 10 } })).ok()).toBeTruthy()
  expect((await request.post(`/api/saved-lists/${morning.id}/products`, { data: { grocy_product_id: 11 } })).ok()).toBeTruthy()
  expect((await request.post(`/api/saved-lists/${watch.id}/products`, { data: { grocy_product_id: 11 } })).ok()).toBeTruthy()
  expect((await request.post(`/api/saved-lists/${watch.id}/products`, { data: { grocy_product_id: 10 } })).ok()).toBeTruthy()

  // Seed device-specific dashboard preferences enabling all 4 saved-list sections (all, attention, empty, deleted).
  await page.addInitScript(
    ({ key, sections }) => {
      window.localStorage.setItem(
        key,
        JSON.stringify({
          version: 1,
          theme: 'slate-cobalt',
          appearance: 'light',
          textSize: 'standard',
          density: 'comfortable',
          householdName: 'My Household',
          landingScreen: '#',
          dashboardSections: sections,
        }),
      )
    },
    {
      key: STORAGE_KEY,
      sections: [
        { id: 'dinner', visible: true },
        { id: `saved-list:${morning.id}`, visible: true, mode: 'all' },
        { id: `saved-list:${watch.id}`, visible: true, mode: 'attention' },
        { id: `saved-list:${emptyList.id}`, visible: true, mode: 'attention' },
        { id: `saved-list:${DELETED_UUID}`, visible: true, mode: 'all' },
        { id: 'groceries', visible: true },
        { id: 'week', visible: true },
        { id: 'lowstock', visible: true },
        { id: 'actions', visible: true },
      ],
    },
  )

  const bulkCalls: string[] = []
  page.on('request', req => {
    if (req.url().includes('/api/saved-lists/dashboard')) bulkCalls.push(req.url())
  })

  await page.goto('/#')

  // 1. Single bulk request loads all enabled sections.
  const morningSection = page.getByRole('region', { name: 'Morning', exact: true })
  const watchSection = page.getByRole('region', { name: 'Pantry watch', exact: true })
  const emptySection = page.getByRole('region', { name: 'Empty list', exact: true })
  const deletedSection = page.getByRole('region', { name: 'Saved list removed', exact: true })

  await expect(morningSection).toBeVisible()
  await expect(watchSection).toBeVisible()
  await expect(emptySection).toBeVisible()
  await expect(deletedSection).toBeVisible()
  expect(bulkCalls.length).toBe(1)

  // All-items mode preserves membership order [Milk, Tea] and stays read-only.
  const morningRows = morningSection.locator('.saved-list-dash-row')
  await expect(morningRows).toHaveCount(2)
  await expect(morningRows.nth(0)).toContainText('Milk')
  await expect(morningRows.nth(0)).toContainText('3 bottle')
  await expect(morningRows.nth(0)).toContainText('In stock')
  await expect(morningRows.nth(1)).toContainText('Tea')
  await expect(morningRows.nth(1)).toContainText('0 bottle')
  await expect(morningRows.nth(1)).toContainText('Out of stock')
  await expect(morningSection.getByRole('button')).toHaveCount(0)

  // Attention mode shows ONLY Tea (Out of stock), omitting Milk (In stock).
  await expect(watchSection.locator('.saved-list-dash-row')).toHaveCount(1)
  await expect(watchSection).toContainText('Tea')
  await expect(watchSection).toContainText('Out of stock')
  await expect(watchSection).not.toContainText('Milk')

  // Empty saved list is distinct from fully stocked.
  await expect(emptySection).toContainText('This saved list has no products yet.')
  await expect(emptySection).not.toContainText('All active products are stocked.')

  // Deleted saved list shows dedicated removed state.
  await expect(deletedSection).toContainText('This saved list is no longer available.')

  // 2. Partial assessment warning + Linked stock indicator (never says "All active products are stocked.").
  await page.route('**/api/saved-lists/dashboard*', async route => {
    const response = await route.fetch()
    const data = await response.json()
    data.lists = data.lists.map((entry: Record<string, unknown>) => {
      if (entry.id === watch.id) {
        return {
          ...entry,
          attention_count: 0,
          unavailable_count: 1,
          items: [
            {
              ...(entry.items as Record<string, unknown>[])[0],
              current_stock: 2,
              min_stock_amount: 1,
              stock_status: 'in_stock',
              needs_attention: false,
              is_aggregated_stock: true,
            },
            {
              ...(entry.items as Record<string, unknown>[])[1],
              current_stock: 3,
              min_stock_amount: null,
              stock_status: 'unavailable',
              needs_attention: null,
              is_aggregated_stock: false,
            },
          ],
        }
      }
      if (entry.id === morning.id) {
        return {
          ...entry,
          items: (entry.items as Record<string, unknown>[]).map((item, idx) =>
            idx === 0 ? { ...item, is_aggregated_stock: true } : item,
          ),
        }
      }
      return entry
    })
    await route.fulfill({ response, json: data })
  })
  await page.getByRole('button', { name: 'Refresh', exact: true }).click()
  await expect(watchSection).toContainText('No confirmed shortages, but 1 product could not be assessed.')
  await expect(watchSection).not.toContainText('All active products are stocked.')
  await expect(morningSection).toContainText('Linked stock')
  await page.unroute('**/api/saved-lists/dashboard*')

  // 3. Outdated async response cannot overwrite a newer dashboard refresh.
  let heldRoute: Route | null = null
  let interceptCount = 0
  await page.route('**/api/saved-lists/dashboard*', async route => {
    interceptCount += 1
    if (interceptCount === 1) {
      heldRoute = route
      return
    }
    const response = await route.fetch()
    const data = await response.json()
    data.lists = data.lists.map((entry: Record<string, unknown>) =>
      entry.id === morning.id ? { ...entry, name: 'Fresh Morning' } : entry,
    )
    await route.fulfill({ response, json: data })
  })
  await page.getByRole('button', { name: 'Refresh', exact: true }).click()
  await expect.poll(() => heldRoute !== null).toBeTruthy()
  await page.getByRole('button', { name: 'Refresh', exact: true }).click()
  const freshMorning = page.getByRole('region', { name: 'Fresh Morning', exact: true })
  await expect(freshMorning).toBeVisible()
  // Release the stale first response (if not already aborted by AbortController); Fresh Morning must stay intact.
  try {
    const staleResponse = await heldRoute!.fetch()
    const staleData = await staleResponse.json()
    staleData.lists = staleData.lists.map((entry: Record<string, unknown>) =>
      entry.id === morning.id ? { ...entry, name: 'Stale Morning' } : entry,
    )
    await heldRoute!.fulfill({ response: staleResponse, json: staleData })
  } catch {
    // Expected when AbortController cancels the superseded in-flight request.
  }
  await expect(freshMorning).toBeVisible()
  await expect(page.getByRole('region', { name: 'Stale Morning', exact: true })).toHaveCount(0)
  await page.unroute('**/api/saved-lists/dashboard*')

  // 4. Storage unavailable (503) and Grocy unavailable keep unrelated built-in sections intact.
  await page.route('**/api/saved-lists/dashboard*', async route => {
    await route.fulfill({
      status: 503,
      json: { detail: { code: 'storage_unavailable', message: 'Saved-list storage is currently unavailable.' } },
    })
  })
  await page.getByRole('button', { name: 'Refresh', exact: true }).click()
  await expect(page.getByRole('region', { name: 'Dinner tonight', exact: true })).toBeVisible()
  await expect(page.getByText('Saved-list storage is currently unavailable. Other dashboard sections remain available.').first()).toBeVisible()
  await page.unroute('**/api/saved-lists/dashboard*')

  await page.route('**/api/saved-lists/dashboard*', async route => {
    const response = await route.fetch()
    const data = await response.json()
    data.grocy_available = false
    data.stock_available = false
    data.lists = data.lists.map((entry: Record<string, unknown>) => ({
      ...entry,
      grocy_available: false,
      stock_available: false,
      attention_count: 0,
      unavailable_count: (entry.items as unknown[]).length,
      items: (entry.items as Record<string, unknown>[]).map(item => ({
        ...item,
        status: 'unavailable',
        name: null,
        current_stock: null,
        stock_status: 'unavailable',
        needs_attention: null,
      })),
    }))
    await route.fulfill({ response, json: data })
  })
  await page.getByRole('button', { name: 'Refresh', exact: true }).click()
  await expect(morningSection).toContainText('Grocy is temporarily unavailable.')
  await expect(morningSection).not.toContainText('0 bottle')
  await page.unroute('**/api/saved-lists/dashboard*')

  // 5. Refresh after relevant mutations: rename Morning in Settings & buy Tea in Inventory.
  await page.getByRole('link', { name: 'Settings', exact: true }).click()
  await page.getByRole('button', { name: 'Manage saved lists', exact: true }).click()
  const manager = page.getByRole('region', { name: 'Household saved lists', exact: true })
  await manager.getByRole('button', { name: 'Morning', exact: false }).click()
  const renameForm = manager.getByRole('form', { name: 'Rename saved list', exact: true })
  await renameForm.getByLabel('Saved list name', { exact: true }).fill('Breakfast staples')
  await renameForm.getByRole('button', { name: 'Rename list', exact: true }).click()
  await expect(manager).toContainText('Renamed saved list to "Breakfast staples".')

  // Purchase 2 bottles of Tea in Inventory so Pantry watch becomes fully stocked.
  await page.getByRole('link', { name: 'Inventory', exact: true }).click()
  await page.getByRole('button', { name: 'I bought some', exact: true }).click()
  await page.getByLabel('Find a product', { exact: true }).fill('Tea')
  await page.getByRole('list', { name: 'Product results' }).getByRole('button', { name: 'Tea', exact: false }).click()
  await page.getByLabel(/^Quantity bought/).fill('2')
  await page.getByLabel('This has no expiry date', { exact: true }).check()
  await page.getByRole('button', { name: 'Review addition', exact: true }).click()
  await page.getByRole('button', { name: 'Confirm addition', exact: true }).click()
  await expect(page.locator('.inventory-status')).toContainText('Added 2 bottle of Tea.')

  // Return to Home: renamed list and updated stock status appear automatically.
  await page.getByRole('link', { name: 'Home', exact: true }).click()
  const renamedSection = page.getByRole('region', { name: 'Breakfast staples', exact: true })
  await expect(renamedSection).toBeVisible()
  await expect(renamedSection).toContainText('2 bottle')
  await expect(watchSection).toContainText('All active products are stocked.')

  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBeTruthy()
})
