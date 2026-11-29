import { ingredientReviewId, restoreDinnerReview } from './workflows.ts'
import type { DinnerReview } from './workflows.ts'

export type CookingSession = {
  recipeId: number
  dinner: DinnerReview | null
  back: string
  initial: string | null
  servings: string | null
  checked: string[]
}

export function cookingRoute(recipeId: number, dinner: DinnerReview | null, back: string) {
  const scope = dinner ? '/' + dinner.source + '/' + dinner.target : ingredientReviewId(back) ? '/review' : ''
  return '#recipes/' + recipeId + '/cook' + scope
}

export function isCookingRoute(hash: string) {
  const match = /^#recipes\/([1-9]\d*)\/cook(?:\/review|\/saved\/[1-9]\d*|\/draft\/[a-f0-9]{32})?$/.exec(hash)
  return Boolean(match && Number.isSafeInteger(Number(match[1])))
}

export function restoreCooking(value: unknown): Record<string, CookingSession> {
  const result: Record<string, CookingSession> = {}
  if (!value || typeof value !== 'object') return result
  for (const [route, item] of Object.entries(value)) {
    if (!isCookingRoute(route) || !item || typeof item !== 'object') continue
    const { recipeId, back, initial, servings, checked } = item
    const dinner = restoreDinnerReview(item.dinner)
    if (!Number.isSafeInteger(recipeId) || recipeId <= 0 || typeof back !== 'string' ||
        (initial !== null && typeof initial !== 'string') || (servings !== null && typeof servings !== 'string') ||
        !Array.isArray(checked) || route !== cookingRoute(recipeId, dinner, back)) continue
    if (dinner ? dinner.recipeId !== recipeId || (back !== '#meals' && back !== `#recipes/${recipeId}/ingredients/dinner/${dinner.token}`)
      : item.dinner !== null || (back !== `#recipes/${recipeId}` && back !== `#recipes/${recipeId}/ingredients`)) continue
    result[route] = { recipeId, dinner, back, initial, servings, checked: checked.filter((key: unknown) => typeof key === 'string') }
  }
  return result
}

export function openCooking(previous: CookingSession | undefined, recipeId: number, dinner: DinnerReview | null,
  back: string, initial: string | null): CookingSession {
  return { recipeId, dinner, back, initial, servings: previous?.initial === initial ? previous.servings : initial,
    checked: previous?.checked ?? [] }
}
