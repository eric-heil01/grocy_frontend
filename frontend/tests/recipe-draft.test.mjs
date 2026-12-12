import test from 'node:test'
import assert from 'node:assert/strict'
import { activeRows, blankRecipe, blankRow, isUntouchedRow, recipeInput, restoreRecipe, servingsInput, updateIngredient } from '../src/recipeDraft.ts'

const milk = { id: 10, name: 'Milk', unit_id: 5, unit_name: 'bottle' }

test('a restored draft retains row identity, order, incomplete text and save ticket without approval', () => {
  const draft = blankRecipe()
  draft.name = 'Pudding'
  draft.instructions = 'Warm.\nStir.'
  draft.rows.push(blankRow())
  draft.rows[0] = { ...draft.rows[0], product: milk, query: milk.name, amount: '0.', note: 'For the sauce' }
  draft.rows[1].query = 'Cinnam'
  draft.rows.reverse()
  draft.ticket = 'a-save-ticket'
  draft.recipeId = 103
  const restored = restoreRecipe(JSON.parse(JSON.stringify({ ...draft, can_continue: true })))
  assert.deepEqual(restored, draft)
  assert.notEqual(restored.rows[0].key, restored.rows[1].key)
})

test('only selected IDs and stock units are sent, preserving duplicate products and independent amounts', () => {
  const draft = blankRecipe()
  draft.name = ' Pudding '
  draft.servings = '2.5'
  draft.rows = ['0.5', '1.25'].map((amount, i) => ({
    ...blankRow(), query: 'search text', product: milk, note: i ? 'Topping' : 'Sauce', amount,
  }))
  assert.deepEqual(recipeInput(draft), {
    name: 'Pudding', base_servings: 2.5, instructions: '', ingredients: [
      { product_id: 10, unit_id: 5, amount: 0.5, note: 'Sauce' },
      { product_id: 10, unit_id: 5, amount: 1.25, note: 'Topping' },
    ],
  })
  for (const raw of ['0.', '.', '-1', 'NaN', '', '1e60', '0x10']) {
    draft.rows[1].amount = raw
    assert.throws(() => recipeInput(draft), /Ingredient 2: enter a positive quantity/)
  }
  draft.rows[1].product = { ...milk, unit_id: null, unit_name: null }
  assert.throws(() => recipeInput(draft), /Ingredient 2: this product needs a stock unit/)
})

test('a recipe needs only a name; blank servings default to one and untouched placeholders are omitted', () => {
  const draft = blankRecipe()
  draft.name = 'Taco Bell'
  assert.deepEqual(recipeInput(draft), { name: 'Taco Bell', base_servings: 1, instructions: '', ingredients: [] })
  draft.servings = ''
  draft.instructions = 'Order by 6.\nPick up at 7.'
  draft.rows.push(blankRow(), blankRow())
  assert.deepEqual(recipeInput(draft), { name: 'Taco Bell', base_servings: 1, instructions: 'Order by 6.\nPick up at 7.', ingredients: [] })
  draft.servings = '24'
  assert.equal(recipeInput(draft).base_servings, 24)
  assert.equal(servingsInput('   '), 1)
  for (const raw of ['0', '-1', 'abc', '1e60', 'NaN']) assert.throws(() => servingsInput(raw), /positive base servings/)
  assert.throws(() => recipeInput({ ...draft, name: '   ' }), /recipe name/)
})

test('a partially completed ingredient row blocks saving instead of being dropped', () => {
  const draft = blankRecipe()
  draft.name = 'Pudding'
  const untouched = blankRow()
  assert.ok(isUntouchedRow(untouched))
  for (const partial of [{ query: 'Cinnam' }, { amount: '2' }, { note: 'Chopped' }, { product: milk }]) {
    const row = { ...blankRow(), ...partial }
    assert.ok(!isUntouchedRow(row), JSON.stringify(partial))
    draft.rows = [untouched, row]
    assert.throws(() => recipeInput(draft), /Ingredient 2: (choose a product|enter a positive quantity)/, JSON.stringify(partial))
  }
  draft.rows = [untouched, { ...blankRow(), product: milk, query: 'Milk', amount: '1' }]
  assert.deepEqual(activeRows(draft.rows).map(row => row.amount), ['1'])
  assert.deepEqual(recipeInput(draft).ingredients, [{ product_id: 10, unit_id: 5, amount: 1, note: '' }])
})

test('restoring an alternative preserves entered text but requires fresh matching review evidence', () => {
  const fingerprint = 'a'.repeat(64)
  const measurement = { productId: milk.id, unitId: 6, fingerprint }
  const draft = { ...blankRecipe(), name: 'Soup', rows: [
    { ...blankRow(), product: milk, query: milk.name, amount: '.5', measurement }, blankRow(),
  ] }
  const restored = restoreRecipe(JSON.parse(JSON.stringify(draft)))
  assert.deepEqual(restored, draft)
  assert.throws(() => recipeInput(restored), /review the measurement/)
  const [row] = restored.rows
  const evidence = { unit_id: 6, fingerprint, amount: '.5' }
  const quotes = new Map([[row.key, { evidence, productId: milk.id, stockAmount: '8' }]])
  assert.deepEqual(recipeInput(restored, quotes).ingredients, [
    { product_id: milk.id, unit_id: 5, amount: 8, note: '', measurement: evidence },
  ])
  for (const fields of [{ amount: '1' }, { measurement: { ...measurement, fingerprint: 'b'.repeat(64) } }]) {
    assert.throws(() => recipeInput({ ...draft, rows: [{ ...row, ...fields }] }, quotes), /review the measurement/)
  }
  const changed = updateIngredient(row, { product: { ...milk, id: 11 } })
  assert.equal(changed.amount, '')
  assert.equal(changed.measurement, null)
  assert.throws(() => recipeInput({ ...draft, rows: [changed] }, quotes), /enter a positive quantity/)
  const damaged = restoreRecipe({ ...draft, rows: [{ ...row, measurement: {} }] })
  assert.throws(() => recipeInput(damaged, quotes), /review the measurement/)
})
