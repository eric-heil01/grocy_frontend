import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import { STORAGE_KEY } from '../../src/theme/preferences.ts'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const link = (page: Page, name: string) => page.getByRole('link', { name, exact: true })
const form = (page: Page) => page.getByRole('form', { name: /^(Add|Edit) dinner$/ })
async function writes(page: Page) {
  const state = await (await page.request.get('/_test/state')).json()
  return state.requests.filter(([method]: string[]) => method !== 'GET')
}
async function plan(page: Page, id: number) {
  await page.goto('/#recipes/' + id)
  await button(page, 'Plan for dinner').press('Enter')
  await expect(page).toHaveURL(/#meals$/)
}
test.beforeEach(async ({ request }) => { expect((await request.post('/_test/reset')).ok()).toBeTruthy() })

test('recipe selection, date and servings survive the round trip; each save adds one dinner', async ({ page }) => {
  await plan(page, 20)
  await expect(form(page)).toContainText('Selected recipe: Pasta')
  await expect(form(page).getByLabel('Dinner date')).toBeFocused()
  await expect(form(page).getByLabel('Servings')).toHaveValue('2')
  const day = (await page.locator('.meal-day time').nth(2).getAttribute('datetime'))!
  await form(page).getByLabel('Dinner date').fill(day)
  await form(page).getByLabel('Servings').fill('3.5')
  await link(page, 'Return to Pasta').click()
  await expect(page.getByRole('heading', { name: 'Pasta' })).toBeVisible()
  await link(page, 'Back to dinners').click()
  await page.reload()
  await expect(form(page).getByLabel('Dinner date')).toHaveValue(day)
  await expect(form(page).getByLabel('Servings')).toHaveValue('3.5')
  expect(await writes(page)).toEqual([])
  await button(page, 'Save dinner').click()
  await expect(link(page, 'Pasta')).toBeVisible()
  await link(page, 'Pasta').click()
  await button(page, 'Plan for dinner').click()
  await expect(form(page).getByLabel('Dinner date')).toHaveValue(day)
  await button(page, 'Save dinner').click()
  await expect(page.getByRole('region', { name: day }).locator('.planned-meal')).toHaveCount(2)
  const saved = await writes(page)
  expect(saved).toHaveLength(2)
  for (const [method, path, payload] of saved) {
    expect([method, path]).toEqual(['POST', 'objects/meal_plan'])
    expect(payload).toMatchObject({ recipe_id: 20, day, type: 'recipe' })
  }
  expect(saved[0][2].recipe_servings).toBe(3.5)
})

test('conflicting suggestions preserve the draft until an explicit choice', async ({ page }) => {
  await page.goto('/#meals')
  await button(page, 'Next week').click()
  const fourthDay = page.locator('.meal-day').nth(3)
  await fourthDay.locator('.ui-collapsible-trigger').click()
  await fourthDay.getByRole('button', { name: 'Add dinner', exact: true }).click()
  const day = await form(page).getByLabel('Dinner date').inputValue()
  await form(page).getByLabel('Find a recipe').fill('half typed')
  await form(page).getByLabel('Servings').fill('7')
  await plan(page, 21)
  await expect(button(page, 'Keep current plan')).toBeFocused()
  await button(page, 'Keep current plan').click()
  await expect(form(page).getByLabel('Find a recipe')).toHaveValue('half typed')
  await link(page, 'Return to Curry').click()
  await button(page, 'Plan for dinner').click()
  await button(page, 'Start a separate dinner').click()
  await expect(form(page)).toContainText('Selected recipe: Curry')
  await page.reload()
  await button(page, 'Cancel').click()
  await expect(form(page).getByLabel('Find a recipe')).toHaveValue('half typed')
  await plan(page, 20)
  await button(page, 'Replace recipe and search in this draft').click()
  await expect(form(page)).toContainText('Selected recipe: Pasta')
  await expect(form(page).getByLabel('Find a recipe')).toHaveValue('')
  await expect(form(page).getByLabel('Servings')).toHaveValue('7')
  await expect(form(page).getByLabel('Dinner date')).toHaveValue(day)
  await button(page, 'Cancel').click()
  expect(await writes(page)).toEqual([])
})

test('planning separately resumes an existing entry edit after saving', async ({ page }) => {
  await plan(page, 20)
  await button(page, 'Save dinner').click()
  await button(page, 'Edit Pasta').click()
  await form(page).getByLabel('Servings').fill('8')
  await plan(page, 21)
  await expect(button(page, 'Replace recipe and search in this draft')).toHaveCount(0)
  await button(page, 'Start a separate dinner').click()
  await button(page, 'Save dinner').click()
  await expect(page.getByRole('form', { name: 'Edit dinner' }).getByLabel('Servings')).toHaveValue('8')
  await link(page, 'Curry').click()
  await link(page, 'Back to dinners').click()
  await expect(form(page)).toContainText('Selected recipe: Pasta')
  expect((await writes(page)).map(([m, p]: string[]) => [m, p])).toEqual([
    ['POST', 'objects/meal_plan'], ['POST', 'objects/meal_plan'],
  ])
})

test('an unavailable recipe keeps the entered form and explains the rejection', async ({ page }) => {
  await plan(page, 20)
  await form(page).getByLabel('Servings').fill('6')
  await page.route('**/api/meals', route => route.request().method() === 'POST'
    ? route.fulfill({ status: 422, json: { detail: 'Select an existing normal recipe.' } }) : route.continue())
  await button(page, 'Save dinner').click()
  await expect(page.getByRole('alert')).toContainText('selected recipe is no longer available')
  await expect(form(page).getByLabel('Servings')).toHaveValue('6')
  expect(await writes(page)).toEqual([])
})

test('an older saved dinner form survives a separate handoff and reload', async ({ page }) => {
  const day = '2026-12-30'
  await page.goto('/#recipes/20')
  await page.evaluate(day => {
    const prefix = 'pantrybox.draft.v1.meals.'
    sessionStorage.setItem(prefix + 'period', JSON.stringify(day))
    sessionStorage.setItem(prefix + 'editor', JSON.stringify({ day, entry: null }))
    sessionStorage.setItem(prefix + 'form.new.' + day, JSON.stringify({ day: '', query: 'par', recipe: null, servings: '' }))
  }, day)
  await button(page, 'Plan for dinner').click()
  await button(page, 'Start a separate dinner').click()
  await page.reload()
  await button(page, 'Cancel').click()
  await expect(form(page).getByLabel('Find a recipe')).toHaveValue('par')
  await expect(form(page).getByLabel('Dinner date')).toHaveValue('')
  await expect(form(page).getByLabel('Servings')).toHaveValue('')
  expect(await writes(page)).toEqual([])
})

test('incoming recipe waits for explicit recovery after a lost save response', async ({ page }) => {
  await plan(page, 20)
  await page.route('**/api/meals', async route => {
    if (route.request().method() !== 'POST') return route.continue()
    await route.fetch()
    await route.abort()
  })
  await button(page, 'Save dinner').click()
  await expect(page.getByRole('alert')).toBeVisible()
  await plan(page, 21)
  await page.reload()
  await expect(button(page, 'Start a separate dinner')).toBeDisabled()
  await expect(button(page, 'Save dinner')).toBeDisabled()
  await button(page, 'Refresh').click()
  await button(page, 'Start a separate dinner').click()
  await expect(form(page)).toContainText('Selected recipe: Curry')
  await button(page, 'Cancel').click()
  await expect(form(page)).toContainText('Selected recipe: Pasta')
  expect(await writes(page)).toHaveLength(1)
})

for (const theme of ['everyday', 'cookbook', 'midnight']) {
  test(`planning fits the viewport with larger text in ${theme}`, async ({ page }, info) => {
    await page.addInitScript(({ key, theme }) => localStorage.setItem(key, JSON.stringify({ theme, textSize: 'larger' })), { key: STORAGE_KEY, theme })
    await page.setViewportSize({ width: info.project.name.includes('mobile') ? 320 : 768, height: 900 })
    await plan(page, 20)
    await expect(form(page)).toBeVisible()
    await plan(page, 21)
    await expect(button(page, 'Keep current plan')).toBeFocused()
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
    await expect(page.locator('html')).toHaveAttribute('data-text-size', 'larger')
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy()
    expect(await writes(page)).toEqual([])
  })
}
