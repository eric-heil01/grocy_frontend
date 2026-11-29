import assert from 'node:assert/strict'
import test from 'node:test'
import { asProductOption, ingredientReviewId, restoreDinnerHandoff, restoreDinnerReview, validAmount } from '../src/workflows.ts'
import { asProduct, asString, clearSessionDraft, readSessionDraft, saveSessionDraftNow } from '../src/sessionDraft.ts'

test('dinner review restoration checks the origin and keeps unfinished serving text', () => {
  const token = '0123456789abcdef'.repeat(2)
  const saved = { token, source: 'saved', target: '8', recipeId: 17, week: '2028-02-29', servings: '' }
  assert.deepEqual(restoreDinnerReview({ ...saved, approve: true }), saved)
  const draft = { ...saved, source: 'draft', target: token, servings: '2.50' }
  assert.deepEqual(restoreDinnerReview(draft), draft)
  for (const change of [{ week: '2027-02-29' }, { source: 'draft' }, { recipeId: 0 }, { target: '0' }, { token: 'bad' }])
    assert.equal(restoreDinnerReview({ ...saved, ...change }), null)
  assert.equal(ingredientReviewId('#recipes/17/ingredients/dinner/' + token), 17)
  assert.equal(ingredientReviewId('#recipes/17/ingredients/dinner/8'), null)
})

test('contextual handoff values require real positive stock-unit amounts', () => {
  assert.equal(validAmount(2.5), true)
  for (const value of [0, -1, NaN, Infinity, '2', 1_000_000_001, null]) assert.equal(validAmount(value), false)
  const original = { id: 11, name: 'Tea', unit_id: 5, unit_name: 'bottle', extra: 'not needed' }
  assert.deepEqual(asProductOption(original), { id: 11, name: 'Tea', unit_id: 5, unit_name: 'bottle' })
})

test('restored product inputs reject invalid IDs and unknown fields', () => {
  assert.equal(asProduct({ id: -1, name: 'Tea', unit_id: 5 }), null)
  assert.equal(asProduct({ id: 1, name: 'Tea', unit_id: -2 }), null)
  assert.deepEqual(asProduct({ id: 1, name: 'Tea', unit_id: 5, unit_name: 'bottle', secret: 'ignored' }),
    { id: 1, name: 'Tea', unit_id: 5, unit_name: 'bottle' })
  assert.equal(asString(22, 'fallback'), 'fallback')
})

test('a dinner handoff restores only inputs for its originating recipe', () => {
  const context = { requestId: 'request-1', origin: '#recipes/20', destination: 'meals', recipeId: 20, recipeName: 'Soup' }
  assert.deepEqual(restoreDinnerHandoff({ ...context, save: true, suggestedServings: -1 }), context)
  const withDate = { ...context, date: '2026-12-30', suggestedServings: 2.5 }
  assert.deepEqual(restoreDinnerHandoff(withDate), withDate)
  for (const change of [{ origin: '#recipes/21' }, { recipeId: -1 }, { recipeName: 123 }, { destination: 'inventory' }]) {
    assert.equal(restoreDinnerHandoff({ ...context, ...change }), null)
  }
})

test('per-tab recovery marker can be persisted and explicitly cleared', () => {
  const saved = new Map()
  globalThis.window = { sessionStorage: {
    getItem: key => saved.get(key) ?? null,
    setItem: (key, value) => saved.set(key, value),
    removeItem: key => saved.delete(key),
  } }
  try {
    saveSessionDraftNow('inventory.recovery', true)
    assert.equal(readSessionDraft('inventory.recovery'), true)
    clearSessionDraft('inventory.recovery')
    assert.equal(readSessionDraft('inventory.recovery'), null)
  } finally {
    delete globalThis.window
  }
})
