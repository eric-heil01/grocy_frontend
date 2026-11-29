import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import { STORAGE_KEY } from '../../src/theme/preferences.ts'

const listApi = /\/api\/recipe-library(?:\?.*)?$/
const searchBox = (page: Page) => page.getByRole('searchbox', { name: 'Search recipes' })
const recipeLink = (page: Page, name: string) => page.getByRole('link', { name, exact: true })

test.beforeEach(async ({ request }) => {
  expect((await request.post('/_test/reset')).ok()).toBeTruthy()
})

test('browse from an unfinished dinner, search, read ingredients and return to the same form', async ({ page }) => {
  await page.goto('/#meals')
  await page.getByRole('button', { name: 'Add dinner' }).first().click()
  const dinner = page.getByRole('form', { name: 'Add dinner' })
  const day = await page.locator('.meal-day time').nth(2).getAttribute('datetime')
  await dinner.getByLabel('Dinner date').fill(day!)
  await dinner.getByLabel('Find a recipe').fill('cur')
  await dinner.getByRole('button', { name: 'Curry', exact: true }).click()
  await dinner.getByLabel('Servings').fill('3.5')

  await page.getByRole('link', { name: 'Browse recipes' }).press('Enter')
  await expect(page.getByRole('heading', { name: 'Recipe library' })).toBeVisible()
  await expect(recipeLink(page, 'Pasta')).toBeVisible()
  await expect(recipeLink(page, 'Curry')).toBeVisible()
  await expect(page.getByRole('link', { name: 'Internal plan' })).toHaveCount(0)
  await searchBox(page).fill('no matching dinner')
  await expect(page.getByText(/no recipes match/i)).toBeVisible()
  await searchBox(page).fill('pAsT')
  await expect(recipeLink(page, 'Pasta')).toBeVisible()
  await expect(recipeLink(page, 'Curry')).toHaveCount(0)
  await recipeLink(page, 'Pasta').press('Enter')
  await expect(page).toHaveURL(/#recipes\/20$/)
  await expect(page.getByRole('heading', { name: 'Pasta', exact: true })).toBeFocused()
  await expect(page.getByRole('main')).toContainText(/2 servings/i)
  const ingredients = page.getByRole('region', { name: 'Ingredients' })
  await expect(ingredients).toContainText('Milk')
  await expect(ingredients).toContainText(/0\.5\s+bottle/i)
  await expect(ingredients).toContainText('For the sauce')
  await expect(page.getByRole('region', { name: 'Instructions' })).toContainText('Toss with pasta.')

  await page.getByRole('link', { name: 'Back to recipes' }).press('Enter')
  await expect(recipeLink(page, 'Pasta')).toBeFocused()
  await expect(recipeLink(page, 'Pasta')).toHaveCSS('outline-style', 'solid')
  await expect(searchBox(page)).toHaveValue('pAsT')
  await page.getByRole('link', { name: 'Back to meals' }).press('Enter')
  await expect(page.getByRole('link', { name: 'Browse recipes' })).toBeFocused()
  await expect(dinner.getByLabel('Dinner date')).toHaveValue(day!)
  await expect(dinner.getByLabel('Servings')).toHaveValue('3.5')
  await expect(dinner.getByLabel('Find a recipe')).toHaveValue('cur')
  await expect(dinner).toContainText('Selected recipe: Curry')
  const state = await (await page.request.get('/_test/state')).json()
  expect(state.meals).toEqual([])
  expect(state.requests.filter(([method]: string[]) => method !== 'GET')).toEqual([])
})

test('library distinguishes loading, an unavailable collection, and an empty collection', async ({ page }) => {
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  let fail = true
  await page.route(listApi, async route => {
    await pending
    if (fail) return route.fulfill({ status: 502, body: 'private upstream text' })
    return route.fulfill({ json: [] })
  })
  await page.goto('/#recipes')
  await expect(page.getByRole('main').getByRole('status')).toContainText(/loading/i)
  release()
  await expect(page.getByRole('alert')).toBeVisible()
  await expect(page.getByRole('main')).not.toContainText('private upstream text')
  fail = false
  await page.getByRole('button', { name: 'Try again' }).click()
  await expect(page.getByText(/no recipes/i)).toBeVisible()
  await expect(page.getByRole('alert')).toHaveCount(0)
})

test('a direct recipe link recovers from a failed read and explains empty ingredients and instructions', async ({ page }) => {
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  let fail = true
  await page.route('**/api/recipe-library/21', async route => {
    await pending
    if (fail) return route.fulfill({ status: 503, body: 'private upstream text' })
    return route.continue()
  })
  await page.goto('/#recipes/21')
  await expect(page.getByRole('main').getByRole('status')).toContainText(/loading/i)
  release()
  await expect(page.getByRole('alert')).toBeVisible()
  await expect(page.getByRole('main')).not.toContainText('private upstream text')
  fail = false
  await page.getByRole('button', { name: 'Try again' }).click()
  await expect(page.getByRole('heading', { name: 'Curry', exact: true })).toBeVisible()
  await expect(page.getByRole('region', { name: 'Ingredients' })).toContainText(/no ingredients/i)
  await expect(page.getByRole('region', { name: 'Instructions' })).toContainText(/no instructions/i)
  await page.getByRole('link', { name: 'Back to recipes' }).click()
  await expect(recipeLink(page, 'Curry')).toBeVisible()
})

test('shows readable fallbacks for incomplete rows and renders instruction markup as text', async ({ page }) => {
  const instructions = 'Stir gently. <button>Kitchen timer</button>'
  await page.route('**/api/recipe-library/20', async route => {
    const response = await route.fetch()
    expect(response.ok()).toBeTruthy()
    const detail = await response.json()
    const row = detail.ingredients[0]
    await route.fulfill({ json: {
      ...detail,
      instructions,
      ingredients: [
        { ...row, id: 701, product_id: 510, product_name: null, amount: null, unit_id: null, unit_name: null },
        { ...row, id: 702, product_name: 'Water', unit_id: null, unit_name: null },
        { ...row, id: 703, product_name: 'Pepper', variable_amount: 'To taste' },
      ],
    } })
  })
  await page.goto('/#recipes/20')
  const section = page.getByRole('region', { name: 'Instructions' })
  await expect(section).toContainText(instructions)
  await expect(section.getByRole('button')).toHaveCount(0)
  const ingredients = page.getByRole('region', { name: 'Ingredients' })
  await expect(ingredients).toContainText('Product unavailable')
  await expect(ingredients).toContainText('Amount unavailable')
  await expect(ingredients).toContainText('Unit unavailable')
  const pepper = ingredients.getByRole('listitem').filter({ hasText: 'Pepper' })
  await expect(pepper).toContainText('To taste')
  await expect(pepper).not.toContainText('0.5')
  await expect(ingredients).not.toContainText('pack')
})

for (const theme of ['slate-cobalt', 'graphite-copper', 'midnight-pantry']) {
  test(`recipe list and details fit the viewport with larger text in ${theme}`, async ({ page }, testInfo) => {
    await page.addInitScript(({ key, theme }) => {
      localStorage.setItem(key, JSON.stringify({ theme, textSize: 'larger' }))
    }, { key: STORAGE_KEY, theme })
    const widths = testInfo.project.name === 'mobile-chromium' ? [320, 390] : [768, 1280]
    for (const width of widths) {
      await page.setViewportSize({ width, height: 900 })
      await page.goto('/#recipes')
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
      await expect(page.locator('html')).toHaveAttribute('data-text-size', 'larger')
      await expect(recipeLink(page, 'Pasta')).toBeVisible()
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
      const capture = (width === 320 && theme === 'midnight-pantry') || (width === 1280 && theme === 'slate-cobalt')
      if (capture) await page.screenshot({ path: testInfo.outputPath(`list-${width}.png`), fullPage: true })
      await recipeLink(page, 'Pasta').click()
      await expect(page.getByRole('region', { name: 'Ingredients' })).toContainText('Milk')
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
      if (capture) await page.screenshot({ path: testInfo.outputPath(`detail-${width}.png`), fullPage: true })
      await page.goBack()
      await expect(recipeLink(page, 'Pasta')).toBeFocused()
    }
  })
}
