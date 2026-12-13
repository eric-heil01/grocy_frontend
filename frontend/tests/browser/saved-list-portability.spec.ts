import { test, expect } from '@playwright/test'
import type { Page } from '@playwright/test'

const state = async (page: Page) => (await page.request.get('/_test/state')).json()

test.beforeEach(async ({ request }) => {
  expect((await request.post('/_test/reset')).ok()).toBeTruthy()
})

test('Saved-list portability: exports JSON, round-trips without enabling dashboard sections, resolves conflicts/duplicates/skips, and enforces uncertain-write recovery', async ({ page, request }) => {
  const morning = await (await request.post('/api/saved-lists', { data: { name: 'Morning' } })).json()
  expect((await request.post(`/api/saved-lists/${morning.id}/products`, { data: { grocy_product_id: 11 } })).ok()).toBeTruthy()
  expect((await request.post(`/api/saved-lists/${morning.id}/products`, { data: { grocy_product_id: 10 } })).ok()).toBeTruthy()

  await page.goto('/#settings')
  await page.getByRole('button', { name: 'Manage saved lists', exact: true }).click()
  const portability = page.getByRole('region', { name: 'Export and import saved lists', exact: true })
  await expect(portability).toBeVisible()

  // 1. Export JSON download produces timestamped portable file with preserved order.
  const downloadPromise = page.waitForEvent('download')
  await portability.getByRole('button', { name: 'Export JSON', exact: true }).click()
  const download = await downloadPromise
  expect(download.suggestedFilename()).toMatch(/^pantrybox-saved-lists-\d{8}T\d{6}Z\.json$/)
  await expect(portability).toContainText('Exported 1 saved list')

  // Capture exported JSON via API to verify round-trip after deleting original list.
  const exportedJson = await (await request.get('/api/saved-lists/export')).text()
  const latestMorning = await (await request.get(`/api/saved-lists/${morning.id}`)).json()
  expect((await request.delete(`/api/saved-lists/${morning.id}?expected_revision=${latestMorning.revision}`)).ok()).toBeTruthy()
  await page.getByRole('button', { name: 'Refresh saved lists', exact: true }).click()

  // 2. Round-trip import restores list with exact matches and does NOT auto-enable dashboard sections.
  await portability.getByLabel('Select saved-lists JSON file (max 512 KiB)', { exact: true }).setInputFiles({
    name: 'roundtrip.json',
    mimeType: 'application/json',
    buffer: Buffer.from(exportedJson, 'utf-8'),
  })
  const previewRegion = portability.getByRole('region', { name: 'Import preview and confirmation', exact: true })
  await expect(previewRegion).toBeVisible()
  await expect(previewRegion).toContainText('Exact match')
  await previewRegion.getByRole('button', { name: 'Confirm import', exact: true }).click()
  await expect(portability).toContainText('Imported 1 saved list: Morning.')
  await expect(portability).toContainText('Imported lists were not added to your dashboard automatically.')

  // Verify dashboard still has zero saved-list sections configured.
  const configuredSections = page.getByRole('list', { name: 'Configured dashboard sections', exact: true })
  await expect(configuredSections).not.toContainText('Morning')

  // 3. Cross-installation JSON with conflict, name+unit match, missing item, duplicate destination check, and skip.
  const crossInstall = {
    format: 'pantrybox.saved-lists',
    schema_version: 1,
    exported_at: '2026-12-12T18:55:00Z',
    grocy_metadata_complete: true,
    warnings: [],
    lists: [
      {
        id: morning.id, // conflicts with restored Morning!
        name: 'Morning',
        items: [
          // Source ID #999 -> matched by unique name + unit to Milk (#10)
          { position: 0, grocy_product_id: 999, product_name: 'Milk', stock_unit_id: 99, stock_unit_name: 'bottle' },
          // Unresolved product (Coffee) -> user will skip or map
          { position: 1, grocy_product_id: 888, product_name: 'Coffee', stock_unit_id: 99, stock_unit_name: 'bottle' },
        ],
      },
    ],
  }
  await portability.getByLabel('Select saved-lists JSON file (max 512 KiB)', { exact: true }).setInputFiles({
    name: 'cross-install.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(crossInstall), 'utf-8'),
  })
  await expect(previewRegion).toContainText('Matched by name & unit')
  await expect(previewRegion).toContainText('Not found')
  // Confirm is disabled while Coffee is unresolved.
  await expect(previewRegion.getByRole('button', { name: 'Confirm import', exact: true })).toBeDisabled()

  // Map Coffee to Milk (#10) -> triggers duplicate destination product alert and keeps Confirm disabled!
  await previewRegion.getByRole('button', { name: 'Select product', exact: true }).click()
  await previewRegion.getByLabel('Find a product', { exact: true }).fill('Milk')
  await previewRegion.getByRole('list', { name: 'Product results' }).getByRole('button', { name: 'Milk', exact: false }).click()
  await expect(previewRegion).toContainText('Duplicate destination product in this list.')
  await expect(previewRegion.getByRole('button', { name: 'Confirm import', exact: true })).toBeDisabled()

  // Explicitly skip Coffee -> Confirm becomes enabled!
  await previewRegion.getByRole('button', { name: 'Skip Coffee', exact: true }).click()
  await expect(previewRegion.getByRole('button', { name: 'Confirm import', exact: true })).toBeEnabled()

  // 4. Uncertain write (500) locks further imports without auto-retry and recovers cleanly via Refresh saved lists.
  let confirmCalls = 0
  await page.route('**/api/saved-lists/import/confirm', async route => {
    confirmCalls += 1
    await route.fulfill({ status: 500, body: 'Simulated uncertain failure' })
  })
  await previewRegion.getByRole('button', { name: 'Confirm import', exact: true }).click()
  expect(confirmCalls).toBe(1)
  await expect(portability).toContainText('A previous import could not be confirmed.')
  await expect(previewRegion.getByRole('button', { name: 'Confirm import', exact: true })).toBeDisabled()
  await page.unroute('**/api/saved-lists/import/confirm')

  await portability.getByRole('button', { name: 'Refresh saved lists', exact: true }).click()
  await expect(previewRegion.getByRole('button', { name: 'Confirm import', exact: true })).toBeEnabled()

  // Confirm the renamed copy import cleanly.
  await previewRegion.getByRole('button', { name: 'Confirm import', exact: true }).click()
  await expect(portability).toContainText('Imported 1 saved list: Morning (imported).')
  await expect(portability).toContainText('1 item(s) skipped.')

  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBeTruthy()
  expect((await state(page)).requests.filter(([method]: string[]) => method !== 'GET')).toEqual([])
})
