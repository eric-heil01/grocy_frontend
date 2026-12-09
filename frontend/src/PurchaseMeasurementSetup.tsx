import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import type { ProductDetails } from './api'
import MeasurementManager from './MeasurementManager'
import type { MeasurementUnit } from './measurementCatalog'
import {
  ConversionError,
  getStandardFactor,
  reviewPurchaseMeasurement,
  savePurchaseMeasurement,
} from './measurementConversions'
import type { PurchaseMeasurement, PurchaseReview } from './measurementConversions'
import { clearSessionDraft, readSessionDraft, saveSessionDraftNow } from './sessionDraft'

const HEX_64 = /^[0-9a-f]{64}$/
const UNSIGNED_DECIMAL = /^[0-9]+(\.[0-9]+)?$/

function recoveryKey(productId: number) {
  return `products.purchase.recovery.${productId}`
}

function restorePending(input: unknown): PurchaseMeasurement | null {
  if (!input || typeof input !== 'object') return null
  const value = input as Record<string, unknown>
  if (
    typeof value.expected_version === 'string' &&
    HEX_64.test(value.expected_version) &&
    Number.isSafeInteger(value.stock_unit_id) &&
    Number(value.stock_unit_id) > 0 &&
    Number.isSafeInteger(value.purchase_unit_id) &&
    Number(value.purchase_unit_id) > 0 &&
    typeof value.factor === 'string' &&
    UNSIGNED_DECIMAL.test(value.factor)
  ) {
    return {
      expected_version: value.expected_version,
      stock_unit_id: Number(value.stock_unit_id),
      purchase_unit_id: Number(value.purchase_unit_id),
      factor: value.factor,
    }
  }
  return null
}

export default function PurchaseMeasurementSetup({
  product,
  units,
  disabled,
  onMeasurement,
  onSaved,
  onCancel,
  onBusy,
}: {
  product: ProductDetails
  units: { id: number; name: string }[]
  disabled: boolean
  onMeasurement: (unit: MeasurementUnit) => void
  onSaved: (product: ProductDetails, message: string) => void
  onCancel: () => void
  onBusy?: (busy: boolean) => void
}) {
  const stockUnitId = product.unit_id
  const stockUnitName = product.unit_name ?? 'stock unit'
  const key = recoveryKey(product.id)

  const [pendingRecovery, setPendingRecovery] = useState<PurchaseMeasurement | null>(() =>
    restorePending(readSessionDraft(key)),
  )
  const [addingUnit, setAddingUnit] = useState(false)
  const [purchaseUnitId, setPurchaseUnitId] = useState(() =>
    pendingRecovery ? String(pendingRecovery.purchase_unit_id) : '',
  )
  const [factor, setFactor] = useState(() => pendingRecovery?.factor ?? '')
  const [standardFactor, setStandardFactor] = useState<string | null>(null)
  const [checkingStandard, setCheckingStandard] = useState(false)
  const [review, setReview] = useState<{ change: PurchaseMeasurement; result: PurchaseReview } | null>(null)
  const [busy, setBusy] = useState(false)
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

  const availableUnits = units.filter(unit => unit.id !== stockUnitId)
  const selectedUnit = availableUnits.find(unit => String(unit.id) === purchaseUnitId) ?? null
  const selectedUnitId = selectedUnit?.id ?? null

  useEffect(() => {
    if (!stockUnitId || !selectedUnitId || pendingRecovery) {
      setStandardFactor(null)
      setCheckingStandard(false)
      return
    }
    const controller = new AbortController()
    setCheckingStandard(true)
    getStandardFactor(selectedUnitId, stockUnitId, controller.signal)
      .then(result => {
        if (controller.signal.aborted || !active.current) return
        setStandardFactor(result.factor)
        if (result.factor !== null) {
          setFactor(result.factor)
        }
      })
      .catch(() => {
        if (!controller.signal.aborted && active.current) setStandardFactor(null)
      })
      .finally(() => {
        if (!controller.signal.aborted && active.current) setCheckingStandard(false)
      })
    return () => controller.abort()
  }, [stockUnitId, selectedUnitId, pendingRecovery])

  if (!stockUnitId) return null

  if (addingUnit) {
    return (
      <MeasurementManager
        onChoose={created => {
          onMeasurement(created)
          if (created.id !== stockUnitId) {
            setPurchaseUnitId(String(created.id))
            setFactor('')
            setReview(null)
            setError('')
          }
          setAddingUnit(false)
        }}
        onCancel={() => setAddingUnit(false)}
        onBusy={onBusy}
        cancelLabel="Return to purchase setup"
      />
    )
  }

  async function requestReview(event: FormEvent) {
    event.preventDefault()
    if (disabled || busy || pending.current || pendingRecovery || !stockUnitId || !selectedUnit) return
    const trimmed = factor.trim()
    if (!UNSIGNED_DECIMAL.test(trimmed)) {
      setError('Enter a positive decimal number without letters or symbols.')
      return
    }
    const change: PurchaseMeasurement = {
      expected_version: product.version,
      stock_unit_id: stockUnitId,
      purchase_unit_id: selectedUnit.id,
      factor: trimmed,
    }
    pending.current = true
    setBusy(true)
    onBusy?.(true)
    setError('')
    setStatus('')
    try {
      const result = await reviewPurchaseMeasurement(product.id, change)
      if (!active.current) return
      if (result.state === 'complete') {
        onSaved(
          result.product,
          `Purchase measurement verified: ${result.product.name} is bought in ${result.product.purchase_unit_name ?? selectedUnit.name}.`,
        )
        return
      }
      setReview({ change, result })
    } catch (failure) {
      if (!active.current) return
      setError(
        failure instanceof ConversionError
          ? failure.message
          : 'Could not verify the purchase measurement right now. Refresh products and try again.',
      )
    } finally {
      pending.current = false
      if (active.current) {
        setBusy(false)
        onBusy?.(false)
      }
    }
  }

  async function confirmSave() {
    if (disabled || busy || pending.current || pendingRecovery || !review) return
    const { change } = review
    pending.current = true
    setBusy(true)
    onBusy?.(true)
    setError('')
    setStatus('')
    saveSessionDraftNow(key, change)
    setPendingRecovery(change)
    try {
      const result = await savePurchaseMeasurement(product.id, change)
      if (!active.current) return
      clearSessionDraft(key)
      setPendingRecovery(null)
      setReview(null)
      const purchaseName =
        result.product.purchase_unit_name ??
        units.find(item => item.id === change.purchase_unit_id)?.name ??
        'purchase unit'
      onSaved(
        result.product,
        `Saved purchase measurement: ${result.product.name} is now usually bought in ${purchaseName} (1 ${purchaseName} = ${change.factor} ${stockUnitName}). Inventory stays in ${stockUnitName}.`,
      )
    } catch (failure) {
      if (!active.current) return
      const definite =
        failure instanceof ConversionError &&
        !failure.uncertain &&
        ['validation', 'unsupported', 'unsupported_purchase', 'configuration'].includes(failure.code)
      if (definite) {
        clearSessionDraft(key)
        setPendingRecovery(null)
        setReview(null)
      }
      setError(
        failure instanceof ConversionError
          ? failure.message
          : 'The purchase measurement change could not be confirmed. Check saved status before trying again.',
      )
    } finally {
      pending.current = false
      if (active.current) {
        setBusy(false)
        onBusy?.(false)
      }
    }
  }

  async function checkSavedStatus() {
    if (disabled || busy || pending.current || !pendingRecovery) return
    pending.current = true
    setBusy(true)
    onBusy?.(true)
    setError('')
    setStatus('')
    try {
      const result = await reviewPurchaseMeasurement(product.id, pendingRecovery)
      if (!active.current) return
      clearSessionDraft(key)
      setPendingRecovery(null)
      if (result.state === 'complete') {
        setReview(null)
        onSaved(
          result.product,
          `Verified: ${result.product.name} is now usually bought in ${result.product.purchase_unit_name ?? 'the selected unit'}.`,
        )
        return
      }
      setReview({ change: pendingRecovery, result })
      setStatus(
        result.state === 'conversion_exists'
          ? 'The conversion was saved in Grocy, and the product still needs its purchase measurement updated. Confirm below to finish.'
          : 'Nothing was saved yet. Review the details below before confirming.',
      )
    } catch (failure) {
      if (!active.current) return
      if (failure instanceof ConversionError && failure.code === 'stale') {
        clearSessionDraft(key)
        setPendingRecovery(null)
        setReview(null)
      }
      setError(
        failure instanceof ConversionError
          ? failure.message
          : 'Could not check the saved purchase measurement. Refresh products and inspect this item before trying again.',
      )
    } finally {
      pending.current = false
      if (active.current) {
        setBusy(false)
        onBusy?.(false)
      }
    }
  }

  const purchaseLabel =
    selectedUnit?.name ??
    units.find(unit => unit.id === (review?.change.purchase_unit_id ?? pendingRecovery?.purchase_unit_id))?.name ??
    'purchase unit'

  return (
    <section className="purchase-setup" aria-label="Purchase measurement setup">
      <h3>Purchase measurement for {product.name}</h3>
      <p className="product-help">
        Inventory remains stored in <strong>{stockUnitName}</strong>. Setting a purchase measurement lets you enter
        groceries and purchases in the unit you buy it in.
      </p>

      {error && (
        <p role="alert" className="message error">
          {error}
        </p>
      )}
      {status && <p role="status">{status}</p>}

      {pendingRecovery ? (
        <div className="message" role="alert">
          <p>
            A purchase measurement update for {product.name} (1 {purchaseLabel} = {pendingRecovery.factor}{' '}
            {stockUnitName}) could not be confirmed. Check saved status before trying again.
          </p>
          <div className="product-actions">
            <button type="button" className="primary btn-sm" disabled={disabled || busy} onClick={() => void checkSavedStatus()}>
              Check saved status
            </button>
            <button
              type="button"
              className="btn-sm"
              disabled={busy}
              onClick={() => {
                clearSessionDraft(key)
                setPendingRecovery(null)
                onCancel()
              }}
            >
              Return to product
            </button>
          </div>
        </div>
      ) : review ? (
        <section className="purchase-review" aria-label="Review purchase measurement">
          <h4>
            Buy {product.name} in {purchaseLabel}?
          </h4>
          <p className="mono-qty">
            1 {purchaseLabel} = {review.change.factor} {stockUnitName}
          </p>
          <p className="product-help">
            {review.result.state === 'conversion_exists'
              ? `A matching conversion already exists in Grocy. Confirming will set ${product.name}'s usual purchase measurement to ${purchaseLabel}. Inventory quantities stay in ${stockUnitName}.`
              : `Confirming will add this conversion for ${product.name} and set its usual purchase measurement to ${purchaseLabel}. Inventory quantities stay in ${stockUnitName}.`}
          </p>
          <div className="product-actions">
            <button type="button" className="primary btn-sm" disabled={disabled || busy} onClick={() => void confirmSave()}>
              Confirm purchase measurement
            </button>
            <button type="button" className="btn-sm" disabled={busy} onClick={() => setReview(null)}>
              Go back
            </button>
          </div>
        </section>
      ) : (
        <form aria-label="Set up purchase measurement" onSubmit={requestReview}>
          <fieldset disabled={disabled || busy}>
            <legend>Set up purchase measurement</legend>
            <label>
              <span className="mono-meta">Purchase measurement</span>
              <select
                required
                value={purchaseUnitId}
                onChange={event => {
                  setPurchaseUnitId(event.target.value)
                  setFactor('')
                  setReview(null)
                  setError('')
                }}
              >
                <option value="">Choose a measurement</option>
                {availableUnits.map(unit => (
                  <option key={unit.id} value={unit.id}>
                    {unit.name}
                  </option>
                ))}
              </select>
            </label>
            <button type="button" className="btn-sm" onClick={() => setAddingUnit(true)}>
              Add a measurement
            </button>

            {selectedUnit && (
              <>
                <label>
                  <span className="mono-meta">
                    How many {stockUnitName} in 1 {selectedUnit.name}?
                  </span>
                  <input
                    type="text"
                    inputMode="decimal"
                    required
                    maxLength={48}
                    pattern="^[0-9]+(\.[0-9]+)?$"
                    value={factor}
                    readOnly={standardFactor !== null}
                    placeholder="For example, 6 or 12"
                    onChange={event => setFactor(event.target.value)}
                  />
                </label>
                <p className="product-help">
                  {checkingStandard
                    ? 'Checking standard measurement ratio...'
                    : standardFactor !== null
                      ? `Standard measurement ratio: 1 ${selectedUnit.name} = ${standardFactor} ${stockUnitName}.`
                      : `Enter the exact number of ${stockUnitName} in 1 ${selectedUnit.name}.`}
                </p>
              </>
            )}

            <div className="product-actions">
              <button type="submit" className="primary btn-sm" disabled={!selectedUnit || !factor.trim() || checkingStandard}>
                Review purchase measurement
              </button>
              <button type="button" className="btn-sm" onClick={onCancel}>
                Cancel
              </button>
            </div>
          </fieldset>
        </form>
      )}
    </section>
  )
}
