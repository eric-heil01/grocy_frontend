import { useEffect, useState } from 'react'
import { getProductMeasurements, previewMeasurement } from './measurementConversions'
import type { ProductOption, ReviewedMeasurement } from './api'
import { matchStockMeasurement } from './stockMeasurementDraft'
import type { StockMeasurementDraft } from './stockMeasurementDraft'

export function useStockMeasurement(
  product: ProductOption | null, draft: StockMeasurementDraft | null, amount: string, purchase: boolean, revision: string, recipe = false,
) {
  const [catalog, setCatalog] = useState<{ key: string; data: Awaited<ReturnType<typeof getProductMeasurements>> } | null>(null)
  const [quote, setQuote] = useState<{ key: string; stock?: string; error?: string } | null>(null)
  const id = product?.id
  const catalogKey = JSON.stringify([id, revision, recipe])
  useEffect(() => {
    if (!id) return
    const controller = new AbortController()
    getProductMeasurements(id, controller.signal, recipe).then(data => {
      if (!controller.signal.aborted && data.product_id === id) setCatalog({ key: catalogKey, data })
    }).catch(() => { if (!controller.signal.aborted) setCatalog(null) })
    return () => controller.abort()
  }, [id, catalogKey, recipe])
  const current = catalog?.key === catalogKey && catalog.data.stock_unit_id === product?.unit_id ? catalog.data : null
  const options = current?.options.filter(unit => unit.unit_id !== current.stock_unit_id && (!purchase || unit.unit_id === current.purchase_unit_id)) ?? []
  const selected = matchStockMeasurement(draft, id, options)
  const quoteKey = JSON.stringify([catalogKey, selected?.fingerprint, selected?.unit_id, amount])
  const unitId = selected?.unit_id
  const fingerprint = selected?.fingerprint
  useEffect(() => {
    if (!id || !unitId || !fingerprint || !amount) return
    const controller = new AbortController()
    const timer = setTimeout(() => {
      previewMeasurement(id, unitId, amount, fingerprint, controller.signal, recipe).then(result => {
        if (!controller.signal.aborted) setQuote({ key: quoteKey, stock: result.stock_amount })
      }).catch((failure: unknown) => {
        if (!controller.signal.aborted) setQuote({ key: quoteKey, error: failure instanceof Error ? failure.message : 'Review the quantity and measurement.' })
      })
    }, 180)
    return () => { clearTimeout(timer); controller.abort() }
  }, [id, unitId, amount, fingerprint, quoteKey, recipe])

  const reviewed = quote?.key === quoteKey ? quote : null
  const stockAmount = draft ? reviewed?.stock : amount
  const evidence: ReviewedMeasurement | undefined = selected && reviewed?.stock
    ? { unit_id: selected.unit_id, fingerprint: selected.fingerprint, amount } : undefined
  return { options, selected, stockAmount, evidence, error: reviewed?.error,
    needsReview: Boolean(draft && current && !selected), ready: !draft || Boolean(evidence),
    catalogAvailable: Boolean(current) }
}

export default function StockMeasurementInput({ product, draft, label, measurement, onSelect }: {
  product: ProductOption; draft: StockMeasurementDraft | null; label: string
  measurement: ReturnType<typeof useStockMeasurement>
  onSelect: (next: StockMeasurementDraft | null) => void
}) {
  if (!draft && measurement.options.length === 0) return null
  return <>
    <label>{label}
      <select value={measurement.selected?.unit_id ?? (draft ? '' : product.unit_id ?? '')} onChange={event => {
        const unit = measurement.options.find(option => option.unit_id === Number(event.target.value))
        onSelect(unit ? { productId: product.id, unitId: unit.unit_id, fingerprint: unit.fingerprint } : null)
      }}>
        {draft && !measurement.selected && <option value="" disabled>Review measurement</option>}
        <option value={product.unit_id ?? ''}>{product.unit_name ?? 'Stock unit'}</option>
        {measurement.options.map(unit => <option key={unit.unit_id} value={unit.unit_id}>{unit.name}</option>)}
      </select>
    </label>
    {draft && !measurement.selected && <p role="status">{measurement.needsReview
      ? 'The saved measurement changed. Choose a measurement and enter the quantity again.'
      : 'Checking the saved measurement. You can also choose the stock unit and enter a new quantity.'}</p>}
    {measurement.error && <p role="alert">{measurement.error}</p>}
    {measurement.evidence && <p role="status">Inventory quantity: {measurement.stockAmount} {product.unit_name}</p>}
  </>
}
