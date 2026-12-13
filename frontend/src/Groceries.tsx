import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { FormEvent, RefObject } from 'react'
import { addGroceryItem, getGroceryEntries, getGroceryLists, getProductDetails, removeGroceryItem, updateGroceryItem } from './api'
import type { GroceryCreate, GroceryEntries, GroceryItem, GroceryLists, ProductOption } from './api'
import './Groceries.css'
import Icon from './Icon'
import { Badge, CollapsibleSection, EmptyState, Fab, QuantityStepper, SearchField, Toast } from './components/ui'
import { usePreferences } from './theme/usePreferences'
import ProductPicker from './ProductPicker'
import StockMeasurementInput, { useStockMeasurement } from './StockMeasurementInput'
import { restoreStockMeasurement } from './stockMeasurementDraft'
import type { StockMeasurementDraft } from './stockMeasurementDraft'
import useUnsavedChanges from './useUnsavedChanges'
import { asProduct, asString, clearSessionDraft, readSessionDraft, saveSessionDraftNow, useSessionDraft } from './sessionDraft'
import type { GroceryHandoff, WorkflowOrigin } from './workflows'
import { ingredientReviewId, restoreRecipeSuggestion, shoppingQueueId, validAmount } from './workflows'

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : 'Unable to complete the request. Please refresh the list.'
}

type Mutation = (operation: () => Promise<unknown>, message: string, afterSave?: () => void) => Promise<void>
type GroceryDraft = {
  mode: 'product' | 'text'
  query: string
  product: ProductOption | null
  amount: string
  note: string
  measurement: StockMeasurementDraft | null
}
function normalizeDrafts(value: unknown): Record<number, GroceryDraft> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const result: Record<number, GroceryDraft> = {}
  for (const [key, input] of Object.entries(value)) {
    if (!Number.isSafeInteger(Number(key)) || Number(key) <= 0 || !input || typeof input !== 'object') continue
    const draft = input as Record<string, unknown>
    result[Number(key)] = {
      mode: draft.mode === 'text' ? 'text' : 'product',
      query: asString(draft.query).slice(0, 100), product: asProduct(draft.product),
      amount: asString(draft.amount, '1'), note: asString(draft.note).slice(0, 2000),
      measurement: restoreStockMeasurement(draft.measurement),
    }
  }
  return result
}

type AddItemProps = {
  listName: string
  productRevision: number
  measurementRevision: string
  onProductCreated: () => void
  initialDraft?: GroceryDraft
  onDraftChange: (draft: GroceryDraft) => void
  onProductBusy: (busy: boolean) => void
  disabled: boolean
  searchInputRef: RefObject<HTMLInputElement | null>
  sectionRef: RefObject<HTMLElement | null>
  onAdd: (entry: GroceryCreate, reset: () => void) => Promise<void>
}

function AddItem({
  listName,
  disabled,
  onAdd,
  onProductBusy,
  initialDraft,
  onDraftChange,
  productRevision,
  measurementRevision,
  onProductCreated,
  searchInputRef,
  sectionRef,
}: AddItemProps) {
  const [mode, setMode] = useState<'product' | 'text'>(initialDraft?.mode ?? 'product')
  const [query, setQuery] = useState(initialDraft?.query ?? '')
  const [product, setProduct] = useState<ProductOption | null>(initialDraft?.product ?? null)
  const [amount, setAmount] = useState(initialDraft?.amount ?? '1')
  const [note, setNote] = useState(initialDraft?.note ?? '')
  const [measurementDraft, setMeasurementDraft] = useState<StockMeasurementDraft | null>(
    initialDraft?.measurement ?? null,
  )
  const measurement = useStockMeasurement(
    mode === 'product' ? product : null,
    mode === 'product' ? measurementDraft : null,
    amount,
    true,
    measurementRevision,
  )

  useEffect(() => {
    onDraftChange({ mode, query, product, amount, note, measurement: measurementDraft })
  }, [mode, query, product, amount, note, measurementDraft, onDraftChange])

  const addButton = useRef<HTMLButtonElement>(null)
  useUnsavedChanges(Boolean(query || note || amount !== '1' || measurementDraft))
  const focusAfterSave = useRef(false)

  useEffect(() => {
    if (!disabled && focusAfterSave.current) {
      searchInputRef.current?.focus()
      focusAfterSave.current = false
    }
  }, [disabled, searchInputRef])

  function reset() {
    setQuery('')
    setProduct(null)
    setNote('')
    setAmount('1')
    setMeasurementDraft(null)
    focusAfterSave.current = true
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (disabled || (mode === 'product' && (!product || !measurement.ready))) return
    const canonical = mode === 'product' && measurementDraft ? Number(measurement.stockAmount) : Number(amount)
    if (!Number.isFinite(canonical) || canonical <= 0) return
    await onAdd({
      product_id: mode === 'product' ? product!.id : null,
      amount: canonical,
      note: note.trim(),
      ...(mode === 'product' && product?.unit_id ? { expected_unit_id: product.unit_id } : {}),
      ...(mode === 'product' && measurement.evidence ? { measurement: measurement.evidence } : {}),
    }, reset)
  }

  return (
    <section ref={sectionRef} className="panel add-item" aria-labelledby="add-heading">
      <div className="panel-bar">
        <h2 id="add-heading">Add an item</h2>
        <span>{listName}</span>
      </div>
      <div className="panel-body">
        <form onSubmit={submit}>
          <fieldset disabled={disabled}>
            <legend className="sr-only">New shopping item</legend>
            <div className="seg-box entry-mode" role="group" aria-label="Item type">
              <button type="button" aria-pressed={mode === 'product'} onClick={() => setMode('product')}>
                Pantry food
              </button>
              <button
                type="button"
                aria-pressed={mode === 'text'}
                onClick={() => {
                  setMode('text')
                  setMeasurementDraft(null)
                }}
              >
                Quick note
              </button>
            </div>
            {mode === 'product' && (
              <ProductPicker
                query={query}
                product={product}
                onChange={(text, selectedProduct) => {
                  setQuery(text)
                  if (selectedProduct?.id !== product?.id) setMeasurementDraft(null)
                  setProduct(selectedProduct)
                }}
                disabled={disabled}
                revision={productRevision}
                onCreated={onProductCreated}
                onBusy={onProductBusy}
                inputRef={searchInputRef}
                onAfterCreate={() => addButton.current?.focus()}
              />
            )}
            {mode === 'product' && product && (
              <StockMeasurementInput
                product={product}
                draft={measurementDraft}
                label="Measurement"
                measurement={measurement}
                onSelect={next => setMeasurementDraft(next)}
              />
            )}
            <div className="add-fields">
              <QuantityStepper
                label="Quantity"
                unitHint={
                  product && mode === 'product'
                    ? `in ${measurement.selected?.name ?? product.unit_name ?? 'stock units'}`
                    : undefined
                }
                value={amount}
                onChange={setAmount}
                disabled={disabled}
              />
              <label>
                <span>{mode === 'text' ? 'Item name / note' : 'Note (optional)'}</span>
                <input
                  value={note}
                  maxLength={2000}
                  required={mode === 'text'}
                  placeholder={mode === 'text' ? 'e.g. Bakery sourdough' : 'e.g. Whole milk'}
                  onChange={event => setNote(event.target.value)}
                />
              </label>
            </div>
            {mode === 'product' && query.trim() && !product && (
              <p className="muted add-hint">Pick a food from the results above, or add a new food.</p>
            )}
            <button
              ref={addButton}
              className="primary add-submit"
              disabled={mode === 'product' ? !product || !product.unit_id || !measurement.ready : !note.trim()}
              type="submit"
            >
              <Icon name="plus" />
              <span>Add to list</span>
            </button>
          </fieldset>
        </form>
      </div>
    </section>
  )
}

function ItemRow({
  item,
  disabled,
  mutate,
  onToggleDone,
  onPutAway,
}: {
  item: GroceryItem
  disabled: boolean
  mutate: Mutation
  onToggleDone: (item: GroceryItem, nextDone: boolean) => void
  onPutAway?: (product: ProductOption, amount: number) => void
}) {
  const editKey = `groceries.edit.${item.list_id}.${item.id}`
  const restoredInput = useMemo(() => {
    const restored = readSessionDraft(editKey)
    return restored && typeof restored === 'object' ? restored as Record<string, unknown> : null
  }, [editKey])
  const [editing, setEditing] = useState(restoredInput?.editing === true)
  const [amount, setAmount] = useState(asString(restoredInput?.amount, String(item.amount ?? 1)))
  const [note, setNote] = useState(asString(restoredInput?.note, item.note ?? ''))
  const [removing, setRemoving] = useState(false)
  useEffect(() => {
    if (editing) saveSessionDraftNow(editKey, { editing: true, amount, note })
    else clearSessionDraft(editKey)
  }, [editing, amount, note, editKey])
  useUnsavedChanges(editing && (amount !== String(item.amount ?? 1) || note !== (item.note ?? '')))

  const canPutAway = Boolean(item.done && item.product_id && item.unit_id && onPutAway)

  return (
    <li className={`grocery-row${item.done ? ' is-complete' : ''}`}>
      <div className="grocery-row-main">
        <label className="completion">
          <input
            type="checkbox"
            checked={item.done}
            disabled={disabled}
            aria-label={`Mark ${item.name} ${item.done ? 'incomplete' : 'complete'}`}
            onChange={event => onToggleDone(item, event.target.checked)}
          />
        </label>
        <div className="grocery-description">
          <div className="grocery-title-line">
            <strong>{item.name}</strong>
            <span className="mono-qty grocery-qty">
              {item.display_amount && item.display_unit_name ? (
                <>
                  {item.display_amount} {item.display_unit_name}{' '}
                  <span className="muted">
                    ({item.amount} {item.unit_name})
                  </span>
                </>
              ) : (
                <>
                  {item.amount ?? 'Quantity unavailable'}{' '}
                  {item.unit_name ?? (item.product_id ? '(measurement unavailable)' : '')}
                </>
              )}
            </span>
          </div>
          {item.note && item.note !== item.name && <small>{item.note}</small>}
          {!item.product_id && <small className="grocery-note-tag">Quick note</small>}
        </div>
        <button
          type="button"
          className="btn-sm"
          disabled={disabled}
          aria-expanded={editing}
          aria-controls={`edit-${item.id}`}
          onClick={() => {
            setAmount(String(item.amount ?? 1))
            setNote(item.note ?? '')
            setEditing(!editing)
            setRemoving(false)
          }}
        >
          Edit<span className="sr-only"> {item.name}</span>
        </button>
      </div>

      {canPutAway && !editing && (
        <div className="putaway-strip">
          <span>
            <strong>Putting groceries away?</strong> Review adding {item.amount ?? 1} {item.unit_name} of {item.name} to Pantry.
          </span>
          <button
            type="button"
            className="btn-sm btn-soft"
            disabled={disabled}
            onClick={() =>
              onPutAway!(
                { id: item.product_id!, name: item.name, unit_id: item.unit_id, unit_name: item.unit_name },
                item.amount ?? 1
              )
            }
          >
            Put away →
          </button>
        </div>
      )}

      {editing && (
        <form
          id={`edit-${item.id}`}
          className="edit-item"
          onSubmit={event => {
            event.preventDefault()
            const changes: { amount?: number; note?: string } = {}
            if (Number(amount) !== item.amount) changes.amount = Number(amount)
            if (note.trim() !== (item.note ?? '')) changes.note = note.trim()
            if (Object.keys(changes).length === 0) {
              setEditing(false)
              return
            }
            void mutate(() => updateGroceryItem(item.list_id, item.id, changes), 'Item updated.', () => {
              setEditing(false)
              clearSessionDraft(editKey)
            })
          }}
        >
          <fieldset disabled={disabled}>
            <legend>Edit {item.name}</legend>
            <div className="add-fields">
              <QuantityStepper
                label="Quantity"
                unitHint={item.unit_name ? `(${item.unit_name})` : '(stock units)'}
                value={amount}
                onChange={setAmount}
                disabled={disabled}
              />
              <label>
                <span>{item.product_id ? 'Note' : 'Item name / note'}</span>
                <input
                  maxLength={2000}
                  required={!item.product_id}
                  value={note}
                  onChange={event => setNote(event.target.value)}
                />
              </label>
            </div>
            <div className="edit-actions">
              <button className="primary btn-sm" type="submit">
                Save changes
              </button>
              <button type="button" className="btn-sm" onClick={() => { setEditing(false); clearSessionDraft(editKey) }}>
                Cancel
              </button>
              <button className="remove btn-sm" type="button" onClick={() => setRemoving(true)}>
                Remove item
              </button>
            </div>
            {removing && (
              <div className="remove-confirm">
                <p>Remove {item.name} from this list?</p>
                <div className="edit-actions">
                  <button
                    className="remove btn-sm"
                    type="button"
                    onClick={() => {
                      void mutate(() => removeGroceryItem(item.list_id, item.id), 'Item removed.', () => clearSessionDraft(editKey))
                    }}
                  >
                    Yes, remove
                  </button>
                  <button type="button" className="btn-sm" onClick={() => setRemoving(false)}>
                    Keep item
                  </button>
                </div>
              </div>
            )}
          </fieldset>
        </form>
      )}
    </li>
  )
}

export default function Groceries({
  productRevision,
  onProductCreated,
  onPutAway,
  prefill,
  onPrefillHandled,
  onReturn,
  listRevision = 0,
}: {
  productRevision: number
  onProductCreated: () => void
  onPutAway?: (product: ProductOption, amount: number) => void
  prefill?: GroceryHandoff | null
  onPrefillHandled?: () => void
  onReturn?: (origin: WorkflowOrigin) => void
  /** Changes when another screen may have changed shopping entries. */
  listRevision?: number
}) {
  const [drafts, setDrafts] = useSessionDraft<Record<number, GroceryDraft>>('groceries.items', {}, normalizeDrafts)
  useUnsavedChanges(Object.values(drafts).some(draft => Boolean(draft.query || draft.note || draft.amount !== '1' || draft.measurement)))
  const [productBusy, setProductBusy] = useState(false)
  const [catalog, setCatalog] = useState<GroceryLists | null>(null)
  const [selected, setSelected] = useSessionDraft<number | null>('groceries.list', null, value => Number.isSafeInteger(value) && Number(value) > 0 ? Number(value) : null)
  const [pendingPrefill, setPendingPrefill] = useSessionDraft<GroceryHandoff | null>('groceries.incoming', null, restoreRecipeSuggestion)
  const [activeHandoff, setActiveHandoff] = useSessionDraft<GroceryHandoff | null>('groceries.suggestion', null, restoreRecipeSuggestion)
  const [returnOrigin, setReturnOrigin] = useSessionDraft<WorkflowOrigin | null>('groceries.return', null, value =>
    typeof value === 'string' && (['#', '#groceries', '#products', '#inventory'].includes(value) || ingredientReviewId(value) || shoppingQueueId(value))
      ? value as WorkflowOrigin : null)
  const { setSectionExpanded } = usePreferences()
  const [draftEpoch, setDraftEpoch] = useState(0)
  const [listFilter, setListFilter] = useState('')
  const [undoAction, setUndoAction] = useState<{ listId: number; itemId: number; name: string; previousDone: boolean } | null>(null)
  const lastPrefillId = useRef<number | null>(null)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const addSectionRef = useRef<HTMLElement>(null)

  const cacheDraft = useCallback(
    (draft: GroceryDraft) => {
      if (selected !== null) setDrafts(previous => ({ ...previous, [selected]: draft }))
    },
    [selected, setDrafts]
  )

  const [entries, setEntries] = useState<GroceryEntries | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const mutationLock = useRef(false)
  const [needsRefresh, setNeedsRefresh] = useSessionDraft('groceries.recovery', false, value => value === true)
  const explicitRefresh = useRef(false)
  const [error, setError] = useState('')
  const [status, setStatus] = useState('')
  const [reload, setReload] = useState(0)
  const [catalogAttempt, setCatalogAttempt] = useState(0)

  const selectedProductId = selected === null ? null : drafts[selected]?.product?.id ?? null
  useEffect(() => {
    if (selected === null || selectedProductId === null) return
    const controller = new AbortController()
    getProductDetails(selectedProductId, controller.signal)
      .then(current => {
        setDrafts(previous => {
          const original = previous[selected]
          if (original?.product?.id !== selectedProductId) return previous
          if (current.unit_id !== original.product.unit_id) return previous
          const updated = current.active && current.unit_id
            ? { id: current.id, name: current.name, unit_id: current.unit_id, unit_name: current.unit_name }
            : null
          if (updated && original.product.name === updated.name && original.product.unit_id === updated.unit_id && original.product.unit_name === updated.unit_name) return previous
          return { ...previous, [selected]: { ...original, query: updated?.name ?? original.query, product: updated } }
        })
      })
      .catch(() => {
        if (!controller.signal.aborted) setStatus('Check this food selection before adding. Details could not be verified.')
      })
    return () => controller.abort()
  }, [selected, selectedProductId, setDrafts])

  useEffect(() => {
    const controller = new AbortController()
    getGroceryLists(controller.signal)
      .then(result => {
        setCatalog(result)
        setSelected(previous => result.lists.some(list => list.id === previous) ? previous : result.default_list_id ?? result.lists[0]?.id ?? null)
        if (result.lists.length === 0) setLoading(false)
      })
      .catch(err => {
        if (!controller.signal.aborted) {
          setError(errorMessage(err))
          setLoading(false)
        }
      })
    return () => controller.abort()
  }, [catalogAttempt, setSelected])

  const applyPrefill = useCallback((next: GroceryHandoff) => {
    if (selected === null) return
    const amount = validAmount(next.suggestedAmount) ? String(next.suggestedAmount) : ''
    setDrafts(previous => ({ ...previous, [selected]: { mode: 'product', query: next.product.name, product: next.product, amount, note: '', measurement: null } }))
    setDraftEpoch(n => n + 1)
    setPendingPrefill(null)
    setActiveHandoff(next)
    setReturnOrigin(next.origin)
    setStatus(validAmount(next.suggestedAmount)
      ? `${next.suggestedAmount} missing. Review this amount and your shopping list before adding ${next.product.name}.`
      : `Choose how much ${next.product.name} to buy, then review the shopping list before adding.`)
    requestAnimationFrame(() => searchInputRef.current?.focus())
  }, [selected, setDrafts, setReturnOrigin, setActiveHandoff, setPendingPrefill])

  useEffect(() => {
    if (!prefill || selected === null || busy || prefill.requestId === lastPrefillId.current) return
    const timer = setTimeout(() => {
      if (prefill.requestId === lastPrefillId.current) return
      lastPrefillId.current = prefill.requestId
      setReturnOrigin(prefill.origin)
      setActiveHandoff(null)
      if (ingredientReviewId(prefill.origin) || shoppingQueueId(prefill.origin)) {
        setLoading(true)
        setEntries(null)
        setReload(n => n + 1)
      }
      const existing = drafts[selected]
      const dirty = Boolean(existing && (existing.mode === 'text' || existing.query || existing.product || existing.note || existing.amount !== '1' || existing.measurement))
      if (dirty || needsRefresh) setPendingPrefill(prefill)
      else applyPrefill(prefill)
      onPrefillHandled?.()
    }, 0)
    return () => clearTimeout(timer)
  }, [prefill, selected, busy, needsRefresh, drafts, onPrefillHandled, applyPrefill, setReturnOrigin, setActiveHandoff, setPendingPrefill])

  useEffect(() => {
    if (selected === null) return
    const controller = new AbortController()
    getGroceryEntries(selected, controller.signal)
      .then(result => {
        if (controller.signal.aborted) return
        setEntries(result)
        if (explicitRefresh.current) {
          setNeedsRefresh(false)
          explicitRefresh.current = false
        }
      })
      .catch(err => {
        if (!controller.signal.aborted) {
          setError(errorMessage(err))
          setEntries(null)
          setNeedsRefresh(true)
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [selected, reload, setNeedsRefresh])

  const seenListRevision = useRef(listRevision)
  useEffect(() => {
    if (listRevision === seenListRevision.current || mutationLock.current) return
    seenListRevision.current = listRevision
    setReload(n => n + 1)
  }, [listRevision])

  function refresh() {
    if (mutationLock.current) return
    explicitRefresh.current = true
    setLoading(true)
    setError('')
    setEntries(null)
    setStatus('')
    setUndoAction(null)
    if (!catalog || !entries) {
      setCatalog(null)
      setCatalogAttempt(n => n + 1)
    }
    if (selected !== null) setReload(n => n + 1)
  }

  const mutate: Mutation = async (operation, message, afterSave) => {
    if (mutationLock.current || selected === null || needsRefresh || loading || productBusy) return
    mutationLock.current = true
    saveSessionDraftNow('groceries.recovery', true)
    setNeedsRefresh(true)
    setBusy(true)
    setError('')
    setStatus('')
    setUndoAction(null)
    let saved = false
    try {
      await operation()
      saved = true
      afterSave?.()
      const result = await getGroceryEntries(selected)
      setEntries(result)
      setNeedsRefresh(false)
      setStatus(message)
    } catch (err) {
      setNeedsRefresh(true)
      setEntries(null)
      setError(
        saved
          ? 'Your change was saved, but the list could not be reloaded. Refresh to see the current items.'
          : `${errorMessage(err)} Refresh before trying the change again.`
      )
    } finally {
      mutationLock.current = false
      setBusy(false)
    }
  }

  function toggleItemDone(item: GroceryItem, nextDone: boolean) {
    const previousDone = item.done
    void mutate(
      () => updateGroceryItem(item.list_id, item.id, { done: nextDone }),
      nextDone ? `Checked off ${item.name}.` : `Moved ${item.name} back to your list.`,
      () => {
        setUndoAction({ listId: item.list_id, itemId: item.id, name: item.name, previousDone })
        if (nextDone) setSectionExpanded('shopping.completed', true)
      },
    )
  }

  function focusAddForm() {
    addSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    searchInputRef.current?.focus()
  }

  const filterLower = listFilter.trim().toLocaleLowerCase()
  const matchesFilter = (item: GroceryItem) => {
    if (!filterLower) return true
    return (
      item.name.toLocaleLowerCase().includes(filterLower) ||
      (item.note ?? '').toLocaleLowerCase().includes(filterLower)
    )
  }

  const remainingItems = entries ? entries.items.filter(item => !item.done) : []
  const completedItems = entries ? entries.items.filter(item => item.done) : []
  const visibleRemaining = remainingItems.filter(matchesFilter)
  const visibleCompleted = completedItems.filter(matchesFilter)
  const remainingCatalog = visibleRemaining.filter(item => item.product_id !== null)
  const remainingNotes = visibleRemaining.filter(item => item.product_id === null)
  const splitRemainingGroups = remainingCatalog.length > 0 && remainingNotes.length > 0

  const existingProduct = remainingItems.filter(item => item.product_id === selectedProductId && selectedProductId !== null)
  const progressPct = entries && entries.total_items > 0
    ? Math.round((completedItems.length / entries.total_items) * 100)
    : 0

  return (
    <main tabIndex={-1} className="grocery-page">
      <div className="header-strip">
        <div className="header-strip-text">
          <p className="mono-meta">
            {entries
              ? `${entries.name} · ${entries.remaining_items} left to buy`
              : 'Shopping'}
          </p>
          <h1 tabIndex={-1}>Shopping list</h1>
        </div>
        <div className="header-strip-actions">
          {catalog && catalog.lists.length > 0 && (
            <label className="list-selector">
              <span className="sr-only">Shopping list</span>
              <select
                aria-label="Shopping list"
                value={selected ?? ''}
                disabled={busy || productBusy || needsRefresh}
                onChange={event => {
                  if (activeHandoff) {
                    setPendingPrefill(activeHandoff)
                    setActiveHandoff(null)
                  }
                  setSelected(Number(event.target.value))
                  setEntries(null)
                  setLoading(true)
                  setError('')
                  setStatus('')
                  setUndoAction(null)
                  setListFilter('')
                }}
              >
                {catalog.lists.map(list => (
                  <option key={list.id} value={list.id}>
                    {list.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <button type="button" className="btn-sm" disabled={loading || busy || productBusy} onClick={refresh}>
            <Icon name="refresh" />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {pendingPrefill && (
        <aside className="message" aria-label="Incoming shopping item">
          <p>You have an unfinished shopping item. Replace its inputs with <strong>{pendingPrefill.product.name}</strong>?</p>
          <div className="edit-actions">
            <button type="button" className="btn-sm primary" disabled={busy || loading || needsRefresh || productBusy} onClick={() => applyPrefill(pendingPrefill)}>Use {pendingPrefill.product.name}</button>
            <button type="button" className="btn-sm" onClick={() => setPendingPrefill(null)}>Keep current draft</button>
          </div>
        </aside>
      )}
      {returnOrigin && onReturn && (
        <button type="button" className="btn-sm workflow-return" onClick={() => onReturn(returnOrigin)}>
          <Icon name="arrow-left" />
          <span>
            Return to {shoppingQueueId(returnOrigin) ? 'shopping queue' : ingredientReviewId(returnOrigin) ? 'ingredient review' : returnOrigin === '#' ? 'home' : returnOrigin === '#inventory' ? 'pantry' : 'food catalog'}
          </span>
        </button>
      )}

      {error && (
        <div role="alert" className="message error">
          <p>{error}</p>
          <button type="button" disabled={busy || loading} onClick={refresh}>
            Refresh lists
          </button>
        </div>
      )}
      {needsRefresh && !error && (
        <p className="message" role="alert">A previous shopping change needs review. Refresh the list and check its entries before adding or editing anything else.</p>
      )}

      <p className="grocery-status" role="status">
        {busy ? 'Saving and refreshing your list...' : loading ? 'Loading your shopping list...' : status}
      </p>

      {returnOrigin && (ingredientReviewId(returnOrigin) || shoppingQueueId(returnOrigin)) && existingProduct.length > 0 && (
        <aside className="message" aria-label="Already on this list">
          <strong>{existingProduct[0].name} is already on {entries?.name}.</strong>
          <p>{existingProduct.length} open {existingProduct.length === 1 ? 'entry' : 'entries'}. Adding creates a separate entry.</p>
        </aside>
      )}

      {catalog?.lists.length === 0 && (
        <EmptyState
          icon="shopping"
          title="No shopping lists yet"
          description="Create a shopping list in Grocy to start building your household checklist."
        />
      )}

      {selected !== null && (
        <div className="grocery-layout">
          <AddItem
            listName={entries?.name ?? 'Shopping list'}
            onProductBusy={setProductBusy}
            key={`${selected}-${draftEpoch}`}
            productRevision={productRevision}
            measurementRevision={`${productRevision}:${reload}:${listRevision}`}
            onProductCreated={onProductCreated}
            initialDraft={drafts[selected]}
            onDraftChange={cacheDraft}
            searchInputRef={searchInputRef}
            sectionRef={addSectionRef}
            disabled={busy || loading || needsRefresh || !entries}
            onAdd={(entry, reset) => mutate(() => addGroceryItem(selected, entry), 'Item added.', () => { setActiveHandoff(null); reset() })}
          />

          <section
            className="panel grocery-list"
            aria-labelledby="items-heading"
            aria-busy={busy || loading}
          >
            <div className="panel-bar featured">
              <h2 id="items-heading">{entries?.name ?? 'Shopping items'}</h2>
              <span>
                {entries ? `${entries.remaining_items} to buy · ${completedItems.length} checked` : 'Loading'}
              </span>
            </div>
            <div className="panel-body">
              {entries && (
                <>
                  <div className="shopping-progress-block">
                    <div className="ticket-summary-row">
                      <p className="count">
                        {entries.remaining_items}
                        <span>
                          {entries.remaining_items === 1 ? 'item remaining' : 'items remaining'} / {entries.total_items}{' '}
                          total
                        </span>
                      </p>
                      {entries.total_items > 0 && (
                        <Badge tone={entries.remaining_items === 0 ? 'ok' : 'accent'}>
                          {progressPct}% picked up
                        </Badge>
                      )}
                    </div>
                    {entries.total_items > 0 && (
                      <div
                        className="progress-track"
                        role="progressbar"
                        aria-label="Shopping progress"
                        aria-valuemin={0}
                        aria-valuemax={entries.total_items}
                        aria-valuenow={completedItems.length}
                      >
                        <div className="progress-fill" style={{ width: `${progressPct}%` }} />
                      </div>
                    )}
                  </div>

                  {entries.items.length > 0 && (
                    <div className="shopping-search-wrap">
                      <SearchField
                        label="Search items on this list"
                        hideLabel
                        value={listFilter}
                        onChange={setListFilter}
                        placeholder="Search items on this list..."
                        disabled={loading}
                      />
                    </div>
                  )}

                  {entries.items.length === 0 ? (
                    <EmptyState
                      icon="shopping"
                      title="Your list is empty"
                      description="Add items using the form or tap Add item below."
                    />
                  ) : visibleRemaining.length === 0 && visibleCompleted.length === 0 ? (
                    <p className="muted" role="status">
                      No items match &ldquo;{listFilter.trim()}&rdquo;.
                    </p>
                  ) : (
                    <>
                      {remainingItems.length === 0 && completedItems.length > 0 && !filterLower && (
                        <div className="shopping-complete-banner">
                          <Badge tone="ok" icon="check">All picked up</Badge>
                          <p>
                            Every item is checked off. Checking items off does not change pantry stock — tap{' '}
                            <strong>Put away</strong> on any item below to review and add it to your pantry.
                          </p>
                        </div>
                      )}

                      <div className="shopping-groups">
                        {splitRemainingGroups ? (
                          <>
                            <CollapsibleSection
                              id="shopping.remaining.products"
                              title="Pantry foods"
                              headingLevel={3}
                              variant="subtle"
                              count={remainingCatalog.length}
                              defaultExpanded={true}
                              forceExpanded={Boolean(filterLower && remainingCatalog.length > 0)}
                              collapsedSummary={`${remainingCatalog.length} ${remainingCatalog.length === 1 ? 'food' : 'foods'} to pick up`}
                              bodyClassName="shopping-group-body"
                            >
                              <ul className="grocery-entries">
                                {remainingCatalog.map(item => (
                                  <ItemRow
                                    key={`${selected}-${item.id}`}
                                    item={item}
                                    disabled={busy || loading || needsRefresh || productBusy}
                                    mutate={mutate}
                                    onToggleDone={toggleItemDone}
                                  />
                                ))}
                              </ul>
                            </CollapsibleSection>
                            <CollapsibleSection
                              id="shopping.remaining.notes"
                              title="Quick notes"
                              headingLevel={3}
                              variant="subtle"
                              count={remainingNotes.length}
                              defaultExpanded={true}
                              forceExpanded={Boolean(filterLower && remainingNotes.length > 0)}
                              collapsedSummary={`${remainingNotes.length} ${remainingNotes.length === 1 ? 'note' : 'notes'} to pick up`}
                              bodyClassName="shopping-group-body"
                            >
                              <ul className="grocery-entries">
                                {remainingNotes.map(item => (
                                  <ItemRow
                                    key={`${selected}-${item.id}`}
                                    item={item}
                                    disabled={busy || loading || needsRefresh || productBusy}
                                    mutate={mutate}
                                    onToggleDone={toggleItemDone}
                                  />
                                ))}
                              </ul>
                            </CollapsibleSection>
                          </>
                        ) : visibleRemaining.length > 0 ? (
                          <CollapsibleSection
                            id="shopping.remaining"
                            title="Still needed"
                            headingLevel={3}
                            variant="subtle"
                            count={visibleRemaining.length}
                            defaultExpanded={true}
                            forceExpanded={Boolean(filterLower && visibleRemaining.length > 0)}
                            collapsedSummary={`${visibleRemaining.length} ${visibleRemaining.length === 1 ? 'item' : 'items'} left to buy`}
                            bodyClassName="shopping-group-body"
                          >
                            <ul className="grocery-entries">
                              {visibleRemaining.map(item => (
                                <ItemRow
                                  key={`${selected}-${item.id}`}
                                  item={item}
                                  disabled={busy || loading || needsRefresh || productBusy}
                                  mutate={mutate}
                                  onToggleDone={toggleItemDone}
                                />
                              ))}
                            </ul>
                          </CollapsibleSection>
                        ) : null}

                        {visibleCompleted.length > 0 && (
                          <CollapsibleSection
                            id="shopping.completed"
                            title="Checked off"
                            headingLevel={3}
                            variant="subtle"
                            className="completed-section"
                            count={visibleCompleted.length}
                            subtitle="Does not change pantry automatically"
                            defaultExpanded={false}
                            forceExpanded={Boolean(filterLower && visibleCompleted.length > 0)}
                            bodyClassName="shopping-group-body"
                          >
                            <ul className="grocery-entries">
                              {visibleCompleted.map(item => (
                                <ItemRow
                                  key={`${selected}-${item.id}`}
                                  item={item}
                                  disabled={busy || loading || needsRefresh || productBusy}
                                  mutate={mutate}
                                  onToggleDone={toggleItemDone}
                                  onPutAway={onPutAway}
                                />
                              ))}
                            </ul>
                          </CollapsibleSection>
                        )}
                      </div>
                    </>
                  )}
                </>
              )}
              <p className="muted unit-help">
                Quantities use each food&apos;s measurement unit. Check items off as you shop; pantry stock stays unchanged until you choose Put away.
              </p>
            </div>
          </section>
        </div>
      )}

      {selected !== null && (
        <Fab
          label="Add item"
          icon="plus"
          disabled={busy || loading || needsRefresh}
          onClick={focusAddForm}
        />
      )}

      {undoAction && !needsRefresh && (
        <Toast
          message={undoAction.previousDone ? `Moved ${undoAction.name} back to your list.` : `Checked off ${undoAction.name}.`}
          busy={busy}
          onUndo={() => {
            const target = undoAction
            setUndoAction(null)
            void mutate(
              () => updateGroceryItem(target.listId, target.itemId, { done: target.previousDone }),
              `Restored ${target.name}.`,
            )
          }}
          onDismiss={() => setUndoAction(null)}
        />
      )}

      <footer>Pantrybox · Powered by Grocy</footer>
    </main>
  )
}
