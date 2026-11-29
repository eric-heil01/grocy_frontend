import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import { STORAGE_KEY } from '../../src/theme/preferences.ts'

const row = (p: Page, i: number) => p.getByRole('group', { name: `Ingredient ${i}`, exact:true })
const writes = async (p: Page) => (await (await p.request.get('/_test/state')).json()).requests.filter(([m]: string[]) => m !== 'GET')
test.beforeEach(async ({ request }) => { expect((await request.post('/_test/reset')).ok()).toBeTruthy() })

test('edit five existing positions, create a sixth product in place, review and confirm', async ({ page }) => {
  const prepared = await (await page.request.post('/api/recipe-creations', { data:{
    name:'Household pudding', base_servings:2, instructions:'Mix.', ingredients:Array.from({length:5}, (_,i) =>
      ({ product_id:10, unit_id:5, amount:i+1, note:`Part ${i+1}` })) } })).json()
  const { recipe_id:id } = await (await page.request.post(`/api/recipe-creations/${prepared.ticket}/save`)).json()
  const before = await writes(page)
  await page.goto(`/#recipes/${id}`)
  await page.getByRole('link',{name:'Edit recipe'}).click()
  await page.getByLabel('Base servings').fill('4')
  await page.getByLabel('Preparation instructions').fill('Warm.\nStir.')
  await row(page,1).getByLabel('Ingredient note').fill('Fold slowly')
  await page.getByRole('button',{name:'Add ingredient'}).click()
  const sixth = row(page,6)
  await sixth.getByLabel('Find a product').fill('Nutmeg')
  await sixth.getByLabel(/^Quantity/).fill('.25')
  await sixth.getByRole('button',{name:'Create new product'}).click()
  await page.getByRole('dialog').getByRole('button',{name:'Cancel',exact:true}).click()
  await expect(sixth.getByRole('button',{name:'Create new product'})).toBeFocused()
  await expect(sixth.getByLabel('Find a product')).toHaveValue('Nutmeg')
  await sixth.getByRole('button',{name:'Create new product'}).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('How do you count or measure it?').selectOption('5')
  await dialog.getByLabel('Where do you normally keep it?').selectOption('2')
  await dialog.getByRole('button',{name:'Save product'}).click()
  await expect(sixth.getByLabel(/^Quantity/)).toBeFocused()
  await expect(sixth).toContainText('Selected: Nutmeg')
  await page.getByRole('link',{name:'Back to recipe',exact:true}).click()
  await page.getByRole('link',{name:'Edit recipe'}).click()
  await page.reload()
  await expect(page.getByLabel('Base servings')).toHaveValue('4')
  await expect(page.getByLabel('Preparation instructions')).toHaveValue('Warm.\nStir.')
  for (let i=1; i<=5; i++) {
    await expect(row(page,i).getByLabel(/^Quantity/)).toHaveValue(String(i))
    await expect(row(page,i).getByLabel('Ingredient note')).toHaveValue(i===1?'Fold slowly':`Part ${i}`)
  }
  await expect(sixth.getByLabel(/^Quantity/)).toHaveValue('.25')
  await sixth.getByRole('button',{name:'Move up'}).click()
  await expect(row(page,5)).toContainText('Selected: Nutmeg')
  await page.getByRole('button',{name:'Save changes'}).click()
  await expect(page.getByRole('region',{name:'Review changes'})).toContainText('Nutmeg')
  expect((await writes(page)).slice(before.length).map((w:string[])=>w[1])).toEqual(['objects/products'])
  await page.getByRole('button',{name:'Confirm changes'}).click()
  await expect(page.getByRole('heading',{name:'Household pudding'})).toBeVisible()
  const detail = await (await page.request.get(`/api/recipe-library/${id}`)).json()
  expect(detail.ingredients).toHaveLength(6)
  expect(detail.base_servings).toBe(4)
  expect(detail.ingredients[5].product_name).toBe('Nutmeg')
  expect((await writes(page)).slice(before.length).map((w:string[])=>w[0])).toEqual(['POST','PUT','POST','PUT'])
})

test('advanced recipe retains formatting and independent recipe drafts can be discarded', async ({ page }) => {
  await page.goto('/#recipes/20/edit')
  await expect(page.getByLabel('Preparation instructions')).toHaveAttribute('readonly','')
  await expect(row(page,1).getByRole('button',{name:'Remove ingredient'})).toBeDisabled()
  await page.getByLabel('Recipe name').fill('Pasta draft')
  await page.goto('/#recipes/21/edit')
  await expect(page.getByLabel('Recipe name').last()).toHaveValue('Curry')
  await page.getByRole('main').getByLabel('Recipe name').fill('Curry draft')
  await page.getByRole('button',{name:'Cancel',exact:true}).click()
  await page.getByRole('button',{name:'Discard draft'}).click()
  await page.goto('/#recipes/20/edit')
  await expect(page.getByRole('main').getByLabel('Recipe name')).toHaveValue('Pasta draft')
  expect(await writes(page)).toEqual([])
})

test('stale review preserves draft and prevents overwriting another change', async ({ page }) => {
  await page.goto('/#recipes/21/edit')
  await page.getByLabel('Recipe name').fill('My curry')
  const view = await (await page.request.get('/api/recipe-edits/21')).json()
  const review = await (await page.request.post('/api/recipe-edits/21/review',{ data:{version:view.version, name:'Someone else’s curry'} })).json()
  await page.request.post(`/api/recipe-edits/reviews/${review.ticket}/confirm`)
  await page.getByRole('button',{name:'Save changes'}).click()
  await expect(page.getByRole('alert')).toContainText('This recipe changed')
  await expect(page.getByLabel('Recipe name')).toHaveValue('My curry')
  expect(await writes(page)).toHaveLength(1)
})

test('lost confirmation response is recovered by read-back after refresh', async ({page}) => {
  await page.goto('/#recipes/21/edit')
  await page.getByLabel('Recipe name').fill('Warm curry')
  await page.getByRole('button',{name:'Save changes'}).click()
  await page.route('**/api/recipe-edits/reviews/*/confirm',async route => {
    await route.fetch(); await route.abort()
  })
  await page.getByRole('button',{name:'Confirm changes'}).click()
  await expect(page.getByRole('alert')).toBeVisible()
  await page.reload()
  await page.getByRole('button',{name:'Check saved steps'}).click()
  await expect(page.getByRole('heading',{name:'Warm curry'})).toBeVisible()
  expect(await writes(page)).toHaveLength(1)
})

test('a restored quantity edit stays visible if the product now requires special handling', async ({page}) => {
  // Catalog settings can change without changing the recipe snapshot.
  await page.route('**/api/recipe-edits/20', async route => {
    const response = await route.fetch()
    const view = await response.json()
    view.ingredients[0].editable_quantity = true
    await route.fulfill({ response, json: view })
  })
  await page.goto('/#recipes/20/edit')
  await row(page,1).getByLabel(/^Quantity/).fill('7')
  await page.getByLabel('Recipe name').fill('My pasta')
  await page.unroute('**/api/recipe-edits/20')
  await page.reload()
  await expect(row(page,1).getByLabel(/^Quantity/)).toHaveValue('7')
  await expect(row(page,1).getByLabel(/^Quantity/)).toHaveAttribute('readonly','')
  await page.getByRole('button',{name:'Save changes'}).click()
  await expect(page.getByRole('alert')).toContainText('Ingredient 1 now uses settings')
  expect(await writes(page)).toEqual([])
})

for (const theme of ['slate-cobalt','graphite-copper','midnight-pantry']) {
  test(`edit controls fit with larger text in ${theme}`, async ({page}, info) => {
    await page.addInitScript(({key, theme}) => localStorage.setItem(key, JSON.stringify({theme, textSize:'larger'})), {key:STORAGE_KEY, theme})
    for (const width of info.project.name === 'mobile-chromium' ? [320,390] : [768,1280]) {
      await page.setViewportSize({width,height:900})
      await page.goto('/#recipes/21/edit')
      await page.getByRole('button',{name:'Add ingredient'}).click()
      await expect(page.getByRole('button',{name:'Save changes'})).toBeVisible()
      await expect(page.locator('html')).toHaveAttribute('data-theme',theme)
      await expect(page.locator('html')).toHaveAttribute('data-text-size','larger')
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    }
  })
}
