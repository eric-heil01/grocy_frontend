export interface LocationDetails {
  id: number
  name: string
  description: string | null
  is_freezer: boolean
  active: boolean
  version: string
}

export interface NewLocation {
  name: string
  description?: string | null
  is_freezer?: boolean
}

export interface LocationPatch {
  expected_version: string
  name?: string
  description?: string | null
  is_freezer?: boolean
}

export type LocationErrorCode =
  | 'validation'
  | 'duplicate'
  | 'stale'
  | 'not_found'
  | 'uncertain'
  | 'unavailable'

export class LocationError extends Error {
  code: LocationErrorCode
  uncertain: boolean
  locationId?: number

  constructor(
    message: string,
    code: LocationErrorCode = 'unavailable',
    uncertain = false,
    locationId?: number,
  ) {
    super(message)
    this.name = 'LocationError'
    this.code = code
    this.uncertain = uncertain
    this.locationId = locationId
  }
}

const VERSION_RE = /^[0-9a-f]{64}$/
const ALNUM_RE = /[\p{L}\p{N}]/u

export function isValidLocationDetails(value: unknown): value is LocationDetails {
  if (!value || typeof value !== 'object') return false
  const record = value as Record<string, unknown>
  return (
    typeof record.id === 'number' &&
    Number.isSafeInteger(record.id) &&
    record.id > 0 &&
    typeof record.name === 'string' &&
    record.name.trim().length > 0 &&
    (record.description === null || typeof record.description === 'string') &&
    typeof record.is_freezer === 'boolean' &&
    typeof record.active === 'boolean' &&
    typeof record.version === 'string' &&
    VERSION_RE.test(record.version)
  )
}

export function validateLocationFields(name: string, description: string): string | null {
  const trimmedName = name.trim()
  if (!trimmedName) return 'Enter a storage location name.'
  if (trimmedName.length > 100) return 'Storage location names must be 100 characters or fewer.'
  for (let i = 0; i < trimmedName.length; i++) {
    const code = trimmedName.charCodeAt(i)
    if (code < 32 || code === 127) {
      return 'Use a plain storage location name without line breaks or control characters.'
    }
  }
  if (!ALNUM_RE.test(trimmedName)) {
    return 'Use a storage location name containing letters or numbers.'
  }

  const normalizedDesc = description.replace(/\r\n/g, '\n').trim()
  if (normalizedDesc.length > 500) {
    return 'Descriptions must be 500 characters or fewer.'
  }
  for (let i = 0; i < normalizedDesc.length; i++) {
    const code = normalizedDesc.charCodeAt(i)
    if ((code < 32 && code !== 10) || code === 127) {
      return 'Use a plain storage location description.'
    }
  }
  return null
}

export function normalizeLocationDescription(description: string): string | null {
  const normalized = description.replace(/\r\n/g, '\n').trim()
  return normalized ? normalized : null
}

export function buildLocationPatch(
  current: LocationDetails,
  draft: { name: string; description: string; is_freezer: boolean },
): LocationPatch | null {
  const nextName = draft.name.trim()
  const nextDescription = normalizeLocationDescription(draft.description)
  const patch: LocationPatch = { expected_version: current.version }
  let changed = false

  if (nextName !== current.name) {
    patch.name = nextName
    changed = true
  }
  if (nextDescription !== current.description) {
    patch.description = nextDescription
    changed = true
  }
  if (draft.is_freezer !== current.is_freezer) {
    patch.is_freezer = draft.is_freezer
    changed = true
  }

  return changed ? patch : null
}

function parseLocationId(raw: unknown): number | undefined {
  return typeof raw === 'number' && Number.isSafeInteger(raw) && raw > 0 ? raw : undefined
}

function assertValidLocationId(id: number): void {
  if (!Number.isSafeInteger(id) || id <= 0) {
    throw new LocationError('Choose a valid storage location.', 'validation', false)
  }
}

export async function getLocations(signal?: AbortSignal): Promise<LocationDetails[]> {
  try {
    const response = await fetch('/api/locations', {
      headers: { Accept: 'application/json' },
      signal,
    })
    if (!response.ok) {
      throw new LocationError('Storage locations could not be loaded.', 'unavailable', false)
    }
    const data: unknown = await response.json()
    if (!Array.isArray(data) || !data.every(isValidLocationDetails)) {
      throw new LocationError('Storage locations could not be loaded.', 'unavailable', false)
    }
    return data
  } catch (error) {
    if (error instanceof LocationError) throw error
    if (error instanceof DOMException && error.name === 'AbortError') throw error
    throw new LocationError('Storage locations could not be loaded.', 'unavailable', false)
  }
}

export async function getLocation(id: number, signal?: AbortSignal): Promise<LocationDetails> {
  assertValidLocationId(id)
  try {
    const response = await fetch(`/api/locations/${id}`, {
      headers: { Accept: 'application/json' },
      signal,
    })
    if (response.status === 404) {
      throw new LocationError('This storage location is no longer available. Refresh the list.', 'not_found', false)
    }
    if (!response.ok) {
      throw new LocationError('Storage location details could not be loaded.', 'unavailable', false)
    }
    const data: unknown = await response.json()
    if (!isValidLocationDetails(data) || data.id !== id) {
      throw new LocationError('Storage location details could not be loaded.', 'unavailable', false)
    }
    return data
  } catch (error) {
    if (error instanceof LocationError) throw error
    if (error instanceof DOMException && error.name === 'AbortError') throw error
    throw new LocationError('Storage location details could not be loaded.', 'unavailable', false)
  }
}

export async function createLocation(entry: NewLocation): Promise<LocationDetails> {
  const uncertainMessage =
    'The storage location may have been saved. Refresh locations and check the list before trying again.'
  const payload: NewLocation = {
    name: entry.name.trim(),
    is_freezer: Boolean(entry.is_freezer),
  }
  if (entry.description !== undefined && entry.description !== null) {
    const trimmed = normalizeLocationDescription(entry.description)
    if (trimmed !== null) payload.description = trimmed
  }

  try {
    const response = await fetch('/api/locations', {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
    if (response.status === 409) {
      const data = await response.json().catch(() => null)
      if (data?.detail?.code === 'duplicate') {
        const locationId = parseLocationId(data.detail.location_id)
        throw new LocationError(
          'A storage location with this name already exists. Choose a different name or use the existing location.',
          'duplicate',
          false,
          locationId,
        )
      }
      throw new LocationError(uncertainMessage, 'uncertain', true)
    }
    if (response.status === 422) {
      const data = await response.json().catch(() => null)
      const detailMessage =
        data?.detail?.code === 'validation' && typeof data.detail.message === 'string'
          ? data.detail.message
          : 'Check the storage location name and description.'
      throw new LocationError(detailMessage, 'validation', false)
    }
    if (!response.ok) {
      throw new LocationError(uncertainMessage, 'uncertain', true)
    }
    const created: unknown = await response.json().catch(() => null)
    if (!isValidLocationDetails(created) || !created.active) {
      throw new LocationError(uncertainMessage, 'uncertain', true)
    }
    return created
  } catch (error) {
    if (error instanceof LocationError) throw error
    throw new LocationError(uncertainMessage, 'uncertain', true)
  }
}

export async function updateLocation(id: number, patch: LocationPatch): Promise<LocationDetails> {
  assertValidLocationId(id)
  const uncertainMessage =
    'The storage location change may have been saved. Refresh locations and check the details before trying again.'
  if (!VERSION_RE.test(patch.expected_version)) {
    throw new LocationError('Refresh storage locations before saving this change.', 'stale', false)
  }

  const payload: LocationPatch = { expected_version: patch.expected_version }
  let hasChange = false
  if (patch.name !== undefined) {
    payload.name = patch.name.trim()
    hasChange = true
  }
  if (patch.description !== undefined) {
    payload.description =
      patch.description === null ? null : normalizeLocationDescription(patch.description)
    hasChange = true
  }
  if (patch.is_freezer !== undefined) {
    payload.is_freezer = Boolean(patch.is_freezer)
    hasChange = true
  }
  if (!hasChange) {
    throw new LocationError('Change at least one storage location field before saving.', 'validation', false)
  }

  try {
    const response = await fetch(`/api/locations/${id}`, {
      method: 'PATCH',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
    if (response.status === 404) {
      throw new LocationError('This storage location is no longer available. Refresh the list.', 'not_found', false)
    }
    if (response.status === 409) {
      const data = await response.json().catch(() => null)
      if (data?.detail?.code === 'duplicate') {
        const locationId = parseLocationId(data.detail.location_id)
        throw new LocationError(
          'A storage location with this name already exists. Choose a different name.',
          'duplicate',
          false,
          locationId,
        )
      }
      if (data?.detail?.code === 'stale') {
        throw new LocationError(
          'This storage location changed since you opened it. Refresh to see the latest details before saving.',
          'stale',
          false,
        )
      }
      throw new LocationError(uncertainMessage, 'uncertain', true)
    }
    if (response.status === 422) {
      const data = await response.json().catch(() => null)
      const detailMessage =
        data?.detail?.code === 'validation' && typeof data.detail.message === 'string'
          ? data.detail.message
          : 'Check the storage location name and description.'
      throw new LocationError(detailMessage, 'validation', false)
    }
    if (!response.ok) {
      throw new LocationError(uncertainMessage, 'uncertain', true)
    }
    const updated: unknown = await response.json().catch(() => null)
    if (!isValidLocationDetails(updated) || updated.id !== id) {
      throw new LocationError(uncertainMessage, 'uncertain', true)
    }
    return updated
  } catch (error) {
    if (error instanceof LocationError) throw error
    throw new LocationError(uncertainMessage, 'uncertain', true)
  }
}
