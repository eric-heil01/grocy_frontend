import { useCallback, useEffect, useId, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { Badge, EmptyState, ErrorState, Fab, LoadingState } from './components/ui'
import Icon from './Icon'
import LocationCreateForm from './LocationCreateForm'
import {
  buildLocationPatch,
  getLocation,
  getLocations,
  LocationError,
  updateLocation,
  validateLocationFields,
} from './locationsApi'
import type { LocationDetails } from './locationsApi'
import { clearSessionDraft, readSessionDraft, saveSessionDraftNow } from './sessionDraft'
import './Locations.css'

const EDIT_RECOVERY_KEY = 'locations.edit.recovery'

function sortLocations(list: LocationDetails[]): LocationDetails[] {
  return [...list].sort(
    (a, b) => a.name.toLocaleLowerCase().localeCompare(b.name.toLocaleLowerCase()) || a.id - b.id,
  )
}

export default function LocationManager({
  locationRevision = 0,
  onLocationsChanged,
  onAttentionChange,
}: {
  locationRevision?: number
  onLocationsChanged?: () => void
  onAttentionChange?: (needsAttention: boolean) => void
}) {
  const editFormId = useId()
  const [locations, setLocations] = useState<LocationDetails[] | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [creating, setCreating] = useState(false)

  const [editing, setEditing] = useState<LocationDetails | null>(null)
  const [editName, setEditName] = useState('')
  const [editDescription, setEditDescription] = useState('')
  const [editIsFreezer, setEditIsFreezer] = useState(false)
  const [editError, setEditError] = useState('')
  const [staleConflict, setStaleConflict] = useState(false)
  const [latestSnapshot, setLatestSnapshot] = useState<LocationDetails | null>(null)

  const [busy, setBusy] = useState(false)
  const [editLocked, setEditLocked] = useState(() => readSessionDraft(EDIT_RECOVERY_KEY) === true)
  const [status, setStatus] = useState('')
  const [globalError, setGlobalError] = useState('')

  const pending = useRef(false)
  const mounted = useRef(true)
  const loadSeq = useRef(0)
  const editNameRef = useRef<HTMLInputElement>(null)
  const editDescRef = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const fetchLocations = useCallback(async (signal?: AbortSignal) => {
    const seq = ++loadSeq.current
    try {
      const list = await getLocations(signal)
      if (signal?.aborted || !mounted.current || seq !== loadSeq.current) return null
      setLocations(sortLocations(list))
      setLoadError('')
      return list
    } catch (failure) {
      if (signal?.aborted || !mounted.current || seq !== loadSeq.current) return null
      setLoadError(
        failure instanceof LocationError ? failure.message : 'Storage locations could not be loaded.',
      )
      return null
    } finally {
      if (!signal?.aborted && mounted.current && seq === loadSeq.current) {
        setLoading(false)
      }
    }
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    const seq = ++loadSeq.current
    getLocations(controller.signal)
      .then(list => {
        if (controller.signal.aborted || !mounted.current || seq !== loadSeq.current) return
        setLocations(sortLocations(list))
        setLoadError('')
      })
      .catch(failure => {
        if (controller.signal.aborted || !mounted.current || seq !== loadSeq.current) return
        setLoadError(
          failure instanceof LocationError ? failure.message : 'Storage locations could not be loaded.',
        )
      })
      .finally(() => {
        if (!controller.signal.aborted && mounted.current && seq === loadSeq.current) {
          setLoading(false)
        }
      })
    return () => controller.abort()
  }, [locationRevision])

  useEffect(() => {
    const needsAttention = Boolean(
      loadError || globalError || editError || staleConflict || editLocked,
    )
    onAttentionChange?.(needsAttention)
  }, [loadError, globalError, editError, staleConflict, editLocked, onAttentionChange])

  function startEdit(loc: LocationDetails) {
    if (busy || editLocked) return
    setCreating(false)
    setEditing(loc)
    setEditName(loc.name)
    setEditDescription(loc.description ?? '')
    setEditIsFreezer(loc.is_freezer)
    setEditError('')
    setStaleConflict(false)
    setLatestSnapshot(null)
    setGlobalError('')
    setStatus('')
    requestAnimationFrame(() => editNameRef.current?.focus())
  }

  function cancelEdit() {
    if (busy) return
    setEditing(null)
    setEditError('')
    setStaleConflict(false)
    setLatestSnapshot(null)
  }

  async function handleRefreshAll() {
    if (pending.current) return
    pending.current = true
    setBusy(true)
    setGlobalError('')
    setLoadError('')
    setStatus('')
    try {
      const list = await getLocations()
      if (!mounted.current) return
      const sorted = sortLocations(list)
      setLocations(sorted)
      const wasLocked = editLocked
      clearSessionDraft(EDIT_RECOVERY_KEY)
      setEditLocked(false)

      if (editing) {
        const refreshed = sorted.find(item => item.id === editing.id) ?? null
        if (!refreshed) {
          setEditing(null)
          setStaleConflict(false)
          setLatestSnapshot(null)
          setGlobalError('The storage location you were editing is no longer available.')
        } else {
          setEditing(refreshed)
          setLatestSnapshot(refreshed)
          setStaleConflict(false)
          setEditError('')
        }
      }

      setStatus(
        wasLocked
          ? 'Storage locations refreshed. Review the saved details before saving again — a matching name alone does not confirm whether your previous save succeeded.'
          : 'Storage locations refreshed.',
      )
    } catch {
      if (!mounted.current) return
      setGlobalError('Storage locations could not be refreshed. Try Refresh locations again.')
    } finally {
      pending.current = false
      if (mounted.current) setBusy(false)
    }
  }

  async function handleRefreshStaleLocation() {
    if (!editing || pending.current) return
    pending.current = true
    setBusy(true)
    setEditError('')
    setGlobalError('')
    setStatus('')
    try {
      const [latest, all] = await Promise.all([getLocation(editing.id), getLocations()])
      if (!mounted.current) return
      setLocations(sortLocations(all))
      setEditing(latest)
      setLatestSnapshot(latest)
      setStaleConflict(false)
      setStatus(
        `Refreshed ${latest.name}. Review the latest saved details below — your unfinished edits were kept so you can adjust and save again.`,
      )
      requestAnimationFrame(() => editNameRef.current?.focus())
    } catch (failure) {
      if (!mounted.current) return
      if (failure instanceof LocationError && failure.code === 'not_found') {
        setEditing(null)
        setStaleConflict(false)
        setLatestSnapshot(null)
        setGlobalError(failure.message)
        void fetchLocations()
      } else {
        setEditError('Could not refresh this storage location. Try Refresh location again.')
      }
    } finally {
      pending.current = false
      if (mounted.current) setBusy(false)
    }
  }

  async function handleSaveEdit(event: FormEvent) {
    event.preventDefault()
    if (!editing || pending.current || busy || editLocked || staleConflict) return

    const validationError = validateLocationFields(editName, editDescription)
    if (validationError) {
      setEditError(validationError)
      if (/description/i.test(validationError)) {
        editDescRef.current?.focus()
      } else {
        editNameRef.current?.focus()
      }
      return
    }

    const patch = buildLocationPatch(editing, {
      name: editName,
      description: editDescription,
      is_freezer: editIsFreezer,
    })
    if (!patch) {
      setEditing(null)
      setEditError('')
      setLatestSnapshot(null)
      setStatus('No changes to save.')
      return
    }

    pending.current = true
    setBusy(true)
    setEditError('')
    setGlobalError('')
    setStatus('')
    saveSessionDraftNow(EDIT_RECOVERY_KEY, true)

    try {
      const updated = await updateLocation(editing.id, patch)
      clearSessionDraft(EDIT_RECOVERY_KEY)
      if (!mounted.current) return
      setLocations(previous =>
        sortLocations([...(previous ?? []).filter(item => item.id !== updated.id), updated]),
      )
      setEditing(null)
      setStaleConflict(false)
      setLatestSnapshot(null)
      setEditLocked(false)
      setStatus(`Saved ${updated.name}.`)
      onLocationsChanged?.()
    } catch (failure) {
      if (!mounted.current) return
      const err =
        failure instanceof LocationError
          ? failure
          : new LocationError(
              'The storage location change may have been saved. Refresh locations and check the details before trying again.',
              'uncertain',
              true,
            )

      if (!err.uncertain) {
        clearSessionDraft(EDIT_RECOVERY_KEY)
        setEditLocked(false)
      } else {
        setEditLocked(true)
      }

      if (err.code === 'stale') {
        setStaleConflict(true)
        setEditError(err.message)
      } else if (err.code === 'not_found') {
        setEditing(null)
        setStaleConflict(false)
        setLatestSnapshot(null)
        setGlobalError(err.message)
        void fetchLocations()
      } else if (err.code === 'duplicate') {
        const conflict = err.locationId
          ? (locations ?? []).find(item => item.id === err.locationId)
          : null
        if (conflict && !conflict.active) {
          setEditError(
            `An inactive storage location named "${conflict.name}" already exists. Choose a different name.`,
          )
        } else if (conflict) {
          setEditError(
            `A storage location named "${conflict.name}" already exists. Choose a different name.`,
          )
        } else {
          setEditError(err.message)
        }
      } else {
        setEditError(err.message)
      }
    } finally {
      pending.current = false
      if (mounted.current) setBusy(false)
    }
  }

  return (
    <section className="location-manager" aria-label="Household storage locations">
      <div className="location-manager-toolbar">
        <p className="muted location-manager-note">
          Storage locations are shared across your household. Renaming a location keeps all linked
          foods and pantry stock connected to the same place.
        </p>
        <div className="location-manager-actions">
          <button
            type="button"
            className="btn-sm primary"
            disabled={busy || editLocked || loading || creating}
            onClick={() => {
              setEditing(null)
              setStaleConflict(false)
              setLatestSnapshot(null)
              setEditError('')
              setGlobalError('')
              setStatus('')
              setCreating(true)
            }}
          >
            <Icon name="plus" />
            <span>Add storage location</span>
          </button>
          <button
            type="button"
            className="btn-sm"
            disabled={busy}
            onClick={() => void handleRefreshAll()}
          >
            <Icon name="refresh" />
            <span>Refresh locations</span>
          </button>
        </div>
      </div>

      {editLocked && (
        <div role="alert" className="message error location-recovery-box">
          <p>
            {editError ||
              'A previous storage location edit could not be confirmed. Refresh locations and check the saved details before editing again.'}
          </p>
          <p>No change will be retried automatically.</p>
          <div className="location-form-actions">
            <button
              type="button"
              className="btn-sm primary"
              disabled={busy}
              onClick={() => void handleRefreshAll()}
            >
              <Icon name="refresh" />
              <span>Refresh locations</span>
            </button>
          </div>
        </div>
      )}

      {globalError && !editLocked && (
        <div role="alert" className="message error">
          <p>{globalError}</p>
        </div>
      )}

      {status && (
        <p role="status" className="message">
          {status}
        </p>
      )}

      {creating && (
        <LocationCreateForm
          recoveryScope="settings"
          existingLocations={locations ?? []}
          heading="Add storage location"
          cancelLabel="Cancel"
          allowSelectExisting={false}
          onLocationsRefreshed={refreshed => setLocations(sortLocations(refreshed))}
          onChoose={created => {
            setLocations(previous =>
              sortLocations([...(previous ?? []).filter(item => item.id !== created.id), created]),
            )
            setCreating(false)
            setGlobalError('')
            setStatus(`Saved ${created.name}.`)
            onLocationsChanged?.()
          }}
          onCancel={() => setCreating(false)}
        />
      )}

      {loading && locations === null ? (
        <LoadingState message="Loading storage locations..." />
      ) : loadError && locations === null ? (
        <ErrorState
          title="Could not load storage locations"
          message={loadError}
          action={
            <button type="button" className="btn-sm primary" onClick={() => void handleRefreshAll()}>
              Try again
            </button>
          }
        />
      ) : locations !== null && locations.length === 0 ? (
        <EmptyState
          icon="map-pin"
          title="No storage locations yet"
          description="Add places like Fridge, Pantry, or Garage freezer so your household can organize foods."
          action={
            !creating ? (
              <button
                type="button"
                className="primary"
                disabled={busy || editLocked}
                onClick={() => setCreating(true)}
              >
                <Icon name="plus" />
                <span>Add storage location</span>
              </button>
            ) : undefined
          }
        />
      ) : locations !== null ? (
        <ul className="location-list" aria-label="Storage locations list">
          {locations.map(loc => {
            const isEditing = editing?.id === loc.id
            return (
              <li
                key={loc.id}
                className={`location-row${!loc.active ? ' is-inactive' : ''}${isEditing ? ' is-editing' : ''}`}
                data-location-id={loc.id}
              >
                <div className="location-row-head">
                  <div className="location-row-copy">
                    <div className="location-row-title">
                      <Icon name={loc.is_freezer ? 'snowflake' : 'map-pin'} />
                      <strong className="location-row-name">{loc.name}</strong>
                      {loc.is_freezer && (
                        <Badge tone="cold" icon="snowflake">
                          Freezer
                        </Badge>
                      )}
                      {!loc.active && <Badge tone="warn">Inactive</Badge>}
                    </div>
                    {loc.description && <p className="location-row-desc">{loc.description}</p>}
                  </div>
                  {!isEditing && (
                    <div className="location-row-controls">
                      <button
                        type="button"
                        className="btn-sm"
                        disabled={busy || editLocked}
                        aria-label={`Edit ${loc.name}`}
                        onClick={() => startEdit(loc)}
                      >
                        <Icon name="edit" />
                        <span>Edit</span>
                      </button>
                    </div>
                  )}
                </div>

                {isEditing && (
                  <form
                    className="location-form"
                    aria-label={`Edit ${editing.name}`}
                    noValidate
                    onSubmit={event => void handleSaveEdit(event)}
                  >
                    {staleConflict && (
                      <div role="alert" className="message error location-recovery-box">
                        <p>{editError}</p>
                        <p>Your unfinished edits are still below. Refresh first to see the latest saved record.</p>
                        <div className="location-form-actions">
                          <button
                            type="button"
                            className="btn-sm primary"
                            disabled={busy}
                            onClick={() => void handleRefreshStaleLocation()}
                          >
                            <Icon name="refresh" />
                            <span>Refresh location</span>
                          </button>
                        </div>
                      </div>
                    )}

                    {!staleConflict && !editLocked && editError && (
                      <p role="alert" className="message error">
                        {editError}
                      </p>
                    )}

                    {latestSnapshot && latestSnapshot.id === editing.id && (
                      <aside className="location-latest-card" aria-label="Latest saved location details">
                        <span className="mono-meta">Latest saved in Grocy</span>
                        <dl>
                          <div>
                            <dt>Name:</dt>
                            <dd>{latestSnapshot.name}</dd>
                          </div>
                          <div>
                            <dt>Description:</dt>
                            <dd>{latestSnapshot.description ?? 'None'}</dd>
                          </div>
                          <div>
                            <dt>Freezer:</dt>
                            <dd>{latestSnapshot.is_freezer ? 'Yes' : 'No'}</dd>
                          </div>
                        </dl>
                        <div className="location-form-actions">
                          <button
                            type="button"
                            className="btn-sm"
                            disabled={busy}
                            onClick={() => {
                              setEditName(latestSnapshot.name)
                              setEditDescription(latestSnapshot.description ?? '')
                              setEditIsFreezer(latestSnapshot.is_freezer)
                              setEditError('')
                            }}
                          >
                            Load latest values into form
                          </button>
                        </div>
                      </aside>
                    )}

                    <fieldset disabled={busy || editLocked}>
                      <legend className="sr-only">Edit {editing.name}</legend>

                      <div className="location-field">
                        <label htmlFor={`${editFormId}-name-${loc.id}`} className="mono-meta">
                          Location name
                        </label>
                        <input
                          ref={editNameRef}
                          id={`${editFormId}-name-${loc.id}`}
                          type="text"
                          required
                          maxLength={100}
                          value={editName}
                          onChange={event => setEditName(event.target.value)}
                        />
                      </div>

                      <div className="location-field">
                        <label htmlFor={`${editFormId}-desc-${loc.id}`} className="mono-meta">
                          Description (optional)
                        </label>
                        <textarea
                          ref={editDescRef}
                          id={`${editFormId}-desc-${loc.id}`}
                          rows={2}
                          maxLength={500}
                          value={editDescription}
                          placeholder="Leave blank to clear description"
                          onChange={event => setEditDescription(event.target.value)}
                        />
                      </div>

                      <label className="location-check" htmlFor={`${editFormId}-freezer-${loc.id}`}>
                        <input
                          id={`${editFormId}-freezer-${loc.id}`}
                          type="checkbox"
                          checked={editIsFreezer}
                          onChange={event => setEditIsFreezer(event.target.checked)}
                        />
                        <span>This is a freezer</span>
                      </label>
                    </fieldset>

                    <div className="location-form-actions">
                      <button
                        type="submit"
                        className="primary"
                        disabled={busy || editLocked || staleConflict}
                      >
                        {busy ? 'Saving...' : 'Save changes'}
                      </button>
                      <button type="button" className="btn-sm" disabled={busy} onClick={cancelEdit}>
                        Cancel
                      </button>
                    </div>
                  </form>
                )}
              </li>
            )
          })}
        </ul>
      ) : null}

      {locations !== null && !creating && !editing && !editLocked && (
        <Fab
          label="Add location"
          icon="plus"
          disabled={busy}
          onClick={() => {
            setGlobalError('')
            setStatus('')
            setCreating(true)
          }}
        />
      )}
    </section>
  )
}
