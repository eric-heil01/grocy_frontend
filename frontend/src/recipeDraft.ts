import type { ProductOption, NewRecipe } from './api'
import { asProduct } from './sessionDraft.ts'
import { validAmount } from './workflows.ts'

export const recipeDraftKey = 'recipes.new.v1'
const key = () => crypto.randomUUID?.() ?? Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-')
export interface IngredientDraft {
  key: string
  query: string
  product: ProductOption | null
  amount: string
  note: string
}
export interface RecipeDraft {
  id: string
  name: string
  servings: string
  instructions: string
  rows: IngredientDraft[]
  ticket: string | null
  recipeId: number | null
}
export function blankRow(): IngredientDraft {
  return { key: key(), query: '', product: null, amount: '', note: '' }
}
export function blankRecipe(): RecipeDraft {
  return { id: key(), name: '', servings: '1', instructions: '', rows: [blankRow()], ticket: null, recipeId: null }
}
function string(value: unknown) { return typeof value === 'string' ? value : '' }

export function restoreRecipe(value: unknown): RecipeDraft {
  if (!value || typeof value !== 'object') return blankRecipe()
  const saved = value as Partial<RecipeDraft>
  const seen = new Set<string>()
  const rows = Array.isArray(saved.rows) ? saved.rows.filter(row => row && typeof row === 'object').map(row => {
    const rowKey = string(row.key) && !seen.has(row.key) ? row.key : key()
    seen.add(rowKey)
    return { key: rowKey, query: string(row.query), product: asProduct(row.product),
      amount: string(row.amount), note: string(row.note) }
  }) : []
  return { id: string(saved.id) || key(), name: string(saved.name), servings: string(saved.servings),
    instructions: string(saved.instructions), rows, ticket: string(saved.ticket) || null,
    recipeId: Number.isSafeInteger(saved.recipeId) && Number(saved.recipeId) > 0 ? Number(saved.recipeId) : null }
}

/** An optional ingredient placeholder nobody has typed into. It is left out when saving. */
export function isUntouchedRow(row: IngredientDraft) {
  return row.product === null && !row.query.trim() && !row.amount.trim() && !row.note.trim()
}

/** The rows that count when saving: untouched placeholders are dropped, everything else must be complete. */
export function activeRows<T extends IngredientDraft>(rows: T[]): T[] {
  return rows.filter(row => !isUntouchedRow(row))
}

function quantity(input: string) {
  return /^(?:\d+(?:\.\d*)?|\.\d+)$/.test(input.trim()) ? Number(input) : NaN
}

/** Blank servings mean one; anything else must be a positive number. */
export function servingsInput(input: string): number {
  if (!input.trim()) return 1
  const value = quantity(input)
  if (!validAmount(value)) throw new Error('Enter positive base servings, up to 1,000,000,000, or leave them blank for one.')
  return value
}

export function recipeInput(draft: RecipeDraft): NewRecipe {
  if (!draft.name.trim() || /[<>]/.test(draft.name) || [...draft.name].some(ch => ch.charCodeAt(0) < 32)) throw new Error('Enter a recipe name without angle brackets or control characters.')
  const base_servings = servingsInput(draft.servings)
  // Ingredients are optional (Phase 9B). Only untouched placeholders are skipped; a row someone
  // started typing into must be finished or removed so nothing is dropped silently.
  const ingredients = draft.rows.map((row, index) => isUntouchedRow(row) ? null : ingredientInput(row, index)).filter(row => row !== null)
  return { name: draft.name.trim(), base_servings, instructions: draft.instructions, ingredients }
}

export function ingredientInput(row: IngredientDraft, index: number) {
  const prefix = `Ingredient ${index + 1}`
  if (!row.product) throw new Error(`${prefix}: choose a product from the search results, or remove this ingredient.`)
  if (!row.product.unit_id || !row.product.unit_name) throw new Error(`${prefix}: this product needs a stock unit in Grocy.`)
  const amount = quantity(row.amount)
  if (!validAmount(amount)) throw new Error(`${prefix}: enter a positive quantity, up to 1,000,000,000.`)
  if (/[<>]/.test(row.note)) throw new Error(`${prefix}: use a plain-text note without angle brackets.`)
  return { product_id: row.product.id, unit_id: row.product.unit_id, amount, note: row.note.trim() }
}
