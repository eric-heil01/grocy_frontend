import { useLayoutEffect, useState } from 'react'
import StockMeasurementInput, { useStockMeasurement } from './StockMeasurementInput'
import type { IngredientDraft, RecipeQuotes } from './recipeDraft'

export default function RecipeQuantity({ row, inputId, revision, quotes, change }: {
  row: IngredientDraft; inputId: string; revision: number; quotes: RecipeQuotes
  change: (fields: Partial<IngredientDraft>) => void
}) {
  const [refresh, setRefresh] = useState(0)
  const measurement = useStockMeasurement(row.product, row.measurement, row.amount, false, `${revision}/${refresh}`, true)
  const { evidence, stockAmount } = measurement
  useLayoutEffect(() => {
    if (row.product && evidence && stockAmount) quotes.set(row.key, { productId: row.product.id, evidence, stockAmount })
    return () => { quotes.delete(row.key) }
  }, [row.key, row.product, evidence, stockAmount, quotes])
  const unit = row.measurement ? measurement.selected?.name : row.product?.unit_name
  return <>
    {row.product && <StockMeasurementInput product={row.product} draft={row.measurement} label="Ingredient measurement"
      measurement={measurement} onSelect={next => change({ measurement: next, amount: '' })}/>}
    {row.measurement && (measurement.error || !measurement.catalogAvailable) &&
      <button type="button" onClick={() => setRefresh(n => n + 1)}>Refresh ingredient measurements</button>}
    <label>Quantity{unit && ` (${unit})`}
      <input id={inputId} inputMode="decimal" value={row.amount} onChange={e => change({ amount: e.target.value })}/>
    </label>
  </>
}
