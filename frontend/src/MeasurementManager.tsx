import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { createMeasurement, getMeasurements, MeasurementError } from './measurementCatalog'
import type { MeasurementCatalog, MeasurementUnit } from './measurementCatalog'
import { clearSessionDraft, readSessionDraft, saveSessionDraftNow } from './sessionDraft'

const recoveryKey = 'measurements.check-list'

export default function MeasurementManager({ onChoose, onCancel, onBusy, cancelLabel = 'Return to product' }: {
  onChoose?: (unit: MeasurementUnit) => void
  onCancel?: () => void
  onBusy?: (busy: boolean) => void
  cancelLabel?: string
}) {
  const [catalog, setCatalog] = useState<MeasurementCatalog | null>(null)
  const [existing, setExisting] = useState('')
  const [preset, setPreset] = useState('')
  const [singular, setSingular] = useState('')
  const [plural, setPlural] = useState('')
  const [error, setError] = useState('')
  const [status, setStatus] = useState('')
  const [busy, setBusy] = useState(false)
  const [locked, setLocked] = useState(() => readSessionDraft(recoveryKey) === true)
  const pending = useRef(false)

  useEffect(() => {
    const controller = new AbortController()
    getMeasurements(controller.signal).then(setCatalog).catch(() => {
      if (!controller.signal.aborted) setError('Measurements could not be loaded.')
    })
    return () => controller.abort()
  }, [])

  async function refresh() {
    if (pending.current) return
    pending.current = true
    setBusy(true)
    try {
      setCatalog(await getMeasurements())
      clearSessionDraft(recoveryKey)
      setLocked(false)
      setError('')
      setStatus('Measurements refreshed. Check the list before creating a new measurement.')
    } catch {
      setError('Measurements could not be loaded.')
    } finally {
      pending.current = false
      setBusy(false)
    }
  }

  async function save(event: FormEvent) {
    event.preventDefault()
    if (pending.current || locked || !catalog || !singular.trim() || !plural.trim()) return
    pending.current = true
    setBusy(true)
    onBusy?.(true)
    setError('')
    setStatus('')
    saveSessionDraftNow(recoveryKey, true)
    try {
      const unit = await createMeasurement({
        name: singular.trim(), name_plural: plural.trim(), ...(preset ? { preset } : {}),
      })
      clearSessionDraft(recoveryKey)
      setCatalog({ ...catalog, units: [...catalog.units, unit] })
      setExisting(String(unit.id))
      setPreset('')
      setSingular('')
      setPlural('')
      setStatus(`Saved ${unit.name}.`)
      onChoose?.(unit)
    } catch (failure) {
      const uncertain = !(failure instanceof MeasurementError) || failure.uncertain
      if (!uncertain) clearSessionDraft(recoveryKey)
      setLocked(uncertain)
      if (failure instanceof MeasurementError && failure.unitId && catalog.units.some(item => item.id === failure.unitId && item.active)) {
        setExisting(String(failure.unitId))
      }
      setError(failure instanceof MeasurementError ? failure.message : 'Refresh measurements and check the list.')
    } finally {
      pending.current = false
      setBusy(false)
      onBusy?.(false)
    }
  }

  return (
    <section className="measurement-manager" aria-label="Household measurements">
      <p>Measurement names are shared with everyone using this Grocy household.</p>
      {catalog && <label>
        <span className="mono-meta">Existing measurements</span>
        <select value={existing} onChange={event => setExisting(event.target.value)} disabled={busy}>
          <option value="">Choose a measurement</option>
          {catalog.units.map(unit => (
            <option key={unit.id} value={unit.id} disabled={!unit.active}>
              {unit.name}{unit.active ? '' : ' (inactive)'}
            </option>
          ))}
        </select>
      </label>}
      {onChoose && <button type="button" className="btn-sm" disabled={busy || locked || !existing} onClick={() => {
        const unit = catalog?.units.find(item => item.id === Number(existing) && item.active)
        if (unit) onChoose(unit)
      }}>Use selected measurement</button>}
      <form aria-label="Add a measurement" onSubmit={save}>
        <fieldset disabled={!catalog || busy || locked}>
          <legend>Add a measurement</legend>
          <label>
            <span className="mono-meta">Start with a preset</span>
            <select value={preset} onChange={event => {
              const selected = catalog?.presets.find(item => item.key === event.target.value)
              setPreset(selected?.key ?? '')
              setSingular(selected?.name ?? '')
              setPlural(selected?.name_plural ?? '')
            }}>
              <option value="">Custom measurement</option>
              {catalog?.presets.map(item => <option key={item.key} value={item.key}>{item.name} ({item.group})</option>)}
            </select>
          </label>
          <label><span className="mono-meta">Singular name</span>
            <input required maxLength={100} value={singular} onChange={event => { setPreset(''); setSingular(event.target.value) }} />
          </label>
          <label><span className="mono-meta">Plural name</span>
            <input required maxLength={100} value={plural} onChange={event => { setPreset(''); setPlural(event.target.value) }} />
          </label>
          <button type="submit">Save measurement</button>
        </fieldset>
      </form>
      {locked && <p className="message">Refresh measurements to review the result of the previous save.</p>}
      {error && <p role="alert" className="message error">{error}</p>}
      {status && <p role="status">{status}</p>}
      <div className="product-actions">
        <button type="button" className="btn-sm" disabled={busy} onClick={() => void refresh()}>Refresh measurements</button>
        {onCancel && <button type="button" className="btn-sm" disabled={busy} onClick={onCancel}>{cancelLabel}</button>}
      </div>
    </section>
  )
}
