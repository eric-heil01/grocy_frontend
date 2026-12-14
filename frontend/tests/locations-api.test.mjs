import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildLocationPatch,
  createLocation,
  getLocation,
  getLocations,
  LocationError,
  updateLocation,
  validateLocationFields,
} from '../src/locationsApi.ts'

const VERSION_A = 'a'.repeat(64)
const VERSION_B = 'b'.repeat(64)

const SAMPLE_FRIDGE = {
  id: 1,
  name: 'Fridge',
  description: 'Main kitchen unit',
  is_freezer: false,
  active: true,
  version: VERSION_A,
}

test('getLocations and getLocation validate payloads, forward abort signals, and classify 404', async t => {
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push([url, options])
    if (url === '/api/locations') return Response.json([SAMPLE_FRIDGE])
    if (url === '/api/locations/1') return Response.json(SAMPLE_FRIDGE)
    return new Response('Not found SECRET', { status: 404 })
  })

  const controller = new AbortController()
  const list = await getLocations(controller.signal)
  assert.deepEqual(list, [SAMPLE_FRIDGE])
  assert.equal(calls[0][1].signal, controller.signal)

  const single = await getLocation(1, controller.signal)
  assert.deepEqual(single, SAMPLE_FRIDGE)

  await assert.rejects(
    getLocation(999),
    err => err instanceof LocationError && err.code === 'not_found' && !err.uncertain && !err.message.includes('SECRET'),
  )
  await assert.rejects(getLocation(0), err => err instanceof LocationError && err.code === 'validation')
})

test('createLocation sends trimmed fields, handles duplicate/validation cleanly, and never retries uncertain writes', async t => {
  const created = {
    id: 7,
    name: 'Garage Freezer',
    description: 'Deep chest',
    is_freezer: true,
    active: true,
    version: VERSION_B,
  }
  const calls = []
  const fetchMock = t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push([url, options])
    return Response.json(created, { status: 201 })
  })

  const result = await createLocation({
    name: '  Garage Freezer  ',
    description: '  Deep chest  ',
    is_freezer: true,
  })
  assert.deepEqual(result, created)
  assert.equal(calls[0][0], '/api/locations')
  assert.equal(calls[0][1].method, 'POST')
  assert.deepEqual(JSON.parse(calls[0][1].body), {
    name: 'Garage Freezer',
    description: 'Deep chest',
    is_freezer: true,
  })

  // 409 duplicate exposes locationId and is NOT uncertain
  fetchMock.mock.mockImplementation(async () =>
    Response.json({ detail: { code: 'duplicate', location_id: 1, message: 'Exists' } }, { status: 409 }),
  )
  await assert.rejects(
    createLocation({ name: 'Fridge' }),
    err => err instanceof LocationError && err.code === 'duplicate' && !err.uncertain && err.locationId === 1,
  )

  // 502 uncertain never retries and sanitizes upstream body
  fetchMock.mock.mockImplementation(async () => new Response('SECRET upstream body', { status: 502 }))
  const beforeCalls = fetchMock.mock.callCount()
  await assert.rejects(
    createLocation({ name: 'Cellar' }),
    err => err instanceof LocationError && err.code === 'uncertain' && err.uncertain && !err.message.includes('SECRET'),
  )
  assert.equal(fetchMock.mock.callCount() - beforeCalls, 1)

  // Incomplete 201 response treated as uncertain
  fetchMock.mock.mockImplementation(async () => Response.json({ id: 9, name: 'Partial' }, { status: 201 }))
  await assert.rejects(
    createLocation({ name: 'Partial' }),
    err => err instanceof LocationError && err.code === 'uncertain' && err.uncertain,
  )
})

test('updateLocation sends only expected_version and changed fields, handles stale/duplicate/404, and never retries uncertain writes', async t => {
  assert.equal(
    buildLocationPatch(SAMPLE_FRIDGE, {
      name: '  Fridge  ',
      description: 'Main kitchen unit',
      is_freezer: false,
    }),
    null,
  )

  const patch = buildLocationPatch(SAMPLE_FRIDGE, {
    name: 'Kitchen Fridge',
    description: '   ',
    is_freezer: true,
  })
  assert.deepEqual(patch, {
    expected_version: VERSION_A,
    name: 'Kitchen Fridge',
    description: null,
    is_freezer: true,
  })

  const updated = {
    ...SAMPLE_FRIDGE,
    name: 'Kitchen Fridge',
    description: null,
    is_freezer: true,
    version: VERSION_B,
  }
  const calls = []
  const fetchMock = t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push([url, options])
    return Response.json(updated, { status: 200 })
  })

  const saved = await updateLocation(1, patch)
  assert.deepEqual(saved, updated)
  assert.equal(calls[0][0], '/api/locations/1')
  assert.equal(calls[0][1].method, 'PATCH')
  assert.deepEqual(JSON.parse(calls[0][1].body), {
    expected_version: VERSION_A,
    name: 'Kitchen Fridge',
    description: null,
    is_freezer: true,
  })

  // 409 stale
  fetchMock.mock.mockImplementation(async () =>
    Response.json({ detail: { code: 'stale', message: 'Changed' } }, { status: 409 }),
  )
  await assert.rejects(
    updateLocation(1, { expected_version: VERSION_A, name: 'Renamed' }),
    err => err instanceof LocationError && err.code === 'stale' && !err.uncertain,
  )

  // Network failure -> uncertain, single call only
  fetchMock.mock.mockImplementation(async () => {
    throw new TypeError('network down SECRET')
  })
  const beforeCalls = fetchMock.mock.callCount()
  await assert.rejects(
    updateLocation(1, { expected_version: VERSION_A, name: 'Renamed' }),
    err => err instanceof LocationError && err.code === 'uncertain' && err.uncertain && !err.message.includes('SECRET'),
  )
  assert.equal(fetchMock.mock.callCount() - beforeCalls, 1)
})

test('validateLocationFields enforces plain non-empty names and bounded descriptions', () => {
  assert.equal(validateLocationFields('Garage Freezer', 'Bottom shelf\nLeft side'), null)
  assert.match(validateLocationFields('   ', ''), /Enter a storage location name/i)
  assert.match(validateLocationFields('---', ''), /letters or numbers/i)
  assert.match(validateLocationFields('Line\nBreak', ''), /control characters|line breaks/i)
  assert.match(validateLocationFields('x'.repeat(101), ''), /100 characters/i)
  assert.match(validateLocationFields('Pantry', 'x'.repeat(501)), /500 characters/i)
  assert.match(validateLocationFields('Pantry', 'Bad\x00desc'), /plain storage location description/i)
})
