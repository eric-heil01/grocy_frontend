import { useEffect, useId, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { Badge } from './components/ui'
import Icon from './Icon'
import {
  createLocation,
  getLocations,
  LocationError,
  normalizeLocationDescription,
  validateLocationFields,
} from './locationsApi'
import type { LocationDetails } from './locationsApi'
import { clearSessionDraft, readSessionDraft, saveSessionDraftNow } from './sessionDraft'

export interface LocationCreateFormProps {
  recoveryScope: string
  existingLocations?: LocationDetails[]
  onChoose: (location: LocationDetails, created: boolean) => void
  onCancel: () => void
  onLocationsRefreshed?: (locations: LocationDetails[]) => void
  onBusy?: (busy: boolean) => void
  cancelLabel?: string
  heading?: string
  allowSelectExisting?: boolean
}

export default function LocationCreateForm({
  recoveryScope,
  existingLocations,
  onChoose,
  onCancel,
  onLocationsRefreshed,
  onBusy,
  cancelLabel = 'Cancel',
  heading = 'Add storage location',
  allowSelectExisting = false,
}: LocationCreateFormProps) {
  const recoveryKey = `locations.create.recovery.${recoveryScope}`
  const formId = useId()
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [isFreezer, setIsFreezer] = useState(false)
  const [refreshedLocations, setRefreshedLocations] = useState<LocationDetails[] | null>(null)
  const knownLocations = refreshedLocations ?? existingLocations ?? []
  const [duplicateMatch, setDuplicateMatch] = useState<LocationDetails | null>(null)
  const [busy, setBusy] = useState(false)
  const [locked, setLocked] = useState(() => readSessionDraft(recoveryKey) === true)
  const [recoveryLocations, setRecoveryLocations] = useState<LocationDetails[] | null>(null)
  const [selectedExistingId, setSelectedExistingId] = useState('')
  const [error, setError] = useState('')
  const [status, setStatus] = useState('')

  const pending = useRef(false)
  const mounted = useRef(true)
  const nameInputRef = useRef<HTMLInputElement>(null)
  const descriptionInputRef = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    mounted.current = true
    nameInputRef.current?.focus()
    return () => {
      mounted.current = false
    }
  }, [])

  async function handleRefreshRecovery() {
    if (pending.current) return
    pending.current = true
    setBusy(true)
    onBusy?.(true)
    setError('')
    setStatus('')
    try {
      const refreshed = await getLocations()
      if (!mounted.current) return
      setRefreshedLocations(refreshed)
      setRecoveryLocations(refreshed)
      onLocationsRefreshed?.(refreshed)
      clearSessionDraft(recoveryKey)
      setLocked(false)
      setDuplicateMatch(null)
      setSelectedExistingId('')
      setStatus(
        'Storage locations refreshed. Check the saved list below before saving again — a matching name alone does not confirm whether your previous save succeeded.',
      )
    } catch {
      if (!mounted.current) return
      setError('Storage locations could not be refreshed. Try Refresh locations again before saving.')
    } finally {
      pending.current = false
      if (mounted.current) {
        setBusy(false)
        onBusy?.(false)
      }
    }
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault()
    if (pending.current || busy || locked) return

    const validationError = validateLocationFields(name, description)
    if (validationError) {
      setError(validationError)
      setDuplicateMatch(null)
      if (/description/i.test(validationError)) {
        descriptionInputRef.current?.focus()
      } else {
        nameInputRef.current?.focus()
      }
      return
    }

    pending.current = true
    setBusy(true)
    onBusy?.(true)
    setError('')
    setStatus('')
    setDuplicateMatch(null)
    saveSessionDraftNow(recoveryKey, true)

    try {
      const created = await createLocation({
        name: name.trim(),
        description: normalizeLocationDescription(description),
        is_freezer: isFreezer,
      })
      clearSessionDraft(recoveryKey)
      if (!mounted.current) return
      setLocked(false)
      setRecoveryLocations(null)
      onChoose(created, true)
    } catch (failure) {
      if (!mounted.current) return
      const err =
        failure instanceof LocationError
          ? failure
          : new LocationError(
              'The storage location may have been saved. Refresh locations and check the list before trying again.',
              'uncertain',
              true,
            )

      if (!err.uncertain) {
        clearSessionDraft(recoveryKey)
        setLocked(false)
      } else {
        setLocked(true)
      }

      if (err.code === 'duplicate') {
        let list = knownLocations
        let matched = err.locationId ? list.find(item => item.id === err.locationId) ?? null : null
        if (!matched) {
          try {
            list = await getLocations()
            if (!mounted.current) return
            setRefreshedLocations(list)
            onLocationsRefreshed?.(list)
            matched = err.locationId ? list.find(item => item.id === err.locationId) ?? null : null
          } catch {
            // Keep duplicate error message even if refresh lookup fails.
          }
        }
        setDuplicateMatch(matched)
        if (matched && !matched.active) {
          setError(
            `An inactive storage location named "${matched.name}" already exists. Choose a different name.`,
          )
        } else if (matched) {
          setError(
            allowSelectExisting
              ? `A storage location named "${matched.name}" already exists. Choose a different name or select the existing location below.`
              : `A storage location named "${matched.name}" already exists. Choose a different name.`,
          )
        } else {
          setError(err.message)
        }
      } else {
        setError(err.message)
      }
    } finally {
      pending.current = false
      if (mounted.current) {
        setBusy(false)
        onBusy?.(false)
      }
    }
  }

  const activeRecoveryLocations = (recoveryLocations ?? []).filter(item => item.active)

  return (
    <section className="location-create-panel" aria-label={heading}>
      <div className="location-form-head">
        <h3>
          <Icon name="map-pin" />
          <span>{heading}</span>
        </h3>
        <p className="muted">
          Storage locations are shared with everyone in your household.
        </p>
      </div>

      {locked && (
        <div role="alert" className="message error location-recovery-box">
          <p>
            {error ||
              'A previous storage location save could not be confirmed. Refresh locations and review the saved list before trying again.'}
          </p>
          <p>No save will be retried automatically.</p>
          <div className="location-form-actions">
            <button
              type="button"
              className="btn-sm primary"
              disabled={busy}
              onClick={() => void handleRefreshRecovery()}
            >
              <Icon name="refresh" />
              <span>Refresh locations</span>
            </button>
          </div>
        </div>
      )}

      {!locked && error && (
        <div role="alert" className="message error">
          <p>{error}</p>
          {allowSelectExisting && duplicateMatch && duplicateMatch.active && (
            <div className="location-form-actions">
              <button
                type="button"
                className="btn-sm primary"
                disabled={busy}
                onClick={() => onChoose(duplicateMatch, false)}
              >
                Use {duplicateMatch.name}
              </button>
            </div>
          )}
        </div>
      )}

      {status && (
        <p role="status" className="message">
          {status}
        </p>
      )}

      {recoveryLocations && (
        <aside className="location-recovery-list" aria-label="Refreshed storage locations">
          <p className="mono-meta">Currently saved locations ({recoveryLocations.length})</p>
          {recoveryLocations.length === 0 ? (
            <p className="muted">No storage locations are currently saved.</p>
          ) : (
            <ul className="location-recovery-items">
              {recoveryLocations.map(item => (
                <li key={item.id}>
                  <span className="location-recovery-name">
                    <strong>{item.name}</strong>
                    {item.is_freezer && (
                      <Badge tone="cold" icon="snowflake">
                        Freezer
                      </Badge>
                    )}
                    {!item.active && <Badge tone="warn">Inactive</Badge>}
                  </span>
                  {item.description && <small className="muted">{item.description}</small>}
                </li>
              ))}
            </ul>
          )}
          {allowSelectExisting && activeRecoveryLocations.length > 0 && (
            <div className="location-recovery-pick">
              <label htmlFor={`${formId}-existing-pick`}>
                <span className="mono-meta">Or use an existing active location</span>
                <select
                  id={`${formId}-existing-pick`}
                  value={selectedExistingId}
                  disabled={busy}
                  onChange={event => setSelectedExistingId(event.target.value)}
                >
                  <option value="">Choose an existing location</option>
                  {activeRecoveryLocations.map(item => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                      {item.is_freezer ? ' (Freezer)' : ''}
                    </option>
                  ))}
                </select>
              </label>
              <button
                type="button"
                className="btn-sm"
                disabled={busy || !selectedExistingId}
                onClick={() => {
                  const chosen = activeRecoveryLocations.find(item => String(item.id) === selectedExistingId)
                  if (chosen) onChoose(chosen, false)
                }}
              >
                Use selected location
              </button>
            </div>
          )}
        </aside>
      )}

      <form className="location-form" noValidate onSubmit={event => void handleSubmit(event)}>
        <fieldset disabled={busy || locked}>
          <legend className="sr-only">{heading}</legend>

          <div className="location-field">
            <label htmlFor={`${formId}-name`} className="mono-meta">
              Location name
            </label>
            <input
              ref={nameInputRef}
              id={`${formId}-name`}
              type="text"
              required
              maxLength={100}
              value={name}
              placeholder="For example, Pantry, Garage freezer, Spice rack"
              onChange={event => {
                setName(event.target.value)
                setDuplicateMatch(null)
              }}
            />
          </div>

          <div className="location-field">
            <label htmlFor={`${formId}-description`} className="mono-meta">
              Description (optional)
            </label>
            <textarea
              ref={descriptionInputRef}
              id={`${formId}-description`}
              rows={2}
              maxLength={500}
              value={description}
              placeholder="Optional notes, like top shelf or basement"
              onChange={event => setDescription(event.target.value)}
            />
          </div>

          <label className="location-check" htmlFor={`${formId}-freezer`}>
            <input
              id={`${formId}-freezer`}
              type="checkbox"
              checked={isFreezer}
              onChange={event => setIsFreezer(event.target.checked)}
            />
            <span>This is a freezer</span>
          </label>
        </fieldset>

        <div className="location-form-actions">
          <button type="submit" className="primary" disabled={busy || locked}>
            {busy ? 'Saving...' : 'Save location'}
          </button>
          <button type="button" className="btn-sm" disabled={busy} onClick={onCancel}>
            {cancelLabel}
          </button>
        </div>
      </form>
    </section>
  )
}
