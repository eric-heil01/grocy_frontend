import test from 'node:test'
import assert from 'node:assert/strict'
import {
  classifyStockStatus,
  isAttentionStatus,
  reconcileInventoryMember,
  stockStatusLabel,
} from '../src/stockStatus.ts'

test('classifyStockStatus matches the approved Phase 9F attention truth table', () => {
  const cases = [
    [{ productStatus: 'active', currentStock: 0, minStockAmount: 0 }, { status: 'out_of_stock', needsAttention: true }],
    [{ productStatus: 'active', currentStock: 0, minStockAmount: 5 }, { status: 'out_of_stock', needsAttention: true }],
    [{ productStatus: 'active', currentStock: 0, minStockAmount: null }, { status: 'out_of_stock', needsAttention: true }],
    [{ productStatus: 'active', currentStock: 2, minStockAmount: 5 }, { status: 'running_low', needsAttention: true }],
    [{ productStatus: 'active', currentStock: 5, minStockAmount: 5 }, { status: 'in_stock', needsAttention: false }],
    [{ productStatus: 'active', currentStock: 10, minStockAmount: 5 }, { status: 'in_stock', needsAttention: false }],
    [{ productStatus: 'active', currentStock: 5, minStockAmount: null }, { status: 'unavailable', needsAttention: null }],
    [{ productStatus: 'active', currentStock: null, minStockAmount: 5 }, { status: 'unavailable', needsAttention: null }],
    [{ productStatus: 'active', currentStock: Number.NaN, minStockAmount: 0 }, { status: 'unavailable', needsAttention: null }],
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
  assert.equal(stockStatusLabel('unavailable', true), 'Status unavailable')
  assert.equal(stockStatusLabel('inactive'), 'Inactive')
  assert.equal(stockStatusLabel('missing'), 'Missing in Grocy')

  assert.equal(isAttentionStatus('out_of_stock'), true)
  assert.equal(isAttentionStatus('running_low'), true)
  assert.equal(isAttentionStatus('in_stock'), false)
  assert.equal(isAttentionStatus('unavailable'), false)
  assert.equal(isAttentionStatus('inactive'), false)
  assert.equal(isAttentionStatus('missing'), false)
})

test('reconcileInventoryMember enforces snapshot consistency, known-stock unknown-minimum, and linked stock separation', () => {
  // Contradiction: inventory snapshot has positive stock while saved-list says out_of_stock.
  const outConflict = reconcileInventoryMember(
    { status: 'active', stock_status: 'out_of_stock', current_stock: 0, min_stock_amount: 1, unit_name: 'bottle' },
    { amount: 3, unit_name: 'bottle' },
    true,
    true,
  )
  assert.equal(outConflict.kind, 'contradiction')
  assert.equal(outConflict.displayAmount, null)

  // Contradiction: non-aggregated own stock quantities disagree across snapshots.
  const qtyConflict = reconcileInventoryMember(
    { status: 'active', stock_status: 'in_stock', current_stock: 2, min_stock_amount: 1, is_aggregated_stock: false, unit_name: 'bottle' },
    { amount: 3, unit_name: 'bottle' },
    true,
    true,
  )
  assert.equal(qtyConflict.kind, 'contradiction')

  // Contradiction: loaded inventory omitted non-aggregated product while saved-list claims positive stock.
  const missingOwnConflict = reconcileInventoryMember(
    { status: 'active', stock_status: 'in_stock', current_stock: 2, min_stock_amount: 1, is_aggregated_stock: false, unit_name: 'bottle' },
    null,
    true,
    true,
  )
  assert.equal(missingOwnConflict.kind, 'contradiction')

  // Positive stock with unknown minimum keeps known quantity & own batches while marking status unavailable.
  const unknownMin = reconcileInventoryMember(
    { status: 'active', stock_status: 'unavailable', current_stock: 3, min_stock_amount: null, is_aggregated_stock: false, unit_name: 'bottle' },
    { amount: 3, unit_name: 'bottle' },
    true,
    true,
  )
  assert.equal(unknownMin.kind, 'consistent')
  assert.equal(unknownMin.status, 'unavailable')
  assert.equal(unknownMin.displayAmount, 3)
  assert.equal(unknownMin.showOwnBatches, true)

  // Truly unavailable stock never becomes 0.
  const noStock = reconcileInventoryMember(
    { status: 'active', stock_status: 'unavailable', current_stock: null, min_stock_amount: 5, unit_name: 'bottle' },
    { amount: 3, unit_name: 'bottle' },
    true,
    false,
  )
  assert.equal(noStock.kind, 'consistent')
  assert.equal(noStock.status, 'unavailable')
  assert.equal(noStock.displayAmount, null)
  assert.equal(noStock.showOwnBatches, false)

  // Linked aggregated stock without own batches displays aggregated total without pretending own batches exist.
  const linkedOnly = reconcileInventoryMember(
    { status: 'active', stock_status: 'in_stock', current_stock: 5, min_stock_amount: 2, is_aggregated_stock: true, unit_name: 'bottle' },
    null,
    true,
    true,
  )
  assert.equal(linkedOnly.kind, 'consistent')
  assert.equal(linkedOnly.isAggregated, true)
  assert.equal(linkedOnly.displayAmount, 5)
  assert.equal(linkedOnly.showOwnBatches, false)

  // Linked aggregated stock WITH own batches preserves both the aggregated total and separate own batches.
  const linkedWithOwn = reconcileInventoryMember(
    { status: 'active', stock_status: 'in_stock', current_stock: 5, min_stock_amount: 2, is_aggregated_stock: true, unit_name: 'bottle' },
    { amount: 2, unit_name: 'bottle' },
    true,
    true,
  )
  assert.equal(linkedWithOwn.kind, 'consistent')
  assert.equal(linkedWithOwn.isAggregated, true)
  assert.equal(linkedWithOwn.displayAmount, 5)
  assert.equal(linkedWithOwn.showOwnBatches, true)
})
