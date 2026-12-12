import { useEffect, useState } from 'react'
import type { RecipeIngredient } from './api'

export interface Requirement {
  product_id: number | null
  product_name: string
  unit_id: number | null
  unit_name: string | null
  positions: (RecipeIngredient & { scaled_stock_amount?: string | null; scaled_display_amount?: string | null; stored_amount: string | null; ingredient_group: string | null })[]
  state: 'enough' | 'missing' | 'manual'
  reason: string | null
  required: string | null
  stock: string | null
  shortage: string | null
  suggested_amount: number | null
  shopping_amount: string | null
  measurement_version?: string | null
  shopping_entries: number
}

export interface Assessment {
  recipe_id: number
  recipe_name: string
  base_servings: string | null
  requested_servings: string | null
  complete: boolean
  /** No direct ingredients and no included recipes: nothing to check, which is not "enough". */
  ingredient_free: boolean
  ingredients: Requirement[]
  included_recipes: { recipe_id: number | null; name: string; servings: string | null }[]
}

export function useRequirements(id: number, servings: string | null) {
  const [attempt, setAttempt] = useState(0)
  const [result, setResult] = useState<{ key: string; data?: Assessment; error?: string } | null>(null)
  const key = JSON.stringify([id, servings, attempt])
  const valid = servings === null || (/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(servings) && Number(servings) > 0 && Number(servings) <= 1e9)
  const current = result?.key === key ? result : null
  const data = current?.data
  useEffect(() => {
    if (!valid) return
    const controller = new AbortController()
    async function load() {
      const query = servings === null ? '' : '?servings=' + encodeURIComponent(servings)
      try {
        const response = await fetch(`/api/recipe-library/${id}/requirements${query}`, { signal: controller.signal, cache: 'no-store' })
        if (!response.ok) throw new Error(response.status === 404 ? 'Recipe information is unavailable.' :
          'Could not check ingredients. Refresh to try again.')
        const data: Assessment = await response.json()
        if (!controller.signal.aborted) setResult({ key, data })
      } catch (error) {
        if (!controller.signal.aborted) setResult({ key, error: error instanceof Error && error.message.startsWith('Recipe information')
          ? error.message : 'Could not check ingredients. Refresh to try again.' })
      }
    }
    const timer = setTimeout(() => void load(), 150)
    return () => { clearTimeout(timer); controller.abort() }
  }, [id, key, servings, valid])
  return { data, valid, error: current?.error, refresh: () => setAttempt(n => n + 1) }
}
