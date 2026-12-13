import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import type { ProductDetails } from './api'
import {
  addSavedListProduct,
  createSavedList,
  normalizeSavedListName,
  removeSavedListProduct,
  SavedListError,
} from './savedListsApi'
import type { SavedListSummary } from './savedListsApi'
import { clearSessionDraft, readSessionDraft, saveSessionDraftNow } from './sessionDraft'
import { CollapsibleSection } from './components/ui'

const RECOVERY_KEY = 'savedLists.product.recovery'

export default function ProductSavedLists({
  product,
  savedLists,
  savedListsUnavailable,
  disabled,
  onRefresh,
  onChanged,
}: {
  product: ProductDetails
  savedLists: SavedListSummary[] | null
  savedListsUnavailable: boolean
  disabled: boolean
  onRefresh: () => Promise<boolean>
  onChanged: () => void
}) {
  const [targetListId, setTargetListId] = useState('')
  const [creating, setCreating] = useState(false)
  const [newListName, setNewListName] = useState('')
  const [createdList, setCreatedList] = useState<SavedListSummary | null>(null)
  const [busy, setBusy] = useState(false)
  const [locked, setLocked] = useState(() => readSessionDraft(RECOVERY_KEY) === true)
  const [error, setError] = useState('')
  const [status, setStatus] = useState('')
  const pending = useRef(false)
  const active = useRef(true)

  useEffect(() => {
    active.current = true
    return () => {
      active.current = false
    }
  }, [])

  useEffect(() => {
    setTargetListId('')
    setCreating(false)
    setNewListName('')
    setCreatedList(null)
    setError('')
    setStatus('')
  }, [product.id])

  const memberLists = (savedLists ?? []).filter(list => list.product_ids.includes(product.id))
  const availableLists = (savedLists ?? []).filter(list => !list.product_ids.includes(product.id))
  const normalizedNew = normalizeSavedListName(newListName)
  const duplicateNew = Boolean(
    normalizedNew && (savedLists ?? []).some(list => normalizeSavedListName(list.name) === normalizedNew),
  )
  const writeDisabled = disabled || busy || locked || savedListsUnavailable

  async function handleRefresh() {
    if (pending.current) return
    pending.current = true
    setBusy(true)
    setError('')
    setStatus('')
    try {
      const ok = await onRefresh()
      if (!active.current) return
      if (ok) {
        clearSessionDraft(RECOVERY_KEY)
        setLocked(false)
        setStatus('Saved lists refreshed.')
      } else {
        setError('Saved lists could not be refreshed. Try again later.')
      }
    } finally {
      pending.current = false
      if (active.current) setBusy(false)
    }
  }

  async function runMembershipWrite<T>(
    operation: () => Promise<T>,
    onSuccess: (result: T) => void,
  ) {
    if (pending.current || writeDisabled) return
    pending.current = true
    setBusy(true)
    setError('')
    setStatus('')
    saveSessionDraftNow(RECOVERY_KEY, true)
    let saved = false
    try {
      const result = await operation()
      saved = true
      const refreshed = await onRefresh()
      if (!active.current) return
      if (!refreshed) {
        setLocked(true)
        setError(
          'Your saved-list change was saved, but saved lists could not be reloaded. Refresh saved lists before making another change.',
        )
        return
      }
      clearSessionDraft(RECOVERY_KEY)
      setLocked(false)
      onSuccess(result)
      onChanged()
    } catch (failure) {
      if (!active.current) return
      const definitePreWrite = !saved && failure instanceof SavedListError && !failure.uncertain
      if (definitePreWrite) {
        clearSessionDraft(RECOVERY_KEY)
        setLocked(false)
        if (failure.code === 'not_found' || failure.code === 'duplicate') {
          void onRefresh()
        }
      } else {
        setLocked(true)
      }
      setError(
        failure instanceof SavedListError
          ? failure.message
          : 'The saved-list change could not be confirmed. Refresh saved lists before trying again.',
      )
    } finally {
      pending.current = false
      if (active.current) setBusy(false)
    }
  }

  function handleAdd(listId: string, listName: string) {
    if (!listId) return
    void runMembershipWrite(
      () => addSavedListProduct(listId, product.id),
      () => {
        setTargetListId('')
        if (createdList?.id === listId) setCreatedList(null)
        setStatus(`Added ${product.name} to "${listName}".`)
      },
    )
  }

  function handleRemove(list: SavedListSummary) {
    void runMembershipWrite(
      () => removeSavedListProduct(list.id, product.id),
      () => {
        setStatus(`Removed ${product.name} from "${list.name}". The product itself was not deleted.`)
      },
    )
  }

  function handleCreateList(event: FormEvent) {
    event.preventDefault()
    const trimmed = newListName.trim()
    if (!trimmed || duplicateNew) return
    void runMembershipWrite(
      () => createSavedList(trimmed),
      created => {
        setCreating(false)
        setNewListName('')
        setTargetListId(created.id)
        setCreatedList(created)
        setStatus(`Created saved list "${created.name}". Choose the button below to add ${product.name} to it.`)
      },
    )
  }

  const chosenTarget = availableLists.find(list => list.id === targetListId) ?? null
  const pendingCreated = createdList && !memberLists.some(list => list.id === createdList.id) ? createdList : null

  return (
    <CollapsibleSection
      id="products.detail.saved-lists"
      title="Saved lists"
      regionLabel="Product saved lists"
      icon="list"
      headingLevel={3}
      variant="subtle"
      className="product-saved-lists"
      count={savedLists !== null ? memberLists.length : undefined}
      defaultExpanded={true}
      forceExpanded={Boolean(error || locked || creating || savedListsUnavailable)}
      collapsedSummary={
        memberLists.length > 0
          ? memberLists.map(list => list.name).join(', ')
          : 'Not in any saved lists yet'
      }
    >
      {(locked || savedListsUnavailable) && (
        <div className="product-saved-lists-head">
          <button type="button" className="btn-sm" disabled={busy} onClick={() => void handleRefresh()}>
            Refresh saved lists
          </button>
        </div>
      )}

      {locked && (
        <p role="alert" className="message error">
          Saved-list updates are paused until Refresh saved lists succeeds.
        </p>
      )}
      {error && (
        <p role="alert" className="message error">
          {error}
        </p>
      )}
      {status && <p role="status">{status}</p>}

      {savedListsUnavailable ? (
        <p className="muted">
          Saved lists are currently unavailable. Product details and edits remain available.
        </p>
      ) : savedLists === null ? (
        <p className="muted" role="status">
          Loading saved lists...
        </p>
      ) : (
        <>
          {memberLists.length === 0 ? (
            <p className="muted">Not in any saved lists yet.</p>
          ) : (
            <ul className="product-saved-list-members" aria-label="Saved lists containing this product">
              {memberLists.map(list => (
                <li key={list.id}>
                  <span>{list.name}</span>
                  <button
                    type="button"
                    className="btn-sm"
                    disabled={writeDisabled}
                    aria-label={`Remove ${product.name} from ${list.name}`}
                    onClick={() => handleRemove(list)}
                  >
                    Remove
                  </button>
                </li>
              ))}
            </ul>
          )}

          {!product.active ? (
            <p className="muted">
              Inactive products cannot be added to saved lists, though existing memberships can still be removed.
            </p>
          ) : (
            <>
              {pendingCreated && (
                <div className="message" role="status">
                  <p>
                    Saved list <strong>{pendingCreated.name}</strong> is ready. Add {product.name} to it now?
                  </p>
                  <div className="product-actions">
                    <button
                      type="button"
                      className="btn-sm primary"
                      disabled={writeDisabled}
                      onClick={() => handleAdd(pendingCreated.id, pendingCreated.name)}
                    >
                      Add {product.name} to {pendingCreated.name}
                    </button>
                    <button
                      type="button"
                      className="btn-sm"
                      disabled={busy}
                      onClick={() => setCreatedList(null)}
                    >
                      Not now
                    </button>
                  </div>
                </div>
              )}

              {availableLists.length > 0 && (
                <div className="product-saved-list-add">
                  <label>
                    <span className="mono-meta">Add to saved list</span>
                    <select
                      value={targetListId}
                      disabled={writeDisabled}
                      onChange={event => {
                        setTargetListId(event.target.value)
                        setError('')
                      }}
                    >
                      <option value="">Choose a saved list</option>
                      {availableLists.map(list => (
                        <option key={list.id} value={list.id}>
                          {list.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <button
                    type="button"
                    className="btn-sm"
                    disabled={writeDisabled || !chosenTarget}
                    onClick={() => {
                      if (chosenTarget) handleAdd(chosenTarget.id, chosenTarget.name)
                    }}
                  >
                    Add to list
                  </button>
                </div>
              )}

              {!creating ? (
                <div className="product-actions">
                  <button
                    type="button"
                    className="btn-sm"
                    disabled={writeDisabled}
                    onClick={() => {
                      setCreating(true)
                      setError('')
                    }}
                  >
                    Create saved list
                  </button>
                </div>
              ) : (
                <form
                  className="product-saved-list-create"
                  aria-label="Create saved list from product"
                  onSubmit={handleCreateList}
                >
                  <fieldset disabled={writeDisabled}>
                    <legend>New saved list</legend>
                    <label>
                      <span className="mono-meta">Saved list name</span>
                      <input
                        type="text"
                        required
                        maxLength={100}
                        value={newListName}
                        placeholder="For example, Baking supplies"
                        onChange={event => {
                          setNewListName(event.target.value)
                          setError('')
                        }}
                      />
                    </label>
                    {duplicateNew && (
                      <p role="status" className="message">
                        A saved list with this name already exists.
                      </p>
                    )}
                    <div className="product-actions">
                      <button
                        type="submit"
                        className="btn-sm primary"
                        disabled={!newListName.trim() || duplicateNew}
                      >
                        Save new list
                      </button>
                      <button
                        type="button"
                        className="btn-sm"
                        disabled={busy}
                        onClick={() => {
                          setCreating(false)
                          setNewListName('')
                        }}
                      >
                        Cancel
                      </button>
                    </div>
                  </fieldset>
                </form>
              )}
            </>
          )}
        </>
      )}
    </CollapsibleSection>
  )
}
