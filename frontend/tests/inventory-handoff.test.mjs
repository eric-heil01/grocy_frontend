import assert from 'node:assert/strict'
import test from 'node:test'
import { isCookingRoute } from '../src/cookingSession.ts'
import { cookingRecipeId, hasUnfinishedInventoryDraft, restoreInventoryHandoff, restoreInventoryOrigin, restoreRecipeUse } from '../src/workflows.ts'

const route = '#recipes/20/cook/saved/108'
const product = { id: 10, name: 'Milk', unit_id: 5, unit_name: 'bottle' }
const recipeUse = { productId: 10, recipeName: 'Pasta', required: '1.5', unitName: 'bottle', servings: '3' }
const handoff = { requestId: 4, destination: 'inventory', origin: route, action: 'consume', product, recipeUse }

test('cooking origins are validated for every cooking session identity', () => {
  for (const hash of ['#recipes/20/cook', '#recipes/20/cook/review', route, '#recipes/20/cook/draft/' + 'a'.repeat(32)]) {
    assert.equal(cookingRecipeId(hash), 20)
    assert.equal(isCookingRoute(hash), true)
    assert.equal(restoreInventoryOrigin(hash), hash)
  }
  for (const hash of ['#recipes/20/cook/saved/0', '#recipes/20/cook/draft/x', '#recipes/0/cook', '#recipes/20/cooking', 'https://example.test'])
    assert.equal(restoreInventoryOrigin(hash), null, hash)
  for (const hash of ['#', '#groceries', '#products']) assert.equal(restoreInventoryOrigin(hash), hash)
})

test('a cooking handoff records use of its own product without a prefilled quantity', () => {
  assert.deepEqual(restoreInventoryHandoff({ ...handoff, approve: true }), handoff)
  for (const change of [
    { amount: 1.5 },                                   // the recipe amount is reference only
    { action: 'add' },                                 // cooking only records use
    { recipeUse: { ...recipeUse, productId: 11 } },    // reference must describe the handed-off product
    { recipeUse: { ...recipeUse, required: '' } },
    { origin: '#recipes/20/cook/other' },
    { product: { ...product, id: -1 } },
  ]) assert.equal(restoreInventoryHandoff({ ...handoff, ...change }), null, JSON.stringify(change))
  const products = { requestId: 5, destination: 'inventory', origin: '#products', action: 'consume', product }
  assert.deepEqual(restoreInventoryHandoff(products), products)
  assert.equal(restoreInventoryHandoff({ ...products, recipeUse }), null)
  assert.deepEqual(restoreInventoryHandoff({ ...products, origin: '#groceries', action: 'add', amount: 2 }),
    { ...products, origin: '#groceries', action: 'add', amount: 2 })
  assert.deepEqual(restoreRecipeUse({ ...recipeUse, servings: null, unitName: null, extra: 1 }), { ...recipeUse, servings: null, unitName: null })
})

test('only untouched inventory inputs can be replaced without asking', () => {
  const empty = { productId: null, query: '', amount: '1', batch: '', due: '', never: false, note: '', locked: false, settledProductId: null }
  assert.equal(hasUnfinishedInventoryDraft(empty), false)
  const settled = { ...empty, productId: 10, query: 'Milk', amount: '', settledProductId: 10 }
  assert.equal(hasUnfinishedInventoryDraft(settled), false)
  for (const change of [{ amount: '2' }, { batch: '202' }, { note: 'x' }, { due: '2031-01-01' }, { never: true },
    { productId: 11 }, { settledProductId: null }, { locked: true }])
    assert.equal(hasUnfinishedInventoryDraft({ ...settled, ...change }), true, JSON.stringify(change))
  assert.equal(hasUnfinishedInventoryDraft({ ...empty, query: 'Te' }), true)
  assert.equal(hasUnfinishedInventoryDraft({ ...empty, locked: true }), true)
})
