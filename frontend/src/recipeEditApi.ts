import type { RecipeDetail, RecipeIngredient, NewRecipe } from './api'

export interface EditIngredient extends RecipeIngredient { editable_quantity: boolean; removable: boolean }
export interface EditView extends RecipeDetail {
  version: string
  editable_instructions: boolean
  includes_recipes: boolean
  ingredients: EditIngredient[]
}
export interface EditChanges {
  version: string
  name?: string
  base_servings?: number
  instructions?: string
  rows: (Omit<NewRecipe['ingredients'][number], 'note'> & { id: number | null; note?: string })[]
  notes: Record<number, string>
  removed: number[]
}
export interface EditStatus {
  ticket: string
  state: 'review' | 'complete' | 'partial' | 'uncertain' | 'stale'
  changes: string[]
  verified: number
  can_confirm: boolean
  message: string
}
async function request<T>(path: string, method: string, body?: EditChanges, signal?: AbortSignal): Promise<T> {
  const response = await fetch('/api/recipe-edits/' + path, { method, signal,
    headers: { Accept: 'application/json', ...(body && { 'Content-Type': 'application/json' }) }, body: body && JSON.stringify(body) })
  if (!response.ok) {
    if (response.status === 409) throw new Error('This recipe changed. Keep your draft for comparison, or discard it and reopen the current recipe.')
    if (response.status === 410) throw new Error('The save history is unavailable. Compare your draft with the recipe in Grocy before making more changes.')
    if (response.status === 423) throw new Error('Another save is unfinished. Open the tab that started it and check the saved steps.')
    if (response.status === 422) throw new Error('Check the changed fields, product stock units and ingredient selections. At least one change is required.')
    throw new Error('Unable to verify the recipe. Check the current recipe before continuing.')
  }
  return response.json()
}
export const getEditor = (id: number, signal?: AbortSignal) => request<EditView>(String(id), 'GET', undefined, signal)
export const reviewEdit = (id: number, change: EditChanges) => request<EditStatus>(id + '/review', 'POST', change)
export const checkEdit = (ticket: string) => request<EditStatus>('reviews/' + encodeURIComponent(ticket), 'GET')
export const confirmEdit = (ticket: string) => request<EditStatus>('reviews/' + encodeURIComponent(ticket) + '/confirm', 'POST')
export async function closeEdit(ticket: string) {
  const response = await fetch('/api/recipe-edits/reviews/' + encodeURIComponent(ticket) + '/close', { method: 'POST' })
  if (!response.ok) throw new Error('Unable to close the previous save. Keep this draft and try again.')
}
