import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'

// Phase 9A: free-text dinner notes planned beside recipe dinners. Mock Grocy only.
const form = (page: Page) => page.getByRole('form', { name: /^(Add|Edit) dinner$/ })
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const navigation = (page: Page) => page.getByRole('navigation', { name: 'Main navigation', exact: true })
const state = async (page: Page) => (await page.request.get('/_test/state')).json()
const writes = async (page: Page) => (await state(page)).requests.filter(([method]: string[]) => method !== 'GET') as [string, string, Record<string, unknown>][]

async function open(page: Page) {
  await page.goto('/#meals')
  await expect(page.locator('.meal-day')).toHaveCount(7)
  await expect(button(page, 'Add dinner').first()).toBeEnabled()
}
test.beforeEach(async ({ request }) => { expect((await request.post('/_test/reset')).ok()).toBeTruthy() })

test('plans a week of dinners with notes only, shows them on the dashboard, edits, moves and removes one beside a recipe', async ({ page }, info) => {
  await open(page)
  const dates = await page.locator('.meal-day time').evaluateAll(nodes => nodes.map(node => node.getAttribute('datetime')!))
  const week = ['Taco Bell', 'Dinner at Amilias', 'Leftovers', 'Pizza night', 'Dinner with family', 'Eating out', 'Soup night']
  for (const [index, text] of week.entries()) {
    const dayCard = page.locator('.meal-day').nth(index)
    if (index > 0) {
      await dayCard.locator('.ui-collapsible-trigger').click()
    }
    await dayCard.getByRole('button', { name: 'Add dinner', exact: true }).click()
    await expect(form(page).getByLabel('Dinner date')).toBeFocused()
    await button(page, 'Enter a dinner note').click()
    await expect(form(page).getByLabel('Servings')).toHaveCount(0)
    await expect(form(page).getByLabel('Find a recipe')).toHaveCount(0)
    await form(page).getByLabel('Dinner note').fill(text)
    await button(page, 'Save dinner').click()
    await expect(page.getByRole('region', { name: dates[index] }).locator('.planned-meal-note')).toContainText(text)
  }
  await expect(page.locator('.planned-meal-note')).toHaveCount(7)
  // Notes never offer recipe-only actions.
  await expect(button(page, 'Check ingredients')).toHaveCount(0)
  await expect(button(page, 'Start cooking')).toHaveCount(0)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBeTruthy()
  await page.screenshot({ path: info.outputPath('dinner-notes-week.png'), fullPage: true })
  let saved = await writes(page)
  expect(saved).toHaveLength(7)
  for (const [method, path, payload] of saved) {
    expect([method, path]).toEqual(['POST', 'objects/meal_plan'])
    expect(payload).toMatchObject({ type: 'note', section_id: 1 })
    expect(payload).not.toHaveProperty('recipe_id')
    expect(payload).not.toHaveProperty('recipe_servings')
  }

  // The household dashboard shows the same notes as the planner.
  await navigation(page).getByRole('link', { name: 'Home', exact: true }).click()
  await expect(page.locator('.dinner-name .meal-name-note')).toHaveText(/Taco Bell/)
  await expect(page.locator('.week')).toContainText('Dinner at Amilias')
  await expect(page.locator('.week')).toContainText('Soup night')
  await page.getByRole('link', { name: 'Open meal planner' }).click()

  // Edit the text and move the note to the next day.
  await button(page, 'Edit Taco Bell').click()
  const editor = page.getByRole('form', { name: 'Edit dinner' })
  await expect(editor).toContainText('Dinner note')
  await expect(editor.getByRole('button', { name: 'Choose a recipe' })).toHaveCount(0)
  await expect(editor.getByLabel('Dinner note')).toHaveValue('Taco Bell')
  await editor.getByLabel('Dinner note').fill('Taco Tuesday at Taco Bell')
  await editor.getByLabel('Dinner date').fill(dates[1])
  await button(page, 'Save dinner').click()
  await expect(page.getByRole('region', { name: dates[0] }).locator('.planned-meal')).toHaveCount(0)
  await expect(page.getByRole('region', { name: dates[1] }).locator('.planned-meal')).toHaveCount(2)
  await expect(page.getByRole('region', { name: dates[1] })).toContainText('Taco Tuesday at Taco Bell')
  const edit = (await writes(page)).at(-1)!
  expect([edit[0], edit[2]]).toEqual(['PUT', { day: dates[1], note: 'Taco Tuesday at Taco Bell' }])

  // A recipe joins the same day as a note, then only the note is removed.
  await page.getByRole('region', { name: dates[1] }).getByRole('button', { name: 'Add dinner' }).click()
  await form(page).getByLabel('Find a recipe').fill('Pas')
  await form(page).getByRole('button', { name: 'Pasta', exact: true }).click()
  await button(page, 'Save dinner').click()
  const day = page.getByRole('region', { name: dates[1] })
  await expect(day.locator('.planned-meal')).toHaveCount(3)
  await expect(day.getByRole('button', { name: 'Check ingredients' })).toHaveCount(1)
  await day.getByRole('button', { name: 'Remove Dinner at Amilias' }).click()
  await expect(day.getByText('Remove Dinner at Amilias from dinner on')).toBeVisible()
  await day.getByRole('button', { name: 'Confirm removal' }).click()
  await expect(day.locator('.planned-meal')).toHaveCount(2)
  await expect(day).toContainText('Pasta')
  await expect(day).toContainText('Taco Tuesday at Taco Bell')

  const current = await state(page)
  expect(current.meals).toHaveLength(7)
  expect(current.meals.filter((meal: { type: string }) => meal.type === 'recipe')).toHaveLength(1)
  expect(current.meals.find((meal: { note?: string }) => meal.note === 'Taco Tuesday at Taco Bell')).toMatchObject({ day: dates[1], type: 'note' })
  saved = await writes(page)
  expect(saved.filter(([method]) => method === 'DELETE')).toHaveLength(1)
  // Dinner planning never touches stock or shopping lists.
  expect(saved.every(([, path]) => path.startsWith('objects/meal_plan'))).toBeTruthy()
  expect(current.stock).toHaveLength(2)
  expect(current.items).toHaveLength(2)
})

test('blank or markup notes are rejected locally and nothing is written', async ({ page }) => {
  await open(page)
  await button(page, 'Add dinner').first().click()
  await button(page, 'Enter a dinner note').click()
  await expect(button(page, 'Save dinner')).toBeDisabled()
  await form(page).getByLabel('Dinner note').fill('   ')
  await expect(button(page, 'Save dinner')).toBeDisabled()
  await form(page).getByLabel('Dinner note').fill('<b>Pizza</b>')
  await expect(page.getByRole('alert')).toContainText('plain text')
  await button(page, 'Save dinner').click()
  await expect(page.locator('.planned-meal')).toHaveCount(0)
  await form(page).getByLabel('Dinner note').fill("Mac & cheese at Sam's")
  await expect(page.getByRole('alert')).toHaveCount(0)
  await button(page, 'Choose a recipe').click()
  await expect(form(page).getByLabel('Find a recipe')).toBeVisible()
  await expect(button(page, 'Save dinner')).toBeDisabled()
  await button(page, 'Enter a dinner note').click()
  await expect(form(page).getByLabel('Dinner note')).toHaveValue("Mac & cheese at Sam's")
  expect(await writes(page)).toEqual([])
})

test('an unfinished dinner note survives navigation and reload', async ({ page }) => {
  await open(page)
  const thirdDay = page.locator('.meal-day').nth(2)
  await thirdDay.locator('.ui-collapsible-trigger').click()
  await thirdDay.getByRole('button', { name: 'Add dinner', exact: true }).click()
  await button(page, 'Enter a dinner note').click()
  await form(page).getByLabel('Dinner note').fill('Dinner with fam')
  await navigation(page).getByRole('link', { name: 'Shopping', exact: true }).click()
  await navigation(page).getByRole('link', { name: 'Meals', exact: true }).click()
  await expect(form(page).getByLabel('Dinner note')).toHaveValue('Dinner with fam')
  await page.reload()
  await expect(form(page).getByLabel('Dinner note')).toHaveValue('Dinner with fam')
  await expect(form(page).getByRole('button', { name: 'Enter a dinner note' })).toHaveAttribute('aria-pressed', 'true')
  await form(page).getByLabel('Dinner note').fill('Dinner with family')
  await button(page, 'Save dinner').click()
  await expect(page.locator('.planned-meal-note')).toContainText('Dinner with family')
  expect((await writes(page)).map(([method, path]) => [method, path])).toEqual([['POST', 'objects/meal_plan']])
})

test('a failed note save pauses editing until refresh and is never retried', async ({ page }) => {
  await open(page)
  await button(page, 'Add dinner').first().click()
  await button(page, 'Enter a dinner note').click()
  await form(page).getByLabel('Dinner note').fill('Eating out')
  await page.request.post('/_test/failure/write')
  await button(page, 'Save dinner').click()
  await expect(page.getByRole('alert')).toContainText('Editing is paused')
  await expect(button(page, 'Add dinner').first()).toBeDisabled()
  await button(page, 'Refresh').click()
  await expect(button(page, 'Add dinner').first()).toBeEnabled()
  await expect(page.locator('.planned-meal')).toHaveCount(0)
  await expect(form(page).getByLabel('Dinner note')).toHaveValue('Eating out')
  expect((await writes(page)).filter(([method]) => method === 'POST')).toHaveLength(0)
})
