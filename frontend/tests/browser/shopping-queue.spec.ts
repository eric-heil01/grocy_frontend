import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'

type Request = [string, string, Record<string, unknown> | null]
async function state(page: Page) {
  return (await page.request.get('/_test/state')).json()
}
async function writes(page: Page): Promise<Request[]> {
  return (await state(page)).requests.filter(([method]: Request) => method !== 'GET')
}
/** Recipe ingredients are in stock units. Milk has 3 bottles in stock and an open entry on Weekly shop. */
async function recipe(page: Page, name: string, ingredients: [number, number][]) {
  const draft = await page.request.post('/api/recipe-creations', { data: { name, base_servings: 2, instructions: 'Stir.',
    ingredients: ingredients.map(([product_id, amount]) => ({ product_id, unit_id: 5, amount })) } })
  const { ticket } = await draft.json()
  const saved = await page.request.post('/api/recipe-creations/' + ticket + '/save')
  return (await saved.json()).recipe_id as number
}
async function rice(page: Page) {
  const response = await page.request.post('/api/product-catalog', { data: { name: 'Rice', unit_id: 5, location_id: 1 } })
  expect(response.ok()).toBeTruthy()
  return (await response.json()).id as number
}
const item = (page: Page, name: string) => page.locator('.queue-item').filter({ has: page.getByRole('heading', { name, exact: true }) })
const addButton = (page: Page, name: string) => item(page, name).getByRole('button', { name: new RegExp(`^Add .*${name} to `) })
const destination = (page: Page) => page.locator('.shopping-queue').getByLabel('Shopping list')
const queueOpen = (page: Page) => page.getByRole('button', { name: 'Review missing groceries' })

test.beforeEach(async ({ request }) => { await request.post('/_test/reset') })

test('several shortages are reviewed and added one confirmation at a time; progress survives refresh', async ({ page }) => {
  const riceId = await rice(page)
  const id = await recipe(page, 'Queue soup', [[10, 5], [11, 2], [riceId, 1]])
  await page.goto('/#groceries')
  await page.getByRole('button', { name: 'Free-text item' }).click()
  await page.getByLabel('Item name / note').fill('Sponges')
  const stock = (await state(page)).stock
  const before = await writes(page)

  await page.goto('/#recipes/' + id + '/ingredients')
  await page.getByLabel('Servings to check').fill('4')
  await expect(page.getByText(/Missing: 7 bottle/)).toBeVisible()
  await queueOpen(page).click()
  await expect(page.getByRole('heading', { name: 'Review missing groceries' })).toBeVisible()
  await expect(page.getByText('Queue soup · 4 servings')).toBeVisible()
  const milk = page.getByRole('checkbox', { name: 'Milk' })
  await expect(page.getByRole('checkbox', { name: 'Tea' })).toBeChecked()
  await expect(page.getByRole('checkbox', { name: 'Rice' })).toBeChecked()
  // Already on a list: shown, never preselected and never subtracted.
  await expect(milk).not.toBeChecked()
  await expect(page.locator('.queue-candidates li').filter({ has: milk })).toContainText('Missing 7 bottle')
  await expect(page.locator('.queue-candidates li').filter({ has: milk })).toContainText('Already on shopping lists: 1 entry')
  await milk.check()
  await page.getByRole('button', { name: 'Review 3 selected' }).click()

  const list = destination(page)
  await expect(list).toHaveValue('2')
  await expect(item(page, 'Milk')).toContainText('Already on Weekly shop (1 entry)')
  await expect(item(page, 'Milk')).toContainText('2 bottle · Whole milk')
  await list.selectOption({ label: 'Supplies' })
  await expect(item(page, 'Milk')).toContainText('Not on Supplies.')
  await item(page, 'Tea').getByLabel(/^Quantity/).fill('5')
  await item(page, 'Tea').getByLabel('Note (optional)').fill('Loose leaf')
  await item(page, 'Rice').getByLabel(/^Quantity/).fill('0')
  await expect(item(page, 'Rice').getByRole('alert')).toContainText('greater than 0')
  await expect(addButton(page, 'Rice')).toBeDisabled()
  await item(page, 'Rice').getByLabel(/^Quantity/).fill('2')
  expect(await writes(page)).toEqual(before)

  await addButton(page, 'Tea').click()
  await expect(page.getByText(/Tea added to Supplies\. Next: Rice\./)).toBeVisible()
  await expect(item(page, 'Tea')).toContainText('Added to Supplies: 5 bottle')
  await expect(page.getByRole('heading', { name: 'Rice', exact: true })).toBeFocused()
  await expect(item(page, 'Tea').getByRole('button')).toHaveCount(0)
  await expect(page.getByText('1 of 3 added.')).toBeVisible()
  let added = (await writes(page)).slice(before.length)
  expect(added).toEqual([['POST', 'objects/shopping_list', { shopping_list_id: 3, product_id: 11, amount: 5, note: 'Loose leaf', done: 0, qu_id: 5 }]])

  await page.reload()
  await expect(item(page, 'Tea')).toContainText('Added to Supplies: 5 bottle')
  await expect(item(page, 'Rice').getByLabel(/^Quantity/)).toHaveValue('2')
  await expect(destination(page)).toHaveValue('3')
  await page.getByRole('link', { name: 'Return to ingredient review' }).click()
  await expect(page.getByLabel('Servings to check')).toHaveValue('4')
  await expect(queueOpen(page)).toBeFocused()
  await queueOpen(page).click()
  await page.getByRole('button', { name: 'Change selection' }).click()
  await expect(page.getByRole('checkbox', { name: 'Tea' })).toBeDisabled()
  await expect(page.getByText(/Added in this queue:.*5 bottle to Supplies/)).toBeVisible()
  await page.getByRole('button', { name: 'Review 2 selected' }).click()
  await destination(page).selectOption({ label: 'Weekly shop' })
  await expect(addButton(page, 'Rice')).toHaveText('Add 2 bottle Rice to Weekly shop')
  await addButton(page, 'Rice').click()
  await expect(page.getByRole('heading', { name: 'Milk', exact: true })).toBeFocused()
  await item(page, 'Milk').getByRole('button', { name: 'Remove Milk from queue' }).click()
  await expect(page.getByText('2 of 2 added. Every queued grocery has been handled.')).toBeVisible()

  added = (await writes(page)).slice(before.length)
  expect(added.map(([method, path, body]) => [method, path, body?.shopping_list_id, body?.product_id])).toEqual([
    ['POST', 'objects/shopping_list', 3, 11], ['POST', 'objects/shopping_list', 2, riceId]])
  expect((await state(page)).stock).toEqual(stock)
  await page.goto('/#groceries')
  await expect(page.getByLabel('Item name / note')).toHaveValue('Sponges')
  expect(await writes(page)).toHaveLength(before.length + 2)
})

test('changed units and rejected writes stop the item and require review without writing', async ({ page }) => {
  const riceId = await rice(page)
  const id = await recipe(page, 'Queue rice', [[11, 2], [riceId, 1]])
  const before = await writes(page)
  await page.goto('/#recipes/' + id + '/ingredients')
  await queueOpen(page).click()
  await page.getByRole('button', { name: 'Review 2 selected' }).click()
  await page.route('**/api/product-catalog/11', async route => {
    const response = await route.fetch()
    await route.fulfill({ response, json: { ...(await response.json()), unit_id: 6, unit_name: 'pack' } })
  })
  await addButton(page, 'Tea').click()
  await expect(item(page, 'Tea')).toContainText('Needs review · Its stock unit changed to pack')
  await expect(addButton(page, 'Tea')).toBeDisabled()
  await page.unroute('**/api/product-catalog/11')

  await page.route('**/api/shopping-lists/*/items', route => route.request().method() === 'POST'
    ? route.fulfill({ status: 409, json: { detail: 'The product\'s stock unit changed.' } }) : route.fallback())
  await addButton(page, 'Rice').click()
  await expect(item(page, 'Rice')).toContainText(/Needs review · Its stock unit changed.*Nothing was added/)
  await expect(page.getByText('Check whether')).toHaveCount(0)
  expect(await writes(page)).toEqual(before)
  await page.unroute('**/api/shopping-lists/*/items')

  await page.getByRole('button', { name: 'Refresh list and shortages' }).click()
  await expect(item(page, 'Rice')).toContainText('Refreshed after a product change')
  await expect(item(page, 'Tea')).toContainText('Refreshed after a product change')
  await addButton(page, 'Rice').click()
  await expect(item(page, 'Rice')).toContainText('Added to Weekly shop: 1 bottle')
  expect((await writes(page)).slice(before.length).map(([m, p]) => [m, p])).toEqual([['POST', 'objects/shopping_list']])
})

test('failed writes, lost responses and failed reloads pause the queue until a deliberate comparison', async ({ page }) => {
  const riceId = await rice(page)
  const id = await recipe(page, 'Queue tea', [[11, 2], [riceId, 1]])
  const before = await writes(page)
  await page.goto('/#recipes/' + id + '/ingredients')
  await queueOpen(page).click()
  await page.getByRole('button', { name: 'Review 2 selected' }).click()
  const warning = page.locator('.queue-uncertain')

  // An upstream failure is ambiguous: the queue pauses, even for other products.
  await page.request.post('/_test/failure/write')
  await addButton(page, 'Tea').click()
  await expect(warning).toContainText('Check whether Tea was added')
  await expect(warning).toContainText('No reliable response was received.')
  await expect(page.getByRole('heading', { name: 'Check whether Tea was added' })).toBeFocused()
  await expect(addButton(page, 'Rice')).toBeDisabled()
  await expect(page.getByRole('button', { name: 'Change selection' })).toBeDisabled()
  await page.reload()
  await expect(warning).toContainText('Adding 2 bottle of Tea to Weekly shop may or may not have been saved')
  await expect(page.getByRole('button', { name: /It was/ })).toHaveCount(0)
  await page.getByRole('button', { name: 'Refresh Weekly shop and compare' }).click()
  await expect(warning).toContainText('No Tea entries.')
  await page.getByRole('button', { name: 'It was not added. Keep in queue' }).click()
  await expect(item(page, 'Tea')).toContainText('Not found when you compared the list')
  expect(await writes(page)).toEqual(before)

  // A lost response after Grocy stored the entry.
  await page.route('**/api/shopping-lists/*/items', async route => {
    if (route.request().method() !== 'POST') return route.fallback()
    await route.fetch()
    await route.abort('timedout')
  })
  await addButton(page, 'Tea').click()
  await expect(warning).toContainText('Check whether Tea was added')
  await page.unroute('**/api/shopping-lists/*/items')
  await page.reload()
  await page.getByRole('button', { name: 'Refresh Weekly shop and compare' }).click()
  await expect(warning.locator('.queue-entries')).toContainText('2 bottle')
  await page.getByRole('button', { name: 'It was added. Mark as done' }).click()
  await expect(item(page, 'Tea')).toContainText('Added to Weekly shop: 2 bottle · Marked as added after you compared the list.')
  await expect(page.getByRole('heading', { name: 'Tea', exact: true })).toBeFocused()

  // Grocy stores the entry but the following list read fails: never assumed to be either outcome.
  let wrote = false
  await page.route('**/api/shopping-lists/*/items', async route => {
    if (route.request().method() === 'POST') { wrote = true; return route.fallback() }
    if (!wrote) return route.fallback()
    wrote = false
    await route.fulfill({ status: 502, json: { detail: 'Unable to confirm the Grocy request.' } })
  })
  await addButton(page, 'Rice').click()
  await expect(warning).toContainText('Grocy accepted the request, but the list could not be reloaded afterwards.')
  await page.unroute('**/api/shopping-lists/*/items')
  await page.getByRole('button', { name: 'Refresh Weekly shop and compare' }).click()
  await expect(warning.locator('.queue-entries')).toContainText('1 bottle')
  await page.getByRole('button', { name: 'It was added. Mark as done' }).click()
  await expect(page.getByText('2 of 2 added.')).toBeVisible()

  await page.reload()
  await expect(page.getByText('2 of 2 added.')).toBeVisible()
  const added = (await writes(page)).slice(before.length)
  expect(added.map(([method, path, body]) => [method, path, body?.product_id])).toEqual([
    ['POST', 'objects/shopping_list', 11], ['POST', 'objects/shopping_list', riceId]])
})

test('unsupported ingredients need manual review and keep the individual grocery workflow', async ({ page }) => {
  // Two positions for the same product are assessed as one combined shortage.
  const id = await recipe(page, 'Queue mix', [[11, 1], [11, 2], [10, 1]])
  await page.route('**/requirements*', async route => {
    const response = await route.fetch()
    const data = await response.json()
    const [tea, milk] = data.ingredients
    Object.assign(milk, { state: 'manual', reason: 'This ingredient has a variable amount.', required: null, shortage: null, suggested_amount: null })
    data.ingredients.push({ ...tea, product_id: 10, product_name: 'Thirds', shortage: '1/3', suggested_amount: null, positions: [{ ...tea.positions[0], id: 998 }] },
      { ...tea, product_id: null, product_name: 'Unavailable product (unknown)', state: 'manual', reason: 'The product is unavailable.', positions: [{ ...tea.positions[0], id: 997 }] },
      { ...tea, product_name: 'Flour', state: 'manual', reason: 'Current stock could not be verified.', positions: [{ ...tea.positions[0], id: 996 }] })
    data.included_recipes = [{ recipe_id: 21, name: 'Curry', servings: '1' }]
    data.complete = false
    await route.fulfill({ response, json: data })
  })
  await page.goto('/#groceries')
  await page.getByRole('button', { name: 'Free-text item' }).click()
  await page.getByLabel('Item name / note').fill('Sponges')
  const before = await writes(page)
  await page.goto('/#recipes/' + id + '/ingredients')
  await queueOpen(page).click()
  await expect(page.getByRole('checkbox')).toHaveCount(1)
  await expect(page.locator('.queue-candidates li').filter({ has: page.getByRole('checkbox', { name: 'Tea' }) })).toContainText('Missing 3 bottle')
  const manual = page.getByRole('region', { name: 'Needs manual review' })
  for (const text of ['Curry', 'Included recipe', 'variable amount', '1/3 bottle', 'cannot be entered', 'The product is unavailable.', 'Current stock could not be verified.'])
    await expect(manual).toContainText(text)
  await expect(manual.getByRole('button', { name: /Open Unavailable/ })).toHaveCount(0)

  await manual.getByRole('button', { name: 'Open Milk in groceries' }).click()
  await expect(page.getByText(/Replace its inputs with/)).toBeVisible()
  await page.getByRole('button', { name: 'Keep current draft' }).click()
  await expect(page.getByLabel('Item name / note')).toHaveValue('Sponges')
  await page.getByRole('button', { name: 'Return to shopping queue' }).click()
  await expect(page.getByRole('heading', { name: 'Review missing groceries' })).toBeVisible()
  await manual.getByRole('button', { name: 'Open Thirds in groceries' }).click()
  await page.getByRole('button', { name: 'Use Thirds', exact: true }).click()
  await expect(page.getByRole('spinbutton', { name: /^Quantity/ })).toHaveValue('')
  expect(await writes(page)).toEqual(before)
})

test('cooking and an unfinished dinner draft survive a queue addition', async ({ page }) => {
  await recipe(page, 'Queue tea', [[11, 2]])
  await page.goto('/#meals')
  await page.getByRole('button', { name: 'Add dinner' }).first().click()
  const form = page.getByRole('form', { name: 'Add dinner' })
  await form.getByLabel('Find a recipe').fill('queue')
  await form.getByRole('button', { name: 'Queue tea', exact: true }).click()
  await form.getByLabel('Dinner date').fill('2030-03-14')
  await form.getByLabel('Servings').fill('6')
  const before = await writes(page)
  await form.getByRole('button', { name: 'Start cooking' }).click()
  await page.getByRole('checkbox', { name: 'Tea' }).check()
  await queueOpen(page).click()
  await expect(page.getByText('Queue tea · 6 servings')).toBeVisible()
  await page.getByRole('button', { name: 'Review 1 selected' }).click()
  await expect(addButton(page, 'Tea')).toHaveText('Add 6 bottle Tea to Weekly shop')
  await addButton(page, 'Tea').click()
  await expect(page.getByText('1 of 1 added. Every queued grocery has been handled.')).toBeFocused()
  await page.getByRole('link', { name: 'Return to cooking' }).click()
  await expect(page.getByLabel('Cooking servings')).toHaveValue('6')
  await expect(page.getByRole('checkbox', { name: 'Tea' })).toBeChecked()
  await expect(queueOpen(page)).toBeFocused()

  // A changed serving count asks before replacing the queue.
  await page.getByLabel('Cooking servings').fill('8')
  await queueOpen(page).click()
  await expect(page.getByText(/prepared for 6 servings\. The cooking session now uses 8 servings/)).toBeVisible()
  await page.getByRole('button', { name: 'Keep this queue' }).click()
  await expect(page.getByText('1 of 1 added.')).toBeVisible()
  await page.getByRole('link', { name: 'Return to cooking' }).click()
  await page.getByRole('link', { name: 'Return to dinner draft' }).click()
  await expect(form.getByLabel('Find a recipe')).toHaveValue('queue')
  await expect(form.getByLabel('Dinner date')).toHaveValue('2030-03-14')
  await expect(form.getByLabel('Servings')).toHaveValue('6')
  await expect(form).toContainText('Selected recipe: Queue tea')
  expect((await writes(page)).slice(before.length).map(([m, p]) => [m, p])).toEqual([['POST', 'objects/shopping_list']])
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy()
})

test('a saved dinner returns intact; without session storage the queue explains its recovery limits', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(window, 'sessionStorage', { get() { throw new Error('Storage disabled') } }))
  const id = await recipe(page, 'Queue tea', [[11, 2]])
  const { today } = await (await page.request.get('/api/meals')).json()
  await page.request.post('/api/meals', { data: { recipe_id: id, day: today, recipe_servings: 3 } })
  const before = await writes(page)
  await page.goto('/#meals')
  const dinner = page.locator('.planned-meal').filter({ hasText: 'Queue tea' })
  await dinner.getByRole('button', { name: 'Check ingredients' }).click()
  await queueOpen(page).click()
  await expect(page.getByRole('note')).toContainText('Session storage is unavailable in this tab.')
  await expect(page.getByText('Queue tea · 3 servings')).toBeVisible()
  await page.getByRole('checkbox', { name: 'Tea' }).uncheck()
  await expect(page.getByRole('button', { name: 'Review 0 selected' })).toBeDisabled()
  await page.getByRole('link', { name: 'Return to ingredient review' }).click()
  await expect(page.getByLabel('Servings to check')).toHaveValue('3')
  await queueOpen(page).click()
  await expect(page.getByRole('checkbox', { name: 'Tea' })).not.toBeChecked()
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Shopping queue unavailable' })).toBeVisible()
  await expect(page.getByText(/check the list in Groceries before adding it again/)).toBeVisible()
  await page.goto('/#meals')
  await dinner.getByRole('button', { name: 'Check ingredients' }).click()
  await page.getByRole('link', { name: 'Return to planned dinner' }).click()
  await expect(dinner.getByRole('button', { name: 'Check ingredients' })).toBeFocused()
  expect(await writes(page)).toEqual(before)
})

test('a reload while an addition is in flight restores the checkpoint instead of forgetting it', async ({ page }) => {
  const id = await recipe(page, 'Queue tea', [[11, 2]])
  const before = await writes(page)
  await page.goto('/#recipes/' + id + '/ingredients')
  await queueOpen(page).click()
  await page.getByRole('button', { name: 'Review 1 selected' }).click()
  await item(page, 'Tea').getByLabel('Note (optional)').fill('Green')
  // Hold the request in the browser; it never reaches the backend.
  await page.route('**/api/shopping-lists/*/items', route => route.request().method() === 'POST' ? undefined : route.fallback())
  await addButton(page, 'Tea').click()
  await expect(item(page, 'Tea')).toContainText('Adding…')
  // Reloading cancels the held request before it reaches the backend.
  await page.reload()
  await page.unroute('**/api/shopping-lists/*/items')
  const warning = page.locator('.queue-uncertain')
  await expect(warning).toContainText('This tab was reloaded or closed while the addition was being sent.')
  await expect(warning).toContainText('with the note “Green”')
  await expect(addButton(page, 'Tea')).toBeDisabled()
  await expect(item(page, 'Tea').getByRole('button', { name: 'Remove Tea from queue' })).toBeDisabled()
  await page.getByRole('button', { name: 'Refresh Weekly shop and compare' }).click()
  await expect(warning).toContainText('No Tea entries.')
  await page.getByRole('button', { name: 'It was not added. Keep in queue' }).click()
  await expect(addButton(page, 'Tea')).toBeEnabled()
  await expect(item(page, 'Tea').getByLabel('Note (optional)')).toHaveValue('Green')
  expect(await writes(page)).toEqual(before)
})
