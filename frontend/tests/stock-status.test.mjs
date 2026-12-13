import test from 'node:test'
import assert from 'node:assert/strict'
import { classifyStockStatus, isAttentionStatus, stockStatusLabel } from '../src/stockStatus.ts'

test('classifyStockStatus matches the approved Phase 9F attention truth table', () => {
  const cases = [
    [{ productStatus: 'active', currentStock: 0, minStockAmount: 0 }, { status: 'out_of_stock', needsAttention: true }],
    [{ productStatus: 'active', currentStock: 0, minStockAmount: 5 }, { status: 'out_of_stock', needsAttention: true }],
    [{ productStatus: 'active', currentStock: 2, minStockAmount: 5 }, { status: 'running_low', needsAttention: true }],
    [{ productStatus: 'active', currentStock: 5, minStockAmount: 5 }, { status: 'in_stock', needsAttention: false }],
    [{ productStatus: 'active', currentStock: 10, minStockAmount: 5 }, { status: 'in_stock', needsAttention: false }],
    [{ productStatus: 'active', currentStock: null, minStockAmount: 5 }, { status: 'unavailable', needsAttention: null }],
    [{ productStatus: 'active', currentStock: Number.NaN, minStockAmount: 0 }, { status: 'unavailable', needsAttention: null }],
    [{ productStatus: 'active', currentStock: 4, minStockAmount: null }, { status: 'unavailable', needsAttention: null }],
    [{ productStatus: 'active', currentStock: 4, minStockAmount: 0, runningLowHint: true }, { status: 'running_low', needsAttention: true }],
    [{ productStatus: 'inactive', currentStock: 0, minStockAmount: 0 }, { status: 'inactive', needsAttention: null }],
    [{ productStatus: 'missing', currentStock: null, minStockAmount: null }, { status: 'missing', needsAttention: null }],
    [{ productStatus: 'unavailable', currentStock: null, minStockAmount: null }, { status: 'unavailable', needsAttention: null }],
  ]
  for (const [input, expected] of cases) {
    assert.deepEqual(classifyStockStatus(input), expected)
  }
})

test('stockStatusLabel and isAttentionStatus classify all 6 statuses consistently', () => {
  assert.equal(stockStatusLabel('in_stock'), 'In stock')
  assert.equal(stockStatusLabel('running_low'), 'Running low')
  assert.equal(stockStatusLabel('out_of_stock'), 'Out of stock')
  assert.equal(stockStatusLabel('unavailable'), 'Stock unavailable')
  assert.equal(stockStatusLabel('inactive'), 'Inactive')
  assert.equal(stockStatusLabel('missing'), 'Missing in Grocy')

  assert.equal(isAttentionStatus('out_of_stock'), true)
  assert.equal(isAttentionStatus('running_low'), true)
  assert.equal(isAttentionStatus('in_stock'), false)
  assert.equal(isAttentionStatus('unavailable'), false)
  assert.equal(isAttentionStatus('inactive'), false)
  assert.equal(isAttentionStatus('missing'), false)
})
