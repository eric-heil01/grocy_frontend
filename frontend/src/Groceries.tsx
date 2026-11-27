import { useCallback, useEffect, useRef, useState } from 'react'
import type { FormEvent, RefObject } from 'react'
import { addGroceryItem, getGroceryEntries, getGroceryLists, removeGroceryItem, updateGroceryItem } from './api'
import type { GroceryCreate, GroceryEntries, GroceryItem, GroceryLists, ProductOption } from './api'
import './Groceries.css'
import ProductPicker from './ProductPicker'
import useUnsavedChanges from './useUnsavedChanges'

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : 'Unable to complete the request. Please refresh the list.'
}

type Mutation = (operation: () => Promise<unknown>, message: string, afterSave?: () => void) => Promise<void>
type GroceryDraft = { mode: 'product' | 'text'; query: string; product: ProductOption | null; amount: string; note: string }
type AddItemProps = {
  listName: string
  productRevision: number
  onProductCreated: () => void
  initialDraft?: GroceryDraft
  onDraftChange: (draft: GroceryDraft) => void
  onProductBusy: (busy: boolean) => void
  disabled: boolean
  searchInputRef: RefObject<HTMLInputElement | null>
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
  onProductCreated,
  searchInputRef,
}: AddItemProps) {
  const [mode, setMode] = useState<'product' | 'text'>(initialDraft?.mode ?? 'product')
  const [query, setQuery] = useState(initialDraft?.query ?? '')
  const [product, setProduct] = useState<ProductOption | null>(initialDraft?.product ?? null)
  const [amount, setAmount] = useState(initialDraft?.amount ?? '1')
  const [note, setNote] = useState(initialDraft?.note ?? '')

  useEffect(() => {
    onDraftChange({ mode, query, product, amount, note })
  }, [mode, query, product, amount, note, onDraftChange])

  const addButton = useRef<HTMLButtonElement>(null)
  useUnsavedChanges(Boolean(query || note || amount !== '1'))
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
    focusAfterSave.current = true
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (disabled || (mode === 'product' && !product)) return
    await onAdd({ product_id: mode === 'product' ? product!.id : null, amount: Number(amount), note: note.trim() }, reset)
  }

  return (
    <section className="panel add-item" aria-labelledby="add-heading">
      <div className="panel-bar">
        <span id="add-heading">Add an item</span>
        <span>{listName}</span>
      </div>
      <div className="panel-body">
        <form onSubmit={submit}>
          <fieldset disabled={disabled}>
            <legend className="sr-only">New grocery item</legend>
            <div className="seg-box entry-mode" role="group" aria-label="Item type">
              <button type="button" aria-pressed={mode === 'product'} onClick={() => setMode('product')}>
                Existing product
              </button>
              <button type="button" aria-pressed={mode === 'text'} onClick={() => setMode('text')}>
                Free-text item
              </button>
            </div>
            {mode === 'product' && (
              <ProductPicker
                query={query}
                product={product}
                onChange={(text, selectedProduct) => {
                  setQuery(text)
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
            <div className="add-fields">
              <label>
                <span>
                  Quantity
                  {product && mode === 'product' && <small>in {product.unit_name ?? 'stock units'}</small>}
                </span>
                <input
                  type="number"
                  inputMode="decimal"
                  min="0.000000001"
                  max="1000000000"
                  step="any"
                  required
                  value={amount}
                  onChange={event => setAmount(event.target.value)}
                />
              </label>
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
              <p className="muted add-hint">Select a product from the search results above, or create a new one.</p>
            )}
            <button
              ref={addButton}
              className="primary add-submit"
              disabled={mode === 'product' ? !product || !product.unit_id : !note.trim()}
              type="submit"
            >
              Add to list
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
  onPutAway,
}: {
  item: GroceryItem
  disabled: boolean
  mutate: Mutation
  onPutAway?: (product: ProductOption, amount: number) => void
}) {
  const [editing, setEditing] = useState(false)
  const [amount, setAmount] = useState(String(item.amount ?? 1))
  const [note, setNote] = useState(item.note ?? '')
  const [removing, setRemoving] = useState(false)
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
            onChange={event => {
              const done = event.target.checked
              void mutate(
                () => updateGroceryItem(item.list_id, item.id, { done }),
                done ? 'Item completed.' : 'Item marked outstanding.'
              )
            }}
          />
        </label>
        <div className="grocery-description">
          <div className="grocery-title-line">
            <strong>{item.name}</strong>
            <span className="mono-qty grocery-qty">
              {item.amount ?? 'Quantity unavailable'}{' '}
              {item.unit_name ?? (item.product_id ? '(stock unit unavailable)' : '')}
            </span>
          </div>
          {item.note && item.note !== item.name && <small>{item.note}</small>}
          {!item.product_id && <small className="mono-meta">Quick note</small>}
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
            <strong>Unpacking?</strong> Pre-fill Inventory with {item.amount ?? 1} {item.unit_name} of {item.name}.
          </span>
          <button
            type="button"
            className="btn-sm primary"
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
            void mutate(() => updateGroceryItem(item.list_id, item.id, changes), 'Item updated.', () =>
              setEditing(false)
            )
          }}
        >
          <fieldset disabled={disabled}>
            <legend>Edit {item.name}</legend>
            <div className="add-fields">
              <label>
                <span>Quantity {item.unit_name ? `(${item.unit_name})` : '(stock units)'}</span>
                <input
                  type="number"
                  min="0.000000001"
                  max="1000000000"
                  step="any"
                  inputMode="decimal"
                  required
                  value={amount}
                  onChange={event => setAmount(event.target.value)}
                />
              </label>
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
              <button type="button" className="btn-sm" onClick={() => setEditing(false)}>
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
                      void mutate(() => removeGroceryItem(item.list_id, item.id), 'Item removed.')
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
}: {
  productRevision: number
  onProductCreated: () => void
  onPutAway?: (product: ProductOption, amount: number) => void
}) {
  const [drafts, setDrafts] = useState<Record<number, GroceryDraft>>({})
  useUnsavedChanges(Object.values(drafts).some(draft => Boolean(draft.query || draft.note || draft.amount !== '1')))
  const [productBusy, setProductBusy] = useState(false)
  const [catalog, setCatalog] = useState<GroceryLists | null>(null)
  const [selected, setSelected] = useState<number | null>(null)
  const searchInputRef = useRef<HTMLInputElement>(null)

  const cacheDraft = useCallback(
    (draft: GroceryDraft) => {
      if (selected !== null) setDrafts(previous => ({ ...previous, [selected]: draft }))
    },
    [selected]
  )

  const [entries, setEntries] = useState<GroceryEntries | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const mutationLock = useRef(false)
  const [needsRefresh, setNeedsRefresh] = useState(false)
  const [error, setError] = useState('')
  const [status, setStatus] = useState('')
  const [reload, setReload] = useState(0)
  const [catalogAttempt, setCatalogAttempt] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    getGroceryLists(controller.signal)
      .then(result => {
        setCatalog(result)
        setSelected(result.default_list_id ?? result.lists[0]?.id ?? null)
        if (result.lists.length === 0) setLoading(false)
      })
      .catch(err => {
        if (!controller.signal.aborted) {
          setError(errorMessage(err))
          setLoading(false)
        }
      })
    return () => controller.abort()
  }, [catalogAttempt])

  useEffect(() => {
    if (selected === null) return
    const controller = new AbortController()
    getGroceryEntries(selected, controller.signal)
      .then(result => {
        setEntries(result)
        setNeedsRefresh(false)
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
  }, [selected, reload])

  function refresh() {
    if (mutationLock.current) return
    setLoading(true)
    setError('')
    setEntries(null)
    setStatus('')
    if (!catalog || !entries) {
      setCatalog(null)
      setSelected(null)
      setCatalogAttempt(n => n + 1)
    } else {
      setReload(n => n + 1)
    }
  }

  const mutate: Mutation = async (operation, message, afterSave) => {
    if (mutationLock.current || selected === null || needsRefresh || loading || productBusy) return
    mutationLock.current = true
    setBusy(true)
    setError('')
    setStatus('')
    let saved = false
    try {
      await operation()
      saved = true
      afterSave?.()
      const result = await getGroceryEntries(selected)
      setEntries(result)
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

  const remainingItems = entries ? entries.items.filter(item => !item.done) : []
  const completedItems = entries ? entries.items.filter(item => item.done) : []

  return (
    <main tabIndex={-1} className="grocery-page">
      <div className="header-strip">
        <div className="header-strip-text">
          <p className="mono-meta">
            {entries
              ? `ACTIVE LIST: ${entries.name} · ${entries.remaining_items} REMAINING`
              : 'SHOPPING TICKET'}
          </p>
          <h1 tabIndex={-1}>Your grocery list.</h1>
        </div>
        <div className="header-strip-actions">
          {catalog && catalog.lists.length > 0 && (
            <label className="list-selector">
              <span className="sr-only">Shopping list</span>
              <select
                aria-label="Shopping list"
                value={selected ?? ''}
                disabled={busy || productBusy}
                onChange={event => {
                  setSelected(Number(event.target.value))
                  setEntries(null)
                  setLoading(true)
                  setError('')
                  setStatus('')
                  setNeedsRefresh(false)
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
            Refresh
          </button>
        </div>
      </div>

      {error && (
        <div role="alert" className="message error">
          <p>{error}</p>
          <button type="button" disabled={busy || loading} onClick={refresh}>
            Refresh lists
          </button>
        </div>
      )}

      <p className="grocery-status" role="status">
        {busy ? 'Saving and refreshing your list...' : loading ? 'Loading your groceries...' : status}
      </p>

      {catalog?.lists.length === 0 && (
        <section className="panel">
          <div className="panel-bar">
            <span>Shopping lists</span>
            <span>NONE FOUND</span>
          </div>
          <div className="panel-body">
            <h2>No shopping lists yet</h2>
            <p className="muted">Create a shopping list in Grocy to get started.</p>
          </div>
        </section>
      )}

      {selected !== null && (
        <div className="grocery-layout">
          <AddItem
            listName={entries?.name ?? 'Shopping list'}
            onProductBusy={setProductBusy}
            key={selected}
            productRevision={productRevision}
            onProductCreated={onProductCreated}
            initialDraft={drafts[selected]}
            onDraftChange={cacheDraft}
            searchInputRef={searchInputRef}
            disabled={busy || loading || needsRefresh || !entries}
            onAdd={(entry, reset) => mutate(() => addGroceryItem(selected, entry), 'Item added.', reset)}
          />

          <section
            className="panel grocery-list"
            aria-labelledby="items-heading"
            aria-busy={busy || loading}
          >
            <div className="panel-bar featured">
              <span id="items-heading">{entries?.name ?? 'Grocery items'}</span>
              <span>
                {entries ? `${entries.remaining_items} TO BUY / ${completedItems.length} CHECKED` : 'LOADING'}
              </span>
            </div>
            <div className="panel-body">
              {entries && (
                <>
                  <div className="ticket-summary-row">
                    <p className="count">
                      {entries.remaining_items}
                      <span>
                        {entries.remaining_items === 1 ? 'item remaining' : 'items remaining'} / {entries.total_items}{' '}
                        total
                      </span>
                    </p>
                    <button
                      type="button"
                      className="btn-sm mobile-jump-add"
                      onClick={() => {
                        searchInputRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' })
                        searchInputRef.current?.focus()
                      }}
                    >
                      + Add item
                    </button>
                  </div>

                  {entries.items.length === 0 ? (
                    <p className="empty muted">Your list is empty. Add your first item.</p>
                  ) : (
                    <>
                      {remainingItems.length > 0 && (
                        <>
                          <p className="mono-meta ticket-section-label">Still needed</p>
                          <ul className="grocery-entries">
                            {remainingItems.map(item => (
                              <ItemRow
                                key={`${selected}-${item.id}`}
                                item={item}
                                disabled={busy || loading || needsRefresh || productBusy}
                                mutate={mutate}
                              />
                            ))}
                          </ul>
                        </>
                      )}

                      {completedItems.length > 0 && (
                        <>
                          <p className="mono-meta ticket-section-label ticket-checked-label">
                            Checked off · Checking off does not change inventory
                          </p>
                          <ul className="grocery-entries">
                            {completedItems.map(item => (
                              <ItemRow
                                key={`${selected}-${item.id}`}
                                item={item}
                                disabled={busy || loading || needsRefresh || productBusy}
                                mutate={mutate}
                                onPutAway={onPutAway}
                              />
                            ))}
                          </ul>
                        </>
                      )}
                    </>
                  )}
                  <p className="muted unit-help">
                    Product quantities are in stock units. Checking an item off does not add it to inventory.
                  </p>
                </>
              )}
            </div>
          </section>
        </div>
      )}

      <footer>Pantrybox // Powered by Grocy</footer>
    </main>
  )
}
