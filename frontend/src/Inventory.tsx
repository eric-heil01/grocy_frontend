import { useCallback, useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { addStock, consumeStock, formatDay, getInventory, getStockDetails, InventoryRequestError } from './api'
import type { InventoryOverview, ProductOption, StockAdd, StockConsume, StockDetails, StockEntry } from './api'
import Icon from './Icon'
import { Badge, CollapsibleSection, EmptyState, Fab, QuantityStepper, SearchField } from './components/ui'
import LocationCreateForm from './LocationCreateForm'
import { getLocations } from './locationsApi'
import type { LocationDetails } from './locationsApi'
import {
  buildLocationFilters,
  groupInventoryByLocation,
  productLocationBadges,
  productMatchesLocationFilter,
} from './pantryLocations'
import ProductPicker from './ProductPicker'
import { usePreferences } from './theme/usePreferences'
import './Locations.css'
import { getSavedListDetail, getSavedLists, SavedListError } from './savedListsApi'
import type { SavedListDetail, SavedListSummary } from './savedListsApi'
import { isAttentionStatus, reconcileInventoryMember, stockStatusLabel } from './stockStatus'
import StockMeasurementInput, { useStockMeasurement } from './StockMeasurementInput'
import { restoreStockMeasurement } from './stockMeasurementDraft'
import type { StockMeasurementDraft } from './stockMeasurementDraft'
import useUnsavedChanges from './useUnsavedChanges'
import { asProduct, asString, saveSessionDraftNow, useSessionDraft } from './sessionDraft'
import type { InventoryHandoff, RecipeUse, WorkflowOrigin } from './workflows'
import { cookingRecipeId, hasUnfinishedInventoryDraft, restoreInventoryHandoff, restoreInventoryOrigin, restoreRecipeUse, validAmount } from './workflows'
import './Inventory.css'

type Review =
  | {
      action: 'add'
      id: number
      name: string
      unit: string
      location: string
      entry: StockAdd
      remaining: number
      entered?: { amount: string; unit: string }
    }
  | {
      action: 'consume'
      id: number
      name: string
      unit: string
      location: string
      entry: StockConsume
      remaining: number
      batch: StockEntry
      entered?: { amount: string; unit: string }
    }

function expiry(entry: StockEntry, today: string, tracked: boolean) {
  if (!tracked) return 'Dates are not tracked'
  if (entry.never_expires) return 'No expiry date'
  if (!entry.due_date) return 'Date unavailable'
  const day = formatDay(entry.due_date, { month: 'short', day: 'numeric', year: 'numeric' })
  return `${entry.due_date < today ? 'Past package date: ' : 'Package date: '}${day}`
}

function isColdLocation(name: string | null): boolean {
  if (!name) return false
  return /\b(fridge|refrigerator|freezer|chiller|cold)\b/i.test(name)
}

function batchSummary(entries: StockEntry[], today: string, trackDates: boolean): string {
  const opened = entries.filter(entry => entry.opened).length
  const parts: string[] = []
  if (opened > 0) parts.push(`${opened} opened`)
  if (trackDates) {
    const dated = entries
      .map(entry => entry.due_date)
      .filter((d): d is string => Boolean(d))
      .sort()
    if (dated.length > 0) {
      const nextDate = dated[0]
      const formatted = formatDay(nextDate, { month: 'short', day: 'numeric', year: 'numeric' })
      parts.push(nextDate < today ? `Past date: ${formatted}` : `Next date: ${formatted}`)
    }
  }
  return parts.length > 0 ? parts.join(' · ') : `${entries.length} batches`
}

export default function Inventory({
  productRevision,
  savedListRevision = 0,
  locationRevision = 0,
  onProductCreated,
  onInventoryChanged,
  onLocationsChanged,
  prefill,
  onPrefillHandled,
  onShopFor,
  onReturn,
}: {
  productRevision: number
  savedListRevision?: number
  locationRevision?: number
  onProductCreated: () => void
  onInventoryChanged?: () => void
  onLocationsChanged?: () => void
  prefill?: InventoryHandoff | null
  onPrefillHandled?: () => void
  onShopFor?: (product: ProductOption) => void
  onReturn?: (origin: WorkflowOrigin) => void
}) {
  const { migratePantryLocations } = usePreferences()
  const [inventory, setInventory] = useState<InventoryOverview | null>(null)
  const [knownLocations, setKnownLocations] = useState<LocationDetails[] | undefined>(undefined)
  const [addingLocation, setAddingLocation] = useState(false)
  const [mode, setMode] = useSessionDraft<'browse' | 'add' | 'consume'>('inventory.mode', 'browse', value => value === 'add' || value === 'consume' ? value : 'browse')
  const [search, setSearch] = useState('')
  const [selectedLocation, setSelectedLocation] = useState('')
  const [lowOnly, setLowOnly] = useState(false)
  const [savedLists, setSavedLists] = useState<SavedListSummary[] | null>(null)
  const [savedListsUnavailable, setSavedListsUnavailable] = useState(false)
  const [selectedListId, setSelectedListId] = useState('')
  const selectedListIdRef = useRef('')
  const [savedListNotice, setSavedListNotice] = useState('')
  const [filteredDetail, setFilteredDetail] = useState<SavedListDetail | null>(null)
  const [loadingListDetail, setLoadingListDetail] = useState(false)
  const [listDetailError, setListDetailError] = useState('')
  const [listReloadCount, setListReloadCount] = useState(0)
  const listDetailSeq = useRef(0)

  useEffect(() => {
    selectedListIdRef.current = selectedListId
  }, [selectedListId])
  const [query, setQuery] = useSessionDraft('inventory.query', '', value => asString(value).slice(0, 100))
  const [product, setProduct] = useSessionDraft<ProductOption | null>('inventory.product', null, asProduct)
  const [details, setDetails] = useState<StockDetails | null>(null)
  const [amount, setAmount] = useSessionDraft('inventory.amount', '1', value => asString(value, '1'))
  const [measurementDraft, setMeasurementDraft] = useSessionDraft<StockMeasurementDraft | null>(
    'inventory.measurement',
    null,
    restoreStockMeasurement,
  )
  const [refreshEpoch, setRefreshEpoch] = useState(0)
  const [location, setLocation] = useSessionDraft('inventory.location', '', value => asString(value))
  const [due, setDue] = useSessionDraft('inventory.due', '', value => asString(value))
  const [never, setNever] = useSessionDraft('inventory.never', false, value => value === true)
  const [note, setNote] = useSessionDraft('inventory.note', '', value => asString(value).slice(0, 2000))
  const [batch, setBatch] = useSessionDraft('inventory.batch', '', value => asString(value))
  const [busy, setBusy] = useState(true)
  const [productBusy, setProductBusy] = useState(false)
  const [locked, setLocked] = useSessionDraft('inventory.recovery', false, value => value === true)
  const [recoveryNote, setRecoveryNote] = useSessionDraft('inventory.recoveryNote', '', value => asString(value).slice(0, 350))
  const [error, setError] = useState('')
  const [status, setStatus] = useState('')
  const [review, setReview] = useState<Review | null>(null)
  const [lastAttempt, setLastAttempt] = useState<Review | null>(null)
  // Handoff context is per-tab session input, so a refresh keeps the conflict choice and the way back.
  const [pendingPrefill, setPendingPrefill] = useSessionDraft<InventoryHandoff | null>('inventory.incoming', null, restoreInventoryHandoff)
  const [returnOrigin, setReturnOrigin] = useSessionDraft<WorkflowOrigin | null>('inventory.return', null, restoreInventoryOrigin)
  const [recipeUse, setRecipeUse] = useSessionDraft<RecipeUse | null>('inventory.recipeUse', null, restoreRecipeUse)
  const [settledProductId, setSettledProductId] = useSessionDraft<number | null>('inventory.settled', null,
    value => Number.isSafeInteger(value) && Number(value) > 0 ? Number(value) : null)

  const pending = useRef(false)
  const confirmButton = useRef<HTMLButtonElement>(null)
  const reviewButton = useRef<HTMLButtonElement>(null)
  const formHeading = useRef<HTMLHeadingElement>(null)
  const amountInput = useRef<HTMLInputElement>(null)
  const locationSelectRef = useRef<HTMLSelectElement>(null)
  const addLocationButtonRef = useRef<HTMLButtonElement>(null)
  const pendingLocationFocus = useRef<'select' | 'button' | null>(null)
  const lastPrefillId = useRef<number | null>(null)

  useEffect(() => {
    if (addingLocation || !pendingLocationFocus.current) return
    const target = pendingLocationFocus.current
    pendingLocationFocus.current = null
    requestAnimationFrame(() => {
      if (target === 'select') locationSelectRef.current?.focus()
      else addLocationButtonRef.current?.focus()
    })
  }, [addingLocation])

  const hasDraft = Boolean(product || query || amount !== '1' || due || never || note || measurementDraft)
  useUnsavedChanges(hasDraft)
  const unfinished =
    hasUnfinishedInventoryDraft({ productId: product?.id ?? null, query, amount, batch, due, never, note, locked, settledProductId }) ||
    Boolean(measurementDraft)
  const measurementRevision = `${productRevision}:${details?.product.version ?? ''}:${refreshEpoch}:${mode}`
  const measurement = useStockMeasurement(product, measurementDraft, amount, mode === 'add', measurementRevision)

  useEffect(() => {
    const controller = new AbortController()
    getInventory(controller.signal)
      .then(setInventory)
      .catch(() => {
        if (!controller.signal.aborted) {
          setError('Inventory could not be loaded. Refresh inventory to try again.')
          setLocked(true)
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setBusy(false)
      })
    getLocations(controller.signal)
      .then(list => {
        if (!controller.signal.aborted) setKnownLocations(list)
      })
      .catch(() => undefined)
    return () => controller.abort()
  }, [setLocked])

  useEffect(() => {
    if (!locationRevision) return
    const controller = new AbortController()
    getInventory(controller.signal)
      .then(next => {
        if (!controller.signal.aborted) setInventory(next)
      })
      .catch(() => undefined)
    getLocations(controller.signal)
      .then(list => {
        if (!controller.signal.aborted) setKnownLocations(list)
      })
      .catch(() => undefined)
    return () => controller.abort()
  }, [locationRevision])

  useEffect(() => {
    const pairs: { id: number; name: string }[] = []
    const seenIds = new Set<number>()
    for (const loc of knownLocations ?? []) {
      if (!seenIds.has(loc.id)) {
        seenIds.add(loc.id)
        pairs.push({ id: loc.id, name: loc.name })
      }
    }
    for (const item of inventory?.products ?? []) {
      for (const entry of item.entries) {
        if (entry.location_id && entry.location_name && !seenIds.has(entry.location_id)) {
          seenIds.add(entry.location_id)
          pairs.push({ id: entry.location_id, name: entry.location_name })
        }
      }
    }
    if (pairs.length > 0 || (inventory !== null && inventory.products.length > 0)) {
      migratePantryLocations(pairs)
    }
  }, [knownLocations, inventory, migratePantryLocations])

  useEffect(() => {
    const controller = new AbortController()
    getSavedLists(controller.signal)
      .then(result => {
        if (controller.signal.aborted) return
        setSavedLists(result)
        setSavedListsUnavailable(false)
        if (selectedListIdRef.current && !result.some(item => item.id === selectedListIdRef.current)) {
          setSelectedListId('')
          setFilteredDetail(null)
          setListDetailError('')
          setSavedListNotice('That saved list was removed. Showing all products.')
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setSavedListsUnavailable(true)
      })
    return () => controller.abort()
  }, [savedListRevision, refreshEpoch])

  useEffect(() => {
    if (!selectedListId) {
      listDetailSeq.current += 1
      setFilteredDetail(null)
      setListDetailError('')
      setLoadingListDetail(false)
      return
    }
    const controller = new AbortController()
    const requestId = ++listDetailSeq.current
    setFilteredDetail(previous => (previous?.id === selectedListId ? previous : null))
    setLoadingListDetail(true)
    setListDetailError('')
    getSavedListDetail(selectedListId, controller.signal, { includeStock: true })
      .then(result => {
        if (controller.signal.aborted || requestId !== listDetailSeq.current) return
        setFilteredDetail(result)
        setListDetailError('')
      })
      .catch(failure => {
        if (controller.signal.aborted || requestId !== listDetailSeq.current) return
        setFilteredDetail(null)
        if (failure instanceof SavedListError && failure.code === 'not_found') {
          setSelectedListId('')
          setSavedLists(previous => (previous ? previous.filter(item => item.id !== selectedListId) : previous))
          setSavedListNotice('That saved list was removed. Showing all products.')
          return
        }
        setListDetailError(
          failure instanceof SavedListError
            ? failure.message
            : 'Saved-list inventory details could not be loaded.',
        )
      })
      .finally(() => {
        if (!controller.signal.aborted && requestId === listDetailSeq.current) {
          setLoadingListDetail(false)
        }
      })
    return () => controller.abort()
  }, [selectedListId, savedListRevision, refreshEpoch, listReloadCount])

  useEffect(() => {
    if (!product) return
    const controller = new AbortController()
    getStockDetails(product.id, controller.signal)
      .then(result => {
        setDetails(result)
        if (product.name !== result.product.name || product.unit_id !== result.product.unit_id || product.unit_name !== result.product.unit_name) {
          setProduct({ id: result.product.id, name: result.product.name, unit_id: result.product.unit_id, unit_name: result.product.unit_name })
        }
        setLocation(previous => previous || String(result.product.default_location_id ?? ''))
        setBatch(previous => previous && !result.product.entries.some(entry => String(entry.id) === previous) ? '' : previous)
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setError('Product stock could not be loaded. Refresh inventory before changing it.')
          setLocked(true)
        }
      })
    return () => controller.abort()
  }, [product, productRevision, locationRevision, setProduct, setLocation, setBatch, setLocked])

  useEffect(() => {
    if (review) confirmButton.current?.focus()
  }, [review])

  const applyPrefill = useCallback((next: InventoryHandoff) => {
    setMode(next.action)
    setQuery(next.product.name)
    setProduct(next.product)
    setDetails(null)
    setAmount(validAmount(next.amount) ? String(next.amount) : '')
    setMeasurementDraft(null)
    setLocation('')
    setDue('')
    setNever(false)
    setNote('')
    setBatch('')
    setReview(null)
    setError('')
    setPendingPrefill(null)
    setReturnOrigin(next.origin)
    setRecipeUse(next.recipeUse ?? null)
    setSettledProductId(next.product.id)
    setStatus(validAmount(next.amount)
      ? `Ready to record ${next.amount} ${next.product.unit_name ?? 'units'} of ${next.product.name}. Check the storage place and package date, then review.`
      : `Ready to ${next.action === 'add' ? 'record purchased' : 'record used'} ${next.product.name}. Enter the amount and review before saving.`)
    requestAnimationFrame(() => formHeading.current?.focus())
  }, [setMode, setQuery, setProduct, setAmount, setMeasurementDraft, setLocation, setDue, setNever, setNote, setBatch, setPendingPrefill, setReturnOrigin, setRecipeUse, setSettledProductId])

  useEffect(() => {
    if (!prefill || prefill.requestId === lastPrefillId.current) return
    const timer = setTimeout(() => {
      if (prefill.requestId === lastPrefillId.current) return
      lastPrefillId.current = prefill.requestId
      // The way back is available even when the user keeps the current draft.
      setReturnOrigin(prefill.origin)
      if (unfinished) {
        setPendingPrefill(prefill)
      } else {
        applyPrefill(prefill)
      }
      onPrefillHandled?.()
    }, 0)
    return () => clearTimeout(timer)
  }, [prefill, unfinished, onPrefillHandled, applyPrefill, setReturnOrigin, setPendingPrefill])

  function choose(nextQuery: string, next: ProductOption | null) {
    setQuery(nextQuery)
    setProduct(next)
    setMeasurementDraft(null)
    setDetails(null)
    setReview(null)
    setBatch('')
  }

  function open(action: 'browse' | 'add' | 'consume') {
    if (pending.current || productBusy) return
    setAddingLocation(false)
    setMode(action)
    setReview(null)
    if (action !== 'browse') requestAnimationFrame(() => formHeading.current?.focus())
  }

  async function refresh() {
    if (pending.current || productBusy) return
    pending.current = true
    setBusy(true)
    setError('')
    setReview(null)
    try {
      const [next, current, freshLocations] = await Promise.all([
        getInventory(),
        product ? getStockDetails(product.id) : Promise.resolve(null),
        getLocations().catch(() => undefined),
      ])
      setInventory(next)
      setDetails(current)
      if (freshLocations) setKnownLocations(freshLocations)
      setRefreshEpoch(n => n + 1)
      setLocked(false)
      if (current && !current.product.entries.some(entry => String(entry.id) === batch)) setBatch('')
      setStatus(
        lastAttempt
          ? 'Inventory refreshed. Compare the quantities with your previous change before recording it again.'
          : 'Inventory refreshed.'
      )
    } catch {
      setLocked(true)
      setError('Inventory could not be refreshed. Changes remain paused. Try Refresh inventory again.')
    } finally {
      pending.current = false
      setBusy(false)
    }
  }

  function prepare(event: FormEvent) {
    event.preventDefault()
    if (busy || locked || pending.current || !details || !product || details.product.manage_reason || !measurement.ready) return
    const canonical = measurementDraft ? measurement.stockAmount : amount
    const quantity = Number(canonical)
    if (!Number.isFinite(quantity) || quantity <= 0 || !details.product.unit_id) return
    const entered =
      measurement.selected && measurement.evidence
        ? { amount: measurement.evidence.amount, unit: measurement.selected.name }
        : undefined
    const base = {
      amount: quantity,
      unit_id: details.product.unit_id,
      expected_version: details.product.version,
      ...(measurement.evidence ? { measurement: measurement.evidence } : {}),
    }
    const common = {
      id: product.id,
      name: details.product.name,
      unit: details.product.unit_name ?? 'units',
      ...(entered ? { entered } : {}),
    }
    if (mode === 'add') {
      const place = details.locations.find(option => String(option.id) === location)
      if (!place) {
        setError('Choose a storage location.')
        return
      }
      setReview({
        ...common,
        action: 'add',
        location: place.name,
        remaining: details.product.amount + quantity,
        entry: {
          ...base,
          location_id: place.id,
          note: note.trim(),
          ...(details.track_dates ? (never ? { never_expires: true } : { best_before_date: due }) : {}),
        },
      })
    } else {
      const entry = details.product.entries.find(e => String(e.id) === batch)
      if (!entry?.selectable) {
        setError('Choose the exact batch you used.')
        return
      }
      if (quantity > entry.amount) {
        setError('There is not enough in the selected batch. Choose a smaller quantity.')
        amountInput.current?.focus()
        return
      }
      const recipeId = recipeUse?.recipeId
      const version = recipeUse?.productId === product.id && recipeUse.measurementVersion
      if (version && (!recipeId || !recipeUse?.servings || !canonical)) {
        setError('Return to cooking and refresh the recipe before reviewing this deduction.')
        return
      }
      setReview({
        ...common,
        action: 'consume',
        location: entry.location_name ?? 'Location unavailable',
        batch: entry,
        entry: { ...base, entry_id: entry.id, ...(version && recipeId && recipeUse?.servings && canonical
          ? { recipe_review: { recipe_id: recipeId, servings: recipeUse.servings, version, stock_amount: canonical } } : {}) },
        remaining: details.product.amount - quantity,
      })
    }
    setError('')
  }

  async function confirm() {
    if (!review || pending.current || busy || locked) return
    pending.current = true
    setBusy(true)
    setError('')
    setStatus('')
    setLastAttempt(review)
    saveSessionDraftNow('inventory.recovery', true)
    setLocked(true)
    setRecoveryNote(`${review.action === 'add' ? 'Adding' : 'Using'} ${review.entry.amount} ${review.unit} of ${review.name} at ${review.location}`)
    let saved = false
    try {
      if (review.action === 'add') await addStock(review.id, review.entry)
      else await consumeStock(review.id, review.entry)
      saved = true
      const next = await getInventory()
      const current = await getStockDetails(review.id)
      setInventory(next)
      setDetails(current)
      setRefreshEpoch(n => n + 1)
      onInventoryChanged?.()
      setLocked(false)
      setReview(null)
      setLastAttempt(null)
      setRecoveryNote('')
      setBatch('')
      setSettledProductId(review.id)
      setStatus(
        `${review.action === 'add' ? 'Added' : 'Used'} ${review.entry.amount} ${review.unit} of ${review.name}. You now have ${current.product.amount} ${current.product.unit_name ?? 'units'}.`
      )
      setAmount('1')
      setMeasurementDraft(null)
      setNote('')
      setDue('')
      setNever(false)
      requestAnimationFrame(() => formHeading.current?.focus())
    } catch (failure) {
      const known =
        failure instanceof InventoryRequestError &&
        ['validation', 'insufficient', 'unsupported', 'configuration', 'recipe_changed'].includes(failure.code)
      setReview(null)
      setLocked(!known || saved)
      if (known && !saved) setLastAttempt(null)
      if (known && !saved) setRecoveryNote('')
      setError(
        saved
          ? 'Your change was saved, but inventory could not be reloaded. Refresh inventory and check the quantity before making another change.'
          : failure instanceof InventoryRequestError
            ? failure.message
            : 'This change may have been saved. Refresh inventory and check the quantities before recording another change.'
      )
    } finally {
      pending.current = false
      setBusy(false)
    }
  }

  const disabled = busy || locked || productBusy
  const locationMetaById = new Map((knownLocations ?? []).map(item => [item.id, item]))
  const isColdPlace = (locationId: number | null, name: string | null) =>
    (locationId !== null && Boolean(locationMetaById.get(locationId)?.is_freezer)) || isColdLocation(name)
  const selectedBatch = details?.product.entries.find(entry => String(entry.id) === batch)
  const activeSavedList = selectedListId ? savedLists?.find(list => list.id === selectedListId) ?? null : null
  const stockedById = new Map((inventory?.products ?? []).map(item => [item.id, item]))
  const searchLower = search.trim().toLocaleLowerCase()
  const products =
    inventory?.products.filter(item => {
      if (!item.name.toLocaleLowerCase().includes(searchLower)) return false
      if (lowOnly && !item.running_low) return false
      if (selectedLocation && !productMatchesLocationFilter(item, selectedLocation)) return false
      return true
    }) ?? []
  const filteredSavedItems =
    filteredDetail && filteredDetail.id === selectedListId
      ? filteredDetail.items.filter(item => {
          if (!searchLower) return true
          const label = item.name ?? `Product #${item.grocy_product_id}`
          return label.toLocaleLowerCase().includes(searchLower)
        })
      : []

  // Dynamic location counts keyed by stable Grocy location ID (and reserved synthetic keys).
  const { filters: locationFilters, lowCount } = buildLocationFilters(inventory?.products ?? [])

  // Group filtered products into mutually exclusive storage-location sections keyed by stable IDs.
  const locationGroups = groupInventoryByLocation(products)

  const addSelectableLocations = details
    ? knownLocations
      ? knownLocations.filter(
          item =>
            item.active ||
            String(item.id) === location ||
            item.id === details.product.default_location_id,
        )
      : details.locations.map(item => ({
          id: item.id,
          name: item.name,
          description: null,
          is_freezer: false,
          active: true,
          version: '',
        }))
    : []
  const selectedAddLocationMeta = location ? locationMetaById.get(Number(location)) ?? null : null

  return (
    <main className="inventory-page" tabIndex={-1}>
      <div className="header-strip">
        <div className="header-strip-text">
          <p className="mono-meta">
            {inventory
              ? `${inventory.products.length} ${inventory.products.length === 1 ? 'food' : 'foods'} in pantry · ${lowCount} running low`
              : 'Pantry'}
          </p>
          <h1 tabIndex={-1}>Pantry</h1>
        </div>
        <div className="header-strip-actions">
          <a className="panel-cta" href="#products">
            <Icon name="products" />
            <span>Food catalog</span>
          </a>
          <button type="button" className="btn-sm" disabled={busy || productBusy} onClick={() => void refresh()}>
            <Icon name="refresh" />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {returnOrigin && onReturn && (
        <button type="button" className="btn-sm workflow-return" onClick={() => onReturn(returnOrigin)}>
          <Icon name="arrow-left" />
          <span>
            Return to {cookingRecipeId(returnOrigin) !== null ? 'cooking' : returnOrigin === '#groceries' ? 'shopping' : returnOrigin === '#' ? 'home' : 'food catalog'}
          </span>
        </button>
      )}

      <div className="inv-toolbar">
        <nav className="seg-box inventory-actions" aria-label="Pantry activities">
          <button
            type="button"
            aria-pressed={mode === 'browse'}
            onClick={() => open('browse')}
            disabled={busy || productBusy}
          >
            What do I have?
          </button>
          <button
            type="button"
            aria-pressed={mode === 'add'}
            onClick={() => open('add')}
            disabled={busy || productBusy}
          >
            Bought some
          </button>
          <button
            type="button"
            aria-pressed={mode === 'consume'}
            onClick={() => open('consume')}
            disabled={busy || productBusy}
          >
            Used some
          </button>
        </nav>
      </div>

      {pendingPrefill && (
        <aside className="message" aria-label={pendingPrefill.recipeUse ? 'Incoming cooking ingredient' : 'Incoming grocery item'}>
          <p>
            You already have an unsaved inventory draft. Replace it with{' '}
            <strong>
              {validAmount(pendingPrefill.amount) ? `${pendingPrefill.amount} ${pendingPrefill.product.unit_name ?? 'units'} of ` : ''}{pendingPrefill.product.name}
            </strong>
            ?
          </p>
          <div className="inventory-form-actions">
            <button type="button" className="btn-sm primary" onClick={() => applyPrefill(pendingPrefill)}>
              Use {pendingPrefill.product.name}
            </button>
            <button type="button" className="btn-sm" onClick={() => setPendingPrefill(null)}>
              Keep current draft
            </button>
          </div>
        </aside>
      )}

      {error && (
        <div role="alert" className="message error">
          <p>{error}</p>
          {locked && <p>Changes are paused until Refresh inventory succeeds. No change will be retried automatically.</p>}
        </div>
      )}

      <p className="inventory-status" role="status">
        {busy ? 'Loading or saving inventory...' : status}
      </p>

      {lastAttempt && (
        <aside className="message" aria-label="Previous change to check">
          <p>
            Check your previous change: {lastAttempt.action === 'add' ? 'adding' : 'using'}{' '}
            {lastAttempt.entry.amount} {lastAttempt.unit} of {lastAttempt.name}, {lastAttempt.location}.
          </p>
        </aside>
      )}
      {recoveryNote && !lastAttempt && (
        <aside className="message" role="alert">
          A previous stock change may have completed: {recoveryNote}. Refresh inventory and compare the quantities before recording another change.
          {!locked && <button type="button" className="btn-sm" onClick={() => setRecoveryNote('')}>I reviewed this change</button>}
        </aside>
      )}

      {mode !== 'browse' && (
        <section
          className="panel inventory-form-panel"
          aria-label={mode === 'add' ? 'Add what you bought' : 'Record what you used'}
        >
          <div className="panel-bar featured">
            <h2 ref={formHeading} tabIndex={-1}>
              {mode === 'add' ? 'Bought some' : 'Used some'}
            </h2>
            <span>{mode === 'add' ? 'Add to pantry' : 'Record use'}</span>
          </div>
          <div className="panel-body">
            {mode === 'add' && addingLocation && !review ? (
              <LocationCreateForm
                recoveryScope="inventory.add"
                existingLocations={knownLocations}
                heading="Add a storage location"
                cancelLabel="Return to pantry"
                allowSelectExisting={true}
                onBusy={setProductBusy}
                onLocationsRefreshed={refreshed => {
                  setKnownLocations(refreshed)
                  if (product) {
                    void getStockDetails(product.id)
                      .then(setDetails)
                      .catch(() => undefined)
                  }
                }}
                onChoose={(chosen, created) => {
                  setLocation(String(chosen.id))
                  setKnownLocations(previous =>
                    [...(previous ?? []).filter(item => item.id !== chosen.id), chosen].sort(
                      (a, b) => a.name.toLocaleLowerCase().localeCompare(b.name.toLocaleLowerCase()) || a.id - b.id,
                    ),
                  )
                  setDetails(previous =>
                    previous && {
                      ...previous,
                      locations: [
                        ...previous.locations.filter(item => item.id !== chosen.id),
                        { id: chosen.id, name: chosen.name },
                      ],
                    },
                  )
                  if (created) {
                    setStatus(`Added storage location: ${chosen.name}.`)
                    onLocationsChanged?.()
                  }
                  if (product) {
                    void getStockDetails(product.id)
                      .then(setDetails)
                      .catch(() => undefined)
                  }
                  pendingLocationFocus.current = 'select'
                  setAddingLocation(false)
                }}
                onCancel={() => {
                  pendingLocationFocus.current = 'button'
                  setAddingLocation(false)
                }}
              />
            ) : !review ? (
              <form onSubmit={prepare}>
                <fieldset disabled={disabled}>
                  <legend className="sr-only">{mode === 'add' ? 'New stock' : 'Used stock'}</legend>

                  {mode === 'add' ? (
                    <ProductPicker
                      query={query}
                      product={product}
                      onChange={choose}
                      disabled={disabled}
                      revision={productRevision}
                      onCreated={onProductCreated}
                      onLocationsChanged={onLocationsChanged}
                      onBusy={setProductBusy}
                      onAfterCreate={() => formHeading.current?.focus()}
                    />
                  ) : (
                    <label>
                      <span className="mono-meta">Which product did you use?</span>
                      <select
                        value={product?.id ?? ''}
                        required
                        onChange={event => {
                          const next = inventory?.products.find(p => String(p.id) === event.target.value)
                          choose(
                            next?.name ?? '',
                            next
                              ? { id: next.id, name: next.name, unit_id: next.unit_id, unit_name: next.unit_name }
                              : null
                          )
                        }}
                      >
                        <option value="">Choose a product</option>
                        {product && !inventory?.products.some(p => p.id === product.id) && (
                          <option value={product.id}>{product.name} (not currently stocked)</option>
                        )}
                        {inventory?.products.map(p => (
                          <option key={p.id} value={p.id}>
                            {p.name} ({p.amount} {p.unit_name})
                          </option>
                        ))}
                      </select>
                    </label>
                  )}

                  {product && !details && <p role="status">Loading product quantities...</p>}

                  {details && (
                    <>
                      <p className="stock-current">
                        Currently have:{' '}
                        <strong className="mono-qty">
                          {details.product.amount} {details.product.unit_name ?? 'Unit unavailable'}
                        </strong>
                      </p>

                      {details.product.manage_reason ? (
                        <p className="message">{details.product.manage_reason}</p>
                      ) : (
                        <>
                          {mode === 'consume' && recipeUse?.productId === details.product.id && (
                            <p className="message recipe-use" aria-label="Recipe reference">
                              <strong>Recipe reference:</strong> {recipeUse.recipeName} needs {recipeUse.required} {recipeUse.unitName ?? ''}
                              {recipeUse.servings ? ` for ${recipeUse.servings} servings` : ''}. This is not submitted. Choose the batch you
                              actually used and enter the amount you took from it.
                            </p>
                          )}
                          {mode === 'consume' && (
                            <fieldset className="batch-fieldset">
                              <legend className="mono-meta">Which batch did you use?</legend>
                              {!details.product.entries.some(entry => entry.selectable) && (
                                <p className="message">There is no selectable stock for this product. Choose a stocked product or manage the special batch in Grocy.</p>
                              )}
                              <small className="batch-help">
                                Tap the exact place and package you used. Other batches stay unchanged.
                              </small>
                              <div className="batch-radio-list" role="radiogroup" aria-label="Which batch did you use?">
                                {details.product.entries.map(entry => {
                                  const checked = String(entry.id) === batch
                                  const place = entry.location_name ?? 'Location unavailable'
                                  return (
                                    <label
                                      key={entry.id}
                                      className={`batch-card${checked ? ' is-selected' : ''}${!entry.selectable ? ' is-disabled' : ''}`}
                                    >
                                      <input
                                        type="radio"
                                        name="consume-batch"
                                        value={entry.id}
                                        checked={checked}
                                        disabled={!entry.selectable}
                                        required
                                        onChange={() => setBatch(String(entry.id))}
                                      />
                                      <span className="batch-card-body">
                                        <span className="batch-card-top">
                                          <strong className="mono-qty">
                                            {entry.amount} {details.product.unit_name}
                                          </strong>
                                          <span className={`stamp ${isColdLocation(place) ? 'stamp-cold' : 'stamp-dry'}`}>
                                            {place}
                                          </span>
                                          {entry.opened && <span className="stamp stamp-warn">Opened</span>}
                                        </span>
                                        <small>
                                          {expiry(entry, inventory?.today ?? '', details.track_dates)}
                                          {entry.note ? ` · ${entry.note}` : ''}
                                          {!entry.selectable ? ' · Unavailable here (manage in Grocy)' : ''}
                                        </small>
                                      </span>
                                    </label>
                                  )
                                })}
                              </div>
                            </fieldset>
                          )}

                          {product && (
                            <StockMeasurementInput
                              product={product}
                              draft={measurementDraft}
                              label="Measurement"
                              measurement={measurement}
                              onSelect={next => {
                                setMeasurementDraft(next)
                                setReview(null)
                                setError('')
                              }}
                            />
                          )}

                          <QuantityStepper
                            label={mode === 'add' ? 'Quantity bought' : 'Quantity used'}
                            unitHint={`(${measurement.selected?.name ?? details.product.unit_name ?? 'units'})`}
                            value={amount}
                            onChange={setAmount}
                            max={mode === 'consume' && !measurementDraft ? (selectedBatch?.amount ?? 1000000000) : 1000000000}
                            disabled={disabled}
                            inputRef={amountInput}
                          />

                          {mode === 'add' && (
                            <>
                              {details.track_locations ? (
                                <>
                                  <label>
                                    <span className="mono-meta">Where it&apos;s stored</span>
                                    <select
                                      ref={locationSelectRef}
                                      value={location}
                                      required
                                      onChange={event => setLocation(event.target.value)}
                                    >
                                      <option value="">Choose a place</option>
                                      {addSelectableLocations.map(l => (
                                        <option
                                          key={l.id}
                                          value={l.id}
                                          disabled={!l.active && String(l.id) !== location && l.id !== details.product.default_location_id}
                                        >
                                          {l.name}
                                          {!l.active ? ' (inactive)' : ''}
                                        </option>
                                      ))}
                                    </select>
                                  </label>
                                  {selectedAddLocationMeta && !selectedAddLocationMeta.active && (
                                    <small className="muted">
                                      This default location is inactive — keep it or choose an active storage location.
                                    </small>
                                  )}
                                  <button
                                    ref={addLocationButtonRef}
                                    type="button"
                                    className="btn-sm contextual-location-trigger"
                                    disabled={disabled}
                                    onClick={() => setAddingLocation(true)}
                                  >
                                    Add a storage location
                                  </button>
                                </>
                              ) : (
                                <p className="muted">
                                  Where it&apos;s stored:{' '}
                                  {details.locations.find(l => String(l.id) === location)?.name ??
                                    'Set up a storage place in Grocy'}
                                </p>
                              )}

                              {details.track_dates && (
                                <>
                                  <label className="inventory-check">
                                    <input
                                      type="checkbox"
                                      checked={never}
                                      onChange={event => setNever(event.target.checked)}
                                    />
                                    <span>This has no expiry date</span>
                                  </label>
                                  {!never && (
                                    <label>
                                      <span className="mono-meta">Package date (best before or use by)</span>
                                      <input
                                        type="date"
                                        required
                                        max="2998-12-31"
                                        value={due}
                                        onChange={event => setDue(event.target.value)}
                                      />
                                      <small>Use the date on the package. No date is guessed.</small>
                                    </label>
                                  )}
                                </>
                              )}

                              <label>
                                <span className="mono-meta">Note (optional)</span>
                                <input
                                  value={note}
                                  maxLength={2000}
                                  placeholder="Optional purchase note"
                                  onChange={event => setNote(event.target.value)}
                                />
                              </label>
                            </>
                          )}
                        </>
                      )}
                    </>
                  )}

                  <div className="inventory-form-actions">
                    <button
                      ref={reviewButton}
                      className="primary"
                      type="submit"
                      disabled={!details || Boolean(details.product.manage_reason) || (mode === 'consume' && !selectedBatch) || !measurement.ready}
                    >
                      Review {mode === 'add' ? 'addition' : 'use'}
                    </button>
                    <button type="button" onClick={() => open('browse')}>
                      Back to inventory
                    </button>
                  </div>
                </fieldset>
              </form>
            ) : (
              <section className="inventory-review" aria-label="Review inventory change">
                <h3>
                  {review.action === 'add' ? 'Add' : 'Use'} {review.entry.amount} {review.unit} of {review.name}?
                </h3>
                <dl className="review-specs">
                  {review.entered && (
                    <div>
                      <dt>Entered quantity</dt>
                      <dd className="mono-qty">
                        {review.entered.amount} {review.entered.unit} (= {review.entry.amount} {review.unit})
                      </dd>
                    </div>
                  )}
                  <div>
                    <dt>Location</dt>
                    <dd>{review.location}</dd>
                  </div>
                  <div>
                    <dt>Package date</dt>
                    <dd>
                      {review.action === 'consume'
                        ? expiry(review.batch, inventory?.today ?? '', details?.track_dates ?? true)
                        : review.entry.never_expires
                          ? 'No expiry date'
                          : review.entry.best_before_date
                            ? `Package date: ${formatDay(review.entry.best_before_date, { month: 'short', day: 'numeric', year: 'numeric' })}`
                            : 'Dates are not tracked in Grocy.'}
                    </dd>
                  </div>
                  {review.action === 'add' && review.entry.note && (
                    <div>
                      <dt>Note</dt>
                      <dd>{review.entry.note}</dd>
                    </div>
                  )}
                  <div>
                    <dt>Expected total</dt>
                    <dd className="mono-qty">
                      {Number(review.remaining.toFixed(9))} {review.unit}
                    </dd>
                  </div>
                </dl>
                <p className="muted">This changes only your inventory. Your grocery lists stay unchanged.</p>
                <div className="inventory-form-actions">
                  <button
                    ref={confirmButton}
                    type="button"
                    className="primary"
                    disabled={disabled}
                    onClick={() => void confirm()}
                  >
                    Confirm {review.action === 'add' ? 'addition' : 'use'}
                  </button>
                  <button type="button" disabled={busy} onClick={() => setReview(null)}>
                    Go back
                  </button>
                </div>
              </section>
            )}
          </div>
        </section>
      )}

      <section className="inventory-overview" aria-label="What you have">
        <div className="overview-toolbar">
          <div className="overview-controls">
            <div className="overview-search">
              <SearchField
                label="Search pantry"
                value={search}
                onChange={setSearch}
                placeholder="Search milk, pasta, eggs..."
                maxLength={200}
              />
            </div>
            {savedLists && (savedLists.length > 0 || selectedListId) && (
              <div className="overview-filter">
                <label htmlFor="inventory-saved-list-filter" className="mono-meta">
                  Filter by saved list
                </label>
                <select
                  id="inventory-saved-list-filter"
                  value={selectedListId}
                  onChange={event => {
                    const nextId = event.target.value
                    setSelectedListId(nextId)
                    setSelectedLocation('')
                    setLowOnly(false)
                    setFilteredDetail(null)
                    setListDetailError('')
                    setSavedListNotice('')
                  }}
                >
                  <option value="">All foods</option>
                  {savedLists.map(list => (
                    <option key={list.id} value={list.id}>
                      {list.name} ({list.item_count})
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>
          {!selectedListId && (locationFilters.length > 0 || lowCount > 0) && (
            <div className="ui-chips filter-legend" role="group" aria-label="Filter by storage place or status">
              <button
                type="button"
                className="ui-chip"
                aria-pressed={!selectedLocation && !lowOnly}
                onClick={() => {
                  setSelectedLocation('')
                  setLowOnly(false)
                }}
              >
                All ({inventory?.products.length ?? 0})
              </button>
              {locationFilters.map(filter => (
                <button
                  key={filter.key}
                  type="button"
                  className="ui-chip"
                  data-location-filter-key={filter.key}
                  aria-pressed={selectedLocation === filter.key}
                  onClick={() => setSelectedLocation(current => (current === filter.key ? '' : filter.key))}
                >
                  {filter.label} ({filter.count})
                </button>
              ))}
              {lowCount > 0 && (
                <button
                  type="button"
                  className="ui-chip"
                  aria-pressed={lowOnly}
                  onClick={() => setLowOnly(current => !current)}
                >
                  Running low ({lowCount})
                </button>
              )}
            </div>
          )}
        </div>

        {savedListsUnavailable && (
          <p className="muted overview-filter-note" role="status">
            {selectedListId
              ? 'Saved lists could not be refreshed right now.'
              : 'Saved-list filtering is currently unavailable. Showing all inventory.'}
          </p>
        )}
        {savedListNotice && (
          <p className="message" role="status">
            {savedListNotice}
          </p>
        )}
        {activeSavedList && (
          <div className="inventory-list-bar" role="status" aria-label="Active saved-list filter">
            <span>
              Saved list: <strong>{activeSavedList.name}</strong>
            </span>
            <button
              type="button"
              className="btn-sm"
              onClick={() => {
                setSelectedListId('')
                setFilteredDetail(null)
                setListDetailError('')
                setSavedListNotice('')
              }}
            >
              Show all products
            </button>
          </div>
        )}

        {selectedListId ? (
          loadingListDetail ? (
            <p role="status">Loading saved-list inventory...</p>
          ) : listDetailError ? (
            <div role="alert" className="message error">
              <p>{listDetailError}</p>
              <div className="inventory-form-actions">
                <button
                  type="button"
                  className="btn-sm"
                  onClick={() => setListReloadCount(n => n + 1)}
                >
                  Retry saved list
                </button>
                <button
                  type="button"
                  className="btn-sm"
                  onClick={() => {
                    setSelectedListId('')
                    setFilteredDetail(null)
                    setListDetailError('')
                    setSavedListNotice('')
                  }}
                >
                  Show all products
                </button>
              </div>
            </div>
          ) : filteredDetail && filteredDetail.id === selectedListId ? (
            <>
              {(!filteredDetail.grocy_available || filteredDetail.stock_available === false) && (
                <p role="status" className="message">
                  Stock information is temporarily unavailable. Items below are not assumed to be out of stock.
                </p>
              )}
              {filteredDetail.items.length === 0 ? (
                <div className="inventory-list-empty">
                  <p className="muted">No products are in &ldquo;{filteredDetail.name}&rdquo; yet.</p>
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
              ) : filteredSavedItems.length === 0 ? (
                <div className="inventory-list-empty">
                  <p className="muted">No products in &ldquo;{filteredDetail.name}&rdquo; match your search.</p>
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
              ) : (
                <CollapsibleSection
                  id={`pantry.saved-list:${filteredDetail.id.toLowerCase()}`}
                  title={filteredDetail.name}
                  icon="list"
                  count={filteredSavedItems.length}
                  defaultExpanded={true}
                  forceExpanded={Boolean(searchLower)}
                  collapsedSummary={`${filteredSavedItems.length} ${filteredSavedItems.length === 1 ? 'food' : 'foods'} in this saved list`}
                  className="pantry-group-section"
                >
                  <ul className="inventory-cards">
                  {filteredSavedItems.map(member => {
                    const rawStocked = stockedById.get(member.grocy_product_id) ?? null
                    const stockAvailable = filteredDetail.grocy_available && filteredDetail.stock_available !== false
                    const view = reconcileInventoryMember(member, rawStocked, inventory !== null, stockAvailable)
                    const label =
                      member.name ??
                      rawStocked?.name ??
                      (member.status === 'missing'
                        ? `Removed product (#${member.grocy_product_id})`
                        : `Product #${member.grocy_product_id}`)

                    if (view.kind === 'contradiction') {
                      const place = member.location_name
                      const primaryCold = isColdLocation(place)
                      return (
                        <li className="canister" key={member.grocy_product_id}>
                          <div className={`canister-stripe${primaryCold ? '' : ' is-dry'}`} aria-hidden="true" />
                          <div className="canister-main">
                            <div className="stock-card-heading">
                              <div className="stock-card-title">
                                <h2>{label}</h2>
                                <div className="stock-stamps">
                                  <span className="stamp stamp-warn">{stockStatusLabel('unavailable', false)}</span>
                                </div>
                              </div>
                              <p className="stock-total">
                                <span>{stockStatusLabel('unavailable', false)}</span>
                              </p>
                            </div>
                            <p className="muted">{view.note}</p>
                          </div>
                          <div className="canister-foot">
                            <button
                              type="button"
                              className="canister-refresh"
                              disabled={busy || productBusy}
                              onClick={() => void refresh()}
                            >
                              Refresh inventory
                            </button>
                          </div>
                        </li>
                      )
                    }

                    if (view.showOwnBatches && rawStocked) {
                      const places = productLocationBadges(rawStocked.entries)
                      const primaryCold = places.some(place => isColdPlace(place.locationId, place.label))
                      const statusStamp = stockStatusLabel(view.status, view.displayAmount !== null)
                      return (
                        <li className="canister" key={member.grocy_product_id}>
                          <div className={`canister-stripe${primaryCold ? '' : ' is-dry'}`} aria-hidden="true" />
                          <div className="canister-main">
                            <div className="stock-card-heading">
                              <div className="stock-card-title">
                                <h2>{rawStocked.name}</h2>
                                <div className="stock-stamps">
                                  {places.map(place => (
                                    <span
                                      key={place.key}
                                      className={`stamp ${isColdPlace(place.locationId, place.label) ? 'stamp-cold' : 'stamp-dry'}`}
                                    >
                                      {place.label}
                                    </span>
                                  ))}
                                  {view.isAggregated && <span className="stamp">Linked stock</span>}
                                  <span className={`stamp${isAttentionStatus(view.status) ? ' stamp-warn' : ''}`}>
                                    {statusStamp}
                                  </span>
                                </div>
                              </div>
                              <p className="stock-total">
                                {view.displayAmount}{' '}
                                <span>{rawStocked.unit_name ?? member.unit_name ?? 'Unit unavailable'}</span>
                              </p>
                            </div>
                            {view.note && <p className="muted">{view.note}</p>}
                            {view.isAggregated && (
                              <p className="mono-meta own-batches-label">
                                Own batches ({rawStocked.amount} {rawStocked.unit_name ?? 'units'})
                              </p>
                            )}
                            {rawStocked.entries.length > 1 ? (
                              <CollapsibleSection
                                id={`pantry.batches.${rawStocked.id}`}
                                title="Batch details"
                                headingLevel={4}
                                variant="inline"
                                count={rawStocked.entries.length}
                                defaultExpanded={true}
                                persist={false}
                                collapsedSummary={batchSummary(
                                  rawStocked.entries,
                                  inventory?.today ?? '',
                                  inventory?.track_dates ?? true,
                                )}
                                className="pantry-batches-disclosure"
                              >
                                <ul className="stock-batches">
                                  {rawStocked.entries.map(entry => (
                                    <li key={entry.id}>
                                      <div className="batch-row-main">
                                        <strong>
                                          {entry.amount} {rawStocked.unit_name}
                                        </strong>{' '}
                                        · {entry.location_name ?? 'Location unavailable'}
                                        {entry.opened ? ' · opened' : ''}
                                      </div>
                                      <small>{expiry(entry, inventory?.today ?? '', inventory?.track_dates ?? true)}</small>
                                      {entry.note && <small>{entry.note}</small>}
                                    </li>
                                  ))}
                                </ul>
                              </CollapsibleSection>
                            ) : (
                              <ul className="stock-batches">
                                {rawStocked.entries.map(entry => (
                                  <li key={entry.id}>
                                    <div className="batch-row-main">
                                      <strong>
                                        {entry.amount} {rawStocked.unit_name}
                                      </strong>{' '}
                                      · {entry.location_name ?? 'Location unavailable'}
                                      {entry.opened ? ' · opened' : ''}
                                    </div>
                                    <small>{expiry(entry, inventory?.today ?? '', inventory?.track_dates ?? true)}</small>
                                    {entry.note && <small>{entry.note}</small>}
                                  </li>
                                ))}
                              </ul>
                            )}
                            {rawStocked.manage_reason && <p className="muted manage-reason">{rawStocked.manage_reason}</p>}
                          </div>
                          <div className="canister-foot">
                            <button
                              type="button"
                              className="canister-buy"
                              disabled={busy || productBusy || Boolean(rawStocked.manage_reason)}
                              onClick={() => {
                                choose(rawStocked.name, {
                                  id: rawStocked.id,
                                  name: rawStocked.name,
                                  unit_id: rawStocked.unit_id,
                                  unit_name: rawStocked.unit_name,
                                })
                                setLocation('')
                                open('add')
                              }}
                              aria-label={`Bought more ${rawStocked.name}`}
                            >
                              + Bought more
                            </button>
                            <button
                              type="button"
                              disabled={busy || productBusy || Boolean(rawStocked.manage_reason)}
                              onClick={() => {
                                choose(rawStocked.name, {
                                  id: rawStocked.id,
                                  name: rawStocked.name,
                                  unit_id: rawStocked.unit_id,
                                  unit_name: rawStocked.unit_name,
                                })
                                open('consume')
                              }}
                              aria-label={`Use some ${rawStocked.name}`}
                            >
                              Used some
                            </button>
                            {onShopFor && rawStocked.unit_id && !rawStocked.manage_reason && (
                              <button
                                type="button"
                                className="btn-sm"
                                disabled={busy || productBusy}
                                onClick={() =>
                                  onShopFor({
                                    id: rawStocked.id,
                                    name: rawStocked.name,
                                    unit_id: rawStocked.unit_id,
                                    unit_name: rawStocked.unit_name,
                                  })
                                }
                                aria-label={`Add ${rawStocked.name} to shopping`}
                              >
                                Add to shopping
                              </button>
                            )}
                          </div>
                        </li>
                      )
                    }

                    const place = member.location_name
                    const primaryCold = isColdLocation(place)
                    const statusStamp = stockStatusLabel(view.status, view.displayAmount !== null)
                    const canBuy =
                      member.status === 'active' &&
                      Boolean(member.name) &&
                      Boolean(member.unit_id) &&
                      !view.isAggregated
                    const canShop =
                      Boolean(onShopFor) &&
                      member.status === 'active' &&
                      Boolean(member.name) &&
                      Boolean(member.unit_id)
                    return (
                      <li className="canister" key={member.grocy_product_id}>
                        <div className={`canister-stripe${primaryCold ? '' : ' is-dry'}`} aria-hidden="true" />
                        <div className="canister-main">
                          <div className="stock-card-heading">
                            <div className="stock-card-title">
                              <h2>{label}</h2>
                              <div className="stock-stamps">
                                {place && (
                                  <span className={`stamp ${primaryCold ? 'stamp-cold' : 'stamp-dry'}`}>
                                    {place}
                                  </span>
                                )}
                                {view.isAggregated && <span className="stamp">Linked stock</span>}
                                <span
                                  className={`stamp${
                                    isAttentionStatus(view.status) || view.status === 'missing' ? ' stamp-warn' : ''
                                  }`}
                                >
                                  {statusStamp}
                                </span>
                              </div>
                            </div>
                            <p className="stock-total">
                              {view.displayAmount !== null ? (
                                <>
                                  {view.displayAmount}{' '}
                                  <span>{member.unit_name ?? (view.status === 'out_of_stock' ? 'units' : 'Unit unavailable')}</span>
                                </>
                              ) : (
                                <span>{statusStamp}</span>
                              )}
                            </p>
                          </div>
                          {view.note && <p className="muted">{view.note}</p>}
                        </div>
                        {(canBuy || canShop) && member.name && (
                          <div className="canister-foot">
                            {canBuy && (
                              <button
                                type="button"
                                className="canister-buy"
                                disabled={busy || productBusy}
                                onClick={() => {
                                  choose(member.name!, {
                                    id: member.grocy_product_id,
                                    name: member.name!,
                                    unit_id: member.unit_id,
                                    unit_name: member.unit_name,
                                  })
                                  setLocation('')
                                  open('add')
                                }}
                                aria-label={`Bought more ${member.name}`}
                              >
                                + Bought more
                              </button>
                            )}
                            {canShop && onShopFor && member.unit_id && (
                              <button
                                type="button"
                                className="btn-sm"
                                disabled={busy || productBusy}
                                onClick={() =>
                                  onShopFor({
                                    id: member.grocy_product_id,
                                    name: member.name!,
                                    unit_id: member.unit_id,
                                    unit_name: member.unit_name,
                                  })
                                }
                                aria-label={`Add ${member.name} to shopping`}
                              >
                                Add to shopping
                              </button>
                            )}
                          </div>
                        )}
                      </li>
                    )
                  })}
                </ul>
                </CollapsibleSection>
              )}
            </>
          ) : null
        ) : !busy && inventory && !inventory.products.length ? (
          <EmptyState
            icon="pantry"
            title="Your pantry is empty"
            description="Record foods you have at home so you can track quantities, storage places, and expiry dates."
            action={
              <button type="button" className="primary" onClick={() => open('add')}>
                <Icon name="plus" />
                <span>Add food to pantry</span>
              </button>
            }
          />
        ) : inventory && !products.length ? (
          <EmptyState
            icon="search"
            title="No matching foods"
            description="Try a different search term or clear your storage filter."
            action={
              (search || selectedLocation || lowOnly) ? (
                <button
                  type="button"
                  className="btn-sm"
                  onClick={() => {
                    setSearch('')
                    setSelectedLocation('')
                    setLowOnly(false)
                  }}
                >
                  Show all foods
                </button>
              ) : undefined
            }
          />
        ) : (
          <div className="pantry-groups">
            {locationGroups.map(group => {
              const lowInGroup = group.items.filter(item => item.running_low).length
              const previewNames = group.items
                .slice(0, 3)
                .map(item => item.name)
                .join(', ')
              const summaryText =
                group.items.length > 3 ? `${previewNames} +${group.items.length - 3} more` : previewNames
              const groupIsFreezer =
                group.locationId !== null && Boolean(locationMetaById.get(group.locationId)?.is_freezer)
              return (
                <CollapsibleSection
                  key={group.key}
                  id={group.sectionId}
                  title={group.label}
                  icon={groupIsFreezer ? 'snowflake' : 'pantry'}
                  count={group.items.length}
                  status={
                    lowInGroup > 0 ? (
                      <Badge tone="warn" icon="alert">
                        {lowInGroup} running low
                      </Badge>
                    ) : groupIsFreezer ? (
                      <Badge tone="cold" icon="snowflake">
                        Freezer
                      </Badge>
                    ) : undefined
                  }
                  defaultExpanded={true}
                  forceExpanded={Boolean(searchLower || selectedLocation || lowOnly)}
                  collapsedSummary={summaryText}
                  className="pantry-group-section"
                >
                  <ul className="inventory-cards">
                    {group.items.map(item => {
                      const places = productLocationBadges(item.entries)
                      const primaryCold = places.some(place => isColdPlace(place.locationId, place.label))
                      return (
                        <li className="canister" key={item.id}>
                          <div className={`canister-stripe${primaryCold ? '' : ' is-dry'}`} aria-hidden="true" />
                          <div className="canister-main">
                            <div className="stock-card-heading">
                              <div className="stock-card-title">
                                <h3>{item.name}</h3>
                                <div className="stock-stamps">
                                  {places.map(place => (
                                    <Badge
                                      key={place.key}
                                      tone={isColdPlace(place.locationId, place.label) ? 'cold' : 'dry'}
                                    >
                                      {place.label}
                                    </Badge>
                                  ))}
                                  {item.running_low && (
                                    <Badge tone="warn" icon="alert">
                                      Running low
                                    </Badge>
                                  )}
                                </div>
                              </div>
                              <p className="stock-total">
                                {item.amount}{' '}
                                <span>{item.unit_name ?? 'Unit unavailable'}</span>
                              </p>
                            </div>

                            {item.entries.length > 1 ? (
                              <CollapsibleSection
                                id={`pantry.batches.${item.id}`}
                                title="Batch details"
                                headingLevel={4}
                                variant="inline"
                                count={item.entries.length}
                                defaultExpanded={true}
                                persist={false}
                                collapsedSummary={batchSummary(
                                  item.entries,
                                  inventory?.today ?? '',
                                  inventory?.track_dates ?? true,
                                )}
                                className="pantry-batches-disclosure"
                              >
                                <ul className="stock-batches">
                                  {item.entries.map(entry => (
                                    <li key={entry.id}>
                                      <div className="batch-row-main">
                                        <strong>
                                          {entry.amount} {item.unit_name}
                                        </strong>{' '}
                                        · {entry.location_name ?? 'Location unavailable'}
                                        {entry.opened ? ' · opened' : ''}
                                      </div>
                                      <small>{expiry(entry, inventory?.today ?? '', inventory?.track_dates ?? true)}</small>
                                      {entry.note && <small>{entry.note}</small>}
                                    </li>
                                  ))}
                                </ul>
                              </CollapsibleSection>
                            ) : (
                              <ul className="stock-batches">
                                {item.entries.map(entry => (
                                  <li key={entry.id}>
                                    <div className="batch-row-main">
                                      <strong>
                                        {entry.amount} {item.unit_name}
                                      </strong>{' '}
                                      · {entry.location_name ?? 'Location unavailable'}
                                      {entry.opened ? ' · opened' : ''}
                                    </div>
                                    <small>{expiry(entry, inventory?.today ?? '', inventory?.track_dates ?? true)}</small>
                                    {entry.note && <small>{entry.note}</small>}
                                  </li>
                                ))}
                              </ul>
                            )}
                            {item.manage_reason && <p className="muted manage-reason">{item.manage_reason}</p>}
                          </div>
                          <div className="canister-foot">
                            <button
                              type="button"
                              className="canister-buy"
                              disabled={busy || productBusy || Boolean(item.manage_reason)}
                              onClick={() => {
                                choose(item.name, {
                                  id: item.id,
                                  name: item.name,
                                  unit_id: item.unit_id,
                                  unit_name: item.unit_name,
                                })
                                setLocation('')
                                open('add')
                              }}
                              aria-label={`Bought more ${item.name}`}
                            >
                              + Bought more
                            </button>
                            <button
                              type="button"
                              disabled={busy || productBusy || Boolean(item.manage_reason)}
                              onClick={() => {
                                choose(item.name, {
                                  id: item.id,
                                  name: item.name,
                                  unit_id: item.unit_id,
                                  unit_name: item.unit_name,
                                })
                                open('consume')
                              }}
                              aria-label={`Use some ${item.name}`}
                            >
                              Used some
                            </button>
                            {onShopFor && item.unit_id && !item.manage_reason && (
                              <button
                                type="button"
                                className="btn-sm"
                                disabled={busy || productBusy}
                                onClick={() =>
                                  onShopFor({
                                    id: item.id,
                                    name: item.name,
                                    unit_id: item.unit_id,
                                    unit_name: item.unit_name,
                                  })
                                }
                                aria-label={`Add ${item.name} to shopping`}
                              >
                                Add to shopping
                              </button>
                            )}
                          </div>
                        </li>
                      )
                    })}
                  </ul>
                </CollapsibleSection>
              )
            })}
          </div>
        )}
      </section>

      {mode === 'browse' && (
        <Fab
          label="Add food"
          icon="plus"
          disabled={busy || productBusy}
          onClick={() => open('add')}
        />
      )}

      <footer>Pantrybox · Powered by Grocy</footer>
    </main>
  )
}
