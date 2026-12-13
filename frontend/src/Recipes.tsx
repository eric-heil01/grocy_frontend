import { useCallback, useEffect, useState } from 'react'
import { getRecipeDetail, getRecipeLibrary, isIngredientFree, RecipeReadError } from './api'
import type { RecipeIngredient, RecipeOption } from './api'
import Icon from './Icon'
import { Badge, CollapsibleSection, EmptyState, ErrorState, Fab, LoadingState, SearchField } from './components/ui'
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
  if (!error) return <LoadingState message={loading} />
  return (
    <ErrorState
      title="Could not load recipes"
      message={error}
      action={
        <button type="button" className="primary" onClick={retry}>
          Try again
        </button>
      }
    />
  )
}

function RecipeResults({ query }: { query: string }) {
  const load = useCallback((signal: AbortSignal) => getRecipeLibrary(query, signal), [query])
  const { data, error, retry } = useRecipeRead(load, query ? 180 : 0)
  if (!data) return <ReadFeedback loading="Loading recipes..." error={error} retry={retry} />
  if (!data.length) {
    return (
      <EmptyState
        icon="recipes"
        title={query ? 'No recipes match your search' : 'No recipes in your cookbook yet'}
        description={
          query
            ? 'Try a shorter keyword or check the spelling.'
            : 'Add your first household recipe to plan dinners and check ingredients.'
        }
        action={
          !query ? (
            <a className="panel-cta panel-cta-primary" href="#recipes/new">
              <Icon name="plus" />
              <span>Add recipe</span>
            </a>
          ) : undefined
        }
      />
    )
  }
  return (
    <>
      <p role="status" className="recipe-count mono-meta">
        {data.length} {data.length === 1 ? 'recipe' : 'recipes'}
      </p>
      <ul aria-label="Recipe results" className="library-results">
        {data.map(recipe => (
          <li key={recipe.id}>
            <a
              id={`recipe-link-${recipe.id}`}
              className="cookbook-card"
              href={`#recipes/${recipe.id}`}
              aria-labelledby={`recipe-name-${recipe.id}`}
              aria-describedby={`recipe-servings-${recipe.id}`}
            >
              <span className="cookbook-thumb" aria-hidden="true">
                <Icon name="recipes" />
              </span>
              <span className="cookbook-card-copy">
                <strong id={`recipe-name-${recipe.id}`}>{recipe.name}</strong>
                <small id={`recipe-servings-${recipe.id}`}>{servingsLabel(recipe.base_servings)}</small>
              </span>
              <span className="recipe-arrow" aria-hidden="true">
                <Icon name="chevron-right" />
              </span>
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
        <div className="header-strip-text">
          <p className="mono-meta">Household cookbook</p>
          <h1 tabIndex={-1}>Recipes</h1>
        </div>
        <div className="header-strip-actions">
          <a className="panel-cta" href="#meals">
            <Icon name="arrow-left" />
            <span>Back to meals</span>
          </a>
          <a className="panel-cta panel-cta-primary" href="#recipes/new">
            <Icon name="plus" />
            <span>New recipe</span>
          </a>
        </div>
      </div>
      <div className="recipe-search">
        <SearchField
          id="library-search"
          label="Search recipes"
          value={query}
          onChange={setQuery}
          maxLength={100}
          placeholder="Search pasta, curry, soup..."
        />
      </div>
      <RecipeResults key={JSON.stringify([search, revision])} query={search} />
      <Fab label="Add recipe" icon="plus" href="#recipes/new" />
      <footer>Pantrybox · Powered by Grocy</footer>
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
          <p className="mono-meta">Recipe</p>
          <h1 tabIndex={-1}>{recipe?.name ?? 'Recipe details'}</h1>
          {recipe && (
            <div className="recipe-detail-badges">
              <Badge tone="accent">{servingsLabel(recipe.base_servings)}</Badge>
              {!ingredientFree && (
                <Badge tone="neutral">
                  {recipe.ingredients.length} {recipe.ingredients.length === 1 ? 'ingredient' : 'ingredients'}
                </Badge>
              )}
            </div>
          )}
        </div>
        <div className="header-strip-actions">
          <a className="panel-cta" href="#recipes">
            <Icon name="arrow-left" />
            <span>Back to recipes</span>
          </a>
          {recipe && (
            <a className="panel-cta" href={`#recipes/${id}/edit`}>
              <Icon name="edit" />
              <span>Edit recipe</span>
            </a>
          )}
        </div>
      </div>

      {(recipe || fromMeals) && (
        <div className="meal-actions recipe-plan-actions">
          {canCook && (
            <button type="button" className="primary" onClick={onCook}>
              <Icon name="flame" />
              <span>Start cooking</span>
            </button>
          )}
          {recipe && (
            <button className={canCook ? 'btn-soft' : 'primary'} type="button" onClick={() => onPlan(recipe)}>
              <Icon name="calendar" />
              <span>Plan for dinner</span>
            </button>
          )}
          {recipe && !ingredientFree && (
            <a className="panel-cta" id={`check-ingredients-${id}`} href={reviewHref}>
              <Icon name="check" />
              <span>Check ingredients</span>
            </a>
          )}
          {fromMeals && (
            <a className="panel-cta" href="#meals">
              Back to dinners
            </a>
          )}
        </div>
      )}

      {!recipe ? (
        <ReadFeedback loading="Loading recipe..." error={error} retry={retry} />
      ) : (
        <div className="recipe-detail-grid">
          <CollapsibleSection
            id="recipe.ingredients"
            headingId="ingredients-heading"
            title="Ingredients"
            icon="list"
            tone="featured"
            defaultExpanded={true}
            status={ingredientFree ? 'None added' : `${recipe.ingredients.length} listed`}
            collapsedSummary={
              recipe.ingredients.length > 0
                ? recipe.ingredients
                    .slice(0, 3)
                    .map(row => row.product_name ?? 'Product unavailable')
                    .join(', ')
                : 'No ingredients listed'
            }
          >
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
                <p className="muted" style={{ marginTop: '8px' }}>
                  It can still be planned for dinner. Add ingredients with Edit recipe whenever you want stock and shopping checks.
                </p>
              </>
            ) : (
              <p className="muted">No ingredients are listed directly for this recipe. Its included recipes are managed in Grocy.</p>
            )}
          </CollapsibleSection>
          <CollapsibleSection
            id="recipe.instructions"
            headingId="instructions-heading"
            title="Instructions"
            icon="recipes"
            defaultExpanded={true}
            collapsedSummary={
              recipe.instructions
                ? `${recipe.instructions.split(/\r?\n/).filter(line => line.trim()).length} preparation lines`
                : 'No instructions provided'
            }
          >
            {recipe.instructions ? (
              <p className="recipe-instructions">{recipe.instructions}</p>
            ) : (
              <p className="muted">No instructions provided.</p>
            )}
          </CollapsibleSection>
        </div>
      )}
      <footer>Pantrybox · Powered by Grocy</footer>
    </main>
  )
}
