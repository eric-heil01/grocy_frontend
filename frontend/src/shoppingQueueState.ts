import { isCookingRoute } from './cookingSession.ts'
import type { Assessment, Requirement } from './useRequirements'
import { ingredientReviewId, validAmount } from './workflows.ts'

/**
 * A reviewed shopping queue is tab-local input. It never stores approval to
 * write: every addition needs its own explicit confirmation. A `pending`
 * checkpoint is saved before each write and only an explicit, compared
 * resolution clears an unconfirmed one.
 */
export type QueueStatus = 'pending' | 'changed' | 'failed' | 'completed'
export interface QueueResult { listId: number; listName: string; amount: number; note: string }
export interface QueueItem {
  productId: number
  name: string
  /** Validated stock unit from the requirements assessment. */
  unitId: number
  unitName: string | null
  /** Exact shortage text and its numeric suggestion in stock units. */
  shortage: string
  measurementVersion?: string
  suggested: number
  amount: string
  note: string
  status: QueueStatus
  message: string
  result: QueueResult | null
}
export type PendingOutcome = 'sending' | 'unconfirmed' | 'reload-failed'
export interface PendingWrite {
  productId: number
  name: string
  unitName: string | null
  listId: number
  listName: string
  amount: number
  note: string
  outcome: PendingOutcome
}
export interface ShoppingQueue {
  token: string
  recipeId: number
  /** Ingredient review or cooking route that opened the queue. */
  origin: string
  servings: string | null
  /** Serving input from a later reopening, awaiting the user's decision. */
  incoming: { servings: string | null } | null
  step: 'select' | 'review'
  /** Null until the user changes the suggested selection. */
  selected: number[] | null
  listId: number | null
  items: QueueItem[]
  pending: PendingWrite | null
}

export interface Candidate {
  productId: number
  name: string
  unitId: number
  unitName: string | null
  shortage: string
  suggested: number
  row: Requirement
}
export interface ManualRow { key: string; productId: number | null; unitId: number | null; unitName: string | null; name: string; reason: string }

const TOKEN = /^[a-f0-9]{32}$/
const isId = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) > 0
const isText = (value: unknown, max: number): value is string => typeof value === 'string' && value.length <= max

export function queueRoute(recipeId: number, token: string) {
  return `#recipes/${recipeId}/shop/${token}`
}

/** The recipe an origin route belongs to, or null when it cannot open a queue. */
export function originRecipeId(origin: string): number | null {
  const review = ingredientReviewId(origin)
  if (review) return review
  if (!isCookingRoute(origin)) return null
  return Number(/^#recipes\/(\d+)\//.exec(origin)![1])
}

export function parseAmount(text: string): number | null {
  if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(text.trim())) return null
  const value = Number(text)
  return validAmount(value) ? value : null
}

function freshQueue(token: string, recipeId: number, origin: string, servings: string | null, listId: number | null = null,
  items: QueueItem[] = []): ShoppingQueue {
  return { token, recipeId, origin, servings, incoming: null, step: 'select', selected: null, listId, items, pending: null }
}

export function hasProgress(queue: ShoppingQueue) {
  return queue.items.length > 0 || queue.pending !== null || queue.selected !== null
}

/** Resume a queue for the same origin; never discard progress without asking. */
export function openQueue(previous: ShoppingQueue | undefined, token: string, recipeId: number, origin: string,
  servings: string | null): ShoppingQueue {
  if (!previous || previous.origin !== origin || previous.recipeId !== recipeId) return freshQueue(token, recipeId, origin, servings)
  if (previous.servings === servings) return previous.incoming ? { ...previous, incoming: null } : previous
  if (!hasProgress(previous)) return { ...previous, servings, incoming: null }
  return { ...previous, incoming: { servings } }
}

/** Start over for the newer serving count. Confirmed additions stay recorded. */
export function acceptIncoming(queue: ShoppingQueue): ShoppingQueue {
  if (!queue.incoming || queue.pending) return queue
  return freshQueue(queue.token, queue.recipeId, queue.origin, queue.incoming.servings, queue.listId,
    queue.items.filter(item => item.status === 'completed'))
}

/** Only exact, stock-unit shortages for identified products are queueable. */
export function classify(data: Assessment) {
  const eligible: Candidate[] = []
  const manual: ManualRow[] = data.included_recipes.map((child, index) => ({
    key: 'included-' + index, productId: null, unitId: null, unitName: null, name: child.name,
    reason: 'Included recipe. Its ingredients are not calculated here.',
  }))
  let enough = 0
  for (const row of data.ingredients) {
    const key = String(row.positions[0]?.id ?? row.product_name)
    if (row.state === 'enough') { enough++; continue }
    const facts = { key, productId: row.product_id, unitId: row.unit_id, unitName: row.unit_name, name: row.product_name }
    if (row.state === 'manual') {
      manual.push({ ...facts, reason: row.reason ?? 'This ingredient needs manual review.' })
      continue
    }
    if (!isId(row.product_id) || !isId(row.unit_id) || row.shortage === null) {
      manual.push({ ...facts, reason: 'The product or its stock unit could not be identified.' })
      continue
    }
    if (!validAmount(row.suggested_amount)) {
      manual.push({ ...facts,
        reason: `Missing ${row.shortage} ${row.unit_name ?? ''}`.trim() + '. This exact amount cannot be entered as a grocery quantity.' })
      continue
    }
    eligible.push({ productId: row.product_id, name: row.product_name, unitId: row.unit_id, unitName: row.unit_name,
      shortage: row.shortage, suggested: row.suggested_amount, row })
  }
  return { eligible, manual, enough }
}

/** Products already on a list or already added by this queue are left for the user to choose. */
export function defaultSelection(eligible: Candidate[], items: QueueItem[]) {
  return eligible.filter(c => c.row.shopping_entries === 0 && !items.some(i => i.productId === c.productId)).map(c => c.productId)
}

/** Rebuild reviewed items, keeping edits and every confirmed addition. */
export function buildItems(queue: ShoppingQueue, eligible: Candidate[], selected: number[]): ShoppingQueue {
  const completed = queue.items.filter(item => item.status === 'completed')
  const added = eligible.filter(c => selected.includes(c.productId) && !completed.some(i => i.productId === c.productId))
    .map(c => queue.items.find(i => i.productId === c.productId) ?? {
      productId: c.productId, name: c.name, unitId: c.unitId, unitName: c.unitName, shortage: c.shortage,
      ...(c.row.measurement_version && { measurementVersion: c.row.measurement_version }),
      suggested: c.suggested, amount: String(c.suggested), note: '', status: 'pending' as const, message: '', result: null,
    })
  return { ...queue, selected, step: 'review', items: [...completed, ...added] }
}

export function markItem(queue: ShoppingQueue, productId: number, change: Partial<QueueItem>): ShoppingQueue {
  return { ...queue, items: queue.items.map(item => item.productId === productId ? { ...item, ...change } : item) }
}

/** After a fresh read, offer a changed product again only with its current stock unit and a reset amount. */
export function reconcileChanged(queue: ShoppingQueue, eligible: Candidate[]): ShoppingQueue {
  let changed = false
  const items = queue.items.map(item => {
    if (item.status !== 'changed') return item
    const now = eligible.find(c => c.productId === item.productId)
    if (!now) {
      const message = 'It is no longer eligible for the queue. Review it manually or remove it.'
      if (item.message === message) return item
      changed = true
      return { ...item, message }
    }
    changed = true
    return { ...item, measurementVersion: now.row.measurement_version ?? undefined, name: now.name, unitId: now.unitId, unitName: now.unitName, shortage: now.shortage, suggested: now.suggested,
      amount: String(now.suggested), status: 'pending' as const, message: 'Refreshed after a product change. Review the quantity before adding.' }
  })
  return changed ? { ...queue, items } : queue
}

export function nextPending(items: QueueItem[], afterId: number): QueueItem | null {
  const index = items.findIndex(item => item.productId === afterId)
  const ordered = [...items.slice(index + 1), ...items.slice(0, Math.max(index, 0))]
  return ordered.find(item => item.status !== 'completed' && item.productId !== afterId) ?? null
}

function restoreItem(value: unknown): QueueItem | null {
  if (!value || typeof value !== 'object') return null
  const v = value as Record<string, unknown>
  const statuses: QueueStatus[] = ['pending', 'changed', 'failed', 'completed']
  if (v.measurementVersion !== undefined && (typeof v.measurementVersion !== 'string' || !/^[0-9a-f]{64}$/.test(v.measurementVersion))) return null
  if (!isId(v.productId) || !isText(v.name, 300) || !isId(v.unitId) || (v.unitName !== null && !isText(v.unitName, 300)) ||
      !isText(v.shortage, 200) || !validAmount(v.suggested) || !isText(v.amount, 40) || !isText(v.note, 2000) ||
      !statuses.includes(v.status as QueueStatus) || !isText(v.message, 500)) return null
  let result: QueueResult | null = null
  if (v.result !== null) {
    const r = v.result as Record<string, unknown> | undefined
    if (!r || !isId(r.listId) || !isText(r.listName, 300) || !validAmount(r.amount) || !isText(r.note, 2000)) return null
    result = { listId: r.listId, listName: r.listName, amount: r.amount, note: r.note }
  }
  if ((v.status === 'completed') !== (result !== null)) return null
  return { productId: v.productId, name: v.name, unitId: v.unitId, unitName: v.unitName as string | null, shortage: v.shortage,
    ...(typeof v.measurementVersion === 'string' && { measurementVersion: v.measurementVersion }),
    suggested: v.suggested, amount: v.amount, note: v.note, status: v.status as QueueStatus, message: v.message, result }
}

function restorePending(value: unknown): PendingWrite | null | undefined {
  if (value === null) return null
  if (!value || typeof value !== 'object') return undefined
  const p = value as Record<string, unknown>
  const outcomes: PendingOutcome[] = ['sending', 'unconfirmed', 'reload-failed']
  if (!isId(p.productId) || !isText(p.name, 300) || (p.unitName !== null && !isText(p.unitName, 300)) || !isId(p.listId) ||
      !isText(p.listName, 300) || !validAmount(p.amount) || !isText(p.note, 2000) || !outcomes.includes(p.outcome as PendingOutcome)) return undefined
  return { productId: p.productId, name: p.name, unitName: p.unitName as string | null, listId: p.listId, listName: p.listName,
    amount: p.amount, note: p.note, outcome: p.outcome as PendingOutcome }
}

/** Restore only well-formed queues bound to their own token, recipe and origin. */
export function restoreQueues(value: unknown): Record<string, ShoppingQueue> {
  const result: Record<string, ShoppingQueue> = {}
  if (!value || typeof value !== 'object') return result
  for (const [token, input] of Object.entries(value)) {
    if (!TOKEN.test(token) || !input || typeof input !== 'object') continue
    const q = input as Record<string, unknown>
    const servings = q.servings
    const incoming = q.incoming as { servings?: unknown } | null | undefined
    const pending = restorePending(q.pending)
    const items = Array.isArray(q.items) ? q.items.map(restoreItem) : null
    if (q.token !== token || !isId(q.recipeId) || typeof q.origin !== 'string' || originRecipeId(q.origin) !== q.recipeId ||
        (servings !== null && !isText(servings, 80)) || (q.step !== 'select' && q.step !== 'review') ||
        (q.listId !== null && !isId(q.listId)) || pending === undefined || !items || items.some(item => item === null) ||
        new Set(items.map(item => item!.productId)).size !== items.length ||
        (q.selected !== null && (!Array.isArray(q.selected) || !q.selected.every(isId))) ||
        (incoming !== null && (!incoming || typeof incoming !== 'object' || (incoming.servings !== null && !isText(incoming.servings, 80))))) continue
    result[token] = { token, recipeId: q.recipeId, origin: q.origin, servings: servings as string | null,
      incoming: incoming ? { servings: incoming.servings as string | null } : null, step: q.step,
      selected: q.selected as number[] | null, listId: q.listId as number | null, items: items as QueueItem[], pending }
  }
  return result
}
