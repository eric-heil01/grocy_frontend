import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'

type Request = [string, string, Record<string, unknown> | null]
async function state(page: Page) {
  return (await page.request.get('/_test/state')).json()
}
async function writes(page: Page): Promise<Request[]> {
  return (await state(page)).requests.filter(([method]: Request) => method !== 'GET')
}
async function stockWrites(page: Page) {
  return (await writes(page)).filter(([, path]) => path.startsWith('stock/'))
}
/** Milk has 3 bottles: 2 in the Fridge (First batch) and 1 opened in the Cupboard (Second batch). Tea has none. */
async function recipe(page: Page, name = 'Cocoa') {
  const draft = await page.request.post('/api/recipe-creations', { data: { name, base_servings: 2, instructions: 'Warm the milk.',
    ingredients: [{ product_id: 10, unit_id: 5, amount: 1 }, { product_id: 11, unit_id: 5, amount: 1 }] } })
  const { ticket } = await draft.json()
  return (await (await page.request.post('/api/recipe-creations/' + ticket + '/save')).json()).recipe_id as number
}
async function plan(page: Page, recipeId: number, servings: number) {
  const { today } = await (await page.request.get('/api/meals')).json()
  expect((await page.request.post('/api/meals', { data: { day: today, recipe_id: recipeId, recipe_servings: servings } })).ok()).toBeTruthy()
}
const ingredient = (page: Page, name: string) => page.locator('.cooking-columns li').filter({ has: page.getByRole('checkbox', { name, exact: true }) })
const recordUse = (page: Page, name: string) => page.getByRole('button', { name: `Record use of ${name} in inventory` })
async function startCooking(page: Page, id: number) {
  await page.goto('/#recipes/' + id)
  await page.getByRole('button', { name: 'Start cooking', exact: true }).click()
  await expect(page.getByLabel('Cooking servings')).toBeVisible()
}
const batch = (page: Page, note: string) => page.getByRole('radio', { name: new RegExp(note) })

test.beforeEach(async ({ request }) => { await request.post('/_test/reset') })

test('a saved dinner records one reviewed batch and returns to the same refreshed cooking session', async ({ page }) => {
  const id = await recipe(page)
  await plan(page, id, 4)
  const before = await writes(page)
  await page.goto('/#meals')
  const dinner = page.locator('.planned-meal').filter({ hasText: 'Cocoa' })
  await dinner.getByRole('button', { name: 'Start cooking' }).click()
  await expect(page.getByLabel('Cooking servings')).toHaveValue('4')
  await page.getByRole('checkbox', { name: 'Tea', exact: true }).check()
  await expect(ingredient(page, 'Milk')).toContainText('2 bottle required')
  await expect(ingredient(page, 'Milk')).toContainText('In stock: 3 bottle')
  await recordUse(page, 'Milk').click()

  await expect(page.getByRole('heading', { name: 'Pantry', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Used some', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByLabel('Which product did you use?')).toHaveValue('10')
  await expect(page.getByLabel('Recipe reference')).toContainText('Cocoa needs 2 bottle for 4 servings. This is not submitted.')
  await expect(page.getByLabel(/^Quantity used/)).toHaveValue('')
  await expect(page.getByRole('radio', { checked: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Review use' })).toBeDisabled()
  expect(await writes(page)).toEqual(before)

  await batch(page, 'Second batch').check()
  await page.getByLabel(/^Quantity used/).fill('1')
  await page.getByRole('button', { name: 'Review use' }).click()
  const review = page.getByRole('region', { name: 'Review inventory change' })
  await expect(review.getByRole('heading', { name: 'Use 1 bottle of Milk?' })).toBeVisible()
  await expect(review).toContainText('Cupboard')
  await expect(review).toContainText('2 bottle')
  expect(await writes(page)).toEqual(before)

  await page.getByRole('button', { name: 'Confirm use' }).click()
  await expect(page.getByText('Used 1 bottle of Milk. You now have 2 bottle.')).toBeVisible()
  expect((await writes(page)).slice(before.length)).toEqual([['POST', 'stock/products/10/consume',
    { amount: 1, stock_entry_id: 'batch-cupboard', location_id: 2, spoiled: false, allow_subproduct_substitution: false }]])

  await page.getByRole('button', { name: 'Return to cooking' }).click()
  await expect(page.getByLabel('Cooking servings')).toHaveValue('4')
  await expect(ingredient(page, 'Milk')).toContainText('In stock: 2 bottle')
  await expect(recordUse(page, 'Milk')).toBeFocused()
  await expect(page.getByRole('checkbox', { name: 'Tea', exact: true })).toBeChecked()
  // A stock transaction never marks preparation progress.
  await expect(page.getByRole('checkbox', { name: 'Milk', exact: true })).not.toBeChecked()
  await expect(page.locator('.recipe-instructions')).toHaveText('Warm the milk.')
  await page.getByRole('link', { name: 'Return to planned dinner' }).click()
  await expect(dinner.getByRole('button', { name: 'Start cooking' })).toBeFocused()
  expect(await stockWrites(page)).toHaveLength(1)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy()
})

test('two dinners sharing a recipe each return to their own session; several batches need separate confirmations', async ({ page }) => {
  const id = await recipe(page)
  await plan(page, id, 2)
  await plan(page, id, 6)
  await page.goto('/#meals')
  const small = page.locator('.planned-meal').filter({ hasText: '2 servings' })
  const large = page.locator('.planned-meal').filter({ hasText: '6 servings' })
  await large.getByRole('button', { name: 'Start cooking' }).click()
  await page.getByRole('checkbox', { name: 'Milk', exact: true }).check()
  await page.getByRole('link', { name: 'Return to planned dinner' }).click()
  await small.getByRole('button', { name: 'Start cooking' }).click()
  await expect(page.getByLabel('Cooking servings')).toHaveValue('2')
  await page.getByLabel('Cooking servings').fill('3')
  await recordUse(page, 'Milk').click()
  await expect(page.getByLabel('Recipe reference')).toContainText('Cocoa needs 1.5 bottle for 3 servings')

  // Use from two batches: each one is selected, reviewed and confirmed on its own.
  for (const [note, amount, left] of [['First batch', '1', '2'], ['Second batch', '0.5', '1.5']]) {
    await expect(page.getByRole('radio', { checked: true })).toHaveCount(0)
    await batch(page, note).check()
    await page.getByLabel(/^Quantity used/).fill(amount)
    await page.getByRole('button', { name: 'Review use' }).click()
    await page.getByRole('button', { name: 'Confirm use' }).click()
    await expect(page.getByText(`Used ${amount} bottle of Milk. You now have ${left} bottle.`)).toBeVisible()
  }
  expect((await stockWrites(page)).map(([, , body]) => [body?.stock_entry_id, body?.amount])).toEqual([['batch-fridge', 1], ['batch-cupboard', 0.5]])

  await page.getByRole('button', { name: 'Return to cooking' }).click()
  await expect(page.getByLabel('Cooking servings')).toHaveValue('3')
  await expect(page.getByRole('checkbox', { name: 'Milk', exact: true })).not.toBeChecked()
  await expect(ingredient(page, 'Milk')).toContainText('In stock: 1.5 bottle')
  await page.getByRole('link', { name: 'Return to planned dinner' }).click()
  await expect(small.getByRole('button', { name: 'Start cooking' })).toBeFocused()
  await large.getByRole('button', { name: 'Start cooking' }).click()
  await expect(page.getByLabel('Cooking servings')).toHaveValue('6')
  await expect(page.getByRole('checkbox', { name: 'Milk', exact: true })).toBeChecked()
  await expect(ingredient(page, 'Milk')).toContainText('Missing 1.5 bottle · In stock: 1.5 bottle')
})

test('an unfinished inventory draft is never replaced silently, and an unfinished dinner draft survives', async ({ page }) => {
  await recipe(page)
  await page.goto('/#inventory')
  await page.getByRole('button', { name: 'Bought some', exact: true }).click()
  await page.getByRole('main').getByLabel('Find a product').fill('Tea')
  await page.locator('.search-results').getByRole('button', { name: 'Tea', exact: false }).click()
  await page.getByLabel(/^Quantity bought/).fill('4')
  await page.getByRole('main').getByLabel('Note (optional)').fill('Keep this purchase')

  await page.goto('/#meals')
  await page.getByRole('button', { name: 'Add dinner' }).first().click()
  const form = page.getByRole('form', { name: 'Add dinner' })
  await form.getByLabel('Find a recipe').fill('coc')
  await form.getByRole('button', { name: 'Cocoa', exact: true }).click()
  await form.getByLabel('Dinner date').fill('2030-03-14')
  await form.getByLabel('Servings').fill('2.5')
  const before = await writes(page)
  await form.getByRole('button', { name: 'Start cooking' }).click()
  await page.getByRole('checkbox', { name: 'Milk', exact: true }).check()
  await recordUse(page, 'Milk').click()

  await expect(page.getByRole('complementary', { name: 'Incoming cooking ingredient' })).toContainText('Replace it with Milk?')
  await expect(page.getByLabel(/^Quantity bought/)).toHaveValue('4')
  await page.getByRole('button', { name: 'Keep current draft' }).click()
  await expect(page.getByRole('main').getByLabel('Note (optional)')).toHaveValue('Keep this purchase')
  await page.reload()
  await expect(page.getByLabel(/^Quantity bought/)).toHaveValue('4')
  await page.getByRole('button', { name: 'Return to cooking' }).click()
  await expect(page.getByLabel('Cooking servings')).toHaveValue('2.5')
  await expect(page.getByRole('checkbox', { name: 'Milk', exact: true })).toBeChecked()

  await recordUse(page, 'Milk').click()
  await page.getByRole('button', { name: 'Use Milk' }).click()
  await expect(page.getByLabel('Which product did you use?')).toHaveValue('10')
  await expect(page.getByLabel(/^Quantity used/)).toHaveValue('')
  await expect(page.getByRole('radio', { checked: true })).toHaveCount(0)
  // Untouched handoff inputs are not an unfinished draft: the next ingredient applies directly.
  await page.getByRole('button', { name: 'Return to cooking' }).click()
  await recordUse(page, 'Tea').click()
  await expect(page.getByRole('complementary', { name: 'Incoming cooking ingredient' })).toHaveCount(0)
  await expect(page.getByLabel('Which product did you use?')).toHaveValue('11')
  await expect(page.getByText('There is no selectable stock for this product.')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Review use' })).toBeDisabled()

  await page.getByRole('button', { name: 'Return to cooking' }).click()
  await page.getByRole('link', { name: 'Return to dinner draft' }).click()
  await expect(form.getByLabel('Find a recipe')).toHaveValue('coc')
  await expect(form.getByLabel('Dinner date')).toHaveValue('2030-03-14')
  await expect(form.getByLabel('Servings')).toHaveValue('2.5')
  await expect(form).toContainText('Selected recipe: Cocoa')
  expect(await writes(page)).toEqual(before)
})

test('stale stock is rejected and pauses inventory until an explicit refresh', async ({ page }) => {
  const id = await recipe(page)
  await startCooking(page, id)
  await recordUse(page, 'Milk').click()
  await batch(page, 'First batch').check()
  await page.getByLabel(/^Quantity used/).fill('1')
  await page.getByRole('button', { name: 'Review use' }).click()
  // Another client changes the same product after the review was prepared.
  const details = await (await page.request.get('/api/inventory/products/10')).json()
  expect((await page.request.post('/api/inventory/products/10/consume', { data: { amount: 1, unit_id: 5,
    expected_version: details.product.version, entry_id: 202 } })).ok()).toBeTruthy()
  const before = await stockWrites(page)
  await page.getByRole('button', { name: 'Confirm use' }).click()
  await expect(page.getByRole('alert')).toContainText('This product or its stock changed.')
  await expect(page.getByRole('alert')).toContainText('No change will be retried automatically.')
  expect(await stockWrites(page)).toEqual(before)
  await page.getByRole('button', { name: 'Refresh', exact: true }).click()
  await expect(page.getByText('Compare the quantities with your previous change')).toBeVisible()
  await expect(page.getByRole('radio', { name: /Second batch/ })).toHaveCount(0)
  await page.getByRole('button', { name: 'Return to cooking' }).click()
  await expect(ingredient(page, 'Milk')).toContainText('In stock: 2 bottle')
})

test('failed and lost writes keep the recovery state through refresh, without retries, until compared', async ({ page }) => {
  const id = await recipe(page)
  await startCooking(page, id)
  await page.getByRole('checkbox', { name: 'Tea', exact: true }).check()
  await recordUse(page, 'Milk').click()
  await batch(page, 'Second batch').check()
  await page.getByLabel(/^Quantity used/).fill('1')
  await page.getByRole('button', { name: 'Review use' }).click()
  await page.request.post('/_test/failure/write')
  await page.getByRole('button', { name: 'Confirm use' }).click()
  await expect(page.getByRole('alert').first()).toContainText('This change may have been saved.')
  expect(await stockWrites(page)).toEqual([])

  await page.reload()
  await expect(page.getByRole('alert').filter({ hasText: 'A previous stock change may have completed' }))
    .toContainText('Using 1 bottle of Milk at Cupboard')
  await expect(page.getByRole('button', { name: 'Review use' })).toBeDisabled()
  await page.getByRole('button', { name: 'Return to cooking' }).click()
  await expect(page.getByRole('checkbox', { name: 'Tea', exact: true })).toBeChecked()
  await expect(ingredient(page, 'Milk')).toContainText('In stock: 3 bottle')
  // Recording use again cannot proceed while the earlier outcome is unresolved.
  await recordUse(page, 'Milk').click()
  await expect(page.getByRole('complementary', { name: 'Incoming cooking ingredient' })).toBeVisible()
  await page.getByRole('button', { name: 'Use Milk' }).click()
  await expect(page.getByRole('button', { name: 'Review use' })).toBeDisabled()
  expect(await stockWrites(page)).toEqual([])
  await page.getByRole('button', { name: 'Refresh', exact: true }).click()
  await expect(page.getByText('Inventory refreshed.')).toBeVisible()
  await page.getByRole('button', { name: 'I reviewed this change' }).click()

  // Lost response after Grocy recorded the use.
  await page.route('**/api/inventory/products/10/consume', async route => {
    await route.fetch()
    await route.abort('timedout')
  })
  await batch(page, 'Second batch').check()
  await page.getByLabel(/^Quantity used/).fill('1')
  await page.getByRole('button', { name: 'Review use' }).click()
  await page.getByRole('button', { name: 'Confirm use' }).click()
  await expect(page.getByRole('alert').first()).toContainText('This change may have been saved.')
  await page.unroute('**/api/inventory/products/10/consume')
  await page.reload()
  await expect(page.getByRole('button', { name: 'Review use' })).toBeDisabled()
  await page.getByRole('button', { name: 'Refresh', exact: true }).click()
  await expect(page.getByRole('radio', { name: /Second batch/ })).toHaveCount(0)
  await page.getByRole('button', { name: 'Return to cooking' }).click()
  await expect(ingredient(page, 'Milk')).toContainText('In stock: 2 bottle')
  expect((await stockWrites(page)).map(([, path, body]) => [path, body?.stock_entry_id])).toEqual([['stock/products/10/consume', 'batch-cupboard']])
})

test('unsupported and invalid ingredients offer no inventory suggestion', async ({ page }) => {
  const id = await recipe(page)
  await page.route('**/requirements*', async route => {
    const response = await route.fetch()
    const data = await response.json()
    const [milk, tea] = data.ingredients
    Object.assign(milk, { state: 'manual', reason: 'This ingredient has a variable amount.', required: null, stock: null, shortage: null })
    Object.assign(tea, { product_id: null, product_name: 'Unavailable product (unknown)', state: 'manual', reason: 'The product is unavailable.', required: null })
    data.included_recipes = [{ recipe_id: 21, name: 'Curry', servings: '1' }]
    data.complete = false
    await route.fulfill({ response, json: data })
  })
  const before = await writes(page)
  await startCooking(page, id)
  await expect(page.getByText('Ingredient check incomplete.')).toBeVisible()
  await expect(ingredient(page, 'Milk')).toContainText('Manual review. This ingredient has a variable amount. No inventory quantity is suggested.')
  await expect(page.getByText('The product is unavailable.')).toBeVisible()
  await expect(page.getByRole('button', { name: /^Record use of/ })).toHaveCount(0)
  await page.unroute('**/requirements*')
  await page.getByLabel('Cooking servings').fill('0')
  await expect(page.getByRole('alert')).toContainText('positive serving')
  await expect(page.getByRole('button', { name: /^Record use of/ })).toHaveCount(0)
  await page.getByLabel('Cooking servings').fill('2')
  await expect(recordUse(page, 'Milk')).toBeVisible()
  expect(await writes(page)).toEqual(before)
})
