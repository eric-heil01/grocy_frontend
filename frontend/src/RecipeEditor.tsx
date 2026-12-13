import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { checkRecipeCreation, getProductDetails, prepareRecipe, writeNewRecipe } from './api'
import type { CreationStatus, ProductOption } from './api'
import RecipeQuantity from './RecipeQuantity'
import ProductPicker from './ProductPicker'
import { CollapsibleSection } from './components/ui'
import { blankRecipe, blankRow, isUntouchedRow, recipeDraftKey, recipeInput, restoreRecipe, updateIngredient } from './recipeDraft'
import type { IngredientDraft, RecipeDraft, RecipeQuotes } from './recipeDraft'
import { clearSessionDraft, saveSessionDraftNow, useSessionDraft } from './sessionDraft'
import useUnsavedChanges from './useUnsavedChanges'
import type { EntityReturnContext, EntitySelection } from './workflows'
import { asProductOption } from './workflows'

export default function RecipeEditor({ revision, onProductCreated, onSaved }: {
  revision: number
  onProductCreated: () => void
  onSaved: (id: number) => void
}) {
  const [initial] = useState(blankRecipe)
  const [draft, setDraft] = useSessionDraft(recipeDraftKey, initial, restoreRecipe)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [review, setReview] = useState<string[]>([])
  const [status, setStatus] = useState<CreationStatus | null>(null)
  const [quotes] = useState<RecipeQuotes>(() => new Map())
  const pending = useRef(false)
  const errorBox = useRef<HTMLParagraphElement>(null)
  const restored = useRef(draft)
  const [measurementRevision, setMeasurementRevision] = useState(0)
  const [checking, setChecking] = useState(() => draft.rows.some(row => row.product !== null) && !draft.ticket)
  const locked = busy || checking || Boolean(draft.ticket)
  useUnsavedChanges(Boolean(draft.ticket || draft.name || draft.instructions || draft.servings !== '1'
    || draft.rows.length > 1 || draft.rows.some(row => !isUntouchedRow(row))))

  useEffect(() => { if (error) errorBox.current?.focus() }, [error])
  useEffect(() => {
    if (restored.current.ticket || !restored.current.rows.some(r => r.product)) return
    const controller = new AbortController()
    const products = new Map(restored.current.rows.filter(row => row.product).map(row => [row.product!.id, row.product!]))
    void Promise.all([...products].map(async ([id]) => {
      try {
        const product = await getProductDetails(id, controller.signal)
        return [id, product.active ? asProductOption(product) : null] as const
      } catch { return [id, null] as const }
    })).then(entries => {
      if (controller.signal.aborted) return
      const current = new Map(entries)
      // Keep amounts, row identity and search text when a reference needs attention.
      const invalid = restored.current.rows.filter(row => row.product && (!current.get(row.product.id)?.unit_id
        || current.get(row.product.id)?.unit_id !== row.product.unit_id))
      setReview(invalid.map(row => row.key))
      setDraft(previous => ({ ...previous, rows: previous.rows.map(row => {
        if (!row.product) return row
        const product = current.get(row.product.id)
        return product?.unit_id && product.unit_id === row.product.unit_id
          ? { ...row, product, query: product.name } : row
      }) }))
      setChecking(false)
    })
    return () => controller.abort()
  }, [setDraft])

  function change(rowKey: string, fields: Partial<IngredientDraft>) {
    if ('product' in fields) setReview(keys => keys.filter(key => key !== rowKey))
    setDraft(previous => ({ ...previous, rows: previous.rows.map(row => row.key === rowKey ? updateIngredient(row, fields) : row) }))
  }
  function move(index: number, by: number) {
    setDraft(previous => {
      const rows = [...previous.rows]
      const [row] = rows.splice(index, 1)
      rows.splice(index + by, 0, row)
      return { ...previous, rows }
    })
  }
  function returned(context: EntityReturnContext, result: EntitySelection<ProductOption>) {
    if (context.draftKey !== draft.id || result.status === 'cancelled') return
    change(context.fieldKey, { product: result.entity, query: result.entity.name })
  }
  function checkpoint(value: RecipeDraft) {
    saveSessionDraftNow(recipeDraftKey, value)
    setDraft(value)
  }
  async function act(action: 'save' | 'check' | 'continue') {
    if (pending.current) return
    pending.current = true
    setBusy(true)
    setError('')
    let snapshot = draft
    try {
      let result: CreationStatus
      if (action === 'save') {
        if (draft.ticket) return
        const needsReview = draft.rows.findIndex(row => review.includes(row.key))
        if (needsReview >= 0) throw new Error(`Ingredient ${needsReview + 1}: select the product again and review its stock unit.`)
        const prepared = await prepareRecipe(recipeInput(draft, quotes))
        snapshot = { ...draft, ticket: prepared.ticket }
        checkpoint(snapshot)
        result = await writeNewRecipe(prepared.ticket, false)
      } else {
        if (!draft.ticket) return
        result = action === 'check' ? await checkRecipeCreation(draft.ticket) : await writeNewRecipe(draft.ticket, true)
      }
      setStatus(result)
      if (result.state === 'complete' && result.recipe_id) {
        clearSessionDraft(recipeDraftKey)
        onSaved(result.recipe_id)
      } else if (result.state === 'stale' && result.recipe_id === null) {
        checkpoint({ ...snapshot, ticket: null })
        setMeasurementRevision(n => n + 1)
        setError(result.message)
      } else {
        checkpoint({ ...snapshot, recipeId: result.recipe_id })
      }
    } catch (reason) {
      setStatus(null)
      setMeasurementRevision(n => n + 1)
      setError(reason instanceof Error ? reason.message : 'Could not confirm the request. Check the saved steps.')
    } finally {
      pending.current = false
      setBusy(false)
    }
  }
  function submit(event: FormEvent) {
    event.preventDefault()
    if (!locked) void act('save')
  }
  return (
    <main className="recipe-page" tabIndex={-1}>
      <div className="header-strip">
        <h1 tabIndex={-1}>New recipe</h1>
        <a className="panel-cta" href="#recipes">Back to recipes</a>
      </div>
      {checking && <p role="status">Checking saved products…</p>}
      {error && <p className="message error" role="alert" tabIndex={-1} ref={errorBox}>{error}</p>}
      {draft.ticket && <section className="panel recipe-recovery" aria-label="Recipe save progress">
        <h2>{busy ? 'Checking save progress…' : 'Recipe save progress'}</h2>
        <p role="status">{status?.message ?? 'Check which steps Grocy received before continuing.'}</p>
        {status && <p>{status.position_ids.length} of {status.total} ingredient IDs received.</p>}
        {draft.recipeId && <a href={`#recipes/${draft.recipeId}`}>View saved recipe #{draft.recipeId}</a>}
        {status?.possible_recipe_ids.map(id => <a href={`#recipes/${id}`} key={id}>Compare possible recipe #{id}</a>)}
        {Boolean(status?.possible_position_ids.length) && <p>Matching ingredient IDs in Grocy: {status!.possible_position_ids.join(', ')}</p>}
        <button type="button" disabled={busy} onClick={() => void act('check')}>Check saved steps</button>
        {status?.state === 'stale' && draft.recipeId && <button type="button" onClick={() => {
          clearSessionDraft(recipeDraftKey)
          onSaved(draft.recipeId!)
        }}>Clear this draft and open the saved recipe</button>}
        {status?.can_continue && <button type="button" disabled={busy} onClick={() => void act('continue')}>Continue saving</button>}
      </section>}
      <form className="recipe-editor" onSubmit={submit} noValidate aria-label="New recipe">
        <fieldset disabled={locked}>
          <div className="panel recipe-fields">
            <label>Recipe name<input maxLength={200} required value={draft.name} onChange={e => setDraft({ ...draft, name: e.target.value })} /></label>
            <p className="recipe-help">A name is all a recipe needs. Instructions and ingredients are optional and can be added later.</p>
            <label>Preparation instructions (optional)<textarea rows={5} maxLength={20000} value={draft.instructions} onChange={e => setDraft({ ...draft, instructions: e.target.value })} /></label>
          </div>
          <CollapsibleSection
            id="recipe.editor.ingredients"
            title="Ingredients (optional)"
            icon="list"
            count={draft.rows.length}
            defaultExpanded={true}
            persist={false}
            forceExpanded={review.length > 0 || /ingredient/i.test(error)}
            collapsedSummary={`${draft.rows.length} ingredient ${draft.rows.length === 1 ? 'row' : 'rows'}`}
          >
            <p className="recipe-help">Add ingredients if you want Pantrybox to check stock and groceries for this recipe. An empty ingredient is left out when you save.</p>
            {draft.rows.map((row, index) => {
              const focusKey = `recipe-amount-${row.key}`
              return <fieldset key={row.key} className="panel recipe-fields">
                <legend>Ingredient {index + 1}</legend>
                {review.includes(row.key) && <p role="alert">The saved product or stock unit could not be verified. Select it again and review the quantity.</p>}
                <ProductPicker query={row.query} product={row.product} disabled={locked} revision={revision}
                  onChange={(query, product) => change(row.key, { query, product })} onCreated={onProductCreated}
                  returnContext={{ origin: '#recipes/new', draftKey: draft.id, fieldKey: row.key, focusKey }}
                  onReturn={returned} onAfterCreate={() => document.getElementById(focusKey)?.focus()} />
                <RecipeQuantity row={row} inputId={focusKey} revision={revision + measurementRevision} quotes={quotes} change={fields => change(row.key, fields)}/>
                <label>Ingredient note<input maxLength={2000} value={row.note} onChange={e => change(row.key, { note: e.target.value })} /></label>
                <div className="recipe-row-actions">
                  <button type="button" disabled={index === 0} onClick={() => move(index, -1)}>Move up</button>
                  <button type="button" disabled={index === draft.rows.length - 1} onClick={() => move(index, 1)}>Move down</button>
                  <button type="button" onClick={() => setDraft({ ...draft, rows: draft.rows.filter(r => r.key !== row.key) })}>Remove ingredient</button>
                </div>
              </fieldset>
            })}
            <div className="recipe-row-actions">
              <button type="button" disabled={draft.rows.length >= 100} onClick={() => setDraft({ ...draft, rows: [...draft.rows, blankRow()] })}>Add ingredient</button>
            </div>
          </CollapsibleSection>
          <CollapsibleSection
            id="recipe.editor.options"
            title="More options"
            headingLevel={3}
            variant="subtle"
            className="recipe-options"
            persist={false}
            defaultExpanded={draft.servings !== '1' && draft.servings !== ''}
            forceExpanded={/servings/i.test(error)}
            collapsedSummary={`Base servings: ${draft.servings || '1'}`}
          >
            <label>Base servings<input inputMode="decimal" value={draft.servings} onChange={e => setDraft({ ...draft, servings: e.target.value })} /></label>
            <p className="recipe-help">How many servings the ingredient amounts describe. Leave it at 1 unless you add quantities for more.</p>
          </CollapsibleSection>
          <div className="recipe-row-actions recipe-save-actions">
            <button type="submit" className="primary">{busy ? 'Saving…' : 'Save recipe'}</button>
          </div>
        </fieldset>
      </form>
    </main>
  )
}
