export interface MeasurementUnit {
  id: number
  name: string
  name_plural: string
  active: boolean
}

export interface MeasurementPreset {
  key: string
  name: string
  name_plural: string
  group: string
}

export interface MeasurementCatalog {
  units: MeasurementUnit[]
  presets: MeasurementPreset[]
}

export interface NewMeasurement {
  name: string
  name_plural: string
  preset?: string
}

export class MeasurementError extends Error {
  uncertain: boolean
  unitId?: number

  constructor(message: string, uncertain = false, unitId?: number) {
    super(message)
    this.uncertain = uncertain
    this.unitId = unitId
  }
}

export async function getMeasurements(signal?: AbortSignal): Promise<MeasurementCatalog> {
  const response = await fetch('/api/measurements', { headers: { Accept: 'application/json' }, signal })
  if (!response.ok) throw new MeasurementError('Measurements could not be loaded.')
  return response.json()
}

export async function createMeasurement(entry: NewMeasurement): Promise<MeasurementUnit> {
  const uncertain = 'The save could not be confirmed. Refresh measurements and check the list before trying again.'
  try {
    const response = await fetch('/api/measurements', {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify(entry),
    })
    if (response.status === 409) {
      const data = await response.json().catch(() => null)
      if (data?.detail?.code === 'duplicate') {
        const unitId = Number.isSafeInteger(data.detail.unit_id) && data.detail.unit_id > 0 ? data.detail.unit_id : undefined
        throw new MeasurementError('That measurement already exists. Select it from the list.', false, unitId)
      }
    }
    if (response.status === 422) throw new MeasurementError('Check the singular and plural names.')
    if (!response.ok) throw new MeasurementError(uncertain, true)
    const created = await response.json()
    if (!Number.isSafeInteger(created?.id) || created.id <= 0 || !created.active ||
        typeof created.name !== 'string' || typeof created.name_plural !== 'string') {
      throw new MeasurementError(uncertain, true)
    }
    return created
  } catch (error) {
    if (error instanceof MeasurementError) throw error
    throw new MeasurementError(uncertain, true)
  }
}
