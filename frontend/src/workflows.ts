import type { ProductOption } from './api'

/** A contextual action carries values only; opening it never performs a write. */
export type WorkflowOrigin = '#' | '#groceries' | '#inventory' | '#products'

export interface GroceryHandoff {
  requestId: number
  destination: 'groceries'
  origin: WorkflowOrigin
  product: ProductOption
  /** A Grocy-reported shortage, not an automatically approved shopping amount. */
  suggestedAmount?: number
}

export interface InventoryHandoff {
  requestId: number
  destination: 'inventory'
  origin: WorkflowOrigin
  action: 'add' | 'consume'
  product: ProductOption
  /** Only an explicitly recorded purchase may prefill an inventory quantity. */
  amount?: number
}

export type WorkflowHandoff = GroceryHandoff | InventoryHandoff

/** Used by nested entity creation now, and by the future recipe editor. */
export type EntitySelection<T> =
  | { status: 'selected'; entity: T; created: boolean }
  | { status: 'cancelled' }

export interface EntityReturnContext {
  origin: string
  draftKey: string
  fieldKey: string
  focusKey: string
}

export function validAmount(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 1_000_000_000
}

export function asProductOption(product: ProductOption): ProductOption {
  return { id: product.id, name: product.name, unit_id: product.unit_id, unit_name: product.unit_name }
}
