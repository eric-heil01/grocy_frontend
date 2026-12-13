import { authoritativeStockStatus } from './stockStatus.ts'
import type { StockStatus } from './stockStatus.ts'

export type SavedListProductStatus = 'active' | 'inactive' | 'missing' | 'unavailable'

export interface SavedListSummary {
  id: string
  name: string
  revision: number
  product_ids: number[]
  item_count: number
  created_at: string
  updated_at: string
}

export interface SavedListProduct {
  grocy_product_id: number
  display_position: number
  added_at: string
  status: SavedListProductStatus
  name: string | null
  unit_id: number | null
  unit_name: string | null
  location_id: number | null
  location_name: string | null
  active: boolean | null
  current_stock?: number | null
  min_stock_amount?: number | null
  stock_status?: StockStatus | null
  needs_attention?: boolean | null
  is_aggregated_stock?: boolean | null
}

export interface SavedListDetail extends SavedListSummary {
  grocy_available: boolean
  stock_available?: boolean | null
  items: SavedListProduct[]
}

export interface SavedListDashboardEntry extends SavedListDetail {
  attention_count: number
  unavailable_count: number
}

export interface SavedListDashboardResponse {
  grocy_available: boolean
  stock_available: boolean
  lists: SavedListDashboardEntry[]
  missing_list_ids: string[]
}

export const MAX_DASHBOARD_LISTS = 25

export interface SavedListDeleteResult {
  ok: boolean
  id: string
}

export type SavedListErrorCode =
  | 'validation'
  | 'duplicate'
  | 'stale'
  | 'not_found'
  | 'product_not_found'
  | 'membership_not_found'
  | 'inactive_product'
  | 'storage_unavailable'
  | 'grocy_unavailable'
  | 'uncertain'

export class SavedListError extends Error {
  code: SavedListErrorCode
  uncertain: boolean

  constructor(message: string, code: SavedListErrorCode = 'uncertain', uncertain = false) {
    super(message)
    this.code = code
    this.uncertain = uncertain
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const VALID_STATUSES: SavedListProductStatus[] = ['active', 'inactive', 'missing', 'unavailable']
const VALID_STOCK_STATUSES: StockStatus[] = [
  'in_stock',
  'running_low',
  'out_of_stock',
  'unavailable',
  'inactive',
  'missing',
]

function isOptionalNullableNonNegativeNumber(value: unknown): boolean {
  return value === undefined || value === null || (typeof value === 'number' && Number.isFinite(value) && value >= 0)
}

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_RE.test(value)
}

function isPositiveSafeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

function isNonNegativeSafeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === 'string'
}

function isNullablePositiveSafeInt(value: unknown): value is number | null {
  return value === null || isPositiveSafeInt(value)
}

function isSavedListSummary(value: unknown): value is SavedListSummary {
  if (!value || typeof value !== 'object') return false
  const record = value as Record<string, unknown>
  return (
    isUuid(record.id) &&
    typeof record.name === 'string' &&
    record.name.length > 0 &&
    isPositiveSafeInt(record.revision) &&
    Array.isArray(record.product_ids) &&
    record.product_ids.every(isPositiveSafeInt) &&
    isNonNegativeSafeInt(record.item_count) &&
    record.item_count === record.product_ids.length &&
    typeof record.created_at === 'string' &&
    typeof record.updated_at === 'string'
  )
}

function isSavedListProduct(value: unknown): value is SavedListProduct {
  if (!value || typeof value !== 'object') return false
  const record = value as Record<string, unknown>
  return (
    isPositiveSafeInt(record.grocy_product_id) &&
    isNonNegativeSafeInt(record.display_position) &&
    typeof record.added_at === 'string' &&
    typeof record.status === 'string' &&
    VALID_STATUSES.includes(record.status as SavedListProductStatus) &&
    isNullableString(record.name) &&
    isNullablePositiveSafeInt(record.unit_id) &&
    isNullableString(record.unit_name) &&
    isNullablePositiveSafeInt(record.location_id) &&
    isNullableString(record.location_name) &&
    (record.active === null || typeof record.active === 'boolean') &&
    isOptionalNullableNonNegativeNumber(record.current_stock) &&
    isOptionalNullableNonNegativeNumber(record.min_stock_amount) &&
    (record.stock_status === undefined ||
      record.stock_status === null ||
      (typeof record.stock_status === 'string' && VALID_STOCK_STATUSES.includes(record.stock_status as StockStatus))) &&
    (record.needs_attention === undefined ||
      record.needs_attention === null ||
      typeof record.needs_attention === 'boolean') &&
    (record.is_aggregated_stock === undefined ||
      record.is_aggregated_stock === null ||
      typeof record.is_aggregated_stock === 'boolean')
  )
}

function isSavedListDetail(value: unknown): value is SavedListDetail {
  if (!isSavedListSummary(value)) return false
  const record = value as unknown as Record<string, unknown>
  return (
    typeof record.grocy_available === 'boolean' &&
    (record.stock_available === undefined ||
      record.stock_available === null ||
      typeof record.stock_available === 'boolean') &&
    Array.isArray(record.items) &&
    record.items.every(isSavedListProduct) &&
    record.items.length === value.item_count
  )
}

function isSavedListDashboardEntry(value: unknown): value is SavedListDashboardEntry {
  if (!isSavedListDetail(value)) return false
  const record = value as unknown as Record<string, unknown>
  if (
    typeof record.stock_available !== 'boolean' ||
    !isNonNegativeSafeInt(record.attention_count) ||
    !isNonNegativeSafeInt(record.unavailable_count)
  ) {
    return false
  }
  const seenProducts = new Set<number>()
  let expectedAttention = 0
  let expectedUnavailable = 0
  for (let i = 0; i < value.items.length; i += 1) {
    const item = value.items[i]
    if (item.grocy_product_id !== value.product_ids[i] || seenProducts.has(item.grocy_product_id)) {
      return false
    }
    seenProducts.add(item.grocy_product_id)
    if (item.needs_attention === true) expectedAttention += 1
    if (authoritativeStockStatus(item) === 'unavailable') expectedUnavailable += 1
  }
  return (
    value.attention_count === expectedAttention &&
    value.unavailable_count === expectedUnavailable
  )
}

function isSavedListDashboardResponse(
  value: unknown,
  requestedIds: string[],
): value is SavedListDashboardResponse {
  if (!value || typeof value !== 'object') return false
  const record = value as Record<string, unknown>
  if (
    typeof record.grocy_available !== 'boolean' ||
    typeof record.stock_available !== 'boolean' ||
    !Array.isArray(record.lists) ||
    !record.lists.every(isSavedListDashboardEntry) ||
    !Array.isArray(record.missing_list_ids) ||
    !record.missing_list_ids.every(isUuid)
  ) {
    return false
  }
  const expected = new Set(requestedIds.map(id => id.toLowerCase()))
  const accounted = new Set<string>()
  for (const entry of record.lists as SavedListDashboardEntry[]) {
    const id = entry.id.toLowerCase()
    if (!expected.has(id) || accounted.has(id)) return false
    if (entry.grocy_available !== record.grocy_available || entry.stock_available !== record.stock_available) {
      return false
    }
    accounted.add(id)
  }
  for (const rawMissing of record.missing_list_ids as string[]) {
    const id = rawMissing.toLowerCase()
    if (!expected.has(id) || accounted.has(id)) return false
    accounted.add(id)
  }
  return accounted.size === expected.size
}

export function normalizeSavedListName(value: string): string {
  return value.normalize('NFKC').trim().toLocaleLowerCase().replace(/\s+/g, ' ')
}

function assertValidListId(listId: string) {
  if (!isUuid(listId)) {
    throw new SavedListError('Invalid saved-list identifier.', 'validation', false)
  }
}

function assertPositiveInt(value: number, label: string) {
  if (!isPositiveSafeInt(value)) {
    throw new SavedListError(`Invalid ${label}.`, 'validation', false)
  }
}

async function mapError(
  response: Response,
  write: boolean,
  duplicateMessage = 'A saved list with this name already exists.',
): Promise<never> {
  const body = (await response.json().catch(() => null)) as { detail?: { code?: string } } | null
  const code = body?.detail?.code

  if (response.status === 503 && code === 'storage_unavailable') {
    throw new SavedListError(
      'Saved-list storage is currently unavailable. Other household features remain available.',
      'storage_unavailable',
      false,
    )
  }
  if ((response.status === 502 || response.status === 503) && code === 'grocy_unavailable') {
    throw new SavedListError(
      'Grocy could not be reached to verify that product. Try again when Grocy is available.',
      'grocy_unavailable',
      false,
    )
  }
  if (response.status === 409) {
    if (code === 'duplicate') {
      throw new SavedListError(duplicateMessage, 'duplicate', false)
    }
    if (code === 'stale') {
      throw new SavedListError(
        'This saved list changed on another device. Refresh saved lists and review it before trying again.',
        'stale',
        false,
      )
    }
  }
  if (response.status === 404) {
    if (code === 'product_not_found') {
      throw new SavedListError(
        'That product is no longer available in Grocy. Refresh and choose another product.',
        'product_not_found',
        false,
      )
    }
    if (code === 'membership_not_found') {
      throw new SavedListError(
        'That product is no longer in this saved list. Refresh saved lists to view current items.',
        'membership_not_found',
        false,
      )
    }
    throw new SavedListError(
      'This saved list is no longer available. Refresh saved lists to view current lists.',
      'not_found',
      false,
    )
  }
  if (response.status === 422) {
    if (code === 'inactive_product') {
      throw new SavedListError('Inactive products cannot be added to a saved list.', 'inactive_product', false)
    }
    throw new SavedListError('Check the saved-list name, selected product, or item order and try again.', 'validation', false)
  }

  throw new SavedListError(
    write
      ? 'The change could not be confirmed. Refresh saved lists and check the current items before trying again.'
      : 'Saved lists could not be loaded right now. Try refreshing.',
    'uncertain',
    write,
  )
}

async function sendRequest<T>(
  path: string,
  options: RequestInit,
  write: boolean,
  validate: (data: unknown) => data is T,
  duplicateMessage?: string,
): Promise<T> {
  try {
    const response = await fetch(`/api/saved-lists${path}`, {
      ...options,
      headers: {
        Accept: 'application/json',
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      },
    })
    if (!response.ok) return await mapError(response, write, duplicateMessage)
    const data: unknown = await response.json()
    if (!validate(data)) {
      throw new SavedListError(
        write
          ? 'The change could not be confirmed. Refresh saved lists and check the current items before trying again.'
          : 'Saved-list data could not be verified. Refresh saved lists and try again.',
        'uncertain',
        write,
      )
    }
    return data
  } catch (error) {
    if (error instanceof SavedListError) throw error
    if (!write && error instanceof DOMException && error.name === 'AbortError') throw error
    throw new SavedListError(
      write
        ? 'The change could not be confirmed. Refresh saved lists and check the current items before trying again.'
        : 'Saved lists could not be loaded right now. Try refreshing.',
      'uncertain',
      write,
    )
  }
}

export function getSavedLists(signal?: AbortSignal): Promise<SavedListSummary[]> {
  return sendRequest(
    '',
    { signal },
    false,
    (data): data is SavedListSummary[] => Array.isArray(data) && data.every(isSavedListSummary),
  )
}

export function createSavedList(name: string): Promise<SavedListSummary> {
  return sendRequest(
    '',
    { method: 'POST', body: JSON.stringify({ name }) },
    true,
    isSavedListSummary,
    'A saved list with this name already exists. Choose a different name.',
  )
}

export function getSavedListDetail(
  listId: string,
  signal?: AbortSignal,
  options?: { includeStock?: boolean },
): Promise<SavedListDetail> {
  assertValidListId(listId)
  const suffix = options?.includeStock ? '?include_stock=true' : ''
  return sendRequest(`/${encodeURIComponent(listId)}${suffix}`, { signal }, false, isSavedListDetail)
}

export function renameSavedList(
  listId: string,
  name: string,
  expectedRevision: number,
): Promise<SavedListSummary> {
  assertValidListId(listId)
  assertPositiveInt(expectedRevision, 'list revision')
  return sendRequest(
    `/${encodeURIComponent(listId)}`,
    { method: 'PATCH', body: JSON.stringify({ name, expected_revision: expectedRevision }) },
    true,
    isSavedListSummary,
    'Another saved list already uses this name. Choose a different name.',
  )
}

export function deleteSavedList(listId: string, expectedRevision: number): Promise<SavedListDeleteResult> {
  assertValidListId(listId)
  assertPositiveInt(expectedRevision, 'list revision')
  const params = new URLSearchParams({ expected_revision: String(expectedRevision) })
  return sendRequest(
    `/${encodeURIComponent(listId)}?${params.toString()}`,
    { method: 'DELETE' },
    true,
    (data): data is SavedListDeleteResult => {
      if (!data || typeof data !== 'object') return false
      const record = data as Record<string, unknown>
      return record.ok === true && record.id === listId
    },
  )
}

export function addSavedListProduct(listId: string, grocyProductId: number): Promise<SavedListSummary> {
  assertValidListId(listId)
  assertPositiveInt(grocyProductId, 'product identifier')
  return sendRequest(
    `/${encodeURIComponent(listId)}/products`,
    { method: 'POST', body: JSON.stringify({ grocy_product_id: grocyProductId }) },
    true,
    isSavedListSummary,
    'This product is already in this saved list.',
  )
}

export function removeSavedListProduct(listId: string, productId: number): Promise<SavedListSummary> {
  assertValidListId(listId)
  assertPositiveInt(productId, 'product identifier')
  return sendRequest(
    `/${encodeURIComponent(listId)}/products/${productId}`,
    { method: 'DELETE' },
    true,
    isSavedListSummary,
  )
}

export function reorderSavedListProducts(
  listId: string,
  productIds: number[],
  expectedRevision: number,
): Promise<SavedListSummary> {
  assertValidListId(listId)
  assertPositiveInt(expectedRevision, 'list revision')
  if (!productIds.every(isPositiveSafeInt) || new Set(productIds).size !== productIds.length) {
    throw new SavedListError('Check the item order and try again.', 'validation', false)
  }
  return sendRequest(
    `/${encodeURIComponent(listId)}/order`,
    { method: 'PUT', body: JSON.stringify({ product_ids: productIds, expected_revision: expectedRevision }) },
    true,
    isSavedListSummary,
  )
}

export function getSavedListDashboard(
  listIds: string[],
  signal?: AbortSignal,
): Promise<SavedListDashboardResponse> {
  const uniqueIds = [...new Set(listIds.map(id => id.toLowerCase()))]
  if (uniqueIds.length === 0 || uniqueIds.length > MAX_DASHBOARD_LISTS || !uniqueIds.every(isUuid)) {
    throw new SavedListError('Invalid saved-list dashboard request.', 'validation', false)
  }
  const params = new URLSearchParams()
  for (const id of uniqueIds) {
    params.append('list_ids', id)
  }
  return sendRequest(
    `/dashboard?${params.toString()}`,
    { signal },
    false,
    (data): data is SavedListDashboardResponse => isSavedListDashboardResponse(data, uniqueIds),
  )
}
