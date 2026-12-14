import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildLocationFilters,
  groupInventoryByLocation,
  locationGroupKey,
  MULTIPLE_LOCATIONS_KEY,
  pantryLocationSectionId,
  productLocationBadges,
  productMatchesLocationFilter,
  UNAVAILABLE_LOCATION_KEY,
} from '../src/pantryLocations.ts'
import {
  migratePantryLocationExpansion,
  normalizeSectionExpansion,
} from '../src/theme/sectionExpansion.ts'

test('distinct location IDs with identical normalized slugs never merge into one group or filter', () => {
  const products = [
    {
      id: 1,
      name: 'Berries',
      running_low: false,
      entries: [{ location_id: 30, location_name: 'Garage-Freezer' }],
    },
    {
      id: 2,
      name: 'Ice Packs',
      running_low: true,
      entries: [{ location_id: 31, location_name: 'Garage Freezer' }],
    },
  ]

  const { filters, lowCount } = buildLocationFilters(products)
  assert.equal(lowCount, 1)
  assert.deepEqual(
    filters.map(f => [f.key, f.label, f.count]),
    [
      ['id:30', 'Garage-Freezer', 1],
      ['id:31', 'Garage Freezer', 1],
    ],
  )

  const groups = groupInventoryByLocation(products)
  assert.equal(groups.length, 2)
  assert.equal(groups[0].sectionId, 'pantry.location.id:30')
  assert.equal(groups[1].sectionId, 'pantry.location.id:31')
  assert.deepEqual(groups[0].items.map(i => i.id), [1])
  assert.deepEqual(groups[1].items.map(i => i.id), [2])

  // Filtering by ID 30 matches only Berries, never Ice Packs
  assert.equal(productMatchesLocationFilter(products[0], locationGroupKey(30)), true)
  assert.equal(productMatchesLocationFilter(products[1], locationGroupKey(30)), false)
})

test('multi-location products appear once in Multiple locations with reserved key, even if names share a slug', () => {
  const multi = {
    id: 10,
    name: 'Milk',
    running_low: false,
    entries: [
      { location_id: 30, location_name: 'Garage-Freezer' },
      { location_id: 31, location_name: 'Garage Freezer' },
    ],
  }

  const groups = groupInventoryByLocation([multi])
  assert.equal(groups.length, 1)
  assert.equal(groups[0].key, MULTIPLE_LOCATIONS_KEY)
  assert.equal(groups[0].sectionId, pantryLocationSectionId(MULTIPLE_LOCATIONS_KEY))
  assert.equal(groups[0].label, 'Multiple locations')
  assert.equal(groups[0].items.length, 1)
  assert.deepEqual(
    productLocationBadges(multi.entries).map(b => b.key),
    ['id:30', 'id:31'],
  )
})

test('missing location_id or location_name stays visible in reserved Location unavailable group', () => {
  const products = [
    {
      id: 20,
      name: 'Mystery Jar',
      running_low: false,
      entries: [{ location_id: null, location_name: null }],
    },
    {
      id: 21,
      name: 'Orphaned Can',
      running_low: false,
      entries: [{ location_id: 999, location_name: null }],
    },
  ]

  const groups = groupInventoryByLocation(products)
  assert.equal(groups.length, 1)
  assert.equal(groups[0].key, UNAVAILABLE_LOCATION_KEY)
  assert.equal(groups[0].sectionId, 'pantry.location.special:unavailable')
  assert.equal(groups[0].label, 'Location unavailable')
  assert.deepEqual(groups[0].items.map(i => i.id), [20, 21])

  const { filters } = buildLocationFilters(products)
  assert.deepEqual(filters, [
    {
      key: UNAVAILABLE_LOCATION_KEY,
      label: 'Location unavailable',
      locationId: null,
      count: 2,
      isUnavailable: true,
    },
  ])
})

test('renaming a location keeps the same section ID and filter key', () => {
  const before = groupInventoryByLocation([
    { id: 10, name: 'Milk', running_low: false, entries: [{ location_id: 1, location_name: 'Fridge' }] },
  ])
  const after = groupInventoryByLocation([
    { id: 10, name: 'Milk', running_low: false, entries: [{ location_id: 1, location_name: 'Kitchen Fridge' }] },
  ])

  assert.equal(before[0].sectionId, 'pantry.location.id:1')
  assert.equal(after[0].sectionId, 'pantry.location.id:1')
  assert.equal(after[0].label, 'Kitchen Fridge')
})

test('migratePantryLocationExpansion migrates unambiguous legacy slugs and leaves ambiguous or unrelated keys untouched', () => {
  const initial = normalizeSectionExpansion({
    version: 1,
    sections: {
      'home.dinner': false,
      'settings.appearance': true,
      'pantry.location.fridge': false,
      'pantry.location.multiple-locations': false,
      'pantry.location.location-unavailable': false,
      'pantry.location.garage-freezer': false, // Ambiguous: matches both 30 and 31
    },
  })

  const migrated = migratePantryLocationExpansion(initial, [
    { id: 1, name: 'Fridge' },
    { id: 30, name: 'Garage-Freezer' },
    { id: 31, name: 'Garage Freezer' },
  ])

  assert.equal(migrated.sections['home.dinner'], false)
  assert.equal(migrated.sections['settings.appearance'], true)
  assert.equal(migrated.sections['pantry.location.id:1'], false)
  assert.equal(migrated.sections['pantry.location.special:multiple'], false)
  assert.equal(migrated.sections['pantry.location.special:unavailable'], false)
  assert.equal(Object.hasOwn(migrated.sections, 'pantry.location.fridge'), false)
  assert.equal(Object.hasOwn(migrated.sections, 'pantry.location.multiple-locations'), false)
  assert.equal(Object.hasOwn(migrated.sections, 'pantry.location.location-unavailable'), false)
  // Ambiguous slug must NOT be guessed into id:30 or id:31
  assert.equal(Object.hasOwn(migrated.sections, 'pantry.location.id:30'), false)
  assert.equal(Object.hasOwn(migrated.sections, 'pantry.location.id:31'), false)
  assert.equal(migrated.sections['pantry.location.garage-freezer'], false)

  // Calling migration again with no more unambiguous legacy keys is a no-op returning the same reference
  assert.equal(
    migratePantryLocationExpansion(migrated, [
      { id: 1, name: 'Fridge' },
      { id: 30, name: 'Garage-Freezer' },
      { id: 31, name: 'Garage Freezer' },
    ]),
    migrated,
  )
})
