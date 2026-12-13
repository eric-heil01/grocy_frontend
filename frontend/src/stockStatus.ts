export type StockStatus = 'in_stock' | 'running_low' | 'out_of_stock' | 'unavailable' | 'inactive' | 'missing'

export type ProductAvailabilityStatus = 'active' | 'inactive' | 'missing' | 'unavailable'

export interface StockAssessment {
  status: StockStatus
  needsAttention: boolean | null
}

/**
 * Approved Phase 9F attention semantics (expiry excluded, no external override):
 * - Out of stock: verified currentStock === 0 (even when minStockAmount is unknown or 0)
 * - Running low: currentStock > 0 and currentStock < minStockAmount
 * - In stock: currentStock > 0 and currentStock >= minStockAmount
 * - Unavailable: stock is unknown/invalid, OR positive stock has unknown/invalid minimum
 *
 * The backend saved-list stock assessment is authoritative; this helper shares
 * labels and mirrors the exact rule for client tests and UI consistency.
 */
export function classifyStockStatus(input: {
  productStatus: ProductAvailabilityStatus
  currentStock: number | null | undefined
  minStockAmount: number | null | undefined
}): StockAssessment {
  if (input.productStatus === 'missing') return { status: 'missing', needsAttention: null }
  if (input.productStatus === 'inactive') return { status: 'inactive', needsAttention: null }
  if (
    input.productStatus !== 'active' ||
    typeof input.currentStock !== 'number' ||
    !Number.isFinite(input.currentStock) ||
    input.currentStock < 0
  ) {
    return { status: 'unavailable', needsAttention: null }
  }
  if (input.currentStock === 0) return { status: 'out_of_stock', needsAttention: true }
  if (
    typeof input.minStockAmount !== 'number' ||
    !Number.isFinite(input.minStockAmount) ||
    input.minStockAmount < 0
  ) {
    return { status: 'unavailable', needsAttention: null }
  }
  if (input.currentStock < input.minStockAmount) {
    return { status: 'running_low', needsAttention: true }
  }
  return { status: 'in_stock', needsAttention: false }
}

export function stockStatusLabel(status: StockStatus, hasKnownStock = false): string {
  switch (status) {
    case 'in_stock':
      return 'In stock'
    case 'running_low':
      return 'Running low'
    case 'out_of_stock':
      return 'Out of stock'
    case 'unavailable':
      return hasKnownStock ? 'Status unavailable' : 'Stock unavailable'
    case 'inactive':
      return 'Inactive'
    case 'missing':
      return 'Missing in Grocy'
  }
}

export function isAttentionStatus(status: StockStatus): boolean {
  return status === 'out_of_stock' || status === 'running_low'
}

export interface InventoryMemberInput {
  status: ProductAvailabilityStatus
  stock_status?: StockStatus | null
  current_stock?: number | null
  min_stock_amount?: number | null
  is_aggregated_stock?: boolean | null
  unit_id: number | null
  unit_name?: string | null
}

export interface InventoryStockSnapshot {
  amount: number
  unit_id: number | null
  unit_name: string | null
}

export type ReconciledMemberStock =
  | {
      kind: 'contradiction'
      status: 'unavailable'
      showOwnBatches: false
      displayAmount: null
      isAggregated: false
      note: string
    }
  | {
      kind: 'consistent'
      status: StockStatus
      showOwnBatches: boolean
      displayAmount: number | null
      isAggregated: boolean
      note: string | null
    }

// Restricted solely to comparing independently serialized positive numbers;
// never used to classify zero vs. positive stock.
const SNAPSHOT_COMPARE_TOLERANCE = 1e-9

function isValidUnitId(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

function serializedAmountsAgree(a: number, b: number): boolean {
  if ((a === 0) !== (b === 0)) return false
  return Math.abs(a - b) <= SNAPSHOT_COMPARE_TOLERANCE
}

/**
 * Reconciles a saved-list stock assessment against an independently retrieved
 * inventory snapshot so Inventory never displays contradictory quantities,
 * reconciles incompatible/unknown units, or confuses inherited aggregate stock
 * with individually manageable own batches.
 */
export function reconcileInventoryMember(
  member: InventoryMemberInput,
  stocked: InventoryStockSnapshot | null,
  inventoryLoaded: boolean,
  stockAvailable: boolean,
): ReconciledMemberStock {
  const statusVal: StockStatus =
    member.stock_status ??
    (member.status === 'missing'
      ? 'missing'
      : member.status === 'inactive'
        ? 'inactive'
        : 'unavailable')

  if (member.status !== 'active') {
    if (stocked !== null) {
      return {
        kind: 'contradiction',
        status: 'unavailable',
        showOwnBatches: false,
        displayAmount: null,
        isAggregated: false,
        note: 'Inventory quantities changed between views. Refresh inventory to confirm current stock.',
      }
    }
    const note =
      statusVal === 'inactive'
        ? 'This product is inactive in Grocy.'
        : statusVal === 'missing'
          ? 'Confirmed missing from Grocy. Remove it from the saved list in Settings if no longer needed.'
          : 'Stock information is currently unavailable.'
    return {
      kind: 'consistent',
      status: statusVal,
      showOwnBatches: false,
      displayAmount: null,
      isAggregated: false,
      note,
    }
  }

  const hasKnownStock =
    stockAvailable &&
    typeof member.current_stock === 'number' &&
    Number.isFinite(member.current_stock) &&
    member.current_stock >= 0
  const isAggregated = hasKnownStock && member.is_aggregated_stock === true

  if (!hasKnownStock) {
    return {
      kind: 'consistent',
      status: 'unavailable',
      showOwnBatches: false,
      displayAmount: null,
      isAggregated: false,
      note: 'Stock information is currently unavailable.',
    }
  }

  const amount = member.current_stock as number
  const contradictsUnit =
    stocked !== null
      ? !isValidUnitId(member.unit_id) || !isValidUnitId(stocked.unit_id) || member.unit_id !== stocked.unit_id
      : amount > 0 && !isValidUnitId(member.unit_id)
  if (contradictsUnit) {
    return {
      kind: 'contradiction',
      status: 'unavailable',
      showOwnBatches: false,
      displayAmount: null,
      isAggregated: false,
      note: 'Inventory units or quantities changed between views. Refresh inventory to confirm current stock.',
    }
  }

  const contradictsInternal =
    (amount === 0 && statusVal !== 'out_of_stock') ||
    (amount > 0 && statusVal === 'out_of_stock')
  const contradictsOutOfStock =
    stocked !== null && (statusVal === 'out_of_stock' || amount === 0 || stocked.amount <= 0)
  const contradictsOwnAmount =
    stocked !== null && !isAggregated && !serializedAmountsAgree(stocked.amount, amount)
  const contradictsAggregateFloor =
    stocked !== null &&
    isAggregated &&
    ((stocked.amount > 0 && amount === 0) || stocked.amount - amount > SNAPSHOT_COMPARE_TOLERANCE)
  const contradictsMissingOwn =
    inventoryLoaded && stocked === null && !isAggregated && amount > 0

  if (
    contradictsInternal ||
    contradictsOutOfStock ||
    contradictsOwnAmount ||
    contradictsAggregateFloor ||
    contradictsMissingOwn
  ) {
    return {
      kind: 'contradiction',
      status: 'unavailable',
      showOwnBatches: false,
      displayAmount: null,
      isAggregated: false,
      note: 'Inventory quantities changed between views. Refresh inventory to confirm current stock.',
    }
  }

  if (statusVal === 'out_of_stock') {
    const minNote =
      typeof member.min_stock_amount === 'number' && member.min_stock_amount > 0
        ? ` Minimum: ${member.min_stock_amount} ${member.unit_name ?? ''}.`
        : ''
    return {
      kind: 'consistent',
      status: 'out_of_stock',
      showOwnBatches: false,
      displayAmount: 0,
      isAggregated,
      note: isAggregated
        ? `Currently out of stock across linked products.${minNote}`
        : `Currently out of stock.${minNote}`,
    }
  }

  if (statusVal === 'unavailable') {
    return {
      kind: 'consistent',
      status: 'unavailable',
      showOwnBatches: stocked !== null,
      displayAmount: amount,
      isAggregated,
      note: isAggregated
        ? 'Minimum stock level is unavailable; total includes linked sub-product stock.'
        : 'Minimum stock level is unavailable; quantity shown is current stock.',
    }
  }

  return {
    kind: 'consistent',
    status: statusVal,
    showOwnBatches: stocked !== null,
    displayAmount: amount,
    isAggregated,
    note: isAggregated
      ? stocked !== null
        ? 'Total includes linked sub-product stock. Own batches for this product are listed below; manage linked sub-products separately.'
        : 'Includes linked sub-product stock. Individual batches are tracked under linked sub-products.'
      : null,
  }
}

export interface DashboardAssessmentItem {
  status: ProductAvailabilityStatus
  stock_status?: StockStatus | null
  needs_attention?: boolean | null
}

export interface SavedListDashboardPartition<T extends DashboardAssessmentItem> {
  attentionItems: T[]
  unassessedCount: number
  inactiveOrMissingCount: number
  confirmedInStockCount: number
}

export function authoritativeStockStatus(item: DashboardAssessmentItem): StockStatus {
  if (item.stock_status) return item.stock_status
  if (item.status === 'missing') return 'missing'
  if (item.status === 'inactive') return 'inactive'
  return 'unavailable'
}

/**
 * Partitions saved-list members strictly from the authoritative backend
 * assessment while preserving membership order.
 */
export function partitionSavedListDashboardItems<T extends DashboardAssessmentItem>(
  items: T[],
): SavedListDashboardPartition<T> {
  const attentionItems: T[] = []
  let unassessedCount = 0
  let inactiveOrMissingCount = 0
  let confirmedInStockCount = 0

  for (const item of items) {
    const status = authoritativeStockStatus(item)
    if (item.needs_attention === true) {
      attentionItems.push(item)
    } else if (status === 'in_stock') {
      confirmedInStockCount += 1
    } else if (status === 'inactive' || status === 'missing') {
      inactiveOrMissingCount += 1
    } else {
      unassessedCount += 1
    }
  }

  return {
    attentionItems,
    unassessedCount,
    inactiveOrMissingCount,
    confirmedInStockCount,
  }
}
