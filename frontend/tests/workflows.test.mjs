import assert from 'node:assert/strict'
import test from 'node:test'
import { asProductOption, validAmount } from '../src/workflows.ts'
import { asProduct, asString, clearSessionDraft, readSessionDraft, saveSessionDraftNow } from '../src/sessionDraft.ts'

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
