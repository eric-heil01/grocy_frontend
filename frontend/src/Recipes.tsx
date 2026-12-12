import { useCallback, useEffect, useState } from 'react'
import { getRecipeDetail, getRecipeLibrary, isIngredientFree, RecipeReadError } from './api'
import type { RecipeIngredient, RecipeOption } from './api'
import './Recipes.css'

function servingsLabel(servings: number | null) {
  return servings === null ? 'Servings unspecified' : `${servings} ${servings === 1 ? 'serving' : 'servings'}`
}

function useRecipeRead<T>(load: (signal: AbortSignal) => Promise<T>, delay = 0) {
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    const timer = setTimeout(() => {
      load(controller.signal)
        .then(result => {
          if (!controller.signal.aborted) setData(result)
        })
        .catch((reason: unknown) => {
          if (!controller.signal.aborted) {
            setError(reason instanceof RecipeReadError ? reason.message : 'Unable to load recipes. Please try again.')
          }
        })
    }, delay)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [load, delay, attempt])

  function retry() {
    setError('')
    setAttempt(current => current + 1)
  }
  return { data, error, retry }
}

function ReadFeedback({ loading, error, retry }: { loading: string; error: string; retry: () => void }) {
  if (!error) return <p role="status" className="recipe-status muted">{loading}</p>
  return (
    <div role="alert" className="message error">
      <p>{error}</p>
      <button type="button" onClick={retry}>Try again</button>
    </div>
  )
}

function RecipeResults({ query }: { query: string }) {
  const load = useCallback((signal: AbortSignal) => getRecipeLibrary(query, signal), [query])
  const { data, error, retry } = useRecipeRead(load, query ? 180 : 0)
  if (!data) return <ReadFeedback loading="Loading recipes..." error={error} retry={retry} />
  if (!data.length) {
    return <p className="recipe-status muted" role="status">{query ? 'No recipes match your search.' : 'No recipes in the library yet.'}</p>
  }
  return (
    <>
      <p role="status" className="recipe-count mono-meta">{data.length} {data.length === 1 ? 'recipe' : 'recipes'}</p>
      <ul aria-label="Recipe results" className="library-results">
        {data.map(recipe => (
          <li key={recipe.id}>
            <a
              id={`recipe-link-${recipe.id}`}
              href={`#recipes/${recipe.id}`}
              aria-labelledby={`recipe-name-${recipe.id}`}
              aria-describedby={`recipe-servings-${recipe.id}`}
            >
              <span>
                <strong id={`recipe-name-${recipe.id}`}>{recipe.name}</strong>
                <small id={`recipe-servings-${recipe.id}`}>{servingsLabel(recipe.base_servings)}</small>
              </span>
              <span className="recipe-arrow" aria-hidden="true">→</span>
            </a>
          </li>
        ))}
      </ul>
    </>
  )
}

export function RecipeLibrary({ revision }: { revision: number }) {
  const [query, setQuery] = useState('')
  const search = query.trim()
  return (
    <main tabIndex={-1} className="recipe-page">
      <div className="header-strip">
        <div className="header-strip-text"><h1 tabIndex={-1}>Recipe library</h1></div>
        <div className="header-strip-actions">
          <a className="panel-cta" href="#meals"><span aria-hidden="true">←</span> Back to meals</a>
          <a className="panel-cta panel-cta-primary" href="#recipes/new">New recipe</a>
        </div>
      </div>
      <div className="recipe-search">
        <label htmlFor="library-search">Search recipes</label>
        <input id="library-search" type="search" autoComplete="off" value={query}
          maxLength={100} onChange={event => setQuery(event.target.value)} />
      </div>
      <RecipeResults key={JSON.stringify([search, revision])} query={search} />
      <footer>Pantrybox // Powered by Grocy</footer>
    </main>
  )
}

function ingredientQuantity(row: RecipeIngredient) {
  if (row.variable_amount) return row.variable_amount
  if (row.display_amount && row.preferred_unit_name) return `${row.display_amount} ${row.preferred_unit_name}`
  if (row.amount === null) return 'Amount unavailable'
  return row.unit_name ? `${row.amount} ${row.unit_name}` : `${row.amount} · Unit unavailable`
}

export function RecipeDetailView({ id, onPlan, onCook, fromMeals, reviewHref }: {
  id: number; onCook: () => void; onPlan: (recipe: RecipeOption) => void; fromMeals: boolean; reviewHref: string
}) {
  const load = useCallback((signal: AbortSignal) => getRecipeDetail(id, signal), [id])
  const { data: recipe, error, retry } = useRecipeRead(load)
  // Stock checks need ingredients; cooking mode is only useful with something to show.
  const ingredientFree = recipe ? isIngredientFree(recipe) : false
  const canCook = Boolean(recipe && (!ingredientFree || recipe.instructions))
  return (
    <main tabIndex={-1} className="recipe-page">
      <div className="header-strip">
        <div className="header-strip-text">
          <h1 tabIndex={-1}>{recipe?.name ?? 'Recipe details'}</h1>
          {recipe && <p className="header-strip-sub">{servingsLabel(recipe.base_servings)}</p>}
        </div>
        <div className="header-strip-actions">
          <a className="panel-cta" href="#recipes"><span aria-hidden="true">←</span> Back to recipes</a>
          {recipe && <a className="panel-cta" href={`#recipes/${id}/edit`}>Edit recipe</a>}
        </div>
      </div>
      {(recipe || fromMeals) && <div className="meal-actions recipe-plan-actions">
        {canCook && <button type="button" onClick={onCook}>Start cooking</button>}
        {recipe && <button className="primary" type="button" onClick={() => onPlan(recipe)}>Plan for dinner</button>}
        {recipe && !ingredientFree && <a className="panel-cta" id={`check-ingredients-${id}`} href={reviewHref}>Check ingredients</a>}
        {fromMeals && <a className="panel-cta" href="#meals">Back to dinners</a>}
      </div>}
      {!recipe ? <ReadFeedback loading="Loading recipe..." error={error} retry={retry} /> : (
        <div className="recipe-detail-grid">
          <section className="panel" aria-labelledby="ingredients-heading">
            <div className="panel-bar featured">
              <h2 id="ingredients-heading">Ingredients</h2>
              <span>{ingredientFree ? 'None added' : `${recipe.ingredients.length} listed directly`}</span>
            </div>
            <div className="panel-body">
              {recipe.ingredients.length ? (
                <ul className="recipe-ingredients">
                  {recipe.ingredients.map((row, index) => (
                    <li key={`${row.id ?? 'missing'}-${index}`}>
                      <div>
                        <strong>{row.product_name ?? 'Product unavailable'}</strong>
                        {row.note && <p className="muted">{row.note}</p>}
                      </div>
                      <span className="mono-qty">{ingredientQuantity(row)}</span>
                    </li>
                  ))}
                </ul>
              ) : ingredientFree ? (
                <>
                  <p className="muted">No ingredients have been added to this recipe.</p>
                  <p className="muted">It can still be planned for dinner. Add ingredients with Edit recipe whenever you want stock and grocery checks.</p>
                </>
              ) : <p className="muted">No ingredients are listed directly for this recipe. Its included recipes are managed in Grocy.</p>}
            </div>
          </section>
          <section className="panel" aria-labelledby="instructions-heading">
            <div className="panel-bar"><h2 id="instructions-heading">Instructions</h2></div>
            <div className="panel-body">
              {recipe.instructions ? <p className="recipe-instructions">{recipe.instructions}</p> : <p className="muted">No instructions provided.</p>}
            </div>
          </section>
        </div>
      )}
      <footer>Pantrybox // Powered by Grocy</footer>
    </main>
  )
}
