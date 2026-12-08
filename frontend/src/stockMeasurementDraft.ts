/** Legacy quantities were always in stock units. Retain alternate unit identity across reloads. */
export interface StockMeasurementDraft { productId: number; unitId: number; fingerprint: string }

export function restoreStockMeasurement(input: unknown): StockMeasurementDraft | null {
  if (input == null) return null
  const draft = input as Partial<StockMeasurementDraft>
  if (Number.isSafeInteger(draft.productId) && Number(draft.productId) > 0 &&
      Number.isSafeInteger(draft.unitId) && Number(draft.unitId) > 0 &&
      typeof draft.fingerprint === 'string' && /^[0-9a-f]{64}$/.test(draft.fingerprint)) {
    return { productId: Number(draft.productId), unitId: Number(draft.unitId), fingerprint: draft.fingerprint }
  }
  // Keep a damaged or obsolete alternative selection blocked until the user chooses a unit.
  return { productId: 0, unitId: 0, fingerprint: '' }
}

export function matchStockMeasurement<T extends { unit_id: number; fingerprint: string }>(
  draft: StockMeasurementDraft | null, productId: number | undefined, options: T[],
) {
  if (!draft || draft.productId !== productId) return undefined
  return options.find(item => item.unit_id === draft.unitId && item.fingerprint === draft.fingerprint)
}
