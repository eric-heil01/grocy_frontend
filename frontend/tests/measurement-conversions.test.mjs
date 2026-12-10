import test from 'node:test'
import assert from 'node:assert/strict'
import {
  ConversionError,
  getProductMeasurements,
  getStandardFactor,
  previewMeasurement,
  reviewPurchaseMeasurement,
  savePurchaseMeasurement,
} from '../src/measurementConversions.ts'
import { matchStockMeasurement, restoreStockMeasurement } from '../src/stockMeasurementDraft.ts'

const FP = 'a'.repeat(64)
const VER = 'b'.repeat(64)

test('getProductMeasurements validates payload and forwards AbortSignal', async t => {
  const payload = {
    product_id: 11,
    stock_unit_id: 5,
    purchase_unit_id: 6,
    options: [
      {
        unit_id: 5,
        name: 'bottle',
        fingerprint: FP,
        factor_numerator: '1',
        factor_denominator: '1',
        decimal_places: 15,
      },
      {
        unit_id: 6,
        name: 'pack',
        fingerprint: FP,
        factor_numerator: '6',
        factor_denominator: '1',
        decimal_places: 4,
      },
    ],
  }
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push([url, options])
    return Response.json(payload)
  })
  const controller = new AbortController()
  const result = await getProductMeasurements(11, controller.signal)
  assert.deepEqual(result, payload)
  assert.equal(calls[0][0], '/api/measurements/products/11')
  assert.equal(calls[0][1].signal, controller.signal)

  // Rejects mismatched product id
  t.mock.method(globalThis, 'fetch', async () => Response.json({ ...payload, product_id: 99 }))
  await assert.rejects(getProductMeasurements(11), error => error instanceof ConversionError && error.code === 'unavailable')
})

test('previewMeasurement sends exact evidence and maps precision and stale errors safely', async t => {
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push([url, options])
    return Response.json({ stock_amount: '12', stock_unit_id: 5, unit_id: 6, fingerprint: FP })
  })
  const preview = await previewMeasurement(11, 6, '2', FP)
  assert.equal(preview.stock_amount, '12')
  assert.equal(calls[0][0], '/api/measurements/products/11/preview')
  assert.deepEqual(JSON.parse(calls[0][1].body), { unit_id: 6, amount: '2', fingerprint: FP })

  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ detail: { code: 'stale', message: 'SECRET upstream' } }, { status: 409 }),
  )
  await assert.rejects(
    previewMeasurement(11, 6, '2', FP),
    error => error instanceof ConversionError && error.code === 'stale' && !error.message.includes('SECRET'),
  )

  t.mock.method(globalThis, 'fetch', async () =>
    Response.json(
      { detail: { code: 'validation', message: 'This quantity cannot be recorded exactly at the supported precision.' } },
      { status: 422 },
    ),
  )
  await assert.rejects(
    previewMeasurement(11, 6, '0.0001', FP),
    error => error instanceof ConversionError && error.code === 'validation' && /supported precision/.test(error.message),
  )
})

test('getStandardFactor queries standard endpoint and accepts null or exact decimal strings', async t => {
  const calls = []
  t.mock.method(globalThis, 'fetch', async url => {
    calls.push(url)
    return Response.json({ factor: '16' })
  })
  assert.deepEqual(await getStandardFactor(8, 7), { factor: '16' })
  assert.equal(calls[0], '/api/measurements/standard?from_unit_id=8&to_unit_id=7')

  t.mock.method(globalThis, 'fetch', async () => Response.json({ factor: null }))
  assert.deepEqual(await getStandardFactor(6, 5), { factor: null })
})

test('reviewPurchaseMeasurement and savePurchaseMeasurement enforce contract and mark uncertain writes', async t => {
  const change = { expected_version: VER, stock_unit_id: 5, purchase_unit_id: 6, factor: '6' }
  const product = {
    id: 11,
    name: 'Tea',
    location_id: 1,
    location_name: 'Fridge',
    unit_id: 5,
    unit_name: 'bottle',
    purchase_unit_id: 6,
    purchase_unit_name: 'pack',
    min_stock_amount: 0,
    default_best_before_days: 0,
    active: true,
    version: VER,
  }
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push([url, options])
    return Response.json({ state: options?.method === 'POST' ? 'complete' : 'needs_conversion', product })
  })
  const reviewed = await reviewPurchaseMeasurement(11, change)
  assert.equal(reviewed.state, 'needs_conversion')
  assert.equal(
    calls[0][0],
    `/api/product-catalog/11/purchase-measurement?expected_version=${VER}&stock_unit_id=5&purchase_unit_id=6&factor=6`,
  )
  const saved = await savePurchaseMeasurement(11, change)
  assert.equal(saved.state, 'complete')
  assert.equal(calls[1][0], '/api/product-catalog/11/purchase-measurement')
  assert.deepEqual(JSON.parse(calls[1][1].body), change)

  for (const state of ['needs_conversion', 'conversion_exists']) {
    t.mock.method(globalThis, 'fetch', async () => Response.json({ state, product }))
    await assert.rejects(savePurchaseMeasurement(11, change), error => error instanceof ConversionError && error.uncertain)
  }

  const failFetch = t.mock.method(globalThis, 'fetch', async () => new Response('SECRET', { status: 502 }))
  await assert.rejects(
    savePurchaseMeasurement(11, change),
    error =>
      error instanceof ConversionError &&
      error.uncertain &&
      error.code === 'uncertain' &&
      !error.message.includes('SECRET'),
  )
  assert.equal(failFetch.mock.callCount(), 1)
})

test('stockMeasurementDraft preserves legacy null drafts, restores valid drafts and blocks corrupt drafts', () => {
  assert.equal(restoreStockMeasurement(null), null)
  assert.equal(restoreStockMeasurement(undefined), null)
  const valid = restoreStockMeasurement({ productId: 11, unitId: 6, fingerprint: FP })
  assert.deepEqual(valid, { productId: 11, unitId: 6, fingerprint: FP })
  const damaged = restoreStockMeasurement({ productId: 11, unitId: 6, fingerprint: 'bad' })
  assert.deepEqual(damaged, { productId: 0, unitId: 0, fingerprint: '' })

  const options = [{ unit_id: 6, fingerprint: FP }]
  assert.equal(matchStockMeasurement(valid, 11, options), options[0])
  assert.equal(matchStockMeasurement(valid, 10, options), undefined)
  assert.equal(matchStockMeasurement(damaged, 11, options), undefined)
  assert.equal(matchStockMeasurement(valid, 11, [{ unit_id: 6, fingerprint: VER }]), undefined)
})
