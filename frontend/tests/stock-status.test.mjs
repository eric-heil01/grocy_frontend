import test from 'node:test'
import assert from 'node:assert/strict'
import {
  classifyStockStatus,
  isAttentionStatus,
  partitionSavedListDashboardItems,
  reconcileInventoryMember,
  stockStatusLabel,
} from '../src/stockStatus.ts'

test('classifyStockStatus matches the approved Phase 9F attention truth table', () => {
  const cases = [
    [{ productStatus: 'active', currentStock: 0, minStockAmount: 0 }, { status: 'out_of_stock', needsAttention: true }],
    [{ productStatus: 'active', currentStock: 0, minStockAmount: 5 }, { status: 'out_of_stock', needsAttention: true }],
    [{ productStatus: 'active', currentStock: 0, minStockAmount: null }, { status: 'out_of_stock', needsAttention: true }],
    [{ productStatus: 'active', currentStock: 1e-12, minStockAmount: 0 }, { status: 'in_stock', needsAttention: false }],
    [{ productStatus: 'active', currentStock: 1e-12, minStockAmount: 1 }, { status: 'running_low', needsAttention: true }],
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

test('reconcileInventoryMember enforces exact zero, unit_id consistency, unknown-minimum preservation, and linked stock separation', () => {
  // Valid same-unit own-stock reconciliation (including very small positive quantities).
  const tinyPositive = reconcileInventoryMember(
    { status: 'active', stock_status: 'running_low', current_stock: 1e-12, min_stock_amount: 1, is_aggregated_stock: false, unit_id: 5, unit_name: 'bottle' },
    { amount: 1e-12, unit_id: 5, unit_name: 'bottle' },
    true,
    true,
  )
  assert.equal(tinyPositive.kind, 'consistent')
  assert.equal(tinyPositive.status, 'running_low')
  assert.equal(tinyPositive.displayAmount, 1e-12)
  assert.equal(tinyPositive.showOwnBatches, true)

  // Tolerance must never conceal an exact zero vs. tiny positive contradiction.
  const tinyVsZero = reconcileInventoryMember(
    { status: 'active', stock_status: 'out_of_stock', current_stock: 0, min_stock_amount: 1, is_aggregated_stock: false, unit_id: 5, unit_name: 'bottle' },
    { amount: 1e-12, unit_id: 5, unit_name: 'bottle' },
    true,
    true,
  )
  assert.equal(tinyVsZero.kind, 'contradiction')

  const tinyMissingOwn = reconcileInventoryMember(
    { status: 'active', stock_status: 'running_low', current_stock: 1e-12, min_stock_amount: 1, is_aggregated_stock: false, unit_id: 5, unit_name: 'bottle' },
    null,
    true,
    true,
  )
  assert.equal(tinyMissingOwn.kind, 'contradiction')

  const tinyClaimedOut = reconcileInventoryMember(
    { status: 'active', stock_status: 'out_of_stock', current_stock: 1e-12, min_stock_amount: 1, is_aggregated_stock: false, unit_id: 5, unit_name: 'bottle' },
    { amount: 1e-12, unit_id: 5, unit_name: 'bottle' },
    true,
    true,
  )
  assert.equal(tinyClaimedOut.kind, 'contradiction')

  // Mismatched canonical unit_id is rejected even when display unit_name strings match.
  const unitMismatch = reconcileInventoryMember(
    { status: 'active', stock_status: 'in_stock', current_stock: 3, min_stock_amount: 1, is_aggregated_stock: false, unit_id: 6, unit_name: 'bottle' },
    { amount: 3, unit_id: 5, unit_name: 'bottle' },
    true,
    true,
  )
  assert.equal(unitMismatch.kind, 'contradiction')
  assert.equal(unitMismatch.displayAmount, null)

  // Unknown unit_id on either snapshot (or positive linked stock) is rejected.
  const unknownMemberUnit = reconcileInventoryMember(
    { status: 'active', stock_status: 'in_stock', current_stock: 3, min_stock_amount: 1, is_aggregated_stock: false, unit_id: null, unit_name: 'bottle' },
    { amount: 3, unit_id: 5, unit_name: 'bottle' },
    true,
    true,
  )
  assert.equal(unknownMemberUnit.kind, 'contradiction')

  const unknownStockedUnit = reconcileInventoryMember(
    { status: 'active', stock_status: 'in_stock', current_stock: 3, min_stock_amount: 1, is_aggregated_stock: false, unit_id: 5, unit_name: 'bottle' },
    { amount: 3, unit_id: null, unit_name: 'bottle' },
    true,
    true,
  )
  assert.equal(unknownStockedUnit.kind, 'contradiction')

  const unknownLinkedUnit = reconcileInventoryMember(
    { status: 'active', stock_status: 'in_stock', current_stock: 5, min_stock_amount: 2, is_aggregated_stock: true, unit_id: null, unit_name: null },
    null,
    true,
    true,
  )
  assert.equal(unknownLinkedUnit.kind, 'contradiction')

  // Contradiction: inventory snapshot has positive stock while saved-list says out_of_stock.
  const outConflict = reconcileInventoryMember(
    { status: 'active', stock_status: 'out_of_stock', current_stock: 0, min_stock_amount: 1, unit_id: 5, unit_name: 'bottle' },
    { amount: 3, unit_id: 5, unit_name: 'bottle' },
    true,
    true,
  )
  assert.equal(outConflict.kind, 'contradiction')
  assert.equal(outConflict.displayAmount, null)

  // Contradiction: non-aggregated own stock quantities disagree across snapshots.
  const qtyConflict = reconcileInventoryMember(
    { status: 'active', stock_status: 'in_stock', current_stock: 2, min_stock_amount: 1, is_aggregated_stock: false, unit_id: 5, unit_name: 'bottle' },
    { amount: 3, unit_id: 5, unit_name: 'bottle' },
    true,
    true,
  )
  assert.equal(qtyConflict.kind, 'contradiction')

  // Contradiction: loaded inventory omitted non-aggregated product while saved-list claims positive stock.
  const missingOwnConflict = reconcileInventoryMember(
    { status: 'active', stock_status: 'in_stock', current_stock: 2, min_stock_amount: 1, is_aggregated_stock: false, unit_id: 5, unit_name: 'bottle' },
    null,
    true,
    true,
  )
  assert.equal(missingOwnConflict.kind, 'contradiction')

  // Positive stock with unknown minimum keeps known quantity & own batches while marking status unavailable.
  const unknownMin = reconcileInventoryMember(
    { status: 'active', stock_status: 'unavailable', current_stock: 3, min_stock_amount: null, is_aggregated_stock: false, unit_id: 5, unit_name: 'bottle' },
    { amount: 3, unit_id: 5, unit_name: 'bottle' },
    true,
    true,
  )
  assert.equal(unknownMin.kind, 'consistent')
  assert.equal(unknownMin.status, 'unavailable')
  assert.equal(unknownMin.displayAmount, 3)
  assert.equal(unknownMin.showOwnBatches, true)

  // Truly unavailable stock never becomes 0.
  const noStock = reconcileInventoryMember(
    { status: 'active', stock_status: 'unavailable', current_stock: null, min_stock_amount: 5, unit_id: 5, unit_name: 'bottle' },
    { amount: 3, unit_id: 5, unit_name: 'bottle' },
    true,
    false,
  )
  assert.equal(noStock.kind, 'consistent')
  assert.equal(noStock.status, 'unavailable')
  assert.equal(noStock.displayAmount, null)
  assert.equal(noStock.showOwnBatches, false)

  // Linked aggregated stock without own batches displays aggregated total without pretending own batches exist.
  const linkedOnly = reconcileInventoryMember(
    { status: 'active', stock_status: 'in_stock', current_stock: 5, min_stock_amount: 2, is_aggregated_stock: true, unit_id: 5, unit_name: 'bottle' },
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
    { status: 'active', stock_status: 'in_stock', current_stock: 5, min_stock_amount: 2, is_aggregated_stock: true, unit_id: 5, unit_name: 'bottle' },
    { amount: 2, unit_id: 5, unit_name: 'bottle' },
    true,
    true,
  )
  assert.equal(linkedWithOwn.kind, 'consistent')
  assert.equal(linkedWithOwn.isAggregated, true)
  assert.equal(linkedWithOwn.displayAmount, 5)
  assert.equal(linkedWithOwn.showOwnBatches, true)
})

test('partitionSavedListDashboardItems preserves order and separates unassessed and inactive/missing members', () => {
  const items = [
    { id: 1, status: 'active', stock_status: 'in_stock', needs_attention: false },
    { id: 2, status: 'active', stock_status: 'out_of_stock', needs_attention: true },
    { id: 3, status: 'active', stock_status: 'unavailable', needs_attention: null },
    { id: 4, status: 'inactive', stock_status: 'inactive', needs_attention: null },
    { id: 5, status: 'missing', stock_status: 'missing', needs_attention: null },
    { id: 6, status: 'active', stock_status: 'running_low', needs_attention: true },
    { id: 7, status: 'unavailable', stock_status: 'unavailable', needs_attention: null },
  ]
  const result = partitionSavedListDashboardItems(items)
  assert.deepEqual(
    result.attentionItems.map(item => item.id),
    [2, 6],
  )
  assert.equal(result.confirmedInStockCount, 1)
  assert.equal(result.unassessedCount, 2)
  assert.equal(result.inactiveOrMissingCount, 2)
})
