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
export const EXPORT_FORMAT = 'pantrybox.saved-lists'
export const EXPORT_SCHEMA_VERSION = 1
export const MAX_PORTABLE_LISTS = 50
export const MAX_EXPORT_LISTS = MAX_PORTABLE_LISTS
export const MAX_IMPORT_BYTES = 524_288
export const MAX_CONFIRM_BYTES = 524_288

export interface ExportedSavedListItem {
  position: number
  grocy_product_id: number
  product_name: string | null
  stock_unit_id: number | null
  stock_unit_name: string | null
}

export interface ExportedSavedList {
  id: string
  name: string
  items: ExportedSavedListItem[]
}

export interface SavedListExportDocument {
  format: string
  schema_version: number
  exported_at: string
  grocy_metadata_complete: boolean
  warnings: string[]
  lists: ExportedSavedList[]
}

export type ImportMatchStatus =
  | 'exact_match'
  | 'name_unit_match'
  | 'ambiguous'
  | 'missing'
  | 'inactive'
  | 'grocy_unavailable'

export type ImportConflictStatus = 'none' | 'id_conflict' | 'name_conflict' | 'id_and_name_conflict'
export type ImportListAction = 'create' | 'create_copy' | 'skip'
export type ImportItemAction = 'map' | 'skip'

export interface ProductMatchCandidate {
  product_id: number
  name: string
  unit_id: number | null
  unit_name: string | null
  active: boolean
}

export interface ImportPreviewItem {
  source_position: number
  source_grocy_product_id: number
  source_product_name: string | null
  source_stock_unit_id: number | null
  source_stock_unit_name: string | null
  match_status: ImportMatchStatus
  proposed_product_id: number | null
  proposed_product_name: string | null
  proposed_unit_id: number | null
  proposed_unit_name: string | null
  requires_manual_resolution: boolean
  note: string
  candidates: ProductMatchCandidate[]
}

export interface ImportPreviewList {
  source_id: string
  source_name: string
  conflict_status: ImportConflictStatus
  existing_list_id: string | null
  existing_list_name: string | null
  suggested_action: ImportListAction
  suggested_name: string
  items: ImportPreviewItem[]
}

export interface SavedListImportPreview {
  format: string
  schema_version: number
  exported_at: string
  grocy_available: boolean
  source_document_hash: string
  preview_fingerprint: string
  warnings: string[]
  verified_products: ProductMatchCandidate[]
  lists: ImportPreviewList[]
}

export interface ImportPlanItem {
  source_position: number
  source_grocy_product_id: number
  action: ImportItemAction
  destination_product_id: number | null
}

export interface ImportPlanList {
  source_id: string
  action: ImportListAction
  target_name: string
  items: ImportPlanItem[]
}

export interface SavedListImportConfirmRequest {
  source_document_hash: string
  preview_fingerprint: string
  lists: ImportPlanList[]
}

export interface SavedListImportResult {
  created_lists: SavedListSummary[]
  skipped_list_count: number
  skipped_item_count: number
}

export interface SavedListDeleteResult {
  ok: boolean
  id: string
}

export type SavedListErrorCode =
  | 'validation'
  | 'duplicate'
  | 'stale'
  | 'stale_preview'
  | 'conflict'
  | 'duplicate_in_import'
  | 'duplicate_destination_product'
  | 'nothing_to_import'
  | 'export_limit_exceeded'
  | 'payload_too_large'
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
    record.attention_count === expectedAttention &&
    record.unavailable_count === expectedUnavailable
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
    if (code === 'stale_preview') {
      throw new SavedListError(
        'Household saved lists or Grocy products changed since preview. Refresh the preview and review again before confirming.',
        'stale_preview',
        false,
      )
    }
    if (code === 'conflict') {
      throw new SavedListError(
        'One or more imported lists conflict with an existing saved list name or identifier. Rename as a copy or skip them.',
        'conflict',
        false,
      )
    }
    if (code === 'duplicate_in_import') {
      throw new SavedListError(
        'Two imported lists cannot share the same name. Give each list a distinct name before confirming.',
        'duplicate_in_import',
        false,
      )
    }
  }
  if (response.status === 413 && code === 'payload_too_large') {
    throw new SavedListError(
      'This import file exceeds the 512 KiB size limit.',
      'payload_too_large',
      false,
    )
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
    if (code === 'duplicate_destination_product') {
      throw new SavedListError(
        'Multiple items in the same list map to the same destination product. Skip or remap duplicates before confirming.',
        'duplicate_destination_product',
        false,
      )
    }
    if (code === 'nothing_to_import') {
      throw new SavedListError('Select at least one saved list to import.', 'nothing_to_import', false)
    }
    if (code === 'export_limit_exceeded') {
      throw new SavedListError(
        'This export exceeds portability limits (max 50 lists, 250 items per list, 1,000 total items, and 512 KiB). Select fewer saved lists to export.',
        'export_limit_exceeded',
        false,
      )
    }
    throw new SavedListError('Check the saved-list input or import file format and try again.', 'validation', false)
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

const VALID_MATCH_STATUSES: ImportMatchStatus[] = [
  'exact_match',
  'name_unit_match',
  'ambiguous',
  'missing',
  'inactive',
  'grocy_unavailable',
]
const VALID_CONFLICT_STATUSES: ImportConflictStatus[] = [
  'none',
  'id_conflict',
  'name_conflict',
  'id_and_name_conflict',
]
const VALID_LIST_ACTIONS: ImportListAction[] = ['create', 'create_copy', 'skip']
const HEX64_RE = /^[0-9a-f]{64}$/

function isExportedSavedListItem(value: unknown): value is ExportedSavedListItem {
  if (!value || typeof value !== 'object') return false
  const r = value as Record<string, unknown>
  return (
    isNonNegativeSafeInt(r.position) &&
    isPositiveSafeInt(r.grocy_product_id) &&
    isNullableString(r.product_name) &&
    isNullablePositiveSafeInt(r.stock_unit_id) &&
    isNullableString(r.stock_unit_name)
  )
}

function isExportedSavedList(value: unknown): value is ExportedSavedList {
  if (!value || typeof value !== 'object') return false
  const r = value as Record<string, unknown>
  return (
    isUuid(r.id) &&
    typeof r.name === 'string' &&
    r.name.length > 0 &&
    Array.isArray(r.items) &&
    r.items.every(isExportedSavedListItem)
  )
}

function isSavedListExportDocument(value: unknown): value is SavedListExportDocument {
  if (!value || typeof value !== 'object') return false
  const r = value as Record<string, unknown>
  return (
    r.format === EXPORT_FORMAT &&
    r.schema_version === EXPORT_SCHEMA_VERSION &&
    typeof r.exported_at === 'string' &&
    typeof r.grocy_metadata_complete === 'boolean' &&
    Array.isArray(r.warnings) &&
    r.warnings.every(w => typeof w === 'string') &&
    Array.isArray(r.lists) &&
    r.lists.every(isExportedSavedList)
  )
}

function isProductMatchCandidate(value: unknown): value is ProductMatchCandidate {
  if (!value || typeof value !== 'object') return false
  const r = value as Record<string, unknown>
  return (
    isPositiveSafeInt(r.product_id) &&
    typeof r.name === 'string' &&
    isNullablePositiveSafeInt(r.unit_id) &&
    isNullableString(r.unit_name) &&
    typeof r.active === 'boolean'
  )
}

function isImportPreviewItem(value: unknown): value is ImportPreviewItem {
  if (!value || typeof value !== 'object') return false
  const r = value as Record<string, unknown>
  return (
    isNonNegativeSafeInt(r.source_position) &&
    isPositiveSafeInt(r.source_grocy_product_id) &&
    isNullableString(r.source_product_name) &&
    isNullablePositiveSafeInt(r.source_stock_unit_id) &&
    isNullableString(r.source_stock_unit_name) &&
    typeof r.match_status === 'string' &&
    VALID_MATCH_STATUSES.includes(r.match_status as ImportMatchStatus) &&
    isNullablePositiveSafeInt(r.proposed_product_id) &&
    isNullableString(r.proposed_product_name) &&
    isNullablePositiveSafeInt(r.proposed_unit_id) &&
    isNullableString(r.proposed_unit_name) &&
    typeof r.requires_manual_resolution === 'boolean' &&
    typeof r.note === 'string' &&
    Array.isArray(r.candidates) &&
    r.candidates.every(isProductMatchCandidate)
  )
}

function isImportPreviewList(value: unknown): value is ImportPreviewList {
  if (!value || typeof value !== 'object') return false
  const r = value as Record<string, unknown>
  return (
    isUuid(r.source_id) &&
    typeof r.source_name === 'string' &&
    typeof r.conflict_status === 'string' &&
    VALID_CONFLICT_STATUSES.includes(r.conflict_status as ImportConflictStatus) &&
    (r.existing_list_id === null || isUuid(r.existing_list_id)) &&
    isNullableString(r.existing_list_name) &&
    typeof r.suggested_action === 'string' &&
    VALID_LIST_ACTIONS.includes(r.suggested_action as ImportListAction) &&
    typeof r.suggested_name === 'string' &&
    Array.isArray(r.items) &&
    r.items.every(isImportPreviewItem)
  )
}

function isSavedListImportPreview(value: unknown): value is SavedListImportPreview {
  if (!value || typeof value !== 'object') return false
  const r = value as Record<string, unknown>
  return (
    r.format === EXPORT_FORMAT &&
    r.schema_version === EXPORT_SCHEMA_VERSION &&
    typeof r.exported_at === 'string' &&
    typeof r.grocy_available === 'boolean' &&
    typeof r.source_document_hash === 'string' &&
    HEX64_RE.test(r.source_document_hash) &&
    typeof r.preview_fingerprint === 'string' &&
    HEX64_RE.test(r.preview_fingerprint) &&
    Array.isArray(r.warnings) &&
    r.warnings.every(w => typeof w === 'string') &&
    Array.isArray(r.verified_products) &&
    r.verified_products.every(isProductMatchCandidate) &&
    Array.isArray(r.lists) &&
    r.lists.every(isImportPreviewList)
  )
}

function isSavedListImportResult(value: unknown): value is SavedListImportResult {
  if (!value || typeof value !== 'object') return false
  const r = value as Record<string, unknown>
  return (
    Array.isArray(r.created_lists) &&
    r.created_lists.every(isSavedListSummary) &&
    isNonNegativeSafeInt(r.skipped_list_count) &&
    isNonNegativeSafeInt(r.skipped_item_count)
  )
}

export async function exportSavedLists(
  listIds?: string[],
  signal?: AbortSignal,
): Promise<{ document: SavedListExportDocument; filename: string }> {
  let query = ''
  if (listIds !== undefined) {
    const uniqueIds = [...new Set(listIds.map(id => id.toLowerCase()))]
    if (uniqueIds.length === 0 || uniqueIds.length > MAX_EXPORT_LISTS || !uniqueIds.every(isUuid)) {
      throw new SavedListError('Select valid saved lists to export.', 'validation', false)
    }
    const params = new URLSearchParams()
    for (const id of uniqueIds) params.append('list_ids', id)
    query = `?${params.toString()}`
  }

  let response: Response
  try {
    response = await fetch(`/api/saved-lists/export${query}`, {
      signal,
      headers: { Accept: 'application/json' },
    })
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error
    throw new SavedListError('Saved lists could not be exported right now. Try again.', 'uncertain', false)
  }
  if (!response.ok) return mapError(response, false)
  const data = await response.json().catch(() => null)
  if (!isSavedListExportDocument(data)) {
    throw new SavedListError('Export returned an unexpected format.', 'uncertain', false)
  }
  const disposition = response.headers.get('Content-Disposition') ?? ''
  const match = /filename="([a-zA-Z0-9._-]+)"/.exec(disposition)
  const fallbackStamp = data.exported_at.replace(/[-:]/g, '').split('.')[0].replace(/Z$/, '')
  const filename = match ? match[1] : `pantrybox-saved-lists-${fallbackStamp}Z.json`
  return { document: data, filename }
}

export function previewSavedListImport(
  rawJsonText: string,
  signal?: AbortSignal,
  verifyProductIds?: number[],
): Promise<SavedListImportPreview> {
  const bytes = new TextEncoder().encode(rawJsonText).length
  if (bytes === 0) {
    throw new SavedListError('Choose a non-empty JSON export file.', 'validation', false)
  }
  if (bytes > MAX_IMPORT_BYTES) {
    throw new SavedListError('This import file exceeds the 512 KiB size limit.', 'payload_too_large', false)
  }
  let query = ''
  if (verifyProductIds && verifyProductIds.length > 0) {
    const unique = [...new Set(verifyProductIds)].filter(isPositiveSafeInt)
    if (unique.length > 0) {
      const params = new URLSearchParams()
      for (const pid of unique) params.append('verify_product_ids', String(pid))
      query = `?${params.toString()}`
    }
  }
  return sendRequest(
    `/import/preview${query}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: rawJsonText,
      signal,
    },
    false,
    isSavedListImportPreview,
  )
}

export function confirmSavedListImport(
  plan: SavedListImportConfirmRequest,
): Promise<SavedListImportResult> {
  if (
    !HEX64_RE.test(plan.source_document_hash) ||
    !HEX64_RE.test(plan.preview_fingerprint) ||
    plan.lists.length === 0
  ) {
    throw new SavedListError('Preview the import file before confirming.', 'validation', false)
  }
  const body = JSON.stringify(plan)
  if (new TextEncoder().encode(body).length > MAX_CONFIRM_BYTES) {
    throw new SavedListError(
      'This import confirmation exceeds the 512 KiB size limit.',
      'payload_too_large',
      false,
    )
  }
  return sendRequest(
    '/import/confirm',
    {
      method: 'POST',
      body,
    },
    true,
    isSavedListImportResult,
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
