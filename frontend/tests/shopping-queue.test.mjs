import assert from 'node:assert/strict'
import test from 'node:test'
import {
  acceptIncoming, buildItems, classify, defaultSelection, markItem, nextPending, openQueue, originRecipeId, parseAmount,
  queueRoute, reconcileChanged, restoreQueues,
} from '../src/shoppingQueueState.ts'
import { restoreRecipeSuggestion, shoppingQueueId } from '../src/workflows.ts'

const token = 'c'.repeat(32)
const origin = '#recipes/20/ingredients'
const row = (id, change = {}) => ({ product_id: id, product_name: 'P' + id, unit_id: 5, unit_name: 'bottle',
  positions: [{ id: id * 10 }], state: 'missing', reason: null, required: '4', stock: '1', shortage: '3', suggested_amount: 3,
  shopping_amount: null, shopping_entries: 0, ...change })
const assessment = {
  recipe_id: 20, recipe_name: 'Soup', base_servings: '2', requested_servings: '2', complete: false,
  included_recipes: [{ recipe_id: 21, name: 'Stock', servings: '1' }],
  ingredients: [row(10), row(11, { shopping_entries: 1, shopping_amount: '2' }), row(12, { state: 'enough', shortage: '0' }),
    row(13, { state: 'manual', reason: 'This ingredient has a variable amount.', shortage: null, suggested_amount: null }),
    row(14, { suggested_amount: null, shortage: '1/3' }), row(null, { product_name: 'Unknown' }), row(15, { unit_id: null })],
}
const pendingItem = (id, change = {}) => ({ productId: id, name: 'P' + id, unitId: 5, unitName: 'bottle', shortage: '3', suggested: 3,
  amount: '3', note: '', status: 'pending', message: '', result: null, ...change })

test('only exact stock-unit shortages are queueable; everything else needs manual review', () => {
  const { eligible, manual, enough } = classify(assessment)
  assert.deepEqual(eligible.map(c => c.productId), [10, 11])
  assert.equal(enough, 1)
  assert.deepEqual(manual.map(m => m.name), ['Stock', 'P13', 'P14', 'Unknown', 'P15'])
  assert.match(manual[2].reason, /1\/3 bottle.*cannot be entered/)
  assert.deepEqual([manual[1].productId, manual[1].unitId], [13, 5])
  // Products already on a list are offered, but never preselected.
  assert.deepEqual(defaultSelection(eligible, []), [10])
  assert.deepEqual(defaultSelection(eligible, [pendingItem(10, { status: 'completed', result: { listId: 2, listName: 'W', amount: 3, note: '' } })]), [])
})

test('reviewed items keep edits and confirmed additions, and a confirmed product is never queued twice', () => {
  const { eligible } = classify(assessment)
  const done = pendingItem(11, { status: 'completed', result: { listId: 2, listName: 'Weekly', amount: 2, note: '' } })
  const base = { ...openQueue(undefined, token, 20, origin, '2'), items: [done, pendingItem(10, { amount: '7', note: 'Ripe' })] }
  const built = buildItems(base, eligible, [10, 11])
  assert.equal(built.step, 'review')
  assert.deepEqual(built.items.map(i => [i.productId, i.status, i.amount]), [[11, 'completed', '3'], [10, 'pending', '7']])
  assert.deepEqual(buildItems(base, eligible, [11]).items.map(i => i.productId), [11])
  const fresh = buildItems(openQueue(undefined, token, 20, origin, '2'), eligible, [11])
  assert.deepEqual(fresh.items[0], pendingItem(11, { name: 'P11' }))
})

test('reopening resumes the queue and asks before replacing progress for a different serving count', () => {
  const fresh = openQueue(undefined, token, 20, origin, '2')
  assert.equal(openQueue(fresh, token, 20, origin, '2'), fresh)
  assert.equal(openQueue(fresh, token, 20, origin, '4').servings, '4')
  const done = pendingItem(10, { status: 'completed', result: { listId: 2, listName: 'W', amount: 3, note: '' } })
  const progressed = { ...fresh, step: 'review', items: [done, pendingItem(11)] }
  const asked = openQueue(progressed, token, 20, origin, '4')
  assert.deepEqual([asked.servings, asked.incoming, asked.items.length], ['2', { servings: '4' }, 2])
  const restarted = acceptIncoming(asked)
  assert.deepEqual([restarted.servings, restarted.step, restarted.items], ['4', 'select', [done]])
  const uncertain = { ...asked, pending: { productId: 11, name: 'P11', unitName: 'bottle', listId: 2, listName: 'W', amount: 3, note: '', outcome: 'unconfirmed' } }
  assert.equal(acceptIncoming(uncertain), uncertain)
})

test('restoration binds queues to token, recipe and origin and keeps a pending checkpoint', () => {
  const pending = { productId: 10, name: 'P10', unitName: 'bottle', listId: 2, listName: 'Weekly', amount: 3, note: 'x', outcome: 'sending' }
  const queue = { ...openQueue(undefined, token, 20, '#recipes/20/cook/saved/108', '3'), step: 'review', listId: 2, items: [pendingItem(10)], pending }
  assert.deepEqual(restoreQueues({ [token]: queue }), { [token]: queue })
  for (const change of [{ recipeId: 21 }, { origin: '#meals' }, { token: 'd'.repeat(32) }, { items: [pendingItem(10), pendingItem(10)] },
    { pending: { ...pending, amount: 0 } }, { items: [pendingItem(10, { status: 'completed' })] }, { step: 'submit' }, { selected: [-1] }]) {
    assert.deepEqual(restoreQueues({ [token]: { ...queue, ...change } }), {}, JSON.stringify(change))
  }
  assert.deepEqual(restoreQueues({ bad: queue }), {})
})

test('a changed product returns only with its refreshed unit and a reset amount', () => {
  const queue = { ...openQueue(undefined, token, 20, origin, '2'), items: [pendingItem(10, { status: 'changed', amount: '9' }), pendingItem(11)] }
  const sameUnit = classify(assessment).eligible
  const refreshed = reconcileChanged(queue, sameUnit)
  assert.deepEqual([refreshed.items[0].status, refreshed.items[0].amount, refreshed.items[1]], ['pending', '3', queue.items[1]])
  assert.equal(reconcileChanged(refreshed, sameUnit), refreshed)
  const newUnit = sameUnit.map(c => c.productId === 10 ? { ...c, unitId: 6, unitName: 'pack', suggested: 0.5, shortage: '0.5' } : c)
  const updated = reconcileChanged(queue, newUnit).items[0]
  assert.deepEqual([updated.status, updated.unitId, updated.amount], ['pending', 6, '0.5'])
  assert.match(reconcileChanged(queue, []).items[0].message, /no longer eligible/)
})

test('amounts, focus order and routes are validated', () => {
  assert.equal(parseAmount('2.5'), 2.5)
  for (const text of ['', '0', '-1', '1e3', 'abc', '1000000001']) assert.equal(parseAmount(text), null)
  const items = [pendingItem(1, { status: 'completed', result: { listId: 2, listName: 'W', amount: 1, note: '' } }), pendingItem(2), pendingItem(3)]
  assert.equal(nextPending(items, 2)?.productId, 3)
  assert.equal(nextPending(items, 3)?.productId, 2)
  assert.equal(nextPending([items[0], pendingItem(2)], 2), null)
  assert.equal(markItem({ items }, 2, { amount: '4' }).items[1].amount, '4')
  assert.equal(originRecipeId('#recipes/20/cook/review'), 20)
  assert.equal(originRecipeId('#recipes/20/ingredients/dinner/' + token), 20)
  assert.equal(originRecipeId('#recipes/20'), null)
  assert.equal(shoppingQueueId(queueRoute(20, token)), 20)
  assert.equal(shoppingQueueId('#recipes/20/shop/x'), null)
  const product = { id: 11, name: 'Tea', unit_id: 5, unit_name: 'bottle' }
  assert.equal(restoreRecipeSuggestion({ requestId: 1, destination: 'groceries', origin: queueRoute(20, token), product })?.origin, queueRoute(20, token))
})

test('converted shortages keep their canonical amount and assessment version through restoration', () => {
  const version = 'a'.repeat(64)
  const { eligible } = classify({ ...assessment, ingredients: [row(10, { measurement_version: version })] })
  const queue = buildItems(openQueue(undefined, token, 20, origin, '4'), eligible, [10])
  assert.equal(queue.items[0].amount, '3')
  const restored = restoreQueues(JSON.parse(JSON.stringify({ [token]: queue })))[token]
  assert.equal(restored.items[0].measurementVersion, version)
  const updated = classify({ ...assessment, ingredients: [row(10, { measurement_version: 'b'.repeat(64), shortage: '1', suggested_amount: 1 })] })
  const refreshed = reconcileChanged(markItem(restored, 10, { status: 'changed' }), updated.eligible)
  assert.deepEqual([refreshed.items[0].amount, refreshed.items[0].measurementVersion], ['1', 'b'.repeat(64)])
})
