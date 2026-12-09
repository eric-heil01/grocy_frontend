import test from 'node:test'
import assert from 'node:assert/strict'
import { createMeasurement, getMeasurements } from '../src/measurementCatalog.ts'

test('measurement setup reads the household catalog and saves only the selected definition', async t => {
  const unit = { id: 8, name: 'Carton', name_plural: 'Cartons', active: true }
  const entry = { name: 'Carton', name_plural: 'Cartons', preset: 'carton' }
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push([url, options])
    return Response.json(options.method === 'POST' ? unit : { units: [], presets: [] })
  })
  const controller = new AbortController()
  await getMeasurements(controller.signal)
  assert.deepEqual(await createMeasurement(entry), unit)
  assert.deepEqual(calls.map(([url]) => url), ['/api/measurements', '/api/measurements'])
  assert.equal(calls[0][1].signal, controller.signal)
  assert.deepEqual(JSON.parse(calls[1][1].body), entry)
})

test('an inconclusive save asks for an explicit refresh and performs only one write', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response('SECRET', { status: 502 }))
  await assert.rejects(createMeasurement({ name: 'Each', name_plural: 'Each' }),
    error => error.uncertain && /Refresh measurements/.test(error.message) && !error.message.includes('SECRET'))
  assert.equal(fetch.mock.callCount(), 1)
})

test('a duplicate returns to selection and an incomplete creation acknowledgement requires review', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ detail: { code: 'duplicate', unit_id: 5 } }, { status: 409 }))
  const entry = { name: 'Each', name_plural: 'Each' }
  await assert.rejects(createMeasurement(entry), error => !error.uncertain && error.unitId === 5 && /already exists/.test(error.message))
  fetch.mock.mockImplementation(async () => Response.json({ id: 4 }))
  await assert.rejects(createMeasurement(entry), error => error.uncertain && /Refresh/.test(error.message))
})
