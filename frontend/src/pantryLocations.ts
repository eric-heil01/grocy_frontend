/**
 * Stable ID-based storage location grouping and filtering for Pantry (Inventory).
 *
 * Real Grocy locations are keyed as `id:<positive_int>`, while synthetic groups use
 * reserved `special:*` identifiers that can never collide with real location IDs.
 */

export const MULTIPLE_LOCATIONS_KEY = 'special:multiple'
export const UNAVAILABLE_LOCATION_KEY = 'special:unavailable'

export interface StockLocationEntryLike {
  location_id: number | null
  location_name: string | null
}

export interface StockProductLike {
  id: number
  name: string
  running_low: boolean
  entries: StockLocationEntryLike[]
}

export interface ResolvedEntryLocation {
  key: string
  label: string
  locationId: number | null
  isUnavailable: boolean
}

export interface LocationFilterOption {
  key: string
  label: string
  locationId: number | null
  count: number
  isUnavailable: boolean
}

export interface LocationGroup<T extends StockProductLike> {
  key: string
  sectionId: string
  label: string
  locationId: number | null
  isMultiple: boolean
  isUnavailable: boolean
  items: T[]
}

export function locationGroupKey(locationId: number): string {
  return `id:${locationId}`
}

export function pantryLocationSectionId(groupKey: string): string {
  return `pantry.location.${groupKey}`
}

export function resolveEntryLocation(entry: StockLocationEntryLike): ResolvedEntryLocation {
  const id = entry.location_id
  const name = typeof entry.location_name === 'string' ? entry.location_name.trim() : ''
  if (typeof id === 'number' && Number.isSafeInteger(id) && id > 0 && name) {
    return {
      key: locationGroupKey(id),
      label: entry.location_name!,
      locationId: id,
      isUnavailable: false,
    }
  }
  return {
    key: UNAVAILABLE_LOCATION_KEY,
    label: 'Location unavailable',
    locationId: null,
    isUnavailable: true,
  }
}

export function productLocationBadges(entries: StockLocationEntryLike[]): ResolvedEntryLocation[] {
  const byKey = new Map<string, ResolvedEntryLocation>()
  for (const entry of entries) {
    const resolved = resolveEntryLocation(entry)
    if (!byKey.has(resolved.key)) {
      byKey.set(resolved.key, resolved)
    }
  }
  return [...byKey.values()]
}

export function buildLocationFilters(products: ReadonlyArray<StockProductLike>): {
  filters: LocationFilterOption[]
  lowCount: number
} {
  const byKey = new Map<string, LocationFilterOption>()
  let lowCount = 0
  for (const item of products) {
    if (item.running_low) lowCount += 1
    const seen = new Set<string>()
    for (const entry of item.entries) {
      const resolved = resolveEntryLocation(entry)
      if (seen.has(resolved.key)) continue
      seen.add(resolved.key)
      const existing = byKey.get(resolved.key)
      if (existing) {
        existing.count += 1
      } else {
        byKey.set(resolved.key, {
          key: resolved.key,
          label: resolved.label,
          locationId: resolved.locationId,
          count: 1,
          isUnavailable: resolved.isUnavailable,
        })
      }
    }
  }
  return { filters: [...byKey.values()], lowCount }
}

export function productMatchesLocationFilter(
  product: StockProductLike,
  selectedLocationKey: string,
): boolean {
  if (!selectedLocationKey) return true
  return product.entries.some(entry => resolveEntryLocation(entry).key === selectedLocationKey)
}

export function groupInventoryByLocation<T extends StockProductLike>(
  products: ReadonlyArray<T>,
): LocationGroup<T>[] {
  const groups: LocationGroup<T>[] = []
  const byKey = new Map<string, LocationGroup<T>>()

  for (const item of products) {
    const distinct = productLocationBadges(item.entries)
    let key: string
    let label: string
    let locationId: number | null = null
    let isMultiple = false
    let isUnavailable = false

    if (distinct.length === 1) {
      key = distinct[0].key
      label = distinct[0].label
      locationId = distinct[0].locationId
      isUnavailable = distinct[0].isUnavailable
    } else if (distinct.length > 1) {
      key = MULTIPLE_LOCATIONS_KEY
      label = 'Multiple locations'
      isMultiple = true
    } else {
      key = UNAVAILABLE_LOCATION_KEY
      label = 'Location unavailable'
      isUnavailable = true
    }

    const existing = byKey.get(key)
    if (existing) {
      existing.items.push(item)
    } else {
      const group: LocationGroup<T> = {
        key,
        sectionId: pantryLocationSectionId(key),
        label,
        locationId,
        isMultiple,
        isUnavailable,
        items: [item],
      }
      byKey.set(key, group)
      groups.push(group)
    }
  }

  return groups
}
