import { useId, useState } from 'react'
import type { FormEvent } from 'react'
import type { NewProduct, ProductDetails, ProductFields, ProductSetup } from './api'
import { key } from './productNames'
import useUnsavedChanges from './useUnsavedChanges'
import { asString, clearSessionDraft, useSessionDraft } from './sessionDraft'
import MeasurementManager from './MeasurementManager'
import type { MeasurementUnit } from './measurementCatalog'
import { CollapsibleSection } from './components/ui'

export default function ProductForm({
  product,
  initialName,
  setup,
  catalog,
  disabled,
  similarRequired,
  onSave,
  onCancel,
  onChoose,
  draftKey,
  onMeasurement,
  onBusy,
}: {
  product: ProductDetails | null
  initialName: string
  setup: ProductSetup
  catalog: ProductDetails[]
  disabled: boolean
  similarRequired: boolean
  onSave: (entry: NewProduct | ProductFields) => void
  onCancel: () => void
  onChoose: (product: ProductDetails) => void
  draftKey: string
  onMeasurement: (unit: MeasurementUnit) => void
  onBusy?: (busy: boolean) => void
}) {
  const [addingUnit, setAddingUnit] = useState(false)
  const initial = {
    name: product?.name ?? initialName, unit: '', location: String(product?.location_id ?? ''),
    minimum: String(product?.min_stock_amount ?? 0), days: String(product?.default_best_before_days ?? 0), allowSimilar: false,
  }
  const [draft, setDraft] = useSessionDraft(draftKey, initial, value => {
    if (!value || typeof value !== 'object') return initial
    const record = value as Record<string, unknown>
    return { name: asString(record.name, initial.name).slice(0, 200), unit: asString(record.unit),
      location: asString(record.location, initial.location), minimum: asString(record.minimum, initial.minimum),
      days: asString(record.days, initial.days), allowSimilar: record.allowSimilar === true }
  })
  const { name, unit, location, minimum, days, allowSimilar } = draft
  const setName = (value: string) => setDraft(previous => ({ ...previous, name: value }))
  const setUnit = (value: string) => setDraft(previous => ({ ...previous, unit: value }))
  const setLocation = (value: string) => setDraft(previous => ({ ...previous, location: value }))
  const setMinimum = (value: string) => setDraft(previous => ({ ...previous, minimum: value }))
  const setDays = (value: string) => setDraft(previous => ({ ...previous, days: value }))
  const setAllowSimilar = (value: boolean) => setDraft(previous => ({ ...previous, allowSimilar: value }))
  const formId = useId()

  useUnsavedChanges(
    name !== (product?.name ?? '') ||
      Boolean(unit) ||
      location !== String(product?.location_id ?? '') ||
      minimum !== String(product?.min_stock_amount ?? 0) ||
      days !== String(product?.default_best_before_days ?? 0)
  )

  const matches =
    name.trim() && (!product || key(name) !== key(product.name))
      ? catalog.filter(p => p.id !== product?.id && (key(p.name).includes(key(name)) || key(name).includes(key(p.name))))
      : []
  const exact = matches.some(p => key(p.name) === key(name))
  const missingSetup = !setup.units.length || !setup.locations.length

  function submit(event: FormEvent) {
    event.preventDefault()
    if (disabled || exact || ((matches.length > 0 || similarRequired) && !allowSimilar)) return
    if (!product) {
      onSave({
        name: name.trim(),
        unit_id: Number(unit),
        location_id: Number(location),
        min_stock_amount: Number(minimum),
        default_best_before_days: Number(days),
        allow_similar_name: allowSimilar,
      })
    } else {
      const changes: ProductFields = {}
      if (name.trim() !== product.name) changes.name = name.trim()
      if (Number(location) !== product.location_id) changes.location_id = Number(location)
      if (Number(minimum) !== product.min_stock_amount) changes.min_stock_amount = Number(minimum)
      if (Number(days) !== product.default_best_before_days) changes.default_best_before_days = Number(days)
      if (!Object.keys(changes).length) {
        onCancel()
        return
      }
      onSave({ ...changes, allow_similar_name: allowSimilar })
    }
  }

  if (addingUnit) {
    return <MeasurementManager onChoose={created => {
      onMeasurement(created)
      setUnit(String(created.id))
      setAddingUnit(false)
    }} onCancel={() => setAddingUnit(false)} onBusy={onBusy} />
  }

  return (
    <form className="product-form" aria-label={product ? 'Edit product' : 'Create product'} onSubmit={submit}>
      <fieldset disabled={disabled}>
        <legend className={product ? undefined : 'sr-only'}>
          {product ? `Edit ${product.name}` : 'Product details'}
        </legend>

        <label>
          <span className="mono-meta">What is it called?</span>
          <input
            autoFocus
            value={name}
            maxLength={200}
            required
            onChange={e => {
              setName(e.target.value)
              setAllowSimilar(false)
            }}
            placeholder="For example, whole milk"
          />
        </label>

        {(matches.length > 0 || similarRequired) && (
          <aside className="duplicate-products" aria-label="Possible existing products">
            <p className="dup-heading">{exact ? 'This product already exists.' : 'Could one of these be the product you need?'}</p>
            <ul className="dup-list">
              {matches.slice(0, 10).map(p => (
                <li key={p.id}>
                    <button type="button" className="btn-sm" onClick={() => { clearSessionDraft(draftKey); onChoose(p) }}>
                    Use {p.name}
                    {!p.active ? ' (inactive)' : ''}
                  </button>
                </li>
              ))}
            </ul>
            {!exact && (
              <label className="product-check">
                <input type="checkbox" checked={allowSimilar} onChange={e => setAllowSimilar(e.target.checked)} />
                <span>This is a different product.</span>
              </label>
            )}
          </aside>
        )}

        {product ? (
          <div className="fixed-unit">
            <p>
              Count or measure in: <strong>{product.unit_name ?? 'Unit unavailable'}</strong>
            </p>
            <p>Usually bought in: {product.purchase_unit_name ?? 'Unit unavailable'}</p>
            <small>
              Units stay unchanged here because changing them can affect quantities already used in cupboards, recipes,
              and shopping lists.
            </small>
          </div>
        ) : (
          <>
            <label>
              <span className="mono-meta">How do you count or measure it?</span>
              <select
                required
                value={unit}
                onChange={e => setUnit(e.target.value)}
                aria-describedby={`${formId}-unit-explanation`}
              >
                <option value="">Choose a unit</option>
                {setup.units.map(u => (
                  <option key={u.id} value={u.id}>
                    {u.name}
                  </option>
                ))}
              </select>
            </label>
            <p id={`${formId}-unit-explanation`} className="product-help">
              Choose the measurement you use for inventory.
            </p>
            <button type="button" className="btn-sm" onClick={() => setAddingUnit(true)}>Add a measurement</button>
          </>
        )}

        <label>
          <span className="mono-meta">Where do you normally keep it?</span>
          <select
            required
            value={location}
            onChange={e => setLocation(e.target.value)}
            aria-describedby={`${formId}-location-explanation`}
          >
            <option value="">Choose a place</option>
            {setup.locations.map(l => (
              <option key={l.id} value={l.id}>
                {l.name}
              </option>
            ))}
          </select>
        </label>
        <p id={`${formId}-location-explanation`} className="product-help">
          Its usual home. Existing stock stays where it is.
        </p>

        {!product && missingSetup && (
          <p role="alert" className="message error">
            {!setup.units.length && 'Add a measurement to use for inventory. '}
            {!setup.locations.length && 'A household administrator needs to add a storage place in Grocy.'}
          </p>
        )}

        <CollapsibleSection
          id="products.form.options"
          title="More options"
          headingLevel={3}
          variant="subtle"
          className="product-more-options"
          persist={false}
          defaultExpanded={false}
          collapsedSummary={`Low-supply reminder: ${minimum || '0'} · Best-before: ${Number(days) === -1 ? 'Never overdue' : `${days || '0'} days`}`}
        >
          <label>
            <span className="mono-meta">Remind me when below</span>
            <input
              type="number"
              min="0"
              max="1000000000"
              step="any"
              required
              value={minimum}
              onChange={e => setMinimum(e.target.value)}
              aria-describedby={`${formId}-minimum-help`}
            />
          </label>
          <p id={`${formId}-minimum-help`} className="product-help">
            Amount in {product?.unit_name ?? setup.units.find(u => String(u.id) === unit)?.name ?? 'the selected unit'}.
            Zero means no low-supply reminder. This does not place an order.
          </p>
          <label className="product-check">
            <input
              type="checkbox"
              checked={Number(days) === -1}
              onChange={e => setDays(e.target.checked ? '-1' : '0')}
            />
            <span>This product never becomes overdue</span>
          </label>
          {Number(days) !== -1 && (
            <label>
              <span className="mono-meta">Suggested days until due</span>
              <input
                type="number"
                min="0"
                max="36500"
                step="1"
                required
                value={days}
                onChange={e => setDays(e.target.value)}
                aria-describedby={`${formId}-days-help`}
              />
            </label>
          )}
          <p id={`${formId}-days-help`} className="product-help">
            For future additions only. Zero suggests the day it is added. Existing dates stay unchanged. Always follow
            the date on the package.
          </p>
        </CollapsibleSection>

        {product && (
          <p className="product-help">
            A name change also appears wherever this product is used, including recipes and shopping lists.
          </p>
        )}

        <div className="product-actions">
          <button
            type="submit"
            disabled={exact || (!product && missingSetup) || ((matches.length > 0 || similarRequired) && !allowSimilar)}
          >
            Save product
          </button>
          <button type="button" onClick={() => { clearSessionDraft(draftKey); onCancel() }}>
            Cancel
          </button>
        </div>
      </fieldset>
    </form>
  )
}
