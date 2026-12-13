export type StockStatus = 'in_stock' | 'running_low' | 'out_of_stock' | 'unavailable' | 'inactive' | 'missing'

export type ProductAvailabilityStatus = 'active' | 'inactive' | 'missing' | 'unavailable'

export interface StockAssessment {
  status: StockStatus
  needsAttention: boolean | null
}

/**
 * Approved Phase 9F attention semantics (expiry excluded):
 * - Out of stock: currentStock === 0 (including minStockAmount === 0)
 * - Running low: currentStock > 0 and currentStock < minStockAmount (or Grocy runningLowHint)
 * - In stock: currentStock > 0 and currentStock >= minStockAmount
 * - Unavailable: unknown/incomplete stock or minimum (never inferred as zero)
 */
export function classifyStockStatus(input: {
  productStatus: ProductAvailabilityStatus
  currentStock: number | null | undefined
  minStockAmount: number | null | undefined
  runningLowHint?: boolean | null
}): StockAssessment {
  if (input.productStatus === 'missing') return { status: 'missing', needsAttention: null }
  if (input.productStatus === 'inactive') return { status: 'inactive', needsAttention: null }
  if (
    input.productStatus !== 'active' ||
    typeof input.currentStock !== 'number' ||
    !Number.isFinite(input.currentStock) ||
    input.currentStock < 0 ||
    typeof input.minStockAmount !== 'number' ||
    !Number.isFinite(input.minStockAmount) ||
    input.minStockAmount < 0
  ) {
    return { status: 'unavailable', needsAttention: null }
  }
  if (input.currentStock === 0) return { status: 'out_of_stock', needsAttention: true }
  if (input.currentStock < input.minStockAmount || input.runningLowHint === true) {
    return { status: 'running_low', needsAttention: true }
  }
  return { status: 'in_stock', needsAttention: false }
}

export function stockStatusLabel(status: StockStatus): string {
  switch (status) {
    case 'in_stock':
      return 'In stock'
    case 'running_low':
      return 'Running low'
    case 'out_of_stock':
      return 'Out of stock'
    case 'unavailable':
      return 'Stock unavailable'
    case 'inactive':
      return 'Inactive'
    case 'missing':
      return 'Missing in Grocy'
  }
}

export function isAttentionStatus(status: StockStatus): boolean {
  return status === 'out_of_stock' || status === 'running_low'
}
