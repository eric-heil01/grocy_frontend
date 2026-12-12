import { useEffect, useState } from 'react'
import { getRecipeDetail } from './api'
import type { ProductOption, RecipeDetail } from './api'
import type { RecipeUse } from './workflows'
import type { CookingSession } from './cookingSession'
import { useRequirements } from './useRequirements'

export default function CookingMode({ session, update, onQueue, onRecordUse, focusProduct, onFocused }: {
  session: CookingSession
  onQueue: () => void
  /** Opens Inventory's "I used some" form. Navigation itself never writes. */
  onRecordUse: (product: ProductOption, use: RecipeUse) => void
  /** Product whose action regains focus after returning from Inventory. */
  focusProduct: number | null
  onFocused: () => void
  update: (change: (previous: CookingSession) => CookingSession) => void
}) {
  const { recipeId, servings } = session
  const [attempt, setAttempt] = useState(0)
  const [recipe, setRecipe] = useState<RecipeDetail | null>(null)
  const [detailError, setDetailError] = useState('')
  const { data, valid, error, refresh } = useRequirements(recipeId, servings)
  useEffect(() => {
    if (!data || focusProduct === null) return
    document.getElementById(`record-use-${focusProduct}`)?.focus()
    onFocused()
  }, [data, focusProduct, onFocused])
  useEffect(() => {
    const controller = new AbortController()
    getRecipeDetail(recipeId, controller.signal).then(value => {
      if (!controller.signal.aborted) setRecipe(value)
    }).catch(reason => {
      if (!controller.signal.aborted) setDetailError(reason instanceof Error ? reason.message : 'Could not read this recipe.')
    })
    return () => controller.abort()
  }, [recipeId, attempt])

  function reload() {
    setRecipe(null)
    setDetailError('')
    setAttempt(n => n + 1)
    refresh()
  }

  return <main className="recipe-page cooking-mode">
    <div className="header-strip">
      <div><p>Cooking mode</p><h1 tabIndex={-1}>{recipe?.name ?? data?.recipe_name ?? 'Cooking mode'}</h1></div>
      <a className="panel-cta" href={session.back}>{session.back === '#meals'
        ? session.dinner?.source === 'draft' ? 'Return to dinner draft' : 'Return to planned dinner'
        : session.back.includes('/ingredients') ? 'Return to ingredient review' : 'Return to recipe'}</a>
    </div>
    <div className="meal-actions">
      <label>Cooking servings <input inputMode="decimal" maxLength={40} value={servings ?? data?.requested_servings ?? recipe?.base_servings ?? ''}
        onChange={e => { const value = e.target.value; update(previous => ({ ...previous, servings: value })) }}/></label>
      <button type="button" onClick={reload}>Refresh recipe and stock</button>
      {!data?.ingredient_free && <button type="button" data-queue-open onClick={onQueue}>Review missing groceries</button>}
    </div>
    {detailError && <p role="alert">{detailError}</p>}
    <div className="cooking-columns">
      <section className="panel"><h2>Ingredients</h2>
        {data?.ingredient_free ? <p role="status"><strong>No ingredients have been added to this recipe.</strong> Nothing is compared with stock, and nothing can be recorded in inventory from here.</p> : <>
        <p>Check ingredients as you prepare them. Progress is local to this tab. Refresh keeps it when session storage is available.</p>
        <p>Stock figures are read from Grocy each time this page opens. <strong>Record use in inventory</strong> opens a separate review where you choose the batch and amount; checkmarks never change stock.</p>
        </>}
        {!valid ? <p role="alert">Enter a positive serving count up to 1,000,000,000.</p>
          : error ? <p role="alert">{error}</p> : !data ? <p role="status">Checking ingredients…</p> : data.ingredient_free ? null : <>
            {!data.complete && <p role="status"><strong>Ingredient check incomplete.</strong> Review the flagged items in Grocy.</p>}
            {data.included_recipes.map((child, i) => <p key={i}><strong>{child.name}</strong> · Included recipe · Manual review</p>)}
            {!data.ingredients.length && <p>No direct ingredients listed.</p>}
            <ul>{data.ingredients.map(row => {
              const key = JSON.stringify([data.requested_servings, row.product_id, row.unit_id, row.required,
                row.positions.map(p => [p.id, p.stored_amount, p.variable_amount, p.note, ...(p.conversion_fingerprint ? [p.conversion_fingerprint] : [])]).sort()])
              return <li key={key}>
                <label><input type="checkbox" checked={session.checked.includes(key)} onChange={e => {
                  const prepared = e.target.checked
                  update(previous => ({ ...previous, checked: prepared ? [...previous.checked, key] : previous.checked.filter(k => k !== key) }))
                }}/><strong>{row.product_name}</strong></label>
                {row.state === 'manual' ? <p><strong>Manual review.</strong> {row.reason} No inventory quantity is suggested.</p> : <>
                  <p><strong>{row.required} {row.unit_name}</strong> required</p>
                  <p>{row.state === 'enough' ? 'Enough in stock' : 'Missing ' + row.shortage + ' ' + row.unit_name} · In stock: {row.stock} {row.unit_name}</p>
                  {row.product_id !== null && row.unit_id !== null && row.required !== null &&
                    <button type="button" className="btn-sm" id={`record-use-${row.product_id}`}
                      aria-label={`Record use of ${row.product_name} in inventory`}
                      onClick={() => onRecordUse({ id: row.product_id!, name: row.product_name, unit_id: row.unit_id, unit_name: row.unit_name },
                        { productId: row.product_id!, recipeName: data.recipe_name, required: row.required!, unitName: row.unit_name,
                          servings: data.requested_servings, ...(row.measurement_version && { recipeId, measurementVersion: row.measurement_version }) })}>Record use in inventory</button>}
                </>}
                {row.positions.map((p, i) => <div key={p.id ?? i}>
                  {row.state !== 'manual' && (p.scaled_display_amount
                    ? <p>{p.scaled_display_amount} {p.preferred_unit_name}</p>
                    : row.positions.length > 1 && p.scaled_stock_amount && <p>{p.scaled_stock_amount} {row.unit_name}</p>)}
                  {row.state === 'manual' && <p>Recipe entry: {p.variable_amount || [p.stored_amount, p.unit_name].filter(Boolean).join(' ') || 'Amount unavailable'}</p>}
                  {(p.ingredient_group || p.note) && <p>{[p.ingredient_group, p.note].filter(Boolean).join(' · ')}</p>}
                </div>)}
              </li>
            })}</ul>
          </>}
        {!data?.ingredient_free && <button type="button" disabled={!session.checked.length} onClick={() => update(previous => ({ ...previous, checked: [] }))}>Reset preparation progress</button>}
      </section>
      <section className="panel"><h2>Preparation instructions</h2>
        <p className="recipe-instructions">{recipe ? recipe.instructions || 'No instructions provided.' : detailError ? 'Instructions unavailable.' : 'Loading instructions…'}</p>
      </section>
    </div>
  </main>
}
