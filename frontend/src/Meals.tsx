import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { addMeal, formatDay, getMeals, removeMeal, searchRecipes, shiftDate, updateMeal } from './api'
import type { MealChanges, MealWeek, PlannedMeal, RecipeOption } from './api'
import './Meals.css'
import useUnsavedChanges from './useUnsavedChanges'

function DinnerForm({
  initialDay,
  entry,
  disabled,
  save,
  cancel,
}: {
  initialDay: string
  entry: PlannedMeal | null
  disabled: boolean
  save: (changes: MealChanges) => void
  cancel: () => void
}) {
  const [day, setDay] = useState(initialDay)
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<RecipeOption[]>([])
  const [searching, setSearching] = useState(false)
  const [searchError, setSearchError] = useState('')
  const [recipe, setRecipe] = useState<RecipeOption | null>(
    entry?.recipe_id ? { id: entry.recipe_id, name: entry.name, base_servings: null } : null
  )
  const [servings, setServings] = useState(String(entry?.recipe_servings ?? 1))

  useUnsavedChanges(Boolean(query || day !== initialDay || servings !== String(entry?.recipe_servings ?? 1)))

  useEffect(() => {
    if (!query.trim()) return
    const controller = new AbortController()
    const timer = setTimeout(() => {
      setSearching(true)
      setSearchError('')
      searchRecipes(query, controller.signal)
        .then(setResults)
        .catch(() => {
          if (!controller.signal.aborted) setSearchError('Recipe search unavailable. Try again.')
        })
        .finally(() => {
          if (!controller.signal.aborted) setSearching(false)
        })
    }, 180)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [query])

  function submit(event: FormEvent) {
    event.preventDefault()
    if (!recipe) return
    const changes: MealChanges = {}
    if (!entry || day !== initialDay) changes.day = day
    if (!entry || recipe.id !== entry.recipe_id) changes.recipe_id = recipe.id
    if (!entry || Number(servings) !== entry.recipe_servings) changes.recipe_servings = Number(servings)
    if (Object.keys(changes).length) save(changes)
    else cancel()
  }

  return (
    <form className="dinner-form" onSubmit={submit} aria-label={entry ? 'Edit dinner' : 'Add dinner'}>
      <fieldset disabled={disabled}>
        <legend>{entry ? 'Edit dinner' : 'Add dinner'}</legend>
        <div className="dinner-form-grid">
          <label>
            <span className="mono-meta">Dinner date</span>
            <input autoFocus type="date" value={day} onChange={e => setDay(e.target.value)} required />
          </label>
          <label>
            <span className="mono-meta">Servings</span>
            <input
              type="number"
              min="0.001"
              max="1000000000"
              step="any"
              value={servings}
              onChange={e => setServings(e.target.value)}
              required
            />
          </label>
        </div>
        <label>
          <span className="mono-meta">Find a recipe</span>
          <input
            type="search"
            maxLength={100}
            value={query}
            placeholder="Search recipes by name..."
            onChange={e => {
              setQuery(e.target.value)
              setResults([])
              setRecipe(null)
              setSearching(Boolean(e.target.value.trim()))
            }}
          />
        </label>
        {query.trim() && !recipe && (
          <div aria-live="polite" className="recipe-search-state">
            {searching ? (
              <p role="status">Searching recipes...</p>
            ) : searchError ? (
              <p role="alert">{searchError}</p>
            ) : results.length === 0 ? (
              <p className="muted">No recipes found.</p>
            ) : (
              <ul className="recipe-results">
                {results.map(r => (
                  <li key={r.id}>
                    <button
                      type="button"
                      onClick={() => {
                        setRecipe(r)
                        setServings(String(r.base_servings ?? 1))
                      }}
                    >
                      {r.name}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
        {recipe && (
          <p className="selected-recipe">
            Selected recipe: <strong>{recipe.name}</strong>
          </p>
        )}
        <div className="meal-actions">
          <button className="primary btn-sm" disabled={!recipe || searching} type="submit">
            Save dinner
          </button>
          <button type="button" className="btn-sm" onClick={cancel}>
            Cancel
          </button>
        </div>
      </fieldset>
    </form>
  )
}

export default function Meals() {
  const [week, setWeek] = useState<MealWeek | null>(null)
  const [busy, setBusy] = useState(true)
  const [locked, setLocked] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [editor, setEditor] = useState<{ day: string; entry: PlannedMeal | null } | null>(null)
  const [deleting, setDeleting] = useState<number | null>(null)
  const active = useRef(true)
  const inFlight = useRef(false)

  async function load(start?: string) {
    if (inFlight.current) return
    inFlight.current = true
    setBusy(true)
    setError('')
    try {
      const next = await getMeals(start)
      if (active.current) {
        setWeek(next)
        setLocked(false)
        setEditor(null)
        setDeleting(null)
      }
    } catch (e) {
      if (active.current) {
        setError((e as Error).message)
        setLocked(true)
      }
    } finally {
      inFlight.current = false
      if (active.current) setBusy(false)
    }
  }

  useEffect(() => {
    active.current = true
    const timer = setTimeout(() => void load(), 0)
    return () => {
      clearTimeout(timer)
      active.current = false
    }
  }, [])

  function changeWeek(start?: string) {
    if (editor) {
      setNotice('Save or cancel your dinner before changing the week or refreshing.')
      return
    }
    void load(start)
  }

  async function mutate(operation: () => Promise<unknown>) {
    if (inFlight.current || locked) return
    inFlight.current = true
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await operation()
      const next = await getMeals(week?.start)
      if (active.current) {
        setWeek(next)
        setEditor(null)
        setDeleting(null)
        setNotice('Dinners updated.')
      }
    } catch (e) {
      if (active.current) {
        setLocked(true)
        setEditor(null)
        setDeleting(null)
        setError((e as Error).message)
      }
    } finally {
      inFlight.current = false
      if (active.current) setBusy(false)
    }
  }

  const disabled = busy || locked

  return (
    <main tabIndex={-1} className="meal-page">
      <div className="header-strip">
        <div className="header-strip-text">
          <p className="mono-meta" title={week ? `Household timezone: ${week.timezone}` : undefined}>
            {week
              ? `${formatDay(week.start, { month: 'short', day: 'numeric' })} – ${formatDay(week.days[6].date, { month: 'short', day: 'numeric', year: 'numeric' })}`
              : '7-DAY DINNER PLANNER'}
          </p>
          <h1 tabIndex={-1}>Plan your dinners.</h1>
        </div>
        <div className="header-strip-actions">
          <button type="button" className="btn-sm" disabled={busy} onClick={() => changeWeek(week?.start)}>
            Refresh dinners
          </button>
        </div>
      </div>

      {error && (
        <p role="alert" className="message error">
          {error} Editing is paused until Refresh dinners succeeds.
        </p>
      )}
      <div className="meal-status" role="status" aria-live="polite">
        {busy ? 'Loading dinners...' : notice}
      </div>

      {week && (
        <>
          <div className="week-bar">
            <nav className="seg-box week-nav" aria-label="Week navigation">
              <button type="button" disabled={disabled} onClick={() => changeWeek(shiftDate(week.start, -7))}>
                Previous week
              </button>
              <button
                type="button"
                aria-pressed={week.start === week.today}
                disabled={disabled}
                onClick={() => changeWeek()}
              >
                Current week
              </button>
              <button type="button" disabled={disabled} onClick={() => changeWeek(shiftDate(week.start, 7))}>
                Next week
              </button>
            </nav>
            <p className="mono-meta week-range" title={`Household timezone: ${week.timezone}`}>
              {formatDay(week.start, { month: 'long', day: 'numeric', year: 'numeric' })} –{' '}
              {formatDay(week.days[6].date, { month: 'long', day: 'numeric', year: 'numeric' })}
            </p>
          </div>

          <div className="meal-days">
            {week.days.map(day => {
              const isToday = day.date === week.today
              return (
                <section className="panel meal-day" key={day.date} aria-label={day.date}>
                  <div className={`panel-bar${isToday ? ' featured' : ''}`}>
                    <h2>
                      <time dateTime={day.date}>
                        {formatDay(day.date, { weekday: 'long', month: 'short', day: 'numeric' })}
                        {isToday ? ' · Today' : ''}
                      </time>
                    </h2>
                    <span>{isToday ? 'TODAY' : `${day.meals.length} PLANNED`}</span>
                  </div>
                  <div className="panel-body">
                    {day.meals.length === 0 ? (
                      <div className="meal-empty-row">
                        <p className="muted">Nothing planned.</p>
                        <button
                          type="button"
                          className="btn-sm"
                          disabled={disabled}
                          onClick={() => {
                            setEditor({ day: day.date, entry: null })
                            setDeleting(null)
                          }}
                        >
                          Add dinner
                        </button>
                      </div>
                    ) : (
                      <>
                        <ul className="meal-entries">
                          {day.meals.map(meal => (
                            <li className="planned-meal" key={meal.id}>
                              <div className="planned-meal-row">
                                <div className="planned-meal-copy">
                                  <strong>{meal.name}</strong>
                                  <p className="muted">
                                    {meal.type === 'recipe'
                                      ? `${meal.recipe_servings ?? 'Unspecified'} servings`
                                      : meal.type === 'product'
                                        ? 'Product · edit in Grocy'
                                        : 'Dinner note · edit in Grocy'}
                                  </p>
                                </div>
                                <div className="meal-actions">
                                  {meal.type === 'recipe' && (
                                    <button
                                      type="button"
                                      className="btn-sm"
                                      disabled={disabled}
                                      onClick={() => {
                                        setEditor({ day: day.date, entry: meal })
                                        setDeleting(null)
                                      }}
                                      aria-label={`Edit ${meal.name}`}
                                    >
                                      Edit
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    className="btn-sm remove"
                                    disabled={disabled}
                                    onClick={() => {
                                      setDeleting(meal.id)
                                      setEditor(null)
                                    }}
                                    aria-label={`Remove ${meal.name}`}
                                  >
                                    Remove
                                  </button>
                                </div>
                              </div>
                              {deleting === meal.id && (
                                <div className="meal-confirm">
                                  <p>
                                    Remove {meal.name} from dinner on {day.date}?
                                  </p>
                                  <div className="meal-actions">
                                    <button
                                      type="button"
                                      className="btn-sm remove"
                                      disabled={disabled}
                                      onClick={() => void mutate(() => removeMeal(meal.id))}
                                    >
                                      Confirm removal
                                    </button>
                                    <button
                                      type="button"
                                      className="btn-sm"
                                      disabled={disabled}
                                      onClick={() => setDeleting(null)}
                                    >
                                      Cancel
                                    </button>
                                  </div>
                                </div>
                              )}
                            </li>
                          ))}
                        </ul>
                        <button
                          type="button"
                          className="btn-sm add-another-btn"
                          disabled={disabled}
                          onClick={() => {
                            setEditor({ day: day.date, entry: null })
                            setDeleting(null)
                          }}
                        >
                          Add dinner
                        </button>
                      </>
                    )}

                    {editor?.day === day.date && (
                      <DinnerForm
                        key={editor.entry?.id ?? day.date}
                        initialDay={day.date}
                        entry={editor.entry}
                        disabled={disabled}
                        cancel={() => setEditor(null)}
                        save={changes =>
                          void mutate(() => (editor.entry ? updateMeal(editor.entry.id, changes) : addMeal(changes)))
                        }
                      />
                    )}
                  </div>
                </section>
              )
            })}
          </div>
        </>
      )}

      <footer>Pantrybox // Powered by Grocy</footer>
    </main>
  )
}
