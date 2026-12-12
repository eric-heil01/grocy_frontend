export interface MealDay {
  date: string
  available: boolean
  planned: boolean | null
  meals: { id: number; name: string; recipe_id: number | null; type: string; note: string | null }[]
}
export interface Dashboard {
  today: string
  timezone: string
  dinner_tonight: MealDay
  upcoming_meals: MealDay[]
  shopping_list: {
    available: boolean; id: number | null; name: string | null
    remaining_items: number | null; total_items: number | null
    items: { id: number; list_id: number | null; product_id: number | null; name: string; note: string | null; amount: number | null; done: boolean }[]
  }
  inventory: { available: boolean; low_stock: { id: number; name: string; amount_missing: number }[] }
  notices: string[]
}
export async function getDashboard(signal: AbortSignal): Promise<Dashboard> {
  const response = await fetch('/api/dashboard', { signal, headers: { Accept: 'application/json' } })
  if (!response.ok) throw new Error('Unable to load your household. Please try again.')
  return response.json()
}
// Calendar dates stay calendar dates, independent of the browser timezone.
export function formatDay(value: string, options: Intl.DateTimeFormatOptions) {
  return new Intl.DateTimeFormat(undefined, { ...options, timeZone: 'UTC' }).format(new Date(`${value}T12:00:00Z`))
}

export interface GroceryListInfo { id: number; name: string }
export interface GroceryLists { lists: GroceryListInfo[]; default_list_id: number | null }
export interface ProductOption { id: number; name: string; unit_id: number | null; unit_name: string | null }
export interface GroceryItem {
  id: number; list_id: number; product_id: number | null; name: string
  note: string | null; amount: number | null; done: boolean
  unit_id: number | null; unit_name: string | null; display_unit_id: number | null
  display_amount?: string | null; display_unit_name?: string | null
}
export interface GroceryEntries {
  id: number; name: string; remaining_items: number; total_items: number; items: GroceryItem[]
}
export interface ReviewedMeasurement { unit_id: number; amount: string; fingerprint: string }
interface RecipeAssessmentReview { recipe_id: number; servings: string | null; version: string; stock_amount: string }
export interface GroceryCreate {
  product_id: number | null; amount: number; note: string; expected_unit_id?: number; measurement?: ReviewedMeasurement
  recipe_review?: RecipeAssessmentReview & { shortage: string }
}
export interface GroceryUpdate { amount?: number; note?: string; done?: boolean }

/**
 * `definite` marks the backend's own pre-write rejections (unknown list or
 * product, changed stock unit, invalid input). Every other failure, including a
 * lost response, may have happened after Grocy stored the change.
 */
export class GroceryRequestError extends Error {
  status: number | null
  definite: boolean
  constructor(message: string, status: number | null) {
    super(message); this.status = status; this.definite = status === 404 || status === 409 || status === 422
  }
}
async function groceryRequest<T>(path: string, options: RequestInit = {}): Promise<T> {
  const response = await fetch(`/api${path}`, {
    ...options, headers: { Accept: 'application/json', ...(options.body ? { 'Content-Type': 'application/json' } : {}) },
  })
  if (!response.ok) {
    if (response.status === 409) throw new GroceryRequestError('The product changed. Review its current stock unit and quantity before adding.', 409)
    if (response.status === 422) throw new GroceryRequestError('Check the quantity, selected product, and note. Quantities must be greater than zero.', 422)
    if (response.status === 404) throw new GroceryRequestError('That list or item is no longer available. Refresh and try again.', 404)
    throw new GroceryRequestError('Unable to confirm the request. Refresh the list before trying again.', response.status)
  }
  return response.json()
}
const listPath = (listId: number) => `/shopping-lists/${listId}/items`
export const getGroceryLists = (signal?: AbortSignal) => groceryRequest<GroceryLists>('/shopping-lists', { signal })
export const getGroceryEntries = (listId: number, signal?: AbortSignal) => groceryRequest<GroceryEntries>(listPath(listId), { signal })
export const searchProducts = (query: string, signal?: AbortSignal) => groceryRequest<ProductOption[]>(`/products?q=${encodeURIComponent(query)}`, { signal })
export const addGroceryItem = (listId: number, entry: GroceryCreate) => groceryRequest<{ ok: boolean }>(listPath(listId), { method: 'POST', body: JSON.stringify(entry) })
export const updateGroceryItem = (listId: number, entryId: number, changes: GroceryUpdate) => groceryRequest<{ ok: boolean }>(`${listPath(listId)}/${entryId}`, { method: 'PATCH', body: JSON.stringify(changes) })
export const removeGroceryItem = (listId: number, entryId: number) => groceryRequest<{ ok: boolean }>(`${listPath(listId)}/${entryId}`, { method: 'DELETE' })

/** `note` carries the text of a free-text dinner note; it is null for recipe and product entries. */
export interface PlannedMeal { id: number; name: string; recipe_id: number | null; type: string; recipe_servings: number | null; note: string | null }
export interface MealWeek { today: string; timezone: string; start: string; days: (Omit<MealDay, 'meals'> & { meals: PlannedMeal[] })[] }
export interface RecipeOption { id: number; name: string; base_servings: number | null }
export interface RecipeIngredient {
  id: number | null
  product_id: number | null
  product_name: string | null
  amount: number | null
  /** Unit of the stored numeric amount, when known. */
  unit_id: number | null
  unit_name: string | null
  /** Grocy's preferred unit for the row can differ from the amount's unit. */
  display_amount?: string | null
  conversion_fingerprint?: string | null
  preferred_unit_id: number | null
  preferred_unit_name: string | null
  variable_amount: string | null
  note: string | null
}
export interface RecipeDetail extends RecipeOption {
  instructions: string | null
  ingredients: RecipeIngredient[]
  /** Grocy links other recipes into this one; its ingredients live there. */
  includes_recipes: boolean
}

/** A recipe saved with nothing but a name and optional instructions (Phase 9B). */
export const isIngredientFree = (recipe: Pick<RecipeDetail, 'ingredients' | 'includes_recipes'>) =>
  recipe.ingredients.length === 0 && !recipe.includes_recipes

export class RecipeReadError extends Error {}

async function recipeRead<T>(path: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(`/api/recipe-library${path}`, { signal, headers: { Accept: 'application/json' } })
  if (!response.ok) {
    if (response.status === 404 && path.startsWith('/')) throw new RecipeReadError('This recipe is no longer available.')
    throw new RecipeReadError('Unable to load recipes. Please try again.')
  }
  return response.json()
}

export const getRecipeLibrary = (query: string, signal?: AbortSignal) =>
  recipeRead<RecipeOption[]>(query ? `?q=${encodeURIComponent(query)}` : '', signal)
export const getRecipeDetail = (id: number, signal?: AbortSignal) => recipeRead<RecipeDetail>(`/${id}`, signal)

export interface NewRecipe {
  name: string
  base_servings: number
  instructions: string
  ingredients: { product_id: number; unit_id: number; amount: number; note: string; measurement?: ReviewedMeasurement }[]
}

export interface CreationStatus {
  ticket: string
  state: 'ready' | 'partial' | 'uncertain' | 'complete' | 'stale'
  recipe_id: number | null
  position_ids: number[]
  possible_recipe_ids: number[]
  possible_position_ids: number[]
  total: number
  can_continue: boolean
  message: string
}

async function recipeCreationRequest(path: string, method: string, draft?: NewRecipe): Promise<CreationStatus> {
  const response = await fetch('/api/recipe-creations' + path, {
    method, headers: { Accept: 'application/json', ...(draft ? { 'Content-Type': 'application/json' } : {}) },
    body: draft && JSON.stringify(draft),
  })
  if (!response.ok) {
    if (response.status === 409) throw new Error('The measurement changed. Review the ingredient quantity and measurement again.')
    if (response.status === 410) throw new Error('Save history expired or the server restarted. Compare the saved recipe in Grocy with this draft before finishing it there.')
    if (response.status === 422) {
      const detail = (await response.json().catch(() => null))?.detail
      if (typeof detail === 'string' && /^Ingredient \d+: (select an available, active product\.|select the product again to confirm its stock unit\.|this product requires special quantity handling in Grocy\.)$/.test(detail)) throw new Error(detail)
      if (Array.isArray(detail)) {
        const location = detail[0]?.loc
        if (Array.isArray(location) && location.at(-1) === 'note' && typeof location[2] === 'number')
          throw new Error(`Ingredient ${location[2] + 1}: use a plain-text note without markup or HTML character references.`)
        if (Array.isArray(location) && location.at(-1) === 'name') throw new Error('Use a plain-text recipe name without markup or HTML character references.')
      }
      throw new Error('Check the recipe name, servings and ingredient quantities.')
    }
    throw new Error('The recipe service could not confirm this request.')
  }
  return response.json()
}

export const prepareRecipe = (draft: NewRecipe) => recipeCreationRequest('', 'POST', draft)
export const checkRecipeCreation = (ticket: string) => recipeCreationRequest(`/${encodeURIComponent(ticket)}`, 'GET')
export const writeNewRecipe = (ticket: string, resume: boolean) =>
  recipeCreationRequest(`/${encodeURIComponent(ticket)}/${resume ? 'continue' : 'save'}`, 'POST')

/**
 * A new recipe dinner sends day, recipe_id and recipe_servings (the original contract, `type`
 * optional). A new dinner note sends `type: 'note'`, day and note. Edits send only changed fields
 * and never change an entry's type.
 */
export interface MealChanges { type?: 'recipe' | 'note'; day?: string; recipe_id?: number; recipe_servings?: number; note?: string }
async function mealRequest<T>(path: string, options: RequestInit = {}): Promise<T> {
  const response = await fetch(`/api${path}`, { ...options, headers: { Accept: 'application/json', ...(options.body ? { 'Content-Type': 'application/json' } : {}) } })
  if (!response.ok) {
    if (response.status === 422) {
      if ((await response.json().catch(() => null))?.detail === 'Select an existing normal recipe.') {
        throw new Error('The selected recipe is no longer available for dinner. Refresh dinners and choose another recipe.')
      }
      throw new Error('Check the date, the dinner note or recipe selection, and servings. Refresh before trying again.')
    }
    if (response.status === 503) throw new Error('Dinner configuration is unavailable. Check the household timezone and dinner section.')
    if (response.status === 404) throw new Error('This dinner is no longer available. Refresh before trying again.')
    throw new Error('Unable to confirm the meal request. Refresh dinners before trying again.')
  }
  return response.json()
}
export const getMeals = (start?: string, signal?: AbortSignal) => mealRequest<MealWeek>(`/meals${start ? `?start=${encodeURIComponent(start)}` : ''}`, { signal })
export const searchRecipes = (q: string, signal?: AbortSignal) => mealRequest<RecipeOption[]>(`/recipes?q=${encodeURIComponent(q)}`, { signal })
export const addMeal = (entry: MealChanges) => mealRequest<{ ok: boolean }>('/meals', { method: 'POST', body: JSON.stringify(entry) })
export const updateMeal = (id: number, changes: MealChanges) => mealRequest<{ ok: boolean }>(`/meals/${id}`, { method: 'PATCH', body: JSON.stringify(changes) })
export const removeMeal = (id: number) => mealRequest<{ ok: boolean }>(`/meals/${id}`, { method: 'DELETE' })
export function shiftDate(value: string, days: number) {
  const date = new Date(`${value}T12:00:00Z`)
  date.setUTCDate(date.getUTCDate() + days)
  return date.toISOString().slice(0, 10)
}

export interface ProductDetails {
  id: number; name: string; location_id: number | null; location_name: string | null
  unit_id: number | null; unit_name: string | null; purchase_unit_id?: number | null; purchase_unit_name: string | null
  min_stock_amount: number; default_best_before_days: number; active: boolean; version: string
}
export interface ProductSetup { units: { id: number; name: string }[]; locations: { id: number; name: string }[] }
export interface ProductFields { name?: string; location_id?: number; min_stock_amount?: number; default_best_before_days?: number; allow_similar_name?: boolean }
export interface NewProduct extends ProductFields { name: string; unit_id: number; location_id: number }
export class ProductRequestError extends Error {
  code: string
  matches: { id: number; name: string }[]
  constructor(message: string, code = 'uncertain', matches: { id: number; name: string }[] = []) {
    super(message); this.code = code; this.matches = matches
  }
}
async function productRequest<T>(path: string, options: RequestInit = {}): Promise<T> {
  const response = await fetch(`/api/product-catalog${path}`, { ...options, headers: { Accept: 'application/json', ...(options.body ? { 'Content-Type': 'application/json' } : {}) } })
  if (!response.ok) {
    if (response.status === 409) {
      const body = await response.json().catch(() => null)
      const code = body?.detail?.code
      // Only recognize application-owned contracts; never display arbitrary upstream text.
      if (code === 'duplicate' || code === 'similar') throw new ProductRequestError(code === 'duplicate' ? 'A product with this name already exists. Use it or choose a different name.' : 'A similar product already exists. Review it before creating another.', code, Array.isArray(body.detail.matches) ? body.detail.matches : [])
      if (code === 'stale') throw new ProductRequestError('This product changed since you opened it. Refresh products and review its latest details.', 'stale')
      if (code === 'automatic_shopping') throw new ProductRequestError('Product saving is paused because automatic shopping additions are enabled in Grocy. Ask your household administrator to turn that setting off before saving here.', 'configuration')
    }
    if (response.status === 422) throw new ProductRequestError('Check the name, measurement unit, storage place, and optional numbers.', 'validation')
    if (response.status === 404) throw new ProductRequestError('This product is no longer available. Refresh products.', 'stale')
    throw new ProductRequestError('Unable to confirm your change. Refresh products before saving again.')
  }
  return response.json()
}
export const getProductCatalog = (signal?: AbortSignal) => productRequest<ProductDetails[]>('', { signal })
export const getProductSetup = (signal?: AbortSignal) => productRequest<ProductSetup>('/options', { signal })
export const getProductDetails = (id: number, signal?: AbortSignal) => productRequest<ProductDetails>(`/${id}`, { signal })
export const createProduct = (entry: NewProduct) => productRequest<ProductDetails>('', { method: 'POST', body: JSON.stringify(entry) })
export const editProduct = (id: number, version: string, changes: ProductFields) => productRequest<ProductDetails>(`/${id}`, { method: 'PATCH', body: JSON.stringify({ ...changes, expected_version: version }) })

export interface StockEntry {
  id: number; amount: number; location_id: number | null; location_name: string | null
  due_date: string | null; never_expires: boolean; opened: boolean; purchased_date: string | null
  note: string | null; selectable: boolean
}
export interface StockProduct {
  id: number; name: string; amount: number; unit_id: number | null; unit_name: string | null
  default_location_id: number | null; running_low: boolean; due_type: number | null
  entries: StockEntry[]; version: string; manage_reason: string | null
}
export interface InventoryOverview { today: string; products: StockProduct[]; track_dates: boolean; track_locations: boolean }
export interface StockDetails { product: StockProduct; locations: { id: number; name: string }[]; track_dates: boolean; track_locations: boolean }
export interface StockChange { amount: number; unit_id: number; expected_version: string; measurement?: ReviewedMeasurement }
export interface StockAdd extends StockChange { location_id: number; best_before_date?: string; never_expires?: boolean; note: string }
export interface StockConsume extends StockChange {
  entry_id: number
  recipe_review?: RecipeAssessmentReview
}
export class InventoryRequestError extends Error {
  code: string
  constructor(message: string, code = 'uncertain') { super(message); this.code = code }
}
async function inventoryRequest<T>(path: string, options: RequestInit = {}): Promise<T> {
  const response = await fetch(`/api/inventory${path}`, { ...options, headers: { Accept: 'application/json', ...(options.body ? { 'Content-Type': 'application/json' } : {}) } })
  if (!response.ok) {
    const body = await response.json().catch(() => null)
    const code = body?.detail?.code
    const messages: Record<string, string> = {
      stale: 'This product or its stock changed. Refresh inventory and review your change again.',
      unsupported: 'This product or batch needs special handling. Use Grocy to change it.',
      configuration: 'Inventory is disabled, or automatic shopping additions are enabled for the connected Grocy user. Check Grocy settings before changing stock.',
      recipe_changed: 'This recipe measurement changed. Return to cooking, refresh the recipe and stock, and review the deduction again.',
      insufficient: 'There is not enough in the selected batch. Choose a smaller quantity.',
      validation: 'Check the quantity, measurement unit, location, and package date.',
      uncertain: 'This change may have been saved. Refresh inventory and check the quantities before recording another change.',
    }
    if (Object.hasOwn(messages, code)) throw new InventoryRequestError(messages[code], code)
    if (response.status === 422) throw new InventoryRequestError(messages.validation, 'validation')
    throw new InventoryRequestError(messages.uncertain)
  }
  return response.json()
}
export const getInventory = (signal?: AbortSignal) => inventoryRequest<InventoryOverview>('', { signal })
export const getStockDetails = (id: number, signal?: AbortSignal) => inventoryRequest<StockDetails>(`/products/${id}`, { signal })
export const addStock = (id: number, entry: StockAdd) => inventoryRequest<{ ok: boolean }>(`/products/${id}/add`, { method: 'POST', body: JSON.stringify(entry) })
export const consumeStock = (id: number, entry: StockConsume) => inventoryRequest<{ ok: boolean }>(`/products/${id}/consume`, { method: 'POST', body: JSON.stringify(entry) })
