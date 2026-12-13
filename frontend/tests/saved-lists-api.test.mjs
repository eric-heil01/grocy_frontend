import test from 'node:test'
import assert from 'node:assert/strict'
import {
  addSavedListProduct,
  confirmSavedListImport,
  createSavedList,
  deleteSavedList,
  exportSavedLists,
  getSavedListDashboard,
  getSavedListDetail,
  getSavedLists,
  normalizeSavedListName,
  previewSavedListImport,
  removeSavedListProduct,
  renameSavedList,
  reorderSavedListProducts,
  SavedListError,
} from '../src/savedListsApi.ts'

const LIST_ID = '11111111-2222-4333-8444-555555555555'

const SUMMARY = {
  id: LIST_ID,
  name: 'Household essentials',
  revision: 2,
  product_ids: [10, 11],
  item_count: 2,
  created_at: '2026-12-12T00:00:00Z',
  updated_at: '2026-12-12T00:01:00Z',
}

const DETAIL = {
  ...SUMMARY,
  grocy_available: true,
  items: [
    {
      grocy_product_id: 10,
      display_position: 0,
      added_at: '2026-12-12T00:00:10Z',
      status: 'active',
      name: 'Milk',
      unit_id: 5,
      unit_name: 'bottle',
      location_id: 1,
      location_name: 'Fridge',
      active: true,
    },
    {
      grocy_product_id: 11,
      display_position: 1,
      added_at: '2026-12-12T00:00:20Z',
      status: 'inactive',
      name: 'Tea',
      unit_id: 5,
      unit_name: 'bottle',
      location_id: 2,
      location_name: 'Cupboard',
      active: false,
    },
  ],
}

test('saved-list client exercises all 8 CRUD, membership, and reorder contracts accurately', async t => {
  const calls = []
  const queue = [
    Response.json([SUMMARY]),
    Response.json(SUMMARY, { status: 201 }),
    Response.json(DETAIL),
    Response.json({ ...SUMMARY, name: 'Daily staples', revision: 3 }),
    Response.json({ ...SUMMARY, product_ids: [10, 11, 12], item_count: 3, revision: 4 }, { status: 201 }),
    Response.json({ ...SUMMARY, product_ids: [10, 11], item_count: 2, revision: 5 }),
    Response.json({ ...SUMMARY, product_ids: [11, 10], item_count: 2, revision: 6 }),
    Response.json({ ok: true, id: LIST_ID }),
  ]
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push([url, options])
    return queue.shift()
  })

  const controller = new AbortController()
  assert.deepEqual(await getSavedLists(controller.signal), [SUMMARY])
  assert.equal(calls[0][0], '/api/saved-lists')
  assert.equal(calls[0][1].signal, controller.signal)

  assert.deepEqual(await createSavedList('Household essentials'), SUMMARY)
  assert.equal(calls[1][0], '/api/saved-lists')
  assert.equal(calls[1][1].method, 'POST')
  assert.deepEqual(JSON.parse(calls[1][1].body), { name: 'Household essentials' })

  assert.deepEqual(await getSavedListDetail(LIST_ID, controller.signal), DETAIL)
  assert.equal(calls[2][0], `/api/saved-lists/${LIST_ID}`)
  assert.equal(calls[2][1].signal, controller.signal)

  const renamed = await renameSavedList(LIST_ID, 'Daily staples', 2)
  assert.equal(renamed.revision, 3)
  assert.equal(calls[3][1].method, 'PATCH')
  assert.deepEqual(JSON.parse(calls[3][1].body), { name: 'Daily staples', expected_revision: 2 })

  const added = await addSavedListProduct(LIST_ID, 12)
  assert.equal(added.item_count, 3)
  assert.equal(calls[4][0], `/api/saved-lists/${LIST_ID}/products`)
  assert.equal(calls[4][1].method, 'POST')
  assert.deepEqual(JSON.parse(calls[4][1].body), { grocy_product_id: 12 })

  const removed = await removeSavedListProduct(LIST_ID, 12)
  assert.equal(removed.revision, 5)
  assert.equal(calls[5][0], `/api/saved-lists/${LIST_ID}/products/12`)
  assert.equal(calls[5][1].method, 'DELETE')

  const reordered = await reorderSavedListProducts(LIST_ID, [11, 10], 5)
  assert.deepEqual(reordered.product_ids, [11, 10])
  assert.equal(calls[6][0], `/api/saved-lists/${LIST_ID}/order`)
  assert.equal(calls[6][1].method, 'PUT')
  assert.deepEqual(JSON.parse(calls[6][1].body), { product_ids: [11, 10], expected_revision: 5 })

  const deleted = await deleteSavedList(LIST_ID, 6)
  assert.deepEqual(deleted, { ok: true, id: LIST_ID })
  assert.equal(calls[7][0], `/api/saved-lists/${LIST_ID}?expected_revision=6`)
  assert.equal(calls[7][1].method, 'DELETE')
})

test('saved-list client validates responses and client parameters strictly', async t => {
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => Response.json([{ ...SUMMARY, item_count: 99 }]))
  await assert.rejects(
    getSavedLists(),
    error => error instanceof SavedListError && error.code === 'uncertain' && !error.uncertain,
  )

  fetchMock.mock.mockImplementation(async () => Response.json({ ...DETAIL, items: [{ ...DETAIL.items[0], status: 'bogus' }] }))
  await assert.rejects(
    getSavedListDetail(LIST_ID),
    error => error instanceof SavedListError && error.code === 'uncertain' && !error.uncertain,
  )

  const beforeCalls = fetchMock.mock.callCount()
  await assert.rejects(
    getSavedListDetail('not-a-uuid'),
    error => error instanceof SavedListError && error.code === 'validation',
  )
  await assert.rejects(
    reorderSavedListProducts(LIST_ID, [10, 10], 2),
    error => error instanceof SavedListError && error.code === 'validation',
  )
  await assert.rejects(
    addSavedListProduct(LIST_ID, Number.MAX_SAFE_INTEGER + 1),
    error => error instanceof SavedListError && error.code === 'validation',
  )
  assert.equal(fetchMock.mock.callCount(), beforeCalls)
})

test('saved-list client distinguishes duplicate, stale, storage unavailable, and uncertain write errors without retrying', async t => {
  const fetchMock = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ detail: { code: 'duplicate', message: 'SECRET' } }, { status: 409 }),
  )
  await assert.rejects(
    createSavedList('Baking'),
    error => error instanceof SavedListError && error.code === 'duplicate' && !error.uncertain && !error.message.includes('SECRET'),
  )

  fetchMock.mock.mockImplementation(async () =>
    Response.json({ detail: { code: 'stale', message: 'SECRET' } }, { status: 409 }),
  )
  await assert.rejects(
    renameSavedList(LIST_ID, 'New', 1),
    error => error instanceof SavedListError && error.code === 'stale' && !error.uncertain && !error.message.includes('SECRET'),
  )

  fetchMock.mock.mockImplementation(async () =>
    Response.json({ detail: { code: 'storage_unavailable', message: '/data/secret.db' } }, { status: 503 }),
  )
  await assert.rejects(
    getSavedLists(),
    error =>
      error instanceof SavedListError &&
      error.code === 'storage_unavailable' &&
      !error.uncertain &&
      !error.message.includes('/data/secret.db'),
  )

  const beforeUncertain = fetchMock.mock.callCount()
  fetchMock.mock.mockImplementation(async () => new Response('SECRET upstream 500', { status: 500 }))
  await assert.rejects(
    deleteSavedList(LIST_ID, 2),
    error => error instanceof SavedListError && error.code === 'uncertain' && error.uncertain && !error.message.includes('SECRET'),
  )
  assert.equal(fetchMock.mock.callCount(), beforeUncertain + 1)
})

test('normalizeSavedListName normalizes NFKC, case, and whitespace', () => {
  assert.equal(normalizeSavedListName('  Baking   SUPPLIES '), 'baking supplies')
  assert.equal(normalizeSavedListName('ＢＡＫＩＮＧ supplies'), 'baking supplies')
})

test('getSavedListDetail supports includeStock query option and validates stock fields', async t => {
  const calls = []
  const withStock = {
    ...DETAIL,
    stock_available: true,
    items: [
      { ...DETAIL.items[0], current_stock: 3, min_stock_amount: 5, stock_status: 'running_low', needs_attention: true, is_aggregated_stock: true },
      { ...DETAIL.items[1], current_stock: null, min_stock_amount: 0, stock_status: 'inactive', needs_attention: null, is_aggregated_stock: null },
    ],
  }
  const fetchMock = t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push([url, options])
    return Response.json(withStock)
  })
  const loaded = await getSavedListDetail(LIST_ID, undefined, { includeStock: true })
  assert.equal(calls[0][0], `/api/saved-lists/${LIST_ID}?include_stock=true`)
  assert.equal(loaded.stock_available, true)
  assert.equal(loaded.items[0].stock_status, 'running_low')
  assert.equal(loaded.items[0].is_aggregated_stock, true)

  fetchMock.mock.mockImplementation(async () =>
    Response.json({
      ...withStock,
      items: [{ ...withStock.items[0], stock_status: 'bogus_stock_status' }, withStock.items[1]],
    }),
  )
  await assert.rejects(
    getSavedListDetail(LIST_ID, undefined, { includeStock: true }),
    error => error instanceof SavedListError && error.code === 'uncertain',
  )

  fetchMock.mock.mockImplementation(async () =>
    Response.json({
      ...withStock,
      items: [{ ...withStock.items[0], is_aggregated_stock: 'yes' }, withStock.items[1]],
    }),
  )
  await assert.rejects(
    getSavedListDetail(LIST_ID, undefined, { includeStock: true }),
    error => error instanceof SavedListError && error.code === 'uncertain',
  )
})

test('getSavedListDashboard sends deduplicated list_ids, validates responses strictly, and maps storage_unavailable', async t => {
  const DELETED_ID = '33333333-4444-4555-8666-777777777777'
  const UNEXPECTED_ID = '44444444-5555-4666-8777-888888888888'
  const calls = []
  const validEntry = {
    ...DETAIL,
    stock_available: true,
    attention_count: 1,
    unavailable_count: 0,
    items: [
      { ...DETAIL.items[0], current_stock: 0, min_stock_amount: 1, stock_status: 'out_of_stock', needs_attention: true, is_aggregated_stock: false },
      { ...DETAIL.items[1], current_stock: null, min_stock_amount: 0, stock_status: 'inactive', needs_attention: null, is_aggregated_stock: null },
    ],
  }
  const payload = {
    grocy_available: true,
    stock_available: true,
    lists: [validEntry],
    missing_list_ids: [DELETED_ID],
  }
  const fetchMock = t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push([url, options])
    return Response.json(payload)
  })

  const controller = new AbortController()
  const loaded = await getSavedListDashboard([LIST_ID, DELETED_ID, LIST_ID.toUpperCase()], controller.signal)
  assert.equal(calls[0][0], `/api/saved-lists/dashboard?list_ids=${LIST_ID}&list_ids=${DELETED_ID}`)
  assert.equal(calls[0][1].signal, controller.signal)
  assert.equal(loaded.lists[0].attention_count, 1)
  assert.deepEqual(loaded.missing_list_ids, [DELETED_ID])

  // Rejects invalid/empty/oversized client arguments without fetching.
  const countBefore = fetchMock.mock.callCount()
  await assert.rejects(getSavedListDashboard([]), error => error instanceof SavedListError && error.code === 'validation')
  await assert.rejects(getSavedListDashboard(['not-a-uuid']), error => error instanceof SavedListError && error.code === 'validation')
  assert.equal(fetchMock.mock.callCount(), countBefore)

  // Rejects inconsistent bulk responses: missing requested ID, duplicate ID, unexpected ID,
  // overlap between lists and missing_list_ids, mismatched product_ids/items, and wrong counts.
  const invalidPayloads = [
    { ...payload, missing_list_ids: [] }, // DELETED_ID unaccounted for
    { ...payload, lists: [validEntry, validEntry] }, // duplicate in lists
    { ...payload, missing_list_ids: [DELETED_ID, DELETED_ID] }, // duplicate in missing
    { ...payload, missing_list_ids: [DELETED_ID, UNEXPECTED_ID] }, // unexpected ID
    { ...payload, missing_list_ids: [LIST_ID, DELETED_ID] }, // in both lists and missing_list_ids
    { ...payload, lists: [{ ...validEntry, product_ids: [11, 10] }] }, // product_ids/items order mismatch
    { ...payload, lists: [{ ...validEntry, attention_count: 2 }] }, // attention_count mismatch
    { ...payload, lists: [{ ...validEntry, unavailable_count: 1 }] }, // unavailable_count mismatch
  ]
  for (const bad of invalidPayloads) {
    fetchMock.mock.mockImplementation(async () => Response.json(bad))
    await assert.rejects(
      getSavedListDashboard([LIST_ID, DELETED_ID]),
      error => error instanceof SavedListError && error.code === 'uncertain',
    )
  }

  // Maps 503 storage_unavailable cleanly.
  fetchMock.mock.mockImplementation(async () =>
    Response.json({ detail: { code: 'storage_unavailable', message: 'secret' } }, { status: 503 }),
  )
  await assert.rejects(
    getSavedListDashboard([LIST_ID]),
    error => error instanceof SavedListError && error.code === 'storage_unavailable',
  )
})

test('exportSavedLists, previewSavedListImport, and confirmSavedListImport validate contracts and never auto-retry writes', async t => {
  const EXPORT_DOC = {
    format: 'pantrybox.saved-lists',
    schema_version: 1,
    exported_at: '2026-12-12T18:55:00Z',
    grocy_metadata_complete: true,
    warnings: [],
    lists: [
      {
        id: LIST_ID,
        name: 'Household essentials',
        items: [{ position: 0, grocy_product_id: 10, product_name: 'Milk', stock_unit_id: 5, stock_unit_name: 'bottle' }],
      },
    ],
  }
  const PREVIEW = {
    format: 'pantrybox.saved-lists',
    schema_version: 1,
    exported_at: '2026-12-12T18:55:00Z',
    grocy_available: true,
    source_document_hash: 'b'.repeat(64),
    preview_fingerprint: 'a'.repeat(64),
    warnings: [],
    verified_products: [{ product_id: 10, name: 'Milk', unit_id: 5, unit_name: 'bottle', active: true }],
    lists: [
      {
        source_id: LIST_ID,
        source_name: 'Household essentials',
        conflict_status: 'none',
        existing_list_id: null,
        existing_list_name: null,
        suggested_action: 'create',
        suggested_name: 'Household essentials',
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
        ],
      },
    ],
  }

  const calls = []
  const queue = [
    new Response(JSON.stringify(EXPORT_DOC), {
      status: 200,
      headers: {
        'Content-Type': 'application/json',
        'Content-Disposition': 'attachment; filename="pantrybox-saved-lists-20261212T185500Z.json"',
      },
    }),
    Response.json(PREVIEW),
    Response.json({ created_lists: [SUMMARY], skipped_list_count: 0, skipped_item_count: 0 }, { status: 201 }),
  ]
  const fetchMock = t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push([url, options])
    return queue.shift()
  })

  const exported = await exportSavedLists([LIST_ID])
  assert.equal(calls[0][0], `/api/saved-lists/export?list_ids=${LIST_ID}`)
  assert.equal(exported.filename, 'pantrybox-saved-lists-20261212T185500Z.json')
  assert.equal(exported.document.lists[0].id, LIST_ID)

  const previewed = await previewSavedListImport(JSON.stringify(EXPORT_DOC), undefined, [10, 10])
  assert.equal(calls[1][0], '/api/saved-lists/import/preview?verify_product_ids=10')
  assert.equal(previewed.preview_fingerprint, 'a'.repeat(64))
  assert.equal(previewed.source_document_hash, 'b'.repeat(64))

  const confirmed = await confirmSavedListImport({
    source_document_hash: 'b'.repeat(64),
    preview_fingerprint: 'a'.repeat(64),
    lists: [
      {
        source_id: LIST_ID,
        action: 'create',
        target_name: 'Household essentials',
        items: [{ source_position: 0, source_grocy_product_id: 10, action: 'map', destination_product_id: 10 }],
      },
    ],
  })
  assert.equal(calls[2][0], '/api/saved-lists/import/confirm')
  assert.equal(confirmed.created_lists[0].id, LIST_ID)

  // Client rejects oversized preview/confirm without hitting the network.
  const before = fetchMock.mock.callCount()
  assert.throws(
    () => previewSavedListImport('x'.repeat(524_289)),
    error => error instanceof SavedListError && error.code === 'payload_too_large',
  )
  assert.throws(
    () =>
      confirmSavedListImport({
        source_document_hash: 'b'.repeat(64),
        preview_fingerprint: 'a'.repeat(64),
        lists: [{ source_id: LIST_ID, action: 'create', target_name: 'X'.repeat(524_300), items: [] }],
      }),
    error => error instanceof SavedListError && error.code === 'payload_too_large',
  )
  assert.equal(fetchMock.mock.callCount(), before)

  // Maps export_limit_exceeded, stale_preview, and uncertain write errors without retrying.
  fetchMock.mock.mockImplementation(async () =>
    Response.json({ detail: { code: 'export_limit_exceeded', message: 'SECRET' } }, { status: 422 }),
  )
  await assert.rejects(
    exportSavedLists(),
    error => error instanceof SavedListError && error.code === 'export_limit_exceeded',
  )

  fetchMock.mock.mockImplementation(async () =>
    Response.json({ detail: { code: 'stale_preview', message: 'SECRET' } }, { status: 409 }),
  )
  await assert.rejects(
    confirmSavedListImport({
      source_document_hash: 'b'.repeat(64),
      preview_fingerprint: 'a'.repeat(64),
      lists: [{ source_id: LIST_ID, action: 'create', target_name: 'X', items: [] }],
    }),
    error => error instanceof SavedListError && error.code === 'stale_preview' && !error.uncertain,
  )

  const beforeUncertain = fetchMock.mock.callCount()
  fetchMock.mock.mockImplementation(async () => new Response('SECRET 500', { status: 500 }))
  await assert.rejects(
    confirmSavedListImport({
      source_document_hash: 'b'.repeat(64),
      preview_fingerprint: 'a'.repeat(64),
      lists: [{ source_id: LIST_ID, action: 'create', target_name: 'X', items: [] }],
    }),
    error => error instanceof SavedListError && error.code === 'uncertain' && error.uncertain,
  )
  assert.equal(fetchMock.mock.callCount(), beforeUncertain + 1)
})
