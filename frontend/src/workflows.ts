import type { ProductOption } from './api'

/** A contextual action carries values only; opening it never performs a write. */
export type IngredientOrigin = `#recipes/${number}/ingredients`
export type WorkflowOrigin = '#' | '#groceries' | '#inventory' | '#products' | IngredientOrigin

export function ingredientReviewId(hash: string): number | null {
  const match = /^#recipes\/([1-9]\d*)\/ingredients$/.exec(hash)
  const id = match ? Number(match[1]) : NaN
  return Number.isSafeInteger(id) ? id : null
}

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

export interface DinnerHandoff {
  requestId: string
  destination: 'meals'
  origin: `#recipes/${number}`
  recipeId: number
  recipeName: string
  suggestedServings?: number
  date?: string
}

export function restoreDinnerHandoff(value: unknown): DinnerHandoff | null {
  if (!value || typeof value !== 'object') return null
  const item = value as Partial<DinnerHandoff>
  if (item.destination !== 'meals' || typeof item.requestId !== 'string' || !item.requestId ||
      typeof item.recipeId !== 'number' || !Number.isSafeInteger(item.recipeId) || item.recipeId <= 0 ||
      item.origin !== `#recipes/${item.recipeId}` || typeof item.recipeName !== 'string' || !item.recipeName.trim()) return null
  return { requestId: item.requestId, destination: 'meals', origin: item.origin, recipeId: item.recipeId,
    recipeName: item.recipeName, ...(validAmount(item.suggestedServings) && { suggestedServings: item.suggestedServings }),
    ...(typeof item.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(item.date) && { date: item.date }) }
}

export type WorkflowHandoff = GroceryHandoff | InventoryHandoff | DinnerHandoff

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
