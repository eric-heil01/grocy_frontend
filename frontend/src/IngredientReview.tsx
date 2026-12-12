import { useEffect, useRef } from 'react'
import type { ProductOption } from './api'
import { useRequirements } from './useRequirements'
import { useSessionDraft } from './sessionDraft'
import type { DinnerReview, IngredientOrigin } from './workflows'

type Props = {
  context: DinnerReview | null
  onCook: (servings: string | null) => void
  onQueue: (servings: string | null) => void
  onContextServings: (value: string) => void
  id: number
  active: boolean
  onShop: (product: ProductOption, origin: IngredientOrigin, amount?: number) => void
}

export default function IngredientReview(props: Props) {
  if (props.context) return <ReviewSession {...props} servings={props.context.servings} setServings={props.onContextServings} />
  return <StandaloneReview {...props} />
}
function StandaloneReview(props: Props) {
  const { id } = props
  const [servings, setServings] = useSessionDraft<string | null>(`recipes.requirements.${id}.servings`, null,
    value => typeof value === 'string' ? value.slice(0, 40) : null)
  return <ReviewSession {...props} servings={servings} setServings={setServings} />
}
function ReviewSession({ id, active, onShop, onCook, onQueue, context, servings, setServings }: Props & {
  servings: string | null; setServings: (value: string) => void
}) {
  const returnProduct = useRef<number | null>(null)
  // Unmount the assessment when hidden. Returning always starts with a fresh read.
  return active && <Review id={id} onCook={() => onCook(servings)} onQueue={() => onQueue(servings)} context={context} servings={servings} onServings={setServings}
    onLoaded={() => {
      if (returnProduct.current !== null) {
        const card = document.getElementById(`requirement-${id}-${returnProduct.current}`)
        ;(card ?? document.getElementById(`requirements-heading-${id}`))?.focus()
        returnProduct.current = null
      }
    }}
    onChoose={(product, amount) => {
      returnProduct.current = product.id
      onShop(product, context ? `#recipes/${id}/ingredients/dinner/${context.token}` : `#recipes/${id}/ingredients`, amount)
    }}/>
}

function Review({ id, onCook, onQueue, context, servings, onServings, onChoose, onLoaded }: {
  context: DinnerReview | null
  onCook: () => void
  onQueue: () => void
  id: number; servings: string | null; onServings: (value: string) => void
  onChoose: (product: ProductOption, amount?: number) => void; onLoaded: () => void
}) {
  const { data, valid, error, refresh } = useRequirements(id, servings)
  useEffect(() => { if (data) onLoaded() }, [data, onLoaded])

  return <main className="recipe-page" tabIndex={-1}>
    <div className="header-strip">
      <div><h1 id={`requirements-heading-${id}`} tabIndex={-1}>Check ingredients</h1>{data && <p>{data.recipe_name}</p>}</div>
      {context ? <a className="panel-cta" href="#meals">Return to {context.source === 'saved' ? 'planned dinner' : 'dinner draft'}</a>
        : <a className="panel-cta" href={`#recipes/${id}`}>Back to recipe</a>}
    </div>
    <div className="panel recipe-fields">
      {context && <p>Servings from your {context.source === 'saved' ? 'planned dinner' : 'dinner draft'}. Changes here apply only to this ingredient check.</p>}
      <label>Servings to check<input inputMode="decimal" maxLength={40} value={servings ?? data?.requested_servings ?? ''}
        onChange={event => onServings(event.target.value)} /></label>
      <button type="button" onClick={onCook}>Start cooking</button>
      {!data?.ingredient_free && <button type="button" data-queue-open onClick={onQueue}>Review missing groceries</button>}
      <button type="button" onClick={refresh}>Refresh ingredients</button>
    </div>
    {!valid ? <p role="alert">Enter a positive serving count up to 1,000,000,000.</p>
      : error ? <p role="alert">{error}</p>
      : !data ? <p role="status">Checking current stock and groceries…</p> : data.ingredient_free ? <>
        <p className="message" role="status"><strong>No ingredients have been added to this recipe.</strong> There is nothing to compare with stock or groceries, so no shortage or availability is reported.</p>
        <p>Add ingredients with <a href={`#recipes/${id}/edit`}>Edit recipe</a> when you want Pantrybox to check them.</p>
      </> : <>
        {!data.complete && <p className="message" role="status">This check is incomplete. Review the ingredients marked below in Grocy.</p>}
        {data.included_recipes.map((child, i) => <section className="panel recipe-fields" key={i}>
          <h2>{child.name}</h2><p>Manual review · Included recipe{child.servings !== null && ` · ${child.servings} servings`}</p>
          {child.recipe_id && <a href={`#recipes/${child.recipe_id}`}>View included recipe</a>}
        </section>)}
        {!data.ingredients.length && <p>No direct ingredients listed.</p>}
        {data.ingredients.map(row => <section key={row.positions[0].id} className="panel recipe-fields"
          aria-label={row.product_name} tabIndex={-1} id={`requirement-${id}-${row.product_id ?? 'unknown'}`}>
          <h2>{row.product_name}</h2>
          <strong>{row.state === 'missing' ? 'Missing quantity' : row.state === 'enough' ? 'Enough in stock' : 'Manual review'}</strong>
          {row.reason ? <><p>{row.reason}</p><ul>{row.positions.map(pos => <li key={pos.id}>
            {[pos.variable_amount, pos.stored_amount && `${pos.stored_amount} ${pos.unit_name ?? '(unit unknown)'}`,
              pos.preferred_unit_name !== pos.unit_name && pos.preferred_unit_name && `Recipe display unit: ${pos.preferred_unit_name}`,
              pos.ingredient_group, pos.note].filter(Boolean).join(' · ') || 'Amount unavailable'}
          </li>)}</ul></> : <>
            {row.positions.map(pos => pos.scaled_display_amount
              ? <p key={pos.id}>{pos.scaled_display_amount} {pos.preferred_unit_name}</p>
              : row.positions.length > 1 && pos.scaled_stock_amount && <p key={pos.id}>{pos.scaled_stock_amount} {row.unit_name}</p>)}
            <p>Required: {row.required} {row.unit_name} · In stock: {row.stock} {row.unit_name} · Missing: {row.shortage} {row.unit_name}</p>
            {row.shopping_entries > 0 && <p>Already on shopping lists: {row.shopping_amount === null
              ? `${row.shopping_entries} entries; check their quantities.` : `${row.shopping_amount} ${row.unit_name}.`}</p>}
            {row.state === 'missing' && row.product_id !== null && <>
              {row.suggested_amount === null && <p>Choose the quantity to buy in groceries. The exact shortage is outside the form’s numeric precision or range.</p>}
              <button type="button" onClick={() => onChoose({ id: row.product_id!, name: row.product_name,
                unit_id: row.unit_id, unit_name: row.unit_name }, row.suggested_amount ?? undefined)}>Add to groceries</button>
            </>}
          </>}
        </section>)}
      </>}
  </main>
}
