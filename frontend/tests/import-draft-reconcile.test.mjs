import test from 'node:test'
import assert from 'node:assert/strict'
import { buildImportDrafts, collectRetainedProductIds } from '../src/importDraftReconcile.ts'

const LIST_ID = '11111111-2222-4333-8444-555555555555'

function makePreview(overrides = {}) {
  return {
    format: 'pantrybox.saved-lists',
    schema_version: 1,
    exported_at: '2026-12-12T18:55:00Z',
    grocy_available: true,
    source_document_hash: 'b'.repeat(64),
    preview_fingerprint: 'a'.repeat(64),
    warnings: [],
    verified_products: [
      { product_id: 10, name: 'Milk', unit_id: 5, unit_name: 'bottle', active: true },
      { product_id: 15, name: 'Oat Milk', unit_id: 5, unit_name: 'bottle', active: true },
      { product_id: 20, name: 'Tea', unit_id: 5, unit_name: 'bottle', active: true },
    ],
    lists: [
      {
        source_id: LIST_ID,
        source_name: 'Morning',
        conflict_status: 'none',
        existing_list_id: null,
        existing_list_name: null,
        suggested_action: 'create',
        suggested_name: 'Morning',
        items: [
          {
            source_position: 0,
            source_grocy_product_id: 10,
            source_product_name: 'Milk',
            source_stock_unit_id: 5,
            source_stock_unit_name: 'bottle',
            match_status: 'exact_match',
            proposed_product_id: 10,
            proposed_product_name: 'Milk',
            proposed_unit_id: 5,
            proposed_unit_name: 'bottle',
            requires_manual_resolution: false,
            note: 'Matches.',
            candidates: [{ product_id: 10, name: 'Milk', unit_id: 5, unit_name: 'bottle', active: true }],
          },
          {
            source_position: 1,
            source_grocy_product_id: 99,
            source_product_name: 'Coffee',
            source_stock_unit_id: 5,
            source_stock_unit_name: 'bottle',
            match_status: 'missing',
            proposed_product_id: null,
            proposed_product_name: null,
            proposed_unit_id: null,
            proposed_unit_name: null,
            requires_manual_resolution: true,
            note: 'Not found.',
            candidates: [],
          },
          {
            source_position: 2,
            source_grocy_product_id: 20,
            source_product_name: 'Tea',
            source_stock_unit_id: 5,
            source_stock_unit_name: 'bottle',
            match_status: 'exact_match',
            proposed_product_id: 20,
            proposed_product_name: 'Tea',
            proposed_unit_id: 5,
            proposed_unit_name: 'bottle',
            requires_manual_resolution: false,
            note: 'Matches.',
            candidates: [{ product_id: 20, name: 'Tea', unit_id: 5, unit_name: 'bottle', active: true }],
          },
        ],
      },
    ],
    ...overrides,
  }
}

test('buildImportDrafts invalidates renamed, re-united, deactivated, or deleted mappings while preserving unaffected choices', () => {
  const initial = buildImportDrafts(makePreview())
  // User edits target list name, manually maps item 1 to #15 (Oat Milk), and explicitly skips item 2 (Tea).
  initial[LIST_ID].targetName = 'My Morning'
  initial[LIST_ID].items[1].product = { id: 15, name: 'Oat Milk', unit_id: 5, unit_name: 'bottle' }
  initial[LIST_ID].items[2].action = 'skip'

  assert.deepEqual(collectRetainedProductIds(initial).sort((a, b) => a - b), [10, 15])

  // Refresh 1: #15 renamed from "Oat Milk" to "Cream" -> manual mapping MUST be invalidated without silent substitution;
  // #10 (Milk), edited list name "My Morning", and explicit skip on item 2 MUST be preserved.
  const renamedPreview = makePreview({
    verified_products: [
      { product_id: 10, name: 'Milk', unit_id: 5, unit_name: 'bottle', active: true },
      { product_id: 15, name: 'Cream', unit_id: 5, unit_name: 'bottle', active: true },
    ],
  })
  const afterRename = buildImportDrafts(renamedPreview, initial)
  assert.equal(afterRename[LIST_ID].targetName, 'My Morning')
  assert.equal(afterRename[LIST_ID].items[0].product?.id, 10)
  assert.equal(afterRename[LIST_ID].items[0].invalidatedReason, null)
  assert.equal(afterRename[LIST_ID].items[1].product, null)
  assert.match(afterRename[LIST_ID].items[1].invalidatedReason ?? '', /Cream/)
  assert.equal(afterRename[LIST_ID].items[2].action, 'skip')

  // Refresh 2: #10 stock unit changes from bottle (5) to pack (6) -> invalidated!
  const unitChanged = buildImportDrafts(
    makePreview({
      verified_products: [{ product_id: 10, name: 'Milk', unit_id: 6, unit_name: 'pack', active: true }],
    }),
    afterRename,
  )
  assert.equal(unitChanged[LIST_ID].items[0].product, null)
  assert.match(unitChanged[LIST_ID].items[0].invalidatedReason ?? '', /stock unit/)

  // Refresh 3: #10 deactivated -> invalidated!
  const deactivated = buildImportDrafts(
    makePreview({
      verified_products: [{ product_id: 10, name: 'Milk', unit_id: 5, unit_name: 'bottle', active: false }],
    }),
    initial,
  )
  assert.equal(deactivated[LIST_ID].items[0].product, null)
  assert.match(deactivated[LIST_ID].items[0].invalidatedReason ?? '', /inactive/)

  // Refresh 4: Grocy unavailable -> retained mappings invalidated!
  const offline = buildImportDrafts(makePreview({ grocy_available: false, verified_products: [] }), initial)
  assert.equal(offline[LIST_ID].items[0].product, null)
  assert.equal(offline[LIST_ID].items[1].product, null)
  assert.equal(offline[LIST_ID].items[2].action, 'skip')
})
