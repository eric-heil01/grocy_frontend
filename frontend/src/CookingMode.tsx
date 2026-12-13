import { useEffect, useState } from 'react'
import { getRecipeDetail } from './api'
import type { ProductOption, RecipeDetail } from './api'
import Icon from './Icon'
import { Badge, CollapsibleSection } from './components/ui'
import type { RecipeUse } from './workflows'
import type { CookingSession } from './cookingSession'
import { useRequirements } from './useRequirements'

function splitInstructionSteps(instructions: string): string[] {
  return instructions
    .split(/\n\s*\n+|\r?\n/)
    .map(step => step.trim())
    .filter(Boolean)
}

export default function CookingMode({ session, update, onQueue, onRecordUse, focusProduct, onFocused }: {
  session: CookingSession
  onQueue: () => void
  /** Opens Pantry's "Used some" form. Navigation itself never writes. */
  onRecordUse: (product: ProductOption, use: RecipeUse) => void
  /** Product whose action regains focus after returning from Pantry. */
  focusProduct: number | null
  onFocused: () => void
  update: (change: (previous: CookingSession) => CookingSession) => void
}) {
  const { recipeId, servings } = session
  const [attempt, setAttempt] = useState(0)
  const [recipe, setRecipe] = useState<RecipeDetail | null>(null)
  const [detailError, setDetailError] = useState('')
  const [activeStep, setActiveStep] = useState(0)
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

  const steps = recipe?.instructions ? splitInstructionSteps(recipe.instructions) : []
  const currentStepIndex = steps.length > 0 ? Math.min(activeStep, steps.length - 1) : 0
  const totalIngredients = data?.ingredients.length ?? 0
  const preparedCount = session.checked.length

  const backLabel =
    session.back === '#meals'
      ? session.dinner?.source === 'draft'
        ? 'Return to dinner draft'
        : 'Return to planned dinner'
      : session.back === '#'
        ? 'Return to home'
        : session.back.includes('/ingredients')
          ? 'Return to ingredient review'
          : 'Return to recipe'

  return (
    <main className="recipe-page cooking-mode" tabIndex={-1}>
      <div className="header-strip cooking-header">
        <div className="header-strip-text">
          <p className="mono-meta">Cooking mode</p>
          <h1 tabIndex={-1}>{recipe?.name ?? data?.recipe_name ?? 'Cooking mode'}</h1>
        </div>
        <div className="header-strip-actions">
          <a className="panel-cta" href={session.back}>
            <Icon name="arrow-left" />
            <span>{backLabel}</span>
          </a>
        </div>
      </div>

      <div className="cooking-toolbar panel">
        <div className="panel-body cooking-toolbar-body">
          <label className="cooking-servings-field">
            <span>Cooking servings</span>
            <input
              inputMode="decimal"
              maxLength={40}
              value={servings ?? data?.requested_servings ?? recipe?.base_servings ?? ''}
              onChange={e => {
                const value = e.target.value
                update(previous => ({ ...previous, servings: value }))
              }}
            />
          </label>
          <div className="meal-actions">
            <button type="button" onClick={reload}>
              <Icon name="refresh" />
              <span>Refresh recipe and stock</span>
            </button>
            {!data?.ingredient_free && (
              <button type="button" className="btn-soft" data-queue-open onClick={onQueue}>
                <Icon name="shopping" />
                <span>Review missing groceries</span>
              </button>
            )}
          </div>
        </div>
      </div>

      {detailError && (
        <p role="alert" className="message error">
          {detailError}
        </p>
      )}

      <div className="cooking-columns">
        <section className="panel cooking-instructions-panel" aria-labelledby="cooking-steps-heading">
          <div className="panel-bar featured">
            <h2 id="cooking-steps-heading">Preparation instructions</h2>
            {steps.length > 1 && (
              <span>
                Step {currentStepIndex + 1} of {steps.length}
              </span>
            )}
          </div>
          <div className="panel-body">
            {!recipe ? (
              <p className="muted" role="status">
                {detailError ? 'Instructions unavailable.' : 'Loading instructions…'}
              </p>
            ) : !recipe.instructions ? (
              <p className="muted">No instructions provided.</p>
            ) : steps.length > 1 ? (
              <div className="cooking-steps-wrap">
                <div className="cooking-step-controls" role="group" aria-label="Step navigation">
                  <button
                    type="button"
                    disabled={currentStepIndex === 0}
                    onClick={() => setActiveStep(s => Math.max(0, s - 1))}
                  >
                    <Icon name="chevron-left" />
                    <span>Previous step</span>
                  </button>
                  <button
                    type="button"
                    className="primary"
                    disabled={currentStepIndex >= steps.length - 1}
                    onClick={() => setActiveStep(s => Math.min(steps.length - 1, s + 1))}
                  >
                    <span>Next step</span>
                    <Icon name="chevron-right" />
                  </button>
                </div>
                <ol className="cooking-steps-list">
                  {steps.map((text, index) => (
                    <li
                      key={index}
                      className={`cooking-step-card${index === currentStepIndex ? ' is-active-step' : ''}${index < currentStepIndex ? ' is-past-step' : ''}`}
                    >
                      <button
                        type="button"
                        className="cooking-step-select"
                        aria-current={index === currentStepIndex ? 'step' : undefined}
                        onClick={() => setActiveStep(index)}
                      >
                        <span className="cooking-step-num" aria-hidden="true">
                          {index + 1}
                        </span>
                        <span className="cooking-step-text">{text}</span>
                      </button>
                    </li>
                  ))}
                </ol>
              </div>
            ) : (
              <p className="recipe-instructions">{recipe.instructions}</p>
            )}
          </div>
        </section>

        <CollapsibleSection
          id="cooking.ingredients"
          headingId="cooking-ingredients-heading"
          title="Ingredients"
          icon="list"
          className="cooking-ingredients-panel"
          defaultExpanded={true}
          forceExpanded={Boolean(!valid || error || focusProduct !== null)}
          status={
            !data?.ingredient_free && totalIngredients > 0
              ? `${preparedCount} of ${totalIngredients} ready`
              : undefined
          }
          collapsedSummary={
            data?.ingredient_free
              ? 'No ingredients added'
              : data && !data.complete
                ? `Ingredient check incomplete · ${preparedCount} of ${totalIngredients} ready`
                : totalIngredients > 0
                  ? `${preparedCount} of ${totalIngredients} prepped`
                  : 'Tap to view ingredients'
          }
        >
          {data?.ingredient_free ? (
              <p role="status">
                <strong>No ingredients have been added to this recipe.</strong> Nothing is compared with stock, and nothing can be recorded in inventory from here.
              </p>
            ) : (
              <p className="muted cooking-help">
                Check ingredients off as you prep. Checkmarks stay in this tab and never change pantry stock — use{' '}
                <strong>Record use in inventory</strong> to confirm individual deductions.
              </p>
            )}

            {!valid ? (
              <p role="alert" className="message error">
                Enter a positive serving count up to 1,000,000,000.
              </p>
            ) : error ? (
              <p role="alert" className="message error">
                {error}
              </p>
            ) : !data ? (
              <p role="status" className="muted">
                Checking ingredients…
              </p>
            ) : data.ingredient_free ? null : (
              <>
                {!data.complete && (
                  <p role="status" className="message">
                    <strong>Ingredient check incomplete.</strong> Review the flagged items in Grocy.
                  </p>
                )}
                {data.included_recipes.map((child, i) => (
                  <p key={i} className="cooking-included-row">
                    <strong>{child.name}</strong> · Included recipe · Manual review
                  </p>
                ))}
                {!data.ingredients.length && <p className="muted">No direct ingredients listed.</p>}
                <ul className="cooking-checklist">
                  {data.ingredients.map(row => {
                    const key = JSON.stringify([
                      data.requested_servings,
                      row.product_id,
                      row.unit_id,
                      row.required,
                      row.positions
                        .map(p => [
                          p.id,
                          p.stored_amount,
                          p.variable_amount,
                          p.note,
                          ...(p.conversion_fingerprint ? [p.conversion_fingerprint] : []),
                        ])
                        .sort(),
                    ])
                    const isChecked = session.checked.includes(key)
                    return (
                      <li key={key} className={`cooking-ingredient-item${isChecked ? ' is-checked' : ''}`}>
                        <label className="cooking-check-label">
                          <input
                            type="checkbox"
                            checked={isChecked}
                            onChange={e => {
                              const prepared = e.target.checked
                              update(previous => ({
                                ...previous,
                                checked: prepared
                                  ? [...previous.checked, key]
                                  : previous.checked.filter(k => k !== key),
                              }))
                            }}
                          />
                          <strong>{row.product_name}</strong>
                        </label>
                        {row.state === 'manual' ? (
                          <div className="cooking-ingredient-meta">
                            <p className="cooking-manual-note">
                              <strong>Manual review.</strong> {row.reason} No inventory quantity is suggested.
                            </p>
                          </div>
                        ) : (
                          <div className="cooking-ingredient-meta">
                            <p className="cooking-req-line">
                              <strong>
                                {row.required} {row.unit_name}
                              </strong>{' '}
                              required
                            </p>
                            <div className="cooking-stock-line">
                              <Badge tone={row.state === 'enough' ? 'ok' : 'warn'}>
                                {row.state === 'enough' ? 'Enough in stock' : `Missing ${row.shortage} ${row.unit_name}`}
                              </Badge>
                              <span className="muted" aria-hidden="true">
                                {' '}·{' '}
                              </span>
                              <span className="muted">
                                In stock: {row.stock} {row.unit_name}
                              </span>
                            </div>
                            {row.product_id !== null && row.unit_id !== null && row.required !== null && (
                              <button
                                type="button"
                                className="btn-sm"
                                id={`record-use-${row.product_id}`}
                                aria-label={`Record use of ${row.product_name} in inventory`}
                                onClick={() =>
                                  onRecordUse(
                                    {
                                      id: row.product_id!,
                                      name: row.product_name,
                                      unit_id: row.unit_id,
                                      unit_name: row.unit_name,
                                    },
                                    {
                                      productId: row.product_id!,
                                      recipeName: data.recipe_name,
                                      required: row.required!,
                                      unitName: row.unit_name,
                                      servings: data.requested_servings,
                                      ...(row.measurement_version && {
                                        recipeId,
                                        measurementVersion: row.measurement_version,
                                      }),
                                    },
                                  )
                                }
                              >
                                Record use in inventory
                              </button>
                            )}
                          </div>
                        )}
                        {row.positions.map((p, i) => (
                          <div key={p.id ?? i} className="cooking-position-note muted">
                            {row.state !== 'manual' &&
                              (p.scaled_display_amount ? (
                                <p>
                                  {p.scaled_display_amount} {p.preferred_unit_name}
                                </p>
                              ) : (
                                row.positions.length > 1 &&
                                p.scaled_stock_amount && (
                                  <p>
                                    {p.scaled_stock_amount} {row.unit_name}
                                  </p>
                                )
                              ))}
                            {row.state === 'manual' && (
                              <p>
                                Recipe entry:{' '}
                                {p.variable_amount ||
                                  [p.stored_amount, p.unit_name].filter(Boolean).join(' ') ||
                                  'Amount unavailable'}
                              </p>
                            )}
                            {(p.ingredient_group || p.note) && (
                              <p>{[p.ingredient_group, p.note].filter(Boolean).join(' · ')}</p>
                            )}
                          </div>
                        ))}
                      </li>
                    )
                  })}
                </ul>
              </>
            )}

            {!data?.ingredient_free && (
              <div className="cooking-reset-row">
                <button
                  type="button"
                  className="btn-sm"
                  disabled={!session.checked.length}
                  onClick={() => update(previous => ({ ...previous, checked: [] }))}
                >
                  Reset preparation progress
                </button>
              </div>
            )}
        </CollapsibleSection>
      </div>
    </main>
  )
}
