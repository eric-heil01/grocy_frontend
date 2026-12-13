import { useCallback, useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import type { ProductOption } from './api'
import ProductPicker from './ProductPicker'
import SavedListPortability from './SavedListPortability'
import {
  addSavedListProduct,
  createSavedList,
  deleteSavedList,
  getSavedListDetail,
  getSavedLists,
  isUuid,
  normalizeSavedListName,
  removeSavedListProduct,
  renameSavedList,
  reorderSavedListProducts,
  SavedListError,
} from './savedListsApi'
import type { SavedListDetail, SavedListProduct, SavedListSummary } from './savedListsApi'
import { clearSessionDraft, readSessionDraft, saveSessionDraftNow, useSessionDraft } from './sessionDraft'

const RECOVERY_KEY = 'savedLists.recovery'

function itemLabel(item: SavedListProduct): string {
  if (item.name) return item.name
  if (item.status === 'missing') return `Removed product (#${item.grocy_product_id})`
  return `Product #${item.grocy_product_id}`
}

function itemMeta(item: SavedListProduct): string {
  const parts = [item.location_name, item.unit_name].filter((part): part is string => Boolean(part))
  return parts.join(' / ')
}

export default function SavedListManager({
  productRevision = 0,
  savedListRevision = 0,
  onProductCreated,
  onSavedListsChanged,
}: {
  productRevision?: number
  savedListRevision?: number
  onProductCreated?: () => void
  onSavedListsChanged?: () => void
}) {
  const [lists, setLists] = useState<SavedListSummary[] | null>(null)
  const [listsError, setListsError] = useState('')
  const [selectedId, setSelectedId] = useSessionDraft<string | null>(
    'savedLists.selected',
    null,
    value => (isUuid(value) ? value : null),
  )
  const [detail, setDetail] = useState<SavedListDetail | null>(null)
  const [detailError, setDetailError] = useState('')
  const [loadingLists, setLoadingLists] = useState(true)
  const [loadingDetail, setLoadingDetail] = useState(false)
  const [busy, setBusy] = useState(false)
  const [productBusy, setProductBusy] = useState(false)
  const [storageUnavailable, setStorageUnavailable] = useState(false)
  const [locked, setLocked] = useState(() => readSessionDraft(RECOVERY_KEY) === true)
  const [staleListId, setStaleListId] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [status, setStatus] = useState('')

  const [newName, setNewName] = useState('')
  const [renameValue, setRenameValue] = useState('')
  const [confirmingDelete, setConfirmingDelete] = useState(false)
  const [pickerQuery, setPickerQuery] = useState('')
  const [pickedProduct, setPickedProduct] = useState<ProductOption | null>(null)

  const pending = useRef(false)
  const active = useRef(true)
  const detailRef = useRef<SavedListDetail | null>(null)
  const detailRequestSeq = useRef(0)
  const listRequestSeq = useRef(0)
  const seenRevision = useRef(savedListRevision)
  const addProductButton = useRef<HTMLButtonElement>(null)
  const detailHeading = useRef<HTMLHeadingElement>(null)

  useEffect(() => {
    detailRef.current = detail
  }, [detail])

  useEffect(() => {
    active.current = true
    return () => {
      active.current = false
    }
  }, [])

  const loadListDetail = useCallback(
    async (listId: string, signal?: AbortSignal) => {
      const requestId = ++detailRequestSeq.current
      setLoadingDetail(true)
      setDetailError('')
      // Clear any previous list details immediately so another list cannot be edited while loading.
      if (detailRef.current?.id !== listId) {
        detailRef.current = null
        setDetail(null)
        setRenameValue('')
        setConfirmingDelete(false)
      }
      try {
        const loaded = await getSavedListDetail(listId, signal)
        if (signal?.aborted || !active.current || requestId !== detailRequestSeq.current) return null
        detailRef.current = loaded
        setDetail(loaded)
        setRenameValue(loaded.name)
        setConfirmingDelete(false)
        setDetailError('')
        setStorageUnavailable(false)
        return loaded
      } catch (failure) {
        if (signal?.aborted || !active.current || requestId !== detailRequestSeq.current) return null
        detailRef.current = null
        setDetail(null)
        setRenameValue('')
        setConfirmingDelete(false)
        if (failure instanceof SavedListError && failure.code === 'not_found') {
          setSelectedId(null)
          setLists(previous => (previous ? previous.filter(item => item.id !== listId) : previous))
          setError(failure.message)
          return null
        }
        if (failure instanceof SavedListError && failure.code === 'storage_unavailable') {
          setStorageUnavailable(true)
        }
        setDetailError(
          failure instanceof SavedListError ? failure.message : 'Saved list details could not be loaded.',
        )
        return null
      } finally {
        if (!signal?.aborted && active.current && requestId === detailRequestSeq.current) {
          setLoadingDetail(false)
        }
      }
    },
    [setSelectedId],
  )

  useEffect(() => {
    const controller = new AbortController()
    const requestId = ++listRequestSeq.current
    setLoadingLists(true)
    setListsError('')
    getSavedLists(controller.signal)
      .then(result => {
        if (controller.signal.aborted || !active.current || requestId !== listRequestSeq.current) return
        setLists(result)
        setListsError('')
        setStorageUnavailable(false)
        setSelectedId(previous => (previous && result.some(item => item.id === previous) ? previous : null))
      })
      .catch(failure => {
        if (controller.signal.aborted || !active.current || requestId !== listRequestSeq.current) return
        if (failure instanceof SavedListError && failure.code === 'storage_unavailable') {
          setStorageUnavailable(true)
        }
        setListsError(failure instanceof SavedListError ? failure.message : 'Saved lists could not be loaded.')
      })
      .finally(() => {
        if (!controller.signal.aborted && active.current && requestId === listRequestSeq.current) {
          setLoadingLists(false)
        }
      })
    return () => controller.abort()
  }, [setSelectedId])

  useEffect(() => {
    if (savedListRevision === seenRevision.current) return
    seenRevision.current = savedListRevision
    if (pending.current || locked) return
    const controller = new AbortController()
    const requestId = ++listRequestSeq.current
    getSavedLists(controller.signal)
      .then(result => {
        if (controller.signal.aborted || !active.current || requestId !== listRequestSeq.current) return
        setLists(result)
        setListsError('')
        setStorageUnavailable(false)
        if (selectedId && result.some(item => item.id === selectedId)) {
          void loadListDetail(selectedId, controller.signal)
        } else if (selectedId) {
          detailRef.current = null
          setDetail(null)
          setSelectedId(null)
        }
      })
      .catch(() => {
        // Keep current view if background sync fails; user can refresh explicitly.
      })
    return () => controller.abort()
  }, [savedListRevision, locked, selectedId, loadListDetail, setSelectedId])

  useEffect(() => {
    if (!selectedId) {
      detailRequestSeq.current += 1
      detailRef.current = null
      setDetail(null)
      setDetailError('')
      setRenameValue('')
      setConfirmingDelete(false)
      setLoadingDetail(false)
      return
    }
    if (detailRef.current?.id === selectedId) return
    const controller = new AbortController()
    void loadListDetail(selectedId, controller.signal)
    return () => controller.abort()
  }, [selectedId, loadListDetail])

  async function refresh(): Promise<boolean> {
    if (pending.current || productBusy) return false
    pending.current = true
    const listReq = ++listRequestSeq.current
    const detailReq = ++detailRequestSeq.current
    setBusy(true)
    setError('')
    setListsError('')
    setDetailError('')
    setStatus('')
    try {
      const nextLists = await getSavedLists()
      if (!active.current || listReq !== listRequestSeq.current) return false
      setLists(nextLists)
      setStorageUnavailable(false)
      let nextDetail: SavedListDetail | null = null
      let targetId = selectedId
      if (targetId && !nextLists.some(item => item.id === targetId)) {
        targetId = null
        detailRef.current = null
        setSelectedId(null)
        setDetail(null)
      } else if (targetId) {
        nextDetail = await getSavedListDetail(targetId)
        if (!active.current || detailReq !== detailRequestSeq.current) return false
        detailRef.current = nextDetail
        setDetail(nextDetail)
        setRenameValue(nextDetail.name)
      }
      clearSessionDraft(RECOVERY_KEY)
      setLocked(false)
      setStaleListId(null)
      setConfirmingDelete(false)
      setStatus(
        targetId && nextDetail
          ? `Saved lists refreshed. Review "${nextDetail.name}" before making another change.`
          : 'Saved lists refreshed.',
      )
      return true
    } catch (failure) {
      if (!active.current) return false
      const message =
        failure instanceof SavedListError
          ? failure.message
          : 'Saved lists could not be refreshed. Try Refresh saved lists again.'
      if (failure instanceof SavedListError && failure.code === 'storage_unavailable') {
        setStorageUnavailable(true)
      }
      if (lists === null) setListsError(message)
      setError(message)
      return false
    } finally {
      pending.current = false
      if (active.current) setBusy(false)
    }
  }

  async function runMutation<T>(
    affectedListId: string | null,
    operation: () => Promise<T>,
    afterWrite: (result: T) => Promise<void>,
  ) {
    if (pending.current || busy || locked || productBusy) return
    if (affectedListId && staleListId === affectedListId) return
    pending.current = true
    setBusy(true)
    setError('')
    setStatus('')
    saveSessionDraftNow(RECOVERY_KEY, true)
    let saved = false
    try {
      const result = await operation()
      saved = true
      await afterWrite(result)
      if (!active.current) return
      clearSessionDraft(RECOVERY_KEY)
      setLocked(false)
      if (affectedListId && staleListId === affectedListId) setStaleListId(null)
      if (onSavedListsChanged) {
        seenRevision.current = savedListRevision + 1
        onSavedListsChanged()
      }
    } catch (failure) {
      if (!active.current) return
      const knownPreWrite = !saved && failure instanceof SavedListError && !failure.uncertain
      if (knownPreWrite) {
        clearSessionDraft(RECOVERY_KEY)
        setLocked(false)
        if (failure.code === 'stale' && affectedListId) {
          setStaleListId(affectedListId)
        }
        if (failure.code === 'storage_unavailable') setStorageUnavailable(true)
      } else {
        setLocked(true)
      }
      setError(
        saved
          ? 'Your change was saved, but saved lists could not be reloaded. Refresh saved lists and check the current items before making another change.'
          : failure instanceof SavedListError
            ? failure.message
            : 'The change could not be confirmed. Refresh saved lists and check the current items before trying again.',
      )
    } finally {
      pending.current = false
      if (active.current) setBusy(false)
    }
  }

  function handleCreate(event: FormEvent) {
    event.preventDefault()
    const trimmed = newName.trim()
    if (!trimmed) return
    void runMutation(
      null,
      () => createSavedList(trimmed),
      async created => {
        const [nextLists, nextDetail] = await Promise.all([
          getSavedLists(),
          getSavedListDetail(created.id),
        ])
        if (!active.current) return
        setLists(nextLists)
        setListsError('')
        detailRequestSeq.current += 1
        detailRef.current = nextDetail
        setSelectedId(created.id)
        setDetail(nextDetail)
        setDetailError('')
        setRenameValue(nextDetail.name)
        setConfirmingDelete(false)
        setNewName('')
        setStatus(`Created saved list "${created.name}".`)
        requestAnimationFrame(() => detailHeading.current?.focus())
      },
    )
  }

  function handleRename(event: FormEvent) {
    event.preventDefault()
    if (!activeDetail) return
    const trimmed = renameValue.trim()
    if (!trimmed) return
    const currentId = activeDetail.id
    const expectedRevision = activeDetail.revision
    void runMutation(
      currentId,
      () => renameSavedList(currentId, trimmed, expectedRevision),
      async updated => {
        const [nextLists, nextDetail] = await Promise.all([
          getSavedLists(),
          getSavedListDetail(currentId),
        ])
        if (!active.current) return
        setLists(nextLists)
        detailRef.current = nextDetail
        setDetail(nextDetail)
        setRenameValue(nextDetail.name)
        setStatus(`Renamed saved list to "${updated.name}".`)
      },
    )
  }

  function handleDelete() {
    if (!activeDetail) return
    const deletingName = activeDetail.name
    const deletingId = activeDetail.id
    const expectedRevision = activeDetail.revision
    void runMutation(
      deletingId,
      () => deleteSavedList(deletingId, expectedRevision),
      async () => {
        const nextLists = await getSavedLists()
        if (!active.current) return
        setLists(nextLists)
        detailRequestSeq.current += 1
        detailRef.current = null
        setSelectedId(null)
        setDetail(null)
        setDetailError('')
        setRenameValue('')
        setConfirmingDelete(false)
        setPickerQuery('')
        setPickedProduct(null)
        setStatus(`Deleted saved list "${deletingName}". Products, groceries, recipes, and inventory were not changed.`)
      },
    )
  }

  function handleAddProduct(event: FormEvent) {
    event.preventDefault()
    if (!activeDetail || !pickedProduct) return
    if (activeDetail.product_ids.includes(pickedProduct.id)) return
    const currentId = activeDetail.id
    const listName = activeDetail.name
    const productToAdd = pickedProduct
    void runMutation(
      currentId,
      () => addSavedListProduct(currentId, productToAdd.id),
      async () => {
        const [nextLists, nextDetail] = await Promise.all([
          getSavedLists(),
          getSavedListDetail(currentId),
        ])
        if (!active.current) return
        setLists(nextLists)
        detailRef.current = nextDetail
        setDetail(nextDetail)
        setPickerQuery('')
        setPickedProduct(null)
        setStatus(`Added ${productToAdd.name} to "${listName}".`)
      },
    )
  }

  function handleRemoveProduct(item: SavedListProduct) {
    if (!activeDetail) return
    const currentId = activeDetail.id
    const listName = activeDetail.name
    const label = itemLabel(item)
    void runMutation(
      currentId,
      () => removeSavedListProduct(currentId, item.grocy_product_id),
      async () => {
        const [nextLists, nextDetail] = await Promise.all([
          getSavedLists(),
          getSavedListDetail(currentId),
        ])
        if (!active.current) return
        setLists(nextLists)
        detailRef.current = nextDetail
        setDetail(nextDetail)
        setStatus(`Removed ${label} from "${listName}". The product itself was not deleted.`)
      },
    )
  }

  function handleMoveProduct(index: number, direction: -1 | 1) {
    if (!activeDetail) return
    const target = index + direction
    if (target < 0 || target >= activeDetail.items.length) return
    const nextOrder = activeDetail.items.map(item => item.grocy_product_id)
    const [moved] = nextOrder.splice(index, 1)
    nextOrder.splice(target, 0, moved)
    const currentId = activeDetail.id
    const expectedRevision = activeDetail.revision
    const movedLabel = itemLabel(activeDetail.items[index])
    void runMutation(
      currentId,
      () => reorderSavedListProducts(currentId, nextOrder, expectedRevision),
      async () => {
        const [nextLists, nextDetail] = await Promise.all([
          getSavedLists(),
          getSavedListDetail(currentId),
        ])
        if (!active.current) return
        setLists(nextLists)
        detailRef.current = nextDetail
        setDetail(nextDetail)
        setStatus(`Updated order in "${nextDetail.name}" (${movedLabel} moved ${direction < 0 ? 'up' : 'down'}).`)
      },
    )
  }

  // Only show details that match the currently selected list ID and are not superseded by a load.
  const activeDetail = selectedId && !loadingDetail && detail?.id === selectedId ? detail : null
  const staleBlocked = Boolean(activeDetail && staleListId === activeDetail.id)

  const normalizedNewName = normalizeSavedListName(newName)
  const duplicateNewName = Boolean(
    normalizedNewName && lists?.some(item => normalizeSavedListName(item.name) === normalizedNewName),
  )
  const normalizedRename = normalizeSavedListName(renameValue)
  const duplicateRename = Boolean(
    activeDetail &&
      normalizedRename &&
      lists?.some(item => item.id !== activeDetail.id && normalizeSavedListName(item.name) === normalizedRename),
  )
  const alreadyMember = Boolean(activeDetail && pickedProduct && activeDetail.product_ids.includes(pickedProduct.id))
  const baseWriteDisabled = busy || locked || productBusy || storageUnavailable
  const detailWriteDisabled = baseWriteDisabled || staleBlocked

  return (
    <section className="saved-list-manager" aria-label="Household saved lists">
      <div className="saved-list-toolbar">
        <p className="muted">
          Changes here are shared across all devices in your household and never alter groceries, recipes, or inventory.
        </p>
        <button
          type="button"
          className="btn-sm"
          disabled={busy || productBusy}
          onClick={() => void refresh()}
        >
          Refresh saved lists
        </button>
      </div>

      {locked && (
        <p role="alert" className="message error">
          Saving is paused until Refresh saved lists succeeds. Review the current lists before trying again.
        </p>
      )}
      {staleBlocked && !locked && (
        <p role="alert" className="message">
          This saved list was updated elsewhere. Changes to this list are paused until Refresh saved lists succeeds so
          you can review the latest version.
        </p>
      )}
      {error && (
        <p role="alert" className="message error">
          {error}
        </p>
      )}
      {status && <p role="status">{status}</p>}

      {storageUnavailable && (
        <div className="scope-callout" role="status">
          <strong>Saved-list storage unavailable:</strong> Groceries, inventory, meals, recipes, products, and local
          device settings remain available. Try Refresh saved lists later.
        </div>
      )}

      <form className="saved-list-create" aria-label="Create saved list" onSubmit={handleCreate}>
        <fieldset disabled={baseWriteDisabled || loadingLists || lists === null}>
          <legend>Create a saved list</legend>
          <div className="saved-list-inline-form">
            <label>
              <span className="mono-meta">New saved list name</span>
              <input
                type="text"
                required
                maxLength={100}
                value={newName}
                placeholder="For example, Household essentials"
                onChange={event => {
                  setNewName(event.target.value)
                  setError('')
                }}
              />
            </label>
            <button type="submit" className="primary btn-sm" disabled={!newName.trim() || duplicateNewName}>
              Create saved list
            </button>
          </div>
          {duplicateNewName && (
            <p className="message" role="status">
              A saved list with this name already exists. Choose a different name.
            </p>
          )}
        </fieldset>
      </form>

      <div className="saved-list-workspace">
        <div className="saved-list-sidebar">
          <p className="mono-meta settings-sublabel">Existing saved lists</p>
          {loadingLists && lists === null ? (
            <p role="status">Loading saved lists...</p>
          ) : lists === null ? (
            <div role="alert" className="message error">
              <p>
                {listsError ||
                  (storageUnavailable
                    ? 'Saved-list storage is currently unavailable.'
                    : 'Saved lists could not be loaded.')}
              </p>
              <button
                type="button"
                className="btn-sm"
                disabled={busy || productBusy}
                onClick={() => void refresh()}
              >
                Retry loading lists
              </button>
            </div>
          ) : lists.length === 0 ? (
            <p className="muted">No saved lists yet. Create one above to organize reusable household products.</p>
          ) : (
            <ul className="saved-list-catalog" aria-label="Saved lists">
              {lists.map(list => {
                const isSelected = list.id === selectedId
                return (
                  <li key={list.id}>
                    <button
                      type="button"
                      className={`saved-list-card${isSelected ? ' is-selected' : ''}`}
                      aria-pressed={isSelected}
                      disabled={busy || productBusy}
                      onClick={() => {
                        if (list.id !== selectedId) {
                          detailRef.current = null
                          setDetail(null)
                          setDetailError('')
                          setRenameValue('')
                          setConfirmingDelete(false)
                          setPickerQuery('')
                          setPickedProduct(null)
                        }
                        setSelectedId(list.id)
                        setError('')
                      }}
                    >
                      <strong>{list.name}</strong>
                      <span className="mono-meta">
                        {list.item_count} {list.item_count === 1 ? 'item' : 'items'}
                      </span>
                    </button>
                  </li>
                )
              })}
            </ul>
          )}
        </div>

        <div className="saved-list-detail-pane">
          {selectedId && loadingDetail ? (
            <p role="status">Loading saved list...</p>
          ) : selectedId && detailError ? (
            <div role="alert" className="message error">
              <p>{detailError}</p>
              <button
                type="button"
                className="btn-sm"
                disabled={busy || productBusy}
                onClick={() => void loadListDetail(selectedId)}
              >
                Retry loading list
              </button>
            </div>
          ) : activeDetail ? (
            <section className="saved-list-detail" aria-label="Saved list details">
              <div className="saved-list-detail-head">
                <h3 ref={detailHeading} tabIndex={-1}>
                  {activeDetail.name}
                </h3>
                <span className="mono-meta">
                  {activeDetail.item_count} {activeDetail.item_count === 1 ? 'item' : 'items'}
                </span>
              </div>

              {!activeDetail.grocy_available && (
                <p role="status" className="message">
                  Grocy could not be reached right now. Product names and details are temporarily unavailable, but you
                  can still rename this list, delete it, or remove items.
                </p>
              )}

              <form className="saved-list-rename" aria-label="Rename saved list" onSubmit={handleRename}>
                <fieldset disabled={detailWriteDisabled}>
                  <legend className="sr-only">Rename {activeDetail.name}</legend>
                  <div className="saved-list-inline-form">
                    <label>
                      <span className="mono-meta">Saved list name</span>
                      <input
                        type="text"
                        required
                        maxLength={100}
                        value={renameValue}
                        onChange={event => {
                          setRenameValue(event.target.value)
                          setError('')
                        }}
                      />
                    </label>
                    <button
                      type="submit"
                      className="btn-sm"
                      disabled={!renameValue.trim() || renameValue.trim() === activeDetail.name || duplicateRename}
                    >
                      Rename list
                    </button>
                  </div>
                  {duplicateRename && (
                    <p className="message" role="status">
                      Another saved list already uses this name.
                    </p>
                  )}
                </fieldset>
              </form>

              <form className="saved-list-add-product" aria-label="Add product to saved list" onSubmit={handleAddProduct}>
                <fieldset disabled={detailWriteDisabled}>
                  <legend>Add a product</legend>
                  <ProductPicker
                    query={pickerQuery}
                    product={pickedProduct}
                    onChange={(nextQuery, nextProduct) => {
                      setPickerQuery(nextQuery)
                      setPickedProduct(nextProduct)
                      setError('')
                    }}
                    disabled={detailWriteDisabled}
                    revision={productRevision}
                    onCreated={() => onProductCreated?.()}
                    onBusy={setProductBusy}
                    onAfterCreate={() => addProductButton.current?.focus()}
                  />
                  {alreadyMember && pickedProduct && (
                    <p role="status" className="message">
                      {pickedProduct.name} is already in this saved list.
                    </p>
                  )}
                  <button
                    ref={addProductButton}
                    type="submit"
                    className="primary btn-sm"
                    disabled={!pickedProduct || alreadyMember}
                  >
                    Add to saved list
                  </button>
                </fieldset>
              </form>

              <div className="saved-list-members">
                <p className="mono-meta settings-sublabel">Products in this saved list</p>
                {activeDetail.items.length === 0 ? (
                  <p className="muted">
                    This saved list has no products yet. Search for a product above to add one.
                  </p>
                ) : (
                  <ol className="saved-list-items" aria-label="Saved list items">
                    {activeDetail.items.map((item, index) => {
                      const label = itemLabel(item)
                      const meta = itemMeta(item)
                      return (
                        <li key={item.grocy_product_id} className="saved-list-item-row">
                          <div className="saved-list-item-copy">
                            <div className="saved-list-item-title">
                              <strong>{label}</strong>
                              {item.status === 'inactive' && <span className="stamp">Inactive</span>}
                              {item.status === 'missing' && (
                                <span className="stamp stamp-warn">Missing in Grocy</span>
                              )}
                              {item.status === 'unavailable' && (
                                <span className="stamp">Details unavailable</span>
                              )}
                            </div>
                            {meta && <small className="muted">{meta}</small>}
                            {item.status === 'inactive' && (
                              <small className="muted">This product is marked inactive in Grocy.</small>
                            )}
                            {item.status === 'missing' && (
                              <small className="muted">
                                Confirmed missing from Grocy. Remove it here if you no longer need it in this list.
                              </small>
                            )}
                            {item.status === 'unavailable' && (
                              <small className="muted">
                                Product details are temporarily unavailable while Grocy cannot be reached.
                              </small>
                            )}
                          </div>
                          <div className="saved-list-item-controls">
                            <button
                              type="button"
                              className="btn-sm move-btn"
                              disabled={detailWriteDisabled || index === 0}
                              aria-label={`Move ${label} up`}
                              onClick={() => handleMoveProduct(index, -1)}
                            >
                              ↑
                            </button>
                            <button
                              type="button"
                              className="btn-sm move-btn"
                              disabled={detailWriteDisabled || index === activeDetail.items.length - 1}
                              aria-label={`Move ${label} down`}
                              onClick={() => handleMoveProduct(index, 1)}
                            >
                              ↓
                            </button>
                            <button
                              type="button"
                              className="btn-sm"
                              disabled={detailWriteDisabled}
                              aria-label={`Remove ${label} from ${activeDetail.name}`}
                              onClick={() => handleRemoveProduct(item)}
                            >
                              Remove
                            </button>
                          </div>
                        </li>
                      )
                    })}
                  </ol>
                )}
              </div>

              <div className="saved-list-danger">
                {!confirmingDelete ? (
                  <button
                    type="button"
                    className="btn-sm"
                    disabled={detailWriteDisabled}
                    onClick={() => setConfirmingDelete(true)}
                  >
                    Delete saved list
                  </button>
                ) : (
                  <div className="saved-list-delete-confirm" role="region" aria-label="Confirm saved list deletion">
                    <p>
                      Delete <strong>{activeDetail.name}</strong>? Deleting a saved list removes only this collection.
                      Its products, groceries, recipes, and inventory stay unchanged.
                    </p>
                    <div className="product-actions">
                      <button
                        type="button"
                        className="btn-sm remove"
                        disabled={detailWriteDisabled}
                        onClick={handleDelete}
                      >
                        Confirm delete
                      </button>
                      <button
                        type="button"
                        className="btn-sm"
                        disabled={busy}
                        onClick={() => setConfirmingDelete(false)}
                      >
                        Keep saved list
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </section>
          ) : lists && lists.length > 0 ? (
            <p className="muted">Select a saved list to view, rename, reorder, or manage its products.</p>
          ) : null}
        </div>
      </div>

      <SavedListPortability
        lists={lists}
        storageUnavailable={storageUnavailable}
        parentBusy={busy || productBusy}
        productRevision={productRevision}
        onProductCreated={onProductCreated}
        onRefreshLists={refresh}
        onImported={async () => {
          const nextLists = await getSavedLists()
          if (!active.current) return
          setLists(nextLists)
          setListsError('')
          setStorageUnavailable(false)
          if (onSavedListsChanged) {
            seenRevision.current = savedListRevision + 1
            onSavedListsChanged()
          }
        }}
      />
    </section>
  )
}
