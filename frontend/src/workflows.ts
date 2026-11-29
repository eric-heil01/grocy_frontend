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
export type WorkflowOrigin = '#' | '#groceries' | '#inventory' | '#products' | IngredientOrigin | QueueOrigin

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
