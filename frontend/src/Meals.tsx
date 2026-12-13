import { useCallback, useEffect, useId, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { addMeal, formatDay, getMeals, removeMeal, searchRecipes, shiftDate, updateMeal } from './api'
import type { MealChanges, MealWeek, PlannedMeal, RecipeOption } from './api'
import './Meals.css'
import Icon from './Icon'
import { Badge, CollapsibleSection, Fab, QuantityStepper } from './components/ui'
import { usePreferences } from './theme/usePreferences'
import useUnsavedChanges from './useUnsavedChanges'
import { asString, clearSessionDraft, readSessionDraft, saveSessionDraftNow, useSessionDraft } from './sessionDraft'
import { restoreDinnerHandoff, reviewToken } from './workflows'
import type { DinnerHandoff, DinnerReview } from './workflows'
import { NOTE_MAX_LENGTH, blankDinnerDraft, dinnerChanges, dinnerReady, normalizeDinnerDraft, noteProblem } from './dinnerDraft'
import type { DinnerDraft } from './dinnerDraft'

type DinnerEditor = {
  key: string
  day: string
  entry: PlannedMeal | null
  draft: DinnerDraft
  origin: DinnerHandoff | null
}

function formKey(day: string, entry: PlannedMeal | null) {
  return `meals.form.${entry?.id ?? `new.${day}`}`
}

function openEditor(day: string, entry: PlannedMeal | null, origin: DinnerHandoff | null = null): DinnerEditor {
  const initial = origin
    ? { ...blankDinnerDraft(origin.date ?? day, null), recipe: { id: origin.recipeId, name: origin.recipeName, base_servings: origin.suggestedServings ?? null },
        servings: String(origin.suggestedServings ?? 1) }
    : blankDinnerDraft(day, entry)
  return { key: reviewToken(), day, entry, origin, draft: origin ? initial : normalizeDinnerDraft(readSessionDraft(formKey(day, entry)), initial, entry) }
}

/** Only the entry types this planner can edit are restored as open editors. */
const EDITABLE_TYPES = ['recipe', 'note']

function restoreEditors(value: unknown): DinnerEditor[] {
  // Older sessions store one editor pointer plus a separate form record.
  return (Array.isArray(value) ? value : [value]).flatMap(item => {
    if (!item || typeof item.day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(item.day)) return []
    if (item.entry != null && (!Number.isSafeInteger(item.entry.id) || item.entry.id <= 0 || !EDITABLE_TYPES.includes(item.entry.type))) return []
    const entry: PlannedMeal | null = item.entry ? { ...item.entry, note: typeof item.entry.note === 'string' ? item.entry.note : null } : null
    const editor = openEditor(item.day, entry, restoreDinnerHandoff(item.origin))
    return [{ ...editor, key: typeof item.key === 'string' && /^[a-f0-9]{32}$/.test(item.key) ? item.key : editor.key,
      draft: normalizeDinnerDraft(item.draft, editor.draft, entry) }]
  })
}

function DinnerForm({
  initialDay,
  entry,
  draft,
  change,
  reviewId,
  checkIngredients,
  disabled,
  save,
  cancel,
}: {
  initialDay: string
  entry: PlannedMeal | null
  draft: DinnerDraft
  change: (fields: Partial<DinnerDraft>) => void
  reviewId: string
  checkIngredients: (recipeId: number, cook?: boolean) => void
  disabled: boolean
  save: (changes: MealChanges) => void
  cancel: () => void
}) {
  const { kind, day, query, recipe, servings, note } = draft
  const [results, setResults] = useState<RecipeOption[]>([])
  const [searching, setSearching] = useState(false)
  const [searchError, setSearchError] = useState('')
  const [noteTouched, setNoteTouched] = useState(Boolean(note))
  const ids = useId()
  const noteIssue = kind === 'note' && noteTouched && note.trim() ? noteProblem(note) : null

  useEffect(() => {
    if (kind !== 'recipe' || !query.trim() || recipe) return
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
  }, [kind, query, recipe])

  function submit(event: FormEvent) {
    event.preventDefault()
    setNoteTouched(true)
    if (!dinnerReady(draft)) return
    const changes = dinnerChanges(draft, entry, initialDay)
    if (changes) save(changes)
    else cancel()
  }

  return (
    <form className="dinner-form" onSubmit={submit} aria-label={entry ? 'Edit dinner' : 'Add dinner'}>
      <fieldset disabled={disabled}>
        <legend>{entry ? 'Edit dinner' : 'Add dinner'}</legend>
        {entry ? (
          <p className="dinner-kind-fixed mono-meta">{kind === 'note' ? 'Dinner note' : 'Recipe dinner'}</p>
        ) : (
          <div className="dinner-kind">
            <span className="mono-meta" id={`${ids}-kind`}>What kind of dinner?</span>
            <div className="seg-box dinner-kind-choice" role="group" aria-labelledby={`${ids}-kind`}>
              <button type="button" aria-pressed={kind === 'recipe'} onClick={() => change({ kind: 'recipe' })}>Choose a recipe</button>
              <button type="button" aria-pressed={kind === 'note'} onClick={() => change({ kind: 'note' })}>Enter a dinner note</button>
            </div>
          </div>
        )}
        <div className="dinner-form-grid">
          <label>
            <span className="mono-meta">Dinner date</span>
            <input data-dinner-focus autoFocus type="date" value={day} onChange={e => change({ day: e.target.value })} required />
          </label>
          {kind === 'recipe' && (
            <QuantityStepper
              label="Servings"
              value={servings}
              min={0.001}
              max={1_000_000_000}
              onChange={next => change({ servings: next })}
              disabled={disabled}
            />
          )}
        </div>
        {kind === 'note' && <>
          <label>
            <span className="mono-meta">Dinner note</span>
            <input
              type="text"
              maxLength={NOTE_MAX_LENGTH}
              value={note}
              placeholder="Taco Bell, Leftovers, Dinner with family..."
              aria-describedby={`${ids}-note-help`}
              aria-invalid={noteIssue ? true : undefined}
              onChange={e => { change({ note: e.target.value }); setNoteTouched(true) }}
              required
            />
          </label>
          <p id={`${ids}-note-help`} className="muted dinner-note-help">
            A quick note for the plan. It does not create a recipe and never changes groceries or inventory.
          </p>
          {noteIssue && <p role="alert" className="message error dinner-note-issue">{noteIssue}</p>}
        </>}
        {kind === 'recipe' && <label>
          <span className="mono-meta">Find a recipe</span>
          <input
            type="search"
            maxLength={100}
            value={query}
            placeholder="Search recipes by name..."
            onChange={e => {
              change({ query: e.target.value, recipe: null })
              setResults([])
              setSearching(Boolean(e.target.value.trim()))
            }}
          />
        </label>}
        {kind === 'recipe' && query.trim() && !recipe && (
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
                        change({ recipe: r, servings: String(r.base_servings ?? 1) })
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
        {kind === 'recipe' && recipe && (
          <p className="selected-recipe">
            Selected recipe: <strong>{recipe.name}</strong>
          </p>
        )}
        <div className="meal-actions">
          <button className="primary btn-sm" disabled={kind === 'recipe' ? !recipe : !note.trim()} type="submit">
            Save dinner
          </button>
          {kind === 'recipe' && recipe && <button type="button" className="btn-sm" id={reviewId}
            onClick={() => checkIngredients(recipe.id)}>Check ingredients</button>}
          {kind === 'recipe' && recipe && <button type="button" className="btn-sm" id={reviewId.replace('review-', 'cook-')} onClick={() => checkIngredients(recipe.id, true)}>Start cooking</button>}
          <button type="button" className="btn-sm" onClick={cancel}>
            Cancel
          </button>
        </div>
      </fieldset>
    </form>
  )
}

export default function Meals({ incoming, onHandled, onOpenPlannedRecipe, onReview, returning, onReturned }: {
  onReview: (context: Omit<DinnerReview, 'token'>, cook?: boolean) => void
  returning: (DinnerReview & { cooking?: boolean }) | null
  onReturned: () => void
  incoming: DinnerHandoff | null
  onHandled: () => void
  onOpenPlannedRecipe: (context: Omit<DinnerReview, 'token'>, day: string) => void
}) {
  const { setSectionExpanded } = usePreferences()
  const [week, setWeek] = useState<MealWeek | null>(null)
  const [busy, setBusy] = useState(true)
  const [locked, setLocked] = useSessionDraft('meals.recovery', false, value => value === true)
  const startupRecovery = useRef(locked)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [editors, setEditors] = useSessionDraft<DinnerEditor[]>('meals.editor', [], restoreEditors)
  const editor = editors.at(-1)
  const [lastOrigin, setLastOrigin] = useSessionDraft<DinnerHandoff | null>('meals.return', null, restoreDinnerHandoff)
  const returnTo = incoming ?? lastOrigin ?? editor?.origin
  useUnsavedChanges(editors.length > 0)
  const [period, setPeriod] = useSessionDraft('meals.period', '', value => asString(value))
  const initialPeriod = useRef(period)
  const [deleting, setDeleting] = useState<number | null>(null)
  const active = useRef(true)
  const inFlight = useRef(false)
  const conflictButton = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!returning || busy) return
    const controller = new AbortController()
    async function restore(task: DinnerReview & { cooking?: boolean }) {
      const matchesWeek = week?.start === task.week
      let found = matchesWeek && editor?.key === task.target && editor.draft.recipe?.id === task.recipeId
      try {
        const verifySaved = task.source === 'saved' && (matchesWeek || !editor)
        let targetDayDate: string | null = editor?.day ?? null
        if (verifySaved || (found && editor?.entry)) {
          const fresh = await getMeals(task.week, controller.signal)
          if (controller.signal.aborted) return
          const matchedDay = fresh.days.find(day => day.meals.some(meal => task.source === 'draft'
            ? meal.id === editor?.entry?.id : String(meal.id) === task.target && meal.recipe_id === task.recipeId))
          found = Boolean(matchedDay)
          if (matchedDay) targetDayDate = matchedDay.date
          setWeek(fresh)
          setPeriod(fresh.start)
        }
        if (found && targetDayDate) {
          setSectionExpanded(`meals.day.${targetDayDate}`, true)
        }
        if (!found) setNotice('The original dinner is no longer available in this view. Your current plan is preserved.')
      } catch {
        if (controller.signal.aborted) return
        found = false
        setNotice('Could not verify the original dinner. Refresh dinners to check the plan.')
      }
      onReturned()
      requestAnimationFrame(() => {
        const target = found && document.getElementById(`${task.cooking ? 'cook' : 'review'}-${task.source}-${task.target}`)
        ;(target || document.querySelector<HTMLElement>('.meal-page h1'))?.focus()
      })
    }
    void restore(returning)
    return () => controller.abort()
  }, [returning, busy, editor, week, onReturned, setPeriod, setSectionExpanded])

  function changeDraft(fields: Partial<DinnerDraft>) {
    setEditors(current => current.map((item, i) => i === current.length - 1
      ? { ...item, draft: { ...item.draft, ...fields } } : item))
  }

  function selectEditor(day: string, entry: PlannedMeal | null) {
    setSectionExpanded(`meals.day.${day}`, true)
    const existing = editors.find(item => !item.origin && item.day === day && item.entry?.id === entry?.id)
    setEditors(existing ? [...editors.filter(item => item !== existing), existing] : [...editors, openEditor(day, entry)])
    setDeleting(null)
  }

  useEffect(() => {
    if (editor?.day) {
      setSectionExpanded(`meals.day.${editor.day}`, true)
    }
  }, [editor?.key, editor?.day, setSectionExpanded])

  function finishEditor() {
    if (editor && !editor.origin) clearSessionDraft(formKey(editor.day, editor.entry))
    const resumed = editors.at(-2)
    if (resumed?.origin) setLastOrigin(resumed.origin)
    setEditors(current => current.slice(0, -1))
    requestAnimationFrame(() => {
      const planner = document.querySelector('.screen:not([hidden]) .meal-page')
      const target = resumed ? '.dinner-form input' : editor?.origin ? '.return-to-recipe' : '.meal-page h1'
      planner?.querySelector<HTMLElement>(target)?.focus()
    })
  }

  const startIncoming = useCallback(() => {
    if (!incoming || !week || busy || locked || deleting !== null) return
    const anchor = week.days.find(day => day.date === incoming.date)?.date ?? week.start
    setSectionExpanded(`meals.day.${anchor}`, true)
    const next = openEditor(anchor, null, incoming)
    setEditors(current => current.some(item => item.origin?.requestId === incoming.requestId) ? current : [...current, next])
    setLastOrigin(incoming)
    setNotice('')
    onHandled()
  }, [incoming, week, busy, locked, deleting, setEditors, setLastOrigin, onHandled, setSectionExpanded])

  useEffect(() => {
    if (!incoming || busy) return
    // Wait for the planner to be visible before opening or focusing its form.
    const frame = requestAnimationFrame(() => {
      if (!editor) startIncoming()
      else conflictButton.current?.focus()
    })
    return () => cancelAnimationFrame(frame)
  }, [editor, incoming, busy, locked, startIncoming])

  const load = useCallback(async (start?: string, explicit = false) => {
    if (inFlight.current) return
    inFlight.current = true
    setBusy(true)
    setError('')
    try {
      const next = await getMeals(start)
      if (active.current) {
        setWeek(next)
        setPeriod(next.start)
        if (explicit || !startupRecovery.current) setLocked(false)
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
  }, [setPeriod, setLocked])

  useEffect(() => {
    active.current = true
    const timer = setTimeout(() => void load(initialPeriod.current || undefined), 0)
    return () => {
      clearTimeout(timer)
      active.current = false
    }
  }, [load])

  function changeWeek(start?: string) {
    if (editor && !locked) {
      setNotice('Save or cancel your dinner before changing the week or refreshing.')
      return
    }
    void load(start, true)
  }

  async function mutate(operation: () => Promise<unknown>, savedForm = false, expandDay?: string) {
    if (inFlight.current || locked) return
    inFlight.current = true
    saveSessionDraftNow('meals.recovery', true)
    setLocked(true)
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await operation()
      const next = await getMeals(week?.start)
      if (active.current) {
        if (expandDay) setSectionExpanded(`meals.day.${expandDay}`, true)
        if (savedForm) finishEditor()
        setWeek(next)
        setLocked(false)
        setDeleting(null)
        setNotice('Dinners updated.')
      }
    } catch (e) {
      if (active.current) {
        setLocked(true)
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
              : 'Weekly meal planner'}
          </p>
          <h1 tabIndex={-1}>Meal planner</h1>
        </div>
        <div className="header-strip-actions">
          <a id="browse-recipes" className="panel-cta" href="#recipes">
            <Icon name="recipes" />
            <span>Browse recipes</span>
          </a>
          {returnTo && (
            <a className="panel-cta return-to-recipe" href={returnTo.origin} onClick={() => { if (incoming) onHandled() }}>
              <Icon name="arrow-left" />
              <span>Return to {returnTo.recipeName}</span>
            </a>
          )}
          <button type="button" className="btn-sm" disabled={busy} onClick={() => changeWeek(week?.start)}>
            <Icon name="refresh" />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {error && (
        <p role="alert" className="message error">
          {error} Editing is paused until Refresh dinners succeeds.
        </p>
      )}
      {locked && !error && (
        <p role="alert" className="message">A previous dinner change may have completed. Refresh dinners and compare the plan before making another change.</p>
      )}
      <div className="meal-status" role="status" aria-live="polite">
        {busy ? 'Loading dinners...' : notice}
      </div>
      {incoming && (editor || locked || deleting !== null) && <section className="panel dinner-choice" aria-label="Dinner planning choice">
        <h2>Plan {incoming.recipeName} for dinner</h2>
        <p>{locked ? 'Refresh dinners and check the plan first.' : deleting !== null ? 'Finish or cancel the open removal first.'
          : 'Another dinner is open. Starting a separate dinner keeps your current form for later.'}</p>
        <div className="meal-actions">
          <button ref={conflictButton} data-dinner-focus type="button" onClick={() => { setLastOrigin(incoming); onHandled(); requestAnimationFrame(() => document.querySelector<HTMLInputElement>('.dinner-form input')?.focus()) }}>Keep current plan</button>
          {editor && !editor.entry && !disabled && <button type="button" onClick={() => {
            const recipe = { id: incoming.recipeId, name: incoming.recipeName, base_servings: incoming.suggestedServings ?? null }
            changeDraft({ kind: 'recipe', recipe, query: '' })
            setLastOrigin(incoming)
            onHandled()
            requestAnimationFrame(() => document.querySelector<HTMLInputElement>('.dinner-form input')?.focus())
          }}>Replace recipe and search in this draft</button>}
          {editor && <button type="button" disabled={disabled || deleting !== null} onClick={startIncoming}>Start a separate dinner</button>}
        </div>
      </section>}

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
              const mealSummary =
                day.meals.length === 0
                  ? 'Nothing planned'
                  : day.meals.map(meal => meal.name).join(', ')
              const hasActiveDeletion = deleting !== null && day.meals.some(meal => meal.id === deleting)
              const hasValidationIssue = Boolean(
                editor?.day === day.date &&
                  editor.draft.kind === 'note' &&
                  editor.draft.note.trim() &&
                  noteProblem(editor.draft.note),
              )
              return (
                <CollapsibleSection
                  key={day.date}
                  id={`meals.day.${day.date}`}
                  regionLabel={day.date}
                  className={`meal-day${isToday ? ' is-today-card' : ''}`}
                  tone={isToday ? 'featured' : 'default'}
                  defaultExpanded={isToday}
                  forceExpanded={hasActiveDeletion || hasValidationIssue}
                  title={
                    <time dateTime={day.date}>
                      {formatDay(day.date, { weekday: 'long', month: 'short', day: 'numeric' })}
                    </time>
                  }
                  collapsedSummary={mealSummary}
                  status={
                    isToday ? (
                      <Badge tone="accent">Today</Badge>
                    ) : (
                      day.meals.length === 0 ? 'Open' : `${day.meals.length} planned`
                    )
                  }
                >
                  {day.meals.length === 0 ? (
                    <div className="meal-empty-row">
                      <p className="muted">Nothing planned yet.</p>
                      <button
                        type="button"
                        className="btn-sm btn-soft"
                        disabled={disabled}
                        onClick={() => {
                          selectEditor(day.date, null)
                        }}
                      >
                        <Icon name="plus" />
                        <span>Add dinner</span>
                      </button>
                    </div>
                  ) : (
                    <>
                      <ul className="meal-entries">
                        {day.meals.map(meal => (
                          <li className={`planned-meal${meal.type === 'note' ? ' planned-meal-note' : ''}`} key={meal.id}>
                            <div className="planned-meal-row">
                              <div className="planned-meal-copy">
                                <strong>{meal.type === 'recipe' && meal.recipe_id && meal.recipe_id > 0
                                  ? <a id={`planned-recipe-${meal.id}`} href={`#recipes/${meal.recipe_id}`}
                                      onClick={event => {
                                        if (!event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey)
                                          onOpenPlannedRecipe({ source: 'saved', target: String(meal.id), recipeId: meal.recipe_id!,
                                            week: week.start, servings: String(meal.recipe_servings ?? '') }, day.date)
                                      }}>{meal.name}</a> : meal.name}</strong>
                                <p className="muted">
                                  {meal.type === 'recipe'
                                    ? `${meal.recipe_servings ?? 'Unspecified'} servings`
                                    : meal.type === 'product'
                                      ? 'Product · edit in Grocy'
                                      : meal.type === 'note'
                                        ? <span className="stamp stamp-accent dinner-note-stamp">Dinner note</span>
                                        : 'Other entry · edit in Grocy'}
                                </p>
                              </div>
                              <div className="meal-actions">
                                {meal.type === 'recipe' && meal.recipe_id && meal.recipe_id > 0 && <button type="button" className="btn-sm"
                                  id={`cook-saved-${meal.id}`} onClick={() => onReview({ source: 'saved', target: String(meal.id), recipeId: meal.recipe_id!,
                                    week: week.start, servings: String(meal.recipe_servings ?? '') }, true)}>Start cooking</button>}
                                {meal.type === 'recipe' && meal.recipe_id && meal.recipe_id > 0 && <button type="button" className="btn-sm"
                                  id={`review-saved-${meal.id}`} onClick={() => onReview({ source: 'saved', target: String(meal.id),
                                    recipeId: meal.recipe_id!, week: week.start, servings: String(meal.recipe_servings ?? '') })}>Check ingredients</button>}
                                {EDITABLE_TYPES.includes(meal.type) && (
                                  <button
                                    type="button"
                                    className="btn-sm"
                                    disabled={disabled}
                                    onClick={() => {
                                      selectEditor(day.date, meal)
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
                                    if (editors.some(item => item.entry?.id === meal.id)) setNotice('Save or cancel the edit for this dinner before removing it.')
                                    else setDeleting(meal.id)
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
                          selectEditor(day.date, null)
                        }}
                      >
                        Add dinner
                      </button>
                    </>
                  )}

                  {editor?.day === day.date && (
                    <DinnerForm
                      key={editor.key}
                      initialDay={day.date}
                      entry={editor.entry}
                      draft={editor.draft}
                      change={changeDraft}
                      reviewId={`review-draft-${editor.key}`}
                      checkIngredients={(recipeId, cook) => onReview({ source: 'draft', target: editor.key,
                        week: week.start, recipeId, servings: editor.draft.servings }, cook)}
                      disabled={disabled || !!incoming || deleting !== null}
                      cancel={finishEditor}
                      save={changes =>
                        void mutate(
                          () => (editor.entry ? updateMeal(editor.entry.id, changes) : addMeal(changes)),
                          true,
                          changes.day ?? editor.draft.day ?? day.date,
                        )
                      }
                    />
                  )}
                </CollapsibleSection>
              )
            })}
          </div>
        </>
      )}

      {week && !editor && (
        <Fab
          label="Plan meal"
          icon="plus"
          disabled={disabled}
          onClick={() => {
            const targetDay = week.days.find(d => d.date === week.today)?.date ?? week.days[0]?.date
            if (targetDay) selectEditor(targetDay, null)
          }}
        />
      )}

      <footer>Pantrybox · Powered by Grocy</footer>
    </main>
  )
}
