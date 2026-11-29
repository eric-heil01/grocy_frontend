import assert from 'node:assert/strict'
import test from 'node:test'
import { cookingRoute, isCookingRoute, openCooking, restoreCooking } from '../src/cookingSession.ts'

const dinner = { token: 'a'.repeat(32), recipeId: 20, source: 'saved', target: '108', week: '2026-12-01', servings: '3' }
const review = '#recipes/20/ingredients/dinner/' + dinner.token
const route = cookingRoute(20, dinner, review)
const session = openCooking(undefined, 20, dinner, review, '3')

test('cooking sessions follow the dinner identity across entry points and isolate other dinners', () => {
  assert.equal(route, cookingRoute(20, dinner, '#meals'))
  assert.notEqual(route, cookingRoute(20, { ...dinner, target: '109' }, '#meals'))
  assert.notEqual(cookingRoute(20, null, '#recipes/20'), cookingRoute(20, null, '#recipes/20/ingredients'))
  const changed = { ...session, servings: '2.50', checked: ['tea'] }
  assert.deepEqual(openCooking(changed, 20, dinner, '#meals', '3'), { ...changed, back: '#meals' })
  assert.equal(openCooking(changed, 20, dinner, review, '').servings, '')
})

test('cooking session restoration binds the route, recipe, origin and stable target', () => {
  assert.equal(isCookingRoute('#recipes/20/cook/other'), false)
  assert.deepEqual(restoreCooking({ [route]: { ...session, checked: [1, 'tea'] } }),
    { [route]: { ...session, checked: ['tea'] } })
  for (const change of [{ back: '#recipes/20/ingredients' }, { recipeId: 21 }, { dinner: null },
    { dinner: { ...dinner, target: '109' } }, { dinner: { ...dinner, token: 'b'.repeat(32) } }, { checked: 'all' }]) {
    assert.deepEqual(restoreCooking({ [route]: { ...session, ...change } }), {})
  }
})
