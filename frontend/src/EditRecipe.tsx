import { useEffect, useRef, useState } from 'react'
import RecipeQuantity from './RecipeQuantity'
import { CollapsibleSection } from './components/ui'
import { restoreStockMeasurement } from './stockMeasurementDraft'
import ProductPicker from './ProductPicker'
import { blankRow, ingredientInput, isUntouchedRow, updateIngredient } from './recipeDraft'
import type { IngredientDraft, RecipeQuotes } from './recipeDraft'
import { asProduct, clearSessionDraft, saveSessionDraftNow, useSessionDraft } from './sessionDraft'
import useUnsavedChanges from './useUnsavedChanges'
import { getProductDetails } from './api'
import { validAmount } from './workflows'
import { checkEdit, closeEdit, confirmEdit, getEditor, reviewEdit } from './recipeEditApi'
import type { EditChanges, EditStatus, EditView } from './recipeEditApi'

interface Row extends IngredientDraft { position: number | null }
interface Draft {
  recipe: number; version: string; name: string; servings: string; instructions: string
  rows: Row[]; removed: number[]; ticket: string | null
}
function initial(view: EditView): Draft {
  return { recipe: view.id, version: view.version, name: view.name, servings: String(view.base_servings ?? ''),
    instructions: view.instructions ?? '', removed: [], ticket: null, rows: view.ingredients.map(r => ({
      key: 'position-' + r.id, position: r.id, query: r.product_name ?? '', amount: String(r.display_amount ?? r.amount ?? ''),
      measurement: r.display_amount && r.conversion_fingerprint && r.product_id && r.preferred_unit_id
        ? { productId: r.product_id, unitId: r.preferred_unit_id, fingerprint: r.conversion_fingerprint } : null,
      note: r.note ?? '',
      product: r.product_id && r.product_name ? { id: r.product_id, name: r.product_name, unit_id: r.unit_id, unit_name: r.unit_name } : null,
    })) }
}
function changes(d: Draft, v: EditView, quotes: RecipeQuotes): EditChanges {
  const body: EditChanges = { version: d.version, rows: [], notes: {}, removed: d.removed }
  if (d.name !== v.name) {
    if (!d.name.trim() || /[<>]/.test(d.name)) throw new Error('Enter a plain-text recipe name.')
    body.name = d.name
  }
  if (d.servings !== String(v.base_servings ?? '')) {
    if (!validAmount(Number(d.servings))) throw new Error('Enter positive base servings.')
    body.base_servings = Number(d.servings)
  }
  if (d.instructions !== (v.instructions ?? '')) body.instructions = d.instructions
  // Untouched added placeholders are skipped; a row with any input must be completed or removed.
  d.rows.forEach((row, index) => {
    if (!row.position && isUntouchedRow(row)) return
    const old = v.ingredients.find(r => r.id === row.position)
    const originalProduct = old?.product_name ? old.product_id : null
    if (old && (row.product?.id ?? null) === originalProduct && row.amount === String(old.display_amount ?? old.amount ?? '')
        && (row.measurement?.unitId ?? old.unit_id) === (old.display_amount ? old.preferred_unit_id : old.unit_id)
        && (!row.measurement || row.measurement.fingerprint === old.conversion_fingerprint)
        && row.query === (old.product_name ?? '')) {
      if (row.note !== (old.note ?? '')) body.notes[old.id!] = row.note
      return
    }
    if (old && !old.editable_quantity) {
      throw new Error(`Ingredient ${index + 1} now uses settings that prevent this change. Compare the draft with Grocy before saving.`)
    }
    const keepNote = old && row.note === (old.note ?? '')
    const { note, ...selection } = ingredientInput(keepNote ? { ...row, note: '' } : row, index, quotes)
    body.rows.push({ ...selection, id: row.position, ...(!keepNote && { note }) })
  })
  if (!body.rows.length && !body.removed.length && !Object.keys(body.notes).length &&
      body.name === undefined && body.base_servings === undefined && body.instructions === undefined) {
    throw new Error('There are no changes to save. Moving rows only changes their order in this draft.')
  }
  return body
}
type Props = { id: number; onExit: (saved: boolean) => void; revision: number; onProductCreated: () => void }
export default function EditRecipe(props: Props) {
  const [view, setView] = useState<EditView | null>(null)
  const [error, setError] = useState(false)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    const ctl = new AbortController()
    getEditor(props.id, ctl.signal).then(v => { if (!ctl.signal.aborted) setView(v) }).catch(() => { if (!ctl.signal.aborted) setError(true) })
    return () => ctl.abort()
  }, [props.id, attempt])
  if (view) return <Form {...props} view={view} />
  return <main tabIndex={-1}><h1 tabIndex={-1}>Edit recipe</h1>{error ? <p role="alert">Recipe unavailable. <button onClick={() => { setError(false); setAttempt(n => n + 1) }}>Try again</button></p> : <p role="status">Loading recipe…</p>}<a href={`#recipes/${props.id}`}>Back to recipe</a></main>
}
function Form({ view, id, revision, onProductCreated, onExit }: Props & { view: EditView }) {
  const key = `recipes.edit.${id}.v1`
  const [first] = useState(() => initial(view))
  const [d, set] = useSessionDraft(key, first, data => {
    const s = data as Draft | null
    if (!s || s.recipe !== id || typeof s.version !== 'string' || !Array.isArray(s.rows) || !Array.isArray(s.removed)
        || [s.name, s.servings, s.instructions].some(x => typeof x !== 'string')
        || s.rows.some(r => !r || [r.key,r.amount,r.query,r.note].some(x => typeof x !== 'string'))) return first
    return { ...s, rows: s.rows.map(r => ({ ...r, measurement: restoreStockMeasurement(r.measurement), product: asProduct(r.product) })) }
  })
  const [status, setStatus] = useState<EditStatus | null>(null)
  const [discard, setDiscard] = useState(false)
  const [compared, setCompared] = useState(false)
  const [error, setError] = useState('')
  const [activity, setActivity] = useState<'review' | 'confirm' | 'check' | 'discard' | null>(null)
  const busy = activity !== null
  const [quotes] = useState<RecipeQuotes>(() => new Map())
  const pending = useRef(false)
  const restored = useRef(d)
  const reviewHeading = useRef<HTMLHeadingElement>(null)
  const errorMessage = useRef<HTMLParagraphElement>(null)
  const discardMessage = useRef<HTMLParagraphElement>(null)
  useEffect(() => { if (status) reviewHeading.current?.focus() }, [status])
  useEffect(() => { if (error) errorMessage.current?.focus() }, [error])
  useEffect(() => { if (discard) discardMessage.current?.focus() }, [discard])
  const [invalid, setInvalid] = useState<string[]>([])
  const [checking, setChecking] = useState(true)
  useEffect(() => {
    const ctl = new AbortController()
    const rows = restored.current.rows.filter(r => r.product && (!r.position || view.ingredients.find(p => p.id === r.position)?.editable_quantity))
    const ids = new Set(rows.map(r => r.product!.id))
    const units = new Map<number, number | null>()
    Promise.all([...ids].map(async productId => {
      try {
        const p = await getProductDetails(productId, ctl.signal)
        if (p.active) units.set(productId, p.unit_id)
      } catch { /* Keep the original selection for review. */ }
    })).then(() => {
      if (ctl.signal.aborted) return
      setInvalid(rows.filter(r => units.get(r.product!.id) !== r.product!.unit_id).map(r => r.key))
      setChecking(false)
    })
    return () => ctl.abort()
  }, [view])
  const dirty = JSON.stringify(d) !== JSON.stringify(first)
  useUnsavedChanges(dirty)
  const locked = busy || checking || !!d.ticket || !!status || view.version !== d.version
  function rowChange(k: string, patch: Partial<Row>) {
    if ('product' in patch) setInvalid(keys => keys.filter(x => x !== k))
    set(prev => ({ ...prev, rows: prev.rows.map(r => r.key === k ? updateIngredient(r, patch) : r) }))
  }
  function leave(saved: boolean) { clearSessionDraft(key); onExit(saved) }
  async function discardDraft() {
    if (pending.current || (d.ticket && !compared)) return
    pending.current = true
    setActivity('discard')
    try {
      if (d.ticket) await closeEdit(d.ticket)
      leave(false)
    } catch (e) { setError((e as Error).message) }
    finally { pending.current = false; setActivity(null) }
  }
  async function action(kind: 'review' | 'confirm' | 'check') {
    if (pending.current) return
    pending.current = true; setActivity(kind); setError('')
    try {
      let result: EditStatus
      if (kind === 'review') {
        const body = changes(d, view, quotes)
        if (invalid.some(k => d.rows.some(r => r.key === k && body.rows.some(x => x.id === r.position))))
          throw new Error('Select the changed products again to confirm their stock units.')
        result = await reviewEdit(id, body)
      } else {
        const ticket = d.ticket ?? status?.ticket
        if (!ticket) return
        if (kind === 'confirm') {
          const next = { ...d, ticket }
          saveSessionDraftNow(key, next); set(next)
          result = await confirmEdit(ticket)
        } else result = await checkEdit(ticket)
      }
      if (result.state === 'complete') leave(true)
      else setStatus(result)
    } catch (e) { setError((e as Error).message); setStatus(null) }
    finally { pending.current = false; setActivity(null) }
  }
  return <main className="recipe-page" tabIndex={-1}>
    <div className="header-strip"><h1 tabIndex={-1}>Edit recipe</h1><a href={`#recipes/${id}`}>Back to recipe</a></div>
    {view.includes_recipes && <p className="message">This recipe includes other recipes. Manage those links in Grocy.</p>}
    {!d.ticket && view.version !== d.version && <p role="alert">The saved recipe changed. Compare your draft with the current recipe before continuing.</p>}
    {error && <p ref={errorMessage} tabIndex={-1} role="alert" className="message error">{error}</p>}
    {busy && <p role="status">{activity === 'confirm' ? 'Saving changes…' : activity === 'discard' ? 'Closing draft…' : 'Checking changes…'}</p>}
    {(status || d.ticket) && <section aria-label="Review changes" className="panel recipe-fields">
      <h2 ref={reviewHeading} tabIndex={-1}>Review changes</h2><p role="status">{status?.message ?? 'Check saved steps before continuing.'}</p>
      {status && <ol>{status.changes.map((text, i) => <li key={i}>{i < status.verified ? 'Verified · ' : ''}{text}</li>)}</ol>}
      {status?.can_confirm && <button disabled={busy} onClick={() => void action('confirm')}>Confirm changes</button>}
      {!d.ticket && <button disabled={busy} onClick={() => setStatus(null)}>Keep editing</button>}
      {d.ticket && <button disabled={busy} onClick={() => void action('check')}>Check saved steps</button>}
    </section>}
    <form className="recipe-editor" onSubmit={e => { e.preventDefault(); if (!locked) void action('review') }}>
      <fieldset disabled={locked}><div className="panel recipe-fields">
        <label>Recipe name<input maxLength={200} value={d.name} onChange={e => set({ ...d, name:e.target.value })}/></label>
        <label>Preparation instructions (optional)<textarea rows={5} maxLength={20000} readOnly={!view.editable_instructions} value={d.instructions} onChange={e => set({ ...d, instructions:e.target.value })}/></label>
        {!view.editable_instructions && <p>These instructions have formatting. Edit them in Grocy to keep that formatting.</p>}
      </div>
      <CollapsibleSection
        id="recipe.edit.ingredients"
        title="Ingredients (optional)"
        icon="list"
        count={d.rows.length}
        defaultExpanded={true}
        persist={false}
        forceExpanded={invalid.length > 0 || /ingredient|product/i.test(error)}
        collapsedSummary={`${d.rows.length} ingredient ${d.rows.length === 1 ? 'row' : 'rows'}`}
      >
        {!d.rows.length && <p className="recipe-help">{view.includes_recipes ? 'This recipe gets its ingredients from included recipes managed in Grocy.' : 'No ingredients have been added to this recipe. Add them whenever you want Pantrybox to check stock and groceries.'}</p>}
        {d.rows.length > 0 && <p>Move rows to arrange your draft. Grocy controls the saved display order.</p>}
        {d.rows.map((r, i) => {
          const old = view.ingredients.find(row => row.id === r.position)
          const simple = !r.position || old?.editable_quantity
          const focus = 'amount-' + r.key
          function move(by: number) {
            const rows = [...d.rows]; rows.splice(i, 1); rows.splice(i + by, 0, r); set({ ...d, rows })
          }
          return <fieldset className="panel recipe-fields" key={r.key}><legend>Ingredient {i + 1}</legend>
            {simple ? <ProductPicker query={r.query} product={r.product} revision={revision} disabled={locked}
              onChange={(query, product) => rowChange(r.key, { query, product })} onCreated={onProductCreated}
              returnContext={{ origin: `#recipes/${id}/edit`, draftKey:key, fieldKey:r.key, focusKey:focus }}
              onReturn={(ctx, result) => { if (ctx.draftKey === key && result.status === 'selected') rowChange(ctx.fieldKey, { query:result.entity.name, product:result.entity }) }}
              onAfterCreate={() => document.getElementById(focus)?.focus()}/> : <p><strong>{r.query || 'Unavailable product'}</strong> · Change this ingredient’s product or measurement in Grocy.</p>}
            {invalid.includes(r.key) && <p role="alert">Select this product again before changing its quantity.</p>}
            {simple ? <RecipeQuantity row={r} inputId={focus} revision={revision} quotes={quotes} change={fields => rowChange(r.key, fields)}/>
              : <label>Quantity {old?.display_amount ? old.preferred_unit_name : r.product?.unit_name}<input readOnly id={focus} value={r.amount}/></label>}
            <label>Ingredient note<input maxLength={2000} value={r.note} onChange={e => rowChange(r.key,{note:e.target.value})}/></label>
            <div className="recipe-row-actions"><button type="button" disabled={!i} onClick={() => move(-1)}>Move up</button><button type="button" disabled={i + 1 === d.rows.length} onClick={() => move(1)}>Move down</button>
            <button type="button" disabled={!!r.position && !old?.removable} onClick={() => set({ ...d, rows:d.rows.filter(x => x.key !== r.key), removed:r.position ? [...d.removed,r.position] : d.removed })}>Remove ingredient</button></div>
            {r.position && !old?.removable && <small>Remove this ingredient in Grocy to review its extra settings.</small>}
          </fieldset>
        })}
        <div className="recipe-row-actions"><button type="button" onClick={() => set({ ...d, rows:[...d.rows,{ ...blankRow(), position:null }] })}>Add ingredient</button></div>
      </CollapsibleSection>
      <CollapsibleSection
        id="recipe.edit.options"
        title="More options"
        headingLevel={3}
        variant="subtle"
        className="recipe-options"
        persist={false}
        defaultExpanded={d.servings !== '1'}
        forceExpanded={/servings/i.test(error)}
        collapsedSummary={`Base servings: ${d.servings || '1'}`}
      >
        <label>Base servings<input inputMode="decimal" value={d.servings} onChange={e => set({ ...d, servings:e.target.value })}/></label>
        <p className="recipe-help">How many servings the ingredient amounts describe.</p>
      </CollapsibleSection>
      <div className="recipe-row-actions recipe-save-actions"><button type="submit" className="primary">Save changes</button></div></fieldset>
    </form>
    <button disabled={busy} onClick={() => dirty || d.ticket ? setDiscard(true) : leave(false)}>Cancel</button>
    {discard && <div className="message"><p ref={discardMessage} tabIndex={-1}>Discard the draft for this recipe? Any changes already saved in Grocy will remain.</p>
      {d.ticket && <label><input type="checkbox" checked={compared} onChange={e => setCompared(e.target.checked)} /> I compared the saved recipe in Grocy and checked which changes were applied.</label>}
      <button disabled={busy || (!!d.ticket && !compared)} onClick={() => void discardDraft()}>Discard draft</button>
      <button disabled={busy} onClick={() => { setDiscard(false); setCompared(false) }}>Keep draft</button></div>}
  </main>
}
