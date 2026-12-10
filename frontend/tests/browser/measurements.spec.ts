import { test, expect } from '@playwright/test'
import type { Page } from '@playwright/test'

const state = async (page: Page) => (await page.request.get('/_test/state')).json()
const browse = (page: Page) => page.getByRole('region', { name: 'Browse products', exact: true })
const details = (page: Page) => page.getByRole('region', { name: 'Product details', exact: true }).last()
const groceryRow = (page: Page, name: string) => page.locator('.grocery-row').filter({ hasText: name })

test.beforeEach(async ({ request }) => {
  expect((await request.post('/_test/reset')).ok()).toBeTruthy()
})

test('Phase 9D: creates preset and custom measurements from Settings and inline during product creation', async ({ page }) => {
  await page.goto('/#settings')
  await page.getByRole('button', { name: 'Manage measurements', exact: true }).click()
  const manager = page.getByRole('region', { name: 'Household measurements', exact: true })
  await manager.getByLabel('Start with a preset').selectOption('pound')
  await expect(manager.getByLabel('Singular name')).toHaveValue('Pound')
  await expect(manager.getByLabel('Plural name')).toHaveValue('Pounds')
  await manager.getByRole('button', { name: 'Save measurement', exact: true }).click()
  await expect(manager.getByRole('status')).toContainText('Saved Pound.')

  // Duplicate attempt does not perform another POST and alerts the user.
  await manager.getByLabel('Singular name').fill('pound')
  await manager.getByLabel('Plural name').fill('pounds')
  await manager.getByRole('button', { name: 'Save measurement', exact: true }).click()
  await expect(manager.getByRole('alert')).toContainText('That measurement already exists')

  let current = await state(page)
  const pound = current.units.find((u: { name: string }) => u.name === 'Pound')
  expect(pound).toMatchObject({
    name: 'Pound',
    name_plural: 'Pounds',
    description: 'Pantrybox measurement standard v1 [pound]',
  })
  expect(
    current.requests.filter(([method, path]: string[]) => method === 'POST' && path === 'objects/quantity_units'),
  ).toHaveLength(1)

  // Inline measurement creation inside Add product keeps the product form draft intact.
  await page.getByRole('link', { name: 'Products', exact: true }).click()
  await page.getByRole('button', { name: 'Add product', exact: true }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('What is it called?').fill('Oats')
  await dialog.getByRole('button', { name: 'Add a measurement', exact: true }).click()
  await dialog.getByLabel('Singular name').fill('Scoop')
  await dialog.getByLabel('Plural name').fill('Scoops')
  await dialog.getByRole('button', { name: 'Save measurement', exact: true }).click()
  await expect(dialog.getByLabel('What is it called?')).toHaveValue('Oats')
  await dialog.getByLabel('Where do you normally keep it?').selectOption('2')
  await dialog.getByRole('button', { name: 'Save product', exact: true }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)

  current = await state(page)
  const scoop = current.units.find((u: { name: string }) => u.name === 'Scoop')
  expect(scoop).toBeTruthy()
  expect(current.products.find((p: { name: string }) => p.name === 'Oats')).toMatchObject({
    qu_id_stock: scoop.id,
    qu_id_purchase: scoop.id,
  })
})

test('Phase 9E1: configures purchase measurement and uses canonical stock amounts across Groceries and Inventory', async ({ page }) => {
  await page.goto('/#products')
  await browse(page).getByRole('button', { name: 'Tea', exact: false }).click()
  await expect(details(page)).toContainText('Usually bought in: bottle')
  await details(page).getByRole('button', { name: 'Set up purchase measurement', exact: true }).click()

  const setup = page.getByRole('region', { name: 'Purchase measurement setup', exact: true })
  await setup.getByRole('combobox', { name: 'Purchase measurement', exact: true }).selectOption('6')
  await setup.getByLabel('How many bottle in 1 pack?').fill('6')
  await setup.getByRole('button', { name: 'Review purchase measurement', exact: true }).click()

  const purchaseReview = page.getByRole('region', { name: 'Review purchase measurement', exact: true })
  await expect(purchaseReview).toContainText('Buy Tea in pack?')
  await expect(purchaseReview).toContainText('1 pack = 6 bottle')
  // Review is strictly read-only.
  expect((await state(page)).requests.filter(([method]: string[]) => method !== 'GET')).toEqual([])

  await purchaseReview.getByRole('button', { name: 'Confirm purchase measurement', exact: true }).click()
  await expect(details(page)).toContainText('Usually bought in: pack')
  await expect(details(page)).toContainText('1 pack = 6 bottle')

  let current = await state(page)
  expect(current.conversions).toHaveLength(2)
  expect(current.products.find((p: { id: string }) => p.id === '11')).toMatchObject({
    qu_id_stock: '5',
    qu_id_purchase: 6,
  })

  // Groceries: enter 2 packs -> previews 12 bottles -> saves canonical 12 with qu_id 6 -> displays both.
  await page.getByRole('link', { name: 'Groceries', exact: true }).click()
  const add = page.getByRole('region', { name: 'Add an item' })
  await add.getByLabel('Find a product').fill('Tea')
  await add.getByRole('button', { name: 'Tea bottle', exact: true }).click()
  await add.getByRole('combobox', { name: 'Measurement', exact: true }).selectOption('6')
  await add.getByLabel(/^Quantity/).fill('2')
  await expect(add.getByText('Inventory quantity: 12 bottle')).toBeVisible()
  await add.getByRole('button', { name: 'Add to list', exact: true }).click()
  await expect(groceryRow(page, 'Tea')).toContainText('2 pack')
  await expect(groceryRow(page, 'Tea')).toContainText('(12 bottle)')

  current = await state(page)
  expect(current.items.find((item: { product_id: number }) => item.product_id === 11)).toMatchObject({
    amount: 12,
    qu_id: 6,
  })

  // Inventory: add 2 packs (= 12 bottles), then consume 1 pack (= 6 bottles).
  await page.getByRole('link', { name: 'Inventory', exact: true }).click()
  await page.getByRole('button', { name: 'I bought some', exact: true }).click()
  await page.getByLabel('Find a product', { exact: true }).fill('Tea')
  await page.getByRole('list', { name: 'Product results' }).getByRole('button', { name: 'Tea', exact: false }).click()
  const inventoryUnit = page.getByRole('combobox', { name: 'Measurement', exact: true })
  await inventoryUnit.selectOption('6')
  await page.getByLabel(/^Quantity bought/).fill('2')
  await expect(page.getByText('Inventory quantity: 12 bottle')).toBeVisible()
  await page.getByRole('button', { name: 'Back to inventory', exact: true }).click()
  await page.getByRole('button', { name: 'I bought some', exact: true }).click()
  await expect(inventoryUnit).toHaveValue('6')
  await expect(page.getByText('Inventory quantity: 12 bottle')).toBeVisible()
  await page.getByLabel('Where will you keep it?').selectOption('2')
  await page.getByLabel('This has no expiry date', { exact: true }).check()
  await page.getByRole('button', { name: 'Review addition', exact: true }).click()
  const invReview = page.getByRole('region', { name: 'Review inventory change' })
  await expect(invReview).toContainText('Add 12 bottle of Tea?')
  await expect(invReview).toContainText('2 pack (= 12 bottle)')
  await invReview.getByRole('button', { name: 'Confirm addition', exact: true }).click()
  await expect(page.locator('.inventory-status')).toContainText('Added 12 bottle of Tea. You now have 12 bottle.')

  await page.getByRole('button', { name: 'I used some', exact: true }).click()
  await page.getByLabel('Which product did you use?').selectOption('11')
  await page.getByRole('radio', { name: /Cupboard/i }).check()
  await inventoryUnit.selectOption('6')
  await page.getByLabel(/^Quantity used/).fill('1')
  await expect(page.getByText('Inventory quantity: 6 bottle')).toBeVisible()
  await page.getByRole('button', { name: 'Review use', exact: true }).click()
  await expect(invReview).toContainText('Use 6 bottle of Tea?')
  await expect(invReview).toContainText('1 pack (= 6 bottle)')
  await invReview.getByRole('button', { name: 'Confirm use', exact: true }).click()
  await expect(page.locator('.inventory-status')).toContainText('Used 6 bottle of Tea. You now have 6 bottle.')

  current = await state(page)
  expect(current.stock.find((row: { product_id: number }) => row.product_id === 11)).toMatchObject({ amount: 6 })
})

test('Phase 9E1: auto-fills standard preset ratios and recovers safely after an uncertain purchase setup write', async ({ page, request }) => {
  const ounce = await (
    await request.post('/api/measurements', { data: { name: 'Ounce', name_plural: 'Ounces', preset: 'ounce' } })
  ).json()
  const pound = await (
    await request.post('/api/measurements', { data: { name: 'Pound', name_plural: 'Pounds', preset: 'pound' } })
  ).json()
  const flour = await (
    await request.post('/api/product-catalog', { data: { name: 'Flour', unit_id: ounce.id, location_id: 2 } })
  ).json()

  await page.goto('/#products')
  await browse(page).getByRole('button', { name: 'Flour', exact: false }).click()
  await details(page).getByRole('button', { name: 'Set up purchase measurement', exact: true }).click()

  const setup = page.getByRole('region', { name: 'Purchase measurement setup', exact: true })
  await setup.getByRole('combobox', { name: 'Purchase measurement', exact: true }).selectOption(String(pound.id))
  await expect(setup.getByLabel('How many Ounce in 1 Pound?')).toHaveValue('16')
  await expect(setup).toContainText('Standard measurement ratio: 1 Pound = 16 Ounce.')

  await setup.getByRole('button', { name: 'Review purchase measurement', exact: true }).click()
  const writes = async () => (await state(page)).requests.filter(([method]: string[]) => method !== 'GET')
  const initialWrites = await writes()
  // The first attempt fails before MockGrocy applies the conversion.
  expect((await request.post('/_test/failure/write')).ok()).toBeTruthy()
  await setup.getByRole('button', { name: 'Confirm purchase measurement', exact: true }).click()
  await expect(setup.getByRole('button', { name: 'Check saved status', exact: true })).toBeVisible()
  await setup.getByRole('button', { name: 'Return to product', exact: true }).click()

  // Recovery lock persists across reload and lets the user verify state without retrying blindly.
  await page.reload()
  await browse(page).getByRole('button', { name: 'Flour', exact: false }).click()
  await details(page).getByRole('button', { name: 'Set up purchase measurement', exact: true }).click()
  await expect(setup.getByRole('button', { name: 'Check saved status', exact: true })).toBeVisible()
  await setup.getByRole('button', { name: 'Check saved status', exact: true }).click()
  await expect(setup.getByRole('button', { name: 'Confirm purchase measurement', exact: true })).toBeVisible()
  expect(await writes()).toEqual(initialWrites)
  // This time the conversion is saved, but its read-back fails before the product update.
  expect((await request.post('/_test/failure/reload')).ok()).toBeTruthy()
  await setup.getByRole('button', { name: 'Confirm purchase measurement', exact: true }).click()
  await setup.getByRole('button', { name: 'Check saved status', exact: true }).click()
  await expect(setup).toContainText('A matching conversion already exists')
  const conversionWrite = ['POST', 'objects/quantity_unit_conversions', {
    product_id: flour.id, from_qu_id: pound.id, to_qu_id: ounce.id, factor: 16,
  }]
  expect((await writes()).slice(initialWrites.length)).toEqual([conversionWrite])
  await setup.getByRole('button', { name: 'Confirm purchase measurement', exact: true }).click()
  await expect(details(page)).toContainText('Usually bought in: Pound')
  await expect(details(page)).toContainText('1 Pound = 16 Ounce')
  expect((await writes()).slice(initialWrites.length)).toEqual([
    conversionWrite,
    ['PUT', `objects/products/${flour.id}`, { qu_id_purchase: pound.id }],
  ])
})
