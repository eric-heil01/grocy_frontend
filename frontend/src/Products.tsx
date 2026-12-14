import { useCallback, useEffect, useRef, useState } from 'react'
import ProductForm from './ProductForm'
import ProductSavedLists from './ProductSavedLists'
import PurchaseMeasurementSetup from './PurchaseMeasurementSetup'
import { key } from './productNames'
import { createProduct, editProduct, getProductCatalog, getProductDetails, getProductSetup, ProductRequestError } from './api'
import type { NewProduct, ProductDetails, ProductFields, ProductSetup } from './api'
import { getLocations } from './locationsApi'
import type { LocationDetails } from './locationsApi'
import { getProductMeasurements } from './measurementConversions'
import type { MeasurementOption } from './measurementConversions'
import { getSavedLists } from './savedListsApi'
import type { SavedListSummary } from './savedListsApi'
import './Products.css'
import { clearSessionDraft, saveSessionDraftNow, useSessionDraft } from './sessionDraft'

function formDraftKey(embedded: boolean, initialName: string, editor: ProductDetails | 'new') {
  return `products.form.${embedded ? `context.${initialName}` : 'catalog'}.${editor === 'new' ? 'new' : editor.id}`
}

export default function Products({
  embedded = false,
  initialName = '',
  contextKey = initialName,
  onChoose,
  onCancel,
  onBusy,
  onSaved,
  onAddProduct,
  onInventoryAction,
  revision = 0,
  savedListRevision = 0,
  locationRevision = 0,
  onSavedListsChanged,
  onLocationsChanged,
}: {
  embedded?: boolean
  initialName?: string
  contextKey?: string
  onChoose?: (product: ProductDetails) => void
  onCancel?: () => void
  onBusy?: (busy: boolean) => void
  onSaved?: (product: ProductDetails) => void
  onAddProduct?: () => void
  onInventoryAction?: (product: ProductDetails, action: 'add' | 'consume') => void
  revision?: number
  savedListRevision?: number
  locationRevision?: number
  onSavedListsChanged?: () => void
  onLocationsChanged?: () => void
}) {
  const [catalog, setCatalog] = useState<ProductDetails[]>([])
  const [setup, setSetup] = useState<ProductSetup | null>(null)
  const [locations, setLocations] = useState<LocationDetails[] | undefined>(undefined)
  const [query, setQuery] = useState('')
  const [savedLists, setSavedLists] = useState<SavedListSummary[] | null>(null)
  const [savedListsUnavailable, setSavedListsUnavailable] = useState(false)
  const [selectedListId, setSelectedListId] = useState('')
  const selectedListIdRef = useRef('')
  const savedListReqSeq = useRef(0)
  const [savedListNotice, setSavedListNotice] = useState('')
  const [detail, setDetail] = useState<ProductDetails | null>(null)
  const [editor, setEditor] = useSessionDraft<ProductDetails | 'new' | null>(
    embedded ? `products.inline.${contextKey}` : 'products.editor', embedded ? 'new' : null,
    value => {
      if (embedded || value === 'new') return 'new'
      if (!value || typeof value !== 'object') return null
      const p = value as ProductDetails
      return Number.isSafeInteger(p.id) && p.id > 0 && typeof p.name === 'string'
        && typeof p.version === 'string' && /^[0-9a-f]{64}$/.test(p.version)
        && (p.location_id === null || Number.isSafeInteger(p.location_id))
        && (p.unit_id === null || Number.isSafeInteger(p.unit_id))
        && typeof p.min_stock_amount === 'number' && typeof p.default_best_before_days === 'number'
        ? p : null
    }
  )
  const [busy, setBusy] = useState(true)
  const [locked, setLocked] = useSessionDraft('products.recovery', false, value => value === true)
  const startupRecovery = useRef(locked)
  const [error, setError] = useState('')
  const [status, setStatus] = useState('')
  const [conflict, setConflict] = useState<ProductRequestError | null>(null)
  const [confirmed, setConfirmed] = useState<ProductDetails | null>(null)
  const [settingPurchase, setSettingPurchase] = useState(false)
  const [purchaseOption, setPurchaseOption] = useState<{ productId: number; option: MeasurementOption } | null>(null)
  const confirmation = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    if (confirmed) confirmation.current?.focus()
  }, [confirmed])
  const pending = useRef(false)
  const active = useRef(true)

  useEffect(() => {
    selectedListIdRef.current = selectedListId
  }, [selectedListId])

  const refreshSavedLists = useCallback(async (signal?: AbortSignal): Promise<boolean> => {
    if (embedded) return true
    const requestId = ++savedListReqSeq.current
    try {
      const next = await getSavedLists(signal)
      if (signal?.aborted || !active.current || requestId !== savedListReqSeq.current) return true
      setSavedLists(next)
      setSavedListsUnavailable(false)
      if (selectedListIdRef.current && !next.some(item => item.id === selectedListIdRef.current)) {
        setSelectedListId('')
        setSavedListNotice('That saved list was removed. Showing all products.')
      }
      return true
    } catch {
      if (signal?.aborted || !active.current || requestId !== savedListReqSeq.current) return false
      setSavedListsUnavailable(true)
      return false
    }
  }, [embedded])

  useEffect(() => {
    if (embedded) return
    const controller = new AbortController()
    void refreshSavedLists(controller.signal)
    return () => controller.abort()
  }, [embedded, savedListRevision, refreshSavedLists])

  useEffect(() => {
    if (
      embedded ||
      !detail ||
      !detail.active ||
      !detail.unit_id ||
      !detail.purchase_unit_id ||
      detail.purchase_unit_id === detail.unit_id
    ) {
      setPurchaseOption(null)
      return
    }
    const controller = new AbortController()
    getProductMeasurements(detail.id, controller.signal)
      .then(catalogData => {
        if (controller.signal.aborted || !active.current) return
        const found = catalogData.options.find(item => item.unit_id === detail.purchase_unit_id)
        setPurchaseOption(found ? { productId: detail.id, option: found } : null)
      })
      .catch(() => {
        if (!controller.signal.aborted && active.current) setPurchaseOption(null)
      })
    return () => controller.abort()
  }, [embedded, detail])

  useEffect(() => {
    if (!revision) return
    const controller = new AbortController()
    getProductCatalog(controller.signal)
      .then(setCatalog)
      .catch(() => {
        if (!controller.signal.aborted) setError('Products could not be refreshed. Refresh products to try again.')
      })
    return () => controller.abort()
  }, [revision])

  useEffect(() => {
    if (!locationRevision) return
    const controller = new AbortController()
    Promise.all([
      getProductSetup(controller.signal),
      getProductCatalog(controller.signal),
      getLocations(controller.signal).catch(() => undefined),
    ])
      .then(([nextSetup, nextCatalog, nextLocations]) => {
        if (controller.signal.aborted || !active.current) return
        setSetup(nextSetup)
        setCatalog(nextCatalog)
        if (nextLocations) setLocations(nextLocations)
        setDetail(current => (current ? nextCatalog.find(item => item.id === current.id) ?? current : null))
      })
      .catch(() => {
        // Keep current setup and drafts intact if background refresh fails.
      })
    return () => controller.abort()
  }, [locationRevision])

  const load = useCallback(async (keepEditor = false, explicit = false) => {
    if (pending.current) return
    pending.current = true
    setBusy(true)
    setError('')
    try {
      const [products, options, fullLocations] = await Promise.all([
        getProductCatalog(),
        getProductSetup(),
        getLocations().catch(() => undefined),
      ])
      if (active.current) {
        setCatalog(products)
        setSetup(options)
        if (fullLocations) setLocations(fullLocations)
        if (explicit || !startupRecovery.current) setLocked(false)
        setConflict(null)
        setDetail(null)
        setConfirmed(null)
        setSettingPurchase(false)
        if (!keepEditor) setEditor(null)
        if (!embedded) void refreshSavedLists()
      }
    } catch {
      if (active.current) {
        setError('Products could not be loaded. Refresh products to try again.')
        setLocked(true)
      }
    } finally {
      pending.current = false
      if (active.current) setBusy(false)
    }
  }, [setEditor, setLocked, embedded, refreshSavedLists])

  useEffect(() => {
    active.current = true
    const timer = setTimeout(() => void load(true), 0)
    return () => {
      clearTimeout(timer)
      active.current = false
    }
  }, [load])

  async function choose(product: ProductDetails) {
    if (pending.current || locked) return
    pending.current = true
    setBusy(true)
    onBusy?.(true)
    setError('')
    try {
      const current = await getProductDetails(product.id)
      if (active.current) {
        if (embedded && current.active && onChoose) onChoose(current)
        else {
          setDetail(current)
          setEditor(null)
          setConflict(null)
          setSettingPurchase(false)
        }
      }
    } catch {
      if (active.current) {
        setError('This product could not be loaded. Refresh products to try again.')
        setLocked(true)
      }
    } finally {
      pending.current = false
      if (active.current) {
        setBusy(false)
        onBusy?.(false)
      }
    }
  }

  async function save(fields: NewProduct | ProductFields) {
    if (pending.current || locked || !editor) return
    pending.current = true
    saveSessionDraftNow('products.recovery', true)
    setLocked(true)
    setBusy(true)
    onBusy?.(true)
    setError('')
    setStatus('')
    setConflict(null)
    try {
      const saved =
        editor === 'new'
          ? await createProduct(fields as NewProduct)
          : await editProduct(editor.id, editor.version, fields)
      // Both the write response and catalog reload must succeed before offering another write.
      const products = await getProductCatalog()
      if (active.current) {
        clearSessionDraft(formDraftKey(embedded, contextKey, editor))
        setCatalog(products)
        setDetail(saved)
        setEditor(null)
        setSettingPurchase(false)
        setConfirmed(saved)
        setLocked(false)
        onSaved?.(saved)
        setStatus('Product saved. Nothing was added to your cupboards or shopping list.')
      }
    } catch (e) {
      if (active.current) {
        const failure =
          e instanceof ProductRequestError
            ? e
            : new ProductRequestError('Unable to confirm your change. Refresh products before saving again.')
        setError(failure.message)
        setConflict(failure)
        setLocked(!['duplicate', 'similar', 'validation', 'configuration'].includes(failure.code))
      }
    } finally {
      pending.current = false
      if (active.current) {
        setBusy(false)
        onBusy?.(false)
      }
    }
  }

  const disabled = busy || locked
  const activeSavedList =
    !embedded && selectedListId ? savedLists?.find(list => list.id === selectedListId) ?? null : null
  // Sort active products ahead of inactive ones while keeping alphabetical order inside each group
  const filtered = catalog
    .filter(p => {
      if (activeSavedList && !activeSavedList.product_ids.includes(p.id)) return false
      return key(p.name).includes(key(query))
    })
    .sort((a, b) => Number(b.active) - Number(a.active) || a.name.localeCompare(b.name))

  const content = (
    <>
      {embedded && (locked || !setup || detail) && (
        <div className="product-actions">
          {!busy && locked && (
            <button type="button" className="btn-sm" onClick={() => void load(true, true)}>
              Refresh products
            </button>
          )}
          <button type="button" className="btn-sm" disabled={busy && Boolean(setup)} onClick={onCancel}>
            Return to previous screen
          </button>
        </div>
      )}

      <p role="status" className="product-status">
        {busy ? 'Loading or saving products...' : status}
      </p>

      {error && (
        <div role="alert" className="message error">
          <p>{error}</p>
          {locked && <p>Saving is paused until Refresh products succeeds. Review the current list before trying again.</p>}
        </div>
      )}
      {locked && !error && (
        <p className="message" role="alert">A previous product change could not be confirmed. Refresh products and check the catalog before saving again.</p>
      )}

      {conflict?.matches.length ? (
        <aside className="message" aria-label="Products to review">
          <p>Review these existing products:</p>
          <ul className="conflict-list">
            {conflict.matches.map(match => (
              <li key={match.id}>
                <button
                  type="button"
                  className="btn-sm"
                  disabled={disabled}
                  onClick={() => {
                    const p = catalog.find(item => item.id === match.id)
                    if (p) void choose(p)
                  }}
                >
                  Open {match.name}
                </button>
              </li>
            ))}
          </ul>
          {conflict.code === 'similar' && <p>If yours is different, confirm below that yours is a different product.</p>}
        </aside>
      ) : null}

      {setup && editor && (
        <ProductForm
          key={editor === 'new' ? 'new' : editor.id}
          product={editor === 'new' ? null : editor}
          initialName={initialName}
          setup={setup}
          locations={locations}
          onMeasurement={unit => setSetup(previous => previous && ({
            ...previous, units: [...previous.units.filter(item => item.id !== unit.id), unit],
          }))}
          onLocation={(chosen, created) => {
            setSetup(previous => previous && ({
              ...previous,
              locations: [
                ...previous.locations.filter(item => item.id !== chosen.id),
                { id: chosen.id, name: chosen.name },
              ].sort((a, b) => a.name.toLocaleLowerCase().localeCompare(b.name.toLocaleLowerCase()) || a.id - b.id),
            }))
            setLocations(previous =>
              [...(previous ?? []).filter(item => item.id !== chosen.id), chosen].sort(
                (a, b) => a.name.toLocaleLowerCase().localeCompare(b.name.toLocaleLowerCase()) || a.id - b.id,
              ),
            )
            if (created) {
              setStatus(`Added storage location: ${chosen.name}.`)
              onLocationsChanged?.()
              void Promise.all([getProductSetup(), getLocations()])
                .then(([nextSetup, nextLocations]) => {
                  if (!active.current) return
                  setSetup(nextSetup)
                  setLocations(nextLocations)
                })
                .catch(() => undefined)
            }
          }}
          onLocationsRefreshed={refreshed => {
            setLocations(refreshed)
            setSetup(previous =>
              previous && {
                ...previous,
                locations: refreshed.map(item => ({ id: item.id, name: item.name })),
              },
            )
          }}
          onBusy={onBusy}
          catalog={catalog}
          disabled={disabled}
          similarRequired={conflict?.code === 'similar'}
          onSave={fields => void save(fields)}
          draftKey={formDraftKey(embedded, contextKey, editor)}
          onCancel={() => {
            if (embedded) onCancel?.()
            else setEditor(null)
            setError('')
            setConflict(null)
          }}
          onChoose={p => void choose(p)}
        />
      )}

      {detail && !editor && (
        <section className="panel product-detail" aria-label="Product details">
          <div className="panel-bar featured">
            <h2 ref={confirmation} tabIndex={-1}>
              {detail.name}
            </h2>
            <span>{detail.active ? 'ACTIVE' : 'INACTIVE'}</span>
          </div>
          <div className="panel-body">
            <dl className="detail-specs">
              <div>
                <dt>Usually kept in: </dt>
                <dd>{detail.location_name ?? 'Place unavailable'}</dd>
              </div>
              <div>
                <dt>Count or measure in: </dt>
                <dd>{detail.unit_name ?? 'Unit unavailable'}</dd>
              </div>
              <div>
                <dt>Usually bought in: </dt>
                <dd>{detail.purchase_unit_name ?? 'Unit unavailable'}</dd>
              </div>
              {!embedded &&
                purchaseOption &&
                purchaseOption.productId === detail.id &&
                detail.unit_name &&
                detail.purchase_unit_name && (
                  <div>
                    <dt>Purchase conversion: </dt>
                    <dd className="mono-qty">
                      {purchaseOption.option.factor_denominator === '1'
                        ? `1 ${detail.purchase_unit_name} = ${purchaseOption.option.factor_numerator} ${detail.unit_name}`
                        : `${purchaseOption.option.factor_denominator} ${detail.purchase_unit_name} = ${purchaseOption.option.factor_numerator} ${detail.unit_name}`}
                    </dd>
                  </div>
                )}
              <div>
                <dt>Low-supply reminder: </dt>
                <dd>
                  {detail.min_stock_amount} {detail.unit_name}
                </dd>
              </div>
              <div>
                <dt>Suggested best-before days: </dt>
                <dd>{detail.default_best_before_days}</dd>
              </div>
            </dl>
            {!detail.active && (
              <p className="message">This product is inactive. It can be reviewed here but cannot be selected for groceries.</p>
            )}
            {!embedded && settingPurchase && setup && detail.unit_id ? (
              <PurchaseMeasurementSetup
                key={`${detail.id}:${detail.version}`}
                product={detail}
                units={setup.units}
                disabled={disabled}
                onMeasurement={unit =>
                  setSetup(
                    previous =>
                      previous && {
                        ...previous,
                        units: [...previous.units.filter(item => item.id !== unit.id), unit],
                      },
                  )
                }
                onBusy={onBusy}
                onCancel={() => setSettingPurchase(false)}
                onSaved={(updated, message) => {
                  setSettingPurchase(false)
                  setDetail(updated)
                  setCatalog(previous => previous.map(item => (item.id === updated.id ? updated : item)))
                  setStatus(message)
                  setError('')
                  onSaved?.(updated)
                }}
              />
            ) : (
              <div className="product-actions">
                <button
                  type="button"
                  className="primary btn-sm"
                  hidden={embedded}
                  disabled={disabled}
                  onClick={() => {
                    setEditor(detail)
                    setSettingPurchase(false)
                    setConfirmed(null)
                    setError('')
                    setConflict(null)
                  }}
                >
                  Edit product
                </button>
                {!embedded &&
                  detail.active &&
                  detail.unit_id &&
                  detail.purchase_unit_id === detail.unit_id &&
                  setup && (
                    <button
                      type="button"
                      className="btn-sm"
                      disabled={disabled}
                      onClick={() => {
                        setSettingPurchase(true)
                        setError('')
                        setStatus('')
                      }}
                    >
                      Set up purchase measurement
                    </button>
                  )}
                {!embedded && detail.active && detail.unit_id && onInventoryAction && (
                  <>
                    <button
                      type="button"
                      className="btn-sm"
                      disabled={disabled}
                      onClick={() => onInventoryAction(detail, 'add')}
                    >
                      Bought some
                    </button>
                    <button
                      type="button"
                      className="btn-sm"
                      disabled={disabled}
                      onClick={() => onInventoryAction(detail, 'consume')}
                    >
                      Used some
                    </button>
                  </>
                )}
                {embedded && detail.active && (
                  <button
                    type="button"
                    className="primary btn-sm"
                    disabled={disabled}
                    onClick={() => onChoose?.(detail)}
                  >
                    {confirmed ? 'Continue with this product' : 'Use this product'}
                  </button>
                )}
              </div>
            )}
            {!embedded && !settingPurchase && (
              <ProductSavedLists
                product={detail}
                savedLists={savedLists}
                savedListsUnavailable={savedListsUnavailable}
                disabled={disabled}
                onRefresh={() => refreshSavedLists()}
                onChanged={() => onSavedListsChanged?.()}
              />
            )}
          </div>
        </section>
      )}

      {!embedded && (
        <section className="panel product-browser" aria-label="Browse products">
          <div className="panel-bar">
            <span>Find a product</span>
            <span>{filtered.length} SHOWN</span>
          </div>
          <div className="panel-body">
            <div className="catalog-filters">
              <label className="catalog-search">
                <span className="mono-meta">Search products</span>
                <input
                  type="search"
                  value={query}
                  maxLength={200}
                  placeholder="Search milk, tea, pasta..."
                  onChange={e => setQuery(e.target.value)}
                />
              </label>
              {savedLists && (savedLists.length > 0 || selectedListId) && (
                <div className="catalog-filter">
                  <label htmlFor="catalog-saved-list-filter" className="mono-meta">
                    Filter by saved list
                  </label>
                  <select
                    id="catalog-saved-list-filter"
                    value={selectedListId}
                    onChange={event => {
                      setSelectedListId(event.target.value)
                      setSavedListNotice('')
                    }}
                  >
                    <option value="">All products</option>
                    {savedLists.map(list => (
                      <option key={list.id} value={list.id}>
                        {list.name} ({list.item_count})
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>
            {savedListsUnavailable && (
              <p className="muted catalog-filter-note" role="status">
                {activeSavedList
                  ? 'Saved lists could not be refreshed right now.'
                  : 'Saved-list filtering is currently unavailable. Showing all products.'}
              </p>
            )}
            {savedListNotice && (
              <p className="message" role="status">
                {savedListNotice}
              </p>
            )}
            {activeSavedList && (
              <div className="active-list-bar" role="status" aria-label="Active saved-list filter">
                <span>
                  Saved list: <strong>{activeSavedList.name}</strong>
                </span>
                <button
                  type="button"
                  className="btn-sm"
                  onClick={() => {
                    setSelectedListId('')
                    setSavedListNotice('')
                  }}
                >
                  Show all products
                </button>
              </div>
            )}
            <ul className="catalog-list">
              {filtered.map(p => (
                <li key={p.id}>
                  <button type="button" disabled={disabled} onClick={() => void choose(p)}>
                    <span className="catalog-item-top">
                      <strong>{p.name}</strong>
                      {!p.active && <span className="stamp">Inactive</span>}
                    </span>
                    <span className="catalog-item-meta">
                      {p.location_name ?? 'Place unavailable'} / {p.unit_name ?? 'Unit unavailable'}
                      {!p.active ? ' / inactive' : ''}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
            {!busy && !locked && filtered.length === 0 && (
              <div className="catalog-empty">
                {activeSavedList ? (
                  <>
                    <p className="muted">
                      {activeSavedList.item_count === 0
                        ? `No products are in "${activeSavedList.name}" yet.`
                        : query.trim()
                          ? `No products in "${activeSavedList.name}" match "${query.trim()}".`
                          : `No products from "${activeSavedList.name}" are currently in the catalog.`}
                    </p>
                    <button
                      type="button"
                      className="btn-sm"
                      onClick={() => {
                        setSelectedListId('')
                        setSavedListNotice('')
                      }}
                    >
                      Show all products
                    </button>
                  </>
                ) : (
                  <>
                    <p className="muted">No products found. Choose Add product to save a new one.</p>
                    {onAddProduct && (
                      <button type="button" className="btn-sm primary" onClick={onAddProduct}>
                        + Add product
                      </button>
                    )}
                  </>
                )}
              </div>
            )}
          </div>
        </section>
      )}
    </>
  )

  if (embedded) {
    return (
      <section className="product-page embedded-products" aria-label="Create or choose a product">
        {content}
      </section>
    )
  }

  return (
    <main tabIndex={-1} className="product-page">
      <div className="header-strip">
        <div className="header-strip-text">
          <p className="mono-meta">Household catalog · {catalog.length} foods</p>
          <h1 tabIndex={-1}>Food catalog</h1>
          <p className="header-strip-sub">Manage the foods your household uses, their measurements, and where you normally store them.</p>
        </div>
        <div className="header-strip-actions">
          <a className="panel-cta" href="#inventory">
            ← Back to pantry
          </a>
          <button type="button" className="btn-sm" disabled={busy} onClick={() => void load(true, true)}>
            Refresh
          </button>
        </div>
      </div>
      {content}
      <footer>Pantrybox · Powered by Grocy</footer>
    </main>
  )
}
