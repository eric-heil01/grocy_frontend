import { asProduct } from './sessionDraft.ts'
import type { ProductOption } from './api'

/** A contextual action carries values only; opening it never performs a write. */
export type IngredientOrigin = `#recipes/${number}/ingredients` | `#recipes/${number}/ingredients/dinner/${string}`
export interface DinnerReview {
  token: string
  recipeId: number
  source: 'saved' | 'draft'
  target: string
  week: string
  servings: string
}
export function restoreDinnerReview(value: unknown): DinnerReview | null {
  if (!value || typeof value !== 'object') return null
  const r = value as Partial<DinnerReview>
  if (r.source !== 'saved' && r.source !== 'draft') return null
  if (typeof r.token !== 'string' || !/^[a-f0-9]{32}$/.test(r.token) || typeof r.recipeId !== 'number' ||
      !Number.isSafeInteger(r.recipeId) || r.recipeId <= 0 || typeof r.target !== 'string' ||
      !(r.source === 'saved' ? /^[1-9]\d*$/.test(r.target) && Number.isSafeInteger(Number(r.target)) : /^[a-f0-9]{32}$/.test(r.target)) ||
      typeof r.week !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(r.week) || typeof r.servings !== 'string' || r.servings.length > 80) return null
  const week = new Date(r.week + 'T00:00:00Z')
  if (!Number.isFinite(week.getTime()) || week.toISOString().slice(0, 10) !== r.week) return null
  return { token: r.token, recipeId: r.recipeId, target: r.target, source: r.source, week: r.week, servings: r.servings }
}
export const reviewToken = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('')
export type QueueOrigin = `#recipes/${number}/shop/${string}`
/** A cooking session route: standalone, from ingredient review, or bound to one saved or unfinished dinner. */
export type CookingOrigin = `#recipes/${number}/cook` | `#recipes/${number}/cook/${string}`
export type WorkflowOrigin = '#' | '#groceries' | '#inventory' | '#products' | IngredientOrigin | QueueOrigin | CookingOrigin

/** Recipe ID of a cooking session route, `#recipes/{id}/cook[/review|/saved/{entry}|/draft/{key}]`. */
export function cookingRecipeId(hash: string): number | null {
  const match = /^#recipes\/([1-9]\d*)\/cook(?:\/review|\/saved\/[1-9]\d*|\/draft\/[a-f0-9]{32})?$/.exec(hash)
  const id = match ? Number(match[1]) : NaN
  return Number.isSafeInteger(id) ? id : null
}

/** Recipe ID of a reviewed shopping queue route, `#recipes/{id}/shop/{token}`. */
export function shoppingQueueId(hash: string): number | null {
  const match = /^#recipes\/([1-9]\d*)\/shop\/[a-f0-9]{32}$/.exec(hash)
  const id = match ? Number(match[1]) : NaN
  return Number.isSafeInteger(id) ? id : null
}

export function ingredientReviewId(hash: string): number | null {
  const match = /^#recipes\/([1-9]\d*)\/ingredients(?:\/dinner\/[a-f0-9]{32})?$/.exec(hash)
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

export function restoreRecipeSuggestion(value: unknown): GroceryHandoff | null {
  if (!value || typeof value !== 'object') return null
  const saved = value as Partial<GroceryHandoff>
  const product = asProduct(saved.product)
  if (!product || saved.destination !== 'groceries' || !saved.origin || !(ingredientReviewId(saved.origin) || shoppingQueueId(saved.origin)) ||
      typeof saved.requestId !== 'number' || !Number.isSafeInteger(saved.requestId)) return null
  return { destination: 'groceries', origin: saved.origin, requestId: saved.requestId, product,
    ...(validAmount(saved.suggestedAmount) && { suggestedAmount: saved.suggestedAmount }) }
}

/**
 * The recipe's calculated requirement, shown for reference while recording use.
 * Alternate-unit references bind the inventory review to this assessed recipe and conversion.
 */
export interface RecipeUse {
  productId: number
  recipeName: string
  recipeId?: number
  measurementVersion?: string
  required: string
  unitName: string | null
  servings: string | null
}

export interface InventoryHandoff {
  requestId: number
  destination: 'inventory'
  origin: WorkflowOrigin
  action: 'add' | 'consume'
  product: ProductOption
  /** Only an explicitly recorded purchase may prefill an inventory quantity. */
  amount?: number
  /** Only a cooking session supplies this, and only for recording use. */
  recipeUse?: RecipeUse
}

const INVENTORY_ORIGINS = ['#', '#groceries', '#products']
/** Inventory can return to the screens that hand work to it, including one exact cooking session. */
export function restoreInventoryOrigin(value: unknown): WorkflowOrigin | null {
  return typeof value === 'string' && (INVENTORY_ORIGINS.includes(value) || cookingRecipeId(value) !== null) ? value as WorkflowOrigin : null
}

const text = (value: unknown, max: number): value is string => typeof value === 'string' && value.length <= max
export function restoreRecipeUse(value: unknown): RecipeUse | null {
  if (!value || typeof value !== 'object') return null
  const use = value as Partial<RecipeUse>
  if (!Number.isSafeInteger(use.productId) || Number(use.productId) <= 0 || !text(use.recipeName, 300) || !use.recipeName.trim() ||
      !text(use.required, 200) || !use.required || (use.unitName !== null && !text(use.unitName, 300)) ||
      (use.servings !== null && !text(use.servings, 80))) return null
  if (use.measurementVersion !== undefined && (typeof use.measurementVersion !== 'string' ||
      !/^[0-9a-f]{64}$/.test(use.measurementVersion) || !Number.isSafeInteger(use.recipeId) || Number(use.recipeId) <= 0 || !use.servings)) return null
  return { productId: use.productId!, recipeName: use.recipeName, required: use.required,
    unitName: use.unitName ?? null, servings: use.servings ?? null,
    ...(use.measurementVersion && { measurementVersion: use.measurementVersion, recipeId: use.recipeId }) }
}

/** A cooking handoff must record use of the same product its recipe reference describes. */
export function restoreInventoryHandoff(value: unknown): InventoryHandoff | null {
  if (!value || typeof value !== 'object') return null
  const saved = value as Partial<InventoryHandoff>
  const product = asProduct(saved.product)
  const origin = restoreInventoryOrigin(saved.origin)
  const cooking = origin !== null && cookingRecipeId(origin) !== null
  const recipeUse = saved.recipeUse === undefined ? undefined : restoreRecipeUse(saved.recipeUse)
  if (!product || !origin || saved.destination !== 'inventory' || (saved.action !== 'add' && saved.action !== 'consume') ||
      typeof saved.requestId !== 'number' || !Number.isSafeInteger(saved.requestId) || recipeUse === null ||
      (cooking && (saved.action !== 'consume' || saved.amount !== undefined || recipeUse?.productId !== product.id)) ||
      (recipeUse?.recipeId !== undefined && recipeUse.recipeId !== cookingRecipeId(origin)) ||
      (!cooking && recipeUse)) return null
  return { requestId: saved.requestId, destination: 'inventory', origin, action: saved.action, product,
    ...(validAmount(saved.amount) && { amount: saved.amount }), ...(recipeUse && { recipeUse }) }
}

/**
 * Inventory inputs are unfinished unless they are exactly as the last applied
 * handoff or confirmed operation left them. A pending recovery always counts.
 */
export function hasUnfinishedInventoryDraft(draft: {
  productId: number | null; query: string; amount: string; batch: string; due: string; never: boolean; note: string
  locked: boolean; settledProductId: number | null
}) {
  if (draft.locked) return true
  const entered = Boolean(draft.productId || draft.query || draft.amount !== '1' || draft.due || draft.never || draft.note || draft.batch)
  const untouched = draft.productId !== null && draft.productId === draft.settledProductId &&
    (draft.amount === '' || draft.amount === '1') && !draft.batch && !draft.due && !draft.never && !draft.note
  return entered && !untouched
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
