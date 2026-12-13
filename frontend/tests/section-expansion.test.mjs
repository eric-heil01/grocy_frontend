import assert from 'node:assert/strict'
import test from 'node:test'
import {
  canonicalSectionId,
  DEFAULT_SECTION_EXPANSION,
  loadSectionExpansion,
  MAX_PERSISTED_SECTIONS,
  normalizeSectionExpansion,
  resolveSectionExpanded,
  savedListExpansionId,
  saveSectionExpansion,
  SECTION_STORAGE_KEY,
  setSectionExpansionEntry,
} from '../src/theme/sectionExpansion.ts'

test('canonicalSectionId validates stable IDs and canonicalizes UUID saved-list IDs', () => {
  assert.equal(canonicalSectionId('settings.appearance'), 'settings.appearance')
  assert.equal(canonicalSectionId('meals.day.2026-12-13'), 'meals.day.2026-12-13')
  assert.equal(
    canonicalSectionId('home.saved-list:11111111-2222-4333-8444-555555555555'),
    'home.saved-list:11111111-2222-4333-8444-555555555555',
  )
  assert.equal(
    canonicalSectionId('home.saved-list:AAAAAAAA-BBBB-4CCC-8DDD-EEEEEEEEEEEE'),
    'home.saved-list:aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
  )
  assert.equal(
    savedListExpansionId('AAAAAAAA-BBBB-4CCC-8DDD-EEEEEEEEEEEE'),
    'home.saved-list:aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
  )

  // Invalid keys are rejected
  assert.equal(canonicalSectionId(''), null)
  assert.equal(canonicalSectionId('   '), null)
  assert.equal(canonicalSectionId('.leading-dot'), null)
  assert.equal(canonicalSectionId('has spaces'), null)
  assert.equal(canonicalSectionId('a'.repeat(200)), null)
  assert.equal(canonicalSectionId(null), null)
  assert.equal(canonicalSectionId(123), null)
})

test('normalizeSectionExpansion handles missing, invalid, wrong-version, and mixed entries safely', () => {
  assert.deepEqual(normalizeSectionExpansion(null), DEFAULT_SECTION_EXPANSION)
  assert.deepEqual(normalizeSectionExpansion('bad'), DEFAULT_SECTION_EXPANSION)
  assert.deepEqual(normalizeSectionExpansion([]), DEFAULT_SECTION_EXPANSION)
  assert.deepEqual(normalizeSectionExpansion({ version: 99, sections: { 'home.dinner': false } }), DEFAULT_SECTION_EXPANSION)
  assert.deepEqual(normalizeSectionExpansion({ version: 1, sections: ['not-an-object'] }), DEFAULT_SECTION_EXPANSION)

  const normalized = normalizeSectionExpansion({
    version: 1,
    sections: {
      'settings.appearance': true,
      'home.dinner': false,
      'home.saved-list:11111111-2222-4333-8444-555555555555': false,
      ['home.saved-list:11111111-2222-4333-8444-555555555555'.toUpperCase()]: true,
      'invalid key with spaces': true,
      'settings.household': 'yes',
      'settings.about': 1,
    },
  })

  assert.deepEqual(normalized, {
    version: 1,
    sections: {
      'settings.appearance': true,
      'home.dinner': false,
      'home.saved-list:11111111-2222-4333-8444-555555555555': true,
    },
  })
})

test('resolveSectionExpanded falls back to defaultExpanded for missing or invalid keys', () => {
  const state = normalizeSectionExpansion({
    version: 1,
    sections: {
      'settings.appearance': true,
      'home.dinner': false,
    },
  })

  assert.equal(resolveSectionExpanded(state, 'settings.appearance', false), true)
  assert.equal(resolveSectionExpanded(state, 'home.dinner', true), false)
  assert.equal(resolveSectionExpanded(state, 'settings.about', false), false)
  assert.equal(resolveSectionExpanded(state, 'home.week', true), true)
  assert.equal(resolveSectionExpanded(state, 'invalid key', true), true)
  assert.equal(resolveSectionExpanded(state, 'invalid key', false), false)
})

test('setSectionExpansionEntry enforces bounded size and keeps newest preferences', () => {
  let state = DEFAULT_SECTION_EXPANSION
  for (let i = 0; i < MAX_PERSISTED_SECTIONS + 25; i++) {
    state = setSectionExpansionEntry(state, `meals.day.2026-${String(i).padStart(4, '0')}`, i % 2 === 0)
  }

  const keys = Object.keys(state.sections)
  assert.equal(keys.length, MAX_PERSISTED_SECTIONS)
  // Oldest 25 entries pruned; newest entries retained
  assert.equal(Object.hasOwn(state.sections, 'meals.day.2026-0000'), false)
  assert.equal(Object.hasOwn(state.sections, `meals.day.2026-${String(MAX_PERSISTED_SECTIONS + 24).padStart(4, '0')}`), true)

  // No-op update returns same state reference
  const latestKey = `meals.day.2026-${String(MAX_PERSISTED_SECTIONS + 24).padStart(4, '0')}`
  const same = setSectionExpansionEntry(state, latestKey, state.sections[latestKey])
  assert.equal(same, state)
})

test('loadSectionExpansion and saveSectionExpansion round-trip safely and survive corrupted storage', () => {
  const map = new Map()
  const storage = {
    getItem: key => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, value),
  }

  let state = setSectionExpansionEntry(DEFAULT_SECTION_EXPANSION, 'settings.appearance', true)
  state = setSectionExpansionEntry(state, 'home.groceries', false)
  state = setSectionExpansionEntry(state, savedListExpansionId('11111111-2222-4333-8444-555555555555'), false)

  saveSectionExpansion(state, storage)
  assert.deepEqual(loadSectionExpansion(storage), state)

  // Corrupted JSON falls back safely without throwing
  map.set(SECTION_STORAGE_KEY, '{broken-json')
  assert.deepEqual(loadSectionExpansion(storage), DEFAULT_SECTION_EXPANSION)

  // Storage throwing errors fails gracefully
  const throwingStorage = {
    getItem: () => {
      throw new Error('denied')
    },
    setItem: () => {
      throw new Error('quota')
    },
  }
  assert.deepEqual(loadSectionExpansion(throwingStorage), DEFAULT_SECTION_EXPANSION)
  assert.doesNotThrow(() => saveSectionExpansion(state, throwingStorage))
})
