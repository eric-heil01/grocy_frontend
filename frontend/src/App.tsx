import { useCallback, useEffect, useRef, useState } from 'react'
import { formatDay, getDashboard, getProductDetails } from './api'
import type { Dashboard, MealDay, ProductOption, RecipeOption } from './api'
import './App.css'
import Icon from './Icon'
import { Badge, CollapsibleSection, ErrorState, LoadingState } from './components/ui'
import Groceries from './Groceries'
import Meals from './Meals'
import { RecipeDetailView, RecipeLibrary } from './Recipes'
import RecipeEditor from './RecipeEditor'
import EditRecipe from './EditRecipe'
import CookingMode from './CookingMode'
import { cookingRoute, isCookingRoute, openCooking, restoreCooking } from './cookingSession'
import type { CookingSession } from './cookingSession'
import IngredientReview from './IngredientReview'
import ShoppingQueueView from './ShoppingQueue'
import { openQueue, queueRoute, restoreQueues } from './shoppingQueueState'
import type { ShoppingQueue } from './shoppingQueueState'
import Products from './Products'
import { ProductCreationDialog } from './ProductCreationDialog'
import AppHeader from './AppHeader'
import Inventory from './Inventory'
import SavedListDashboardSection from './SavedListDashboardSection'
import { getSavedListDashboard, SavedListError } from './savedListsApi'
import type { SavedListDashboardResponse } from './savedListsApi'
import Settings from './Settings'
import { PreferencesProvider } from './theme/PreferencesContext'
import { usePreferences } from './theme/usePreferences'
import {
  isBuiltInDashboardSectionId,
  MAX_SAVED_LIST_DASHBOARD_SECTIONS,
  parseSavedListSectionId,
} from './theme/preferences'
import type { DashboardSectionPref } from './theme/preferences'
import type { DinnerHandoff, GroceryHandoff, InventoryHandoff, RecipeUse, WorkflowOrigin } from './workflows'
import { asProductOption, ingredientReviewId, restoreDinnerHandoff, restoreDinnerReview, restoreRecipeSuggestion, reviewToken, shoppingQueueId, validAmount } from './workflows'
import type { DinnerReview } from './workflows'
import { saveSessionDraftNow, sessionStorageAvailable, useSessionDraft } from './sessionDraft'
import { useRequirements } from './useRequirements'

function timeGreeting(): string {
  const hour = new Date().getHours()
  if (hour < 12) return 'Good morning'
  if (hour < 17) return 'Good afternoon'
  return 'Good evening'
}

function TonightReadiness({ recipeId }: { recipeId: number }) {
  const { data } = useRequirements(recipeId, null)
  if (!data || data.ingredient_free) return null
  const missing = data.ingredients.filter(row => row.state === 'missing')
  if (missing.length > 0) {
    return (
      <div className="dinner-readiness">
        <Badge tone="warn" icon="alert">
          {missing.length} missing {missing.length === 1 ? 'ingredient' : 'ingredients'}
        </Badge>
        <a className="panel-cta-inline" href={`#recipes/${recipeId}/ingredients`}>
          Check ingredients →
        </a>
      </div>
    )
  }
  if (data.complete && data.ingredients.length > 0) {
    return (
      <div className="dinner-readiness">
        <Badge tone="ok" icon="check">
          Ready to cook
        </Badge>
      </div>
    )
  }
  return (
    <div className="dinner-readiness">
      <a className="panel-cta-inline" href={`#recipes/${recipeId}/ingredients`}>
        Check ingredients →
      </a>
    </div>
  )
}

function MealNames({ day }: { day: MealDay }) {
  if (!day.available) return <span className="muted">Dinner information unavailable</span>
  if (!day.planned) return <span className="muted">Nothing planned</span>
  return (
    <>
      {day.meals.map(meal => (
        <span className={`meal-name${meal.type === 'note' ? ' meal-name-note' : ''}`} key={meal.id}>
          {meal.type === 'note' && <span className="sr-only">Dinner note: </span>}
          {meal.name}
        </span>
      ))}
    </>
  )
}

function DashboardHome({
  active,
  savedListSyncKey,
  onAddProduct,
  onShopFor,
  onStartCooking,
}: {
  active: boolean
  savedListSyncKey: number
  onAddProduct: () => void
  onShopFor: (id: number, name: string, missing: number) => void
  onStartCooking: (recipeId: number) => void
}) {
  const { preferences } = usePreferences()
  const [data, setData] = useState<Dashboard | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [attempt, setAttempt] = useState(0)
  const [builtInAttempt, setBuiltInAttempt] = useState(0)
  const [savedListData, setSavedListData] = useState<SavedListDashboardResponse | null>(null)
  const [savedListLoading, setSavedListLoading] = useState(false)
  const [savedListStorageUnavailable, setSavedListStorageUnavailable] = useState(false)
  const [savedListError, setSavedListError] = useState('')
  const [savedListAttempt, setSavedListAttempt] = useState(0)
  const savedListSeq = useRef(0)

  const refresh = () => {
    setLoading(true)
    setError('')
    setAttempt(n => n + 1)
  }

  const retryBuiltIn = () => {
    setLoading(true)
    setError('')
    setBuiltInAttempt(n => n + 1)
  }

  useEffect(() => {
    if (!active) return
    const controller = new AbortController()
    getDashboard(controller.signal)
      .then(result => {
        setData(result)
        setError('')
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setData(null)
          setError('Unable to load your household. Please try again.')
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [attempt, builtInAttempt, active])

  const visibleSections = preferences.dashboardSections.filter(section => section.visible)
  const hasVisibleBuiltIn = visibleSections.some(section => isBuiltInDashboardSectionId(section.id))
  const enabledSavedListIds = visibleSections
    .map(section => parseSavedListSectionId(section.id))
    .filter((id): id is string => id !== null)
  const enabledSavedListKey = enabledSavedListIds.join(',')

  useEffect(() => {
    if (!active) return
    if (!enabledSavedListKey) {
      savedListSeq.current += 1
      setSavedListData(null)
      setSavedListLoading(false)
      setSavedListStorageUnavailable(false)
      setSavedListError('')
      return
    }
    const listIds = enabledSavedListKey.split(',')
    if (listIds.length > MAX_SAVED_LIST_DASHBOARD_SECTIONS) {
      savedListSeq.current += 1
      setSavedListData(null)
      setSavedListLoading(false)
      setSavedListStorageUnavailable(false)
      setSavedListError(
        `Too many saved-list sections are enabled on this device (maximum ${MAX_SAVED_LIST_DASHBOARD_SECTIONS}). Open Settings to remove extra sections.`,
      )
      return
    }
    const controller = new AbortController()
    const requestId = ++savedListSeq.current
    setSavedListLoading(true)
    setSavedListStorageUnavailable(false)
    setSavedListError('')
    getSavedListDashboard(listIds, controller.signal)
      .then(result => {
        if (controller.signal.aborted || requestId !== savedListSeq.current) return
        setSavedListData(result)
        setSavedListStorageUnavailable(false)
        setSavedListError('')
      })
      .catch(failure => {
        if (controller.signal.aborted || requestId !== savedListSeq.current) return
        setSavedListData(null)
        if (failure instanceof SavedListError && failure.code === 'storage_unavailable') {
          setSavedListStorageUnavailable(true)
          setSavedListError(failure.message)
        } else {
          setSavedListStorageUnavailable(false)
          setSavedListError(
            failure instanceof SavedListError
              ? failure.message
              : 'Saved-list dashboard data could not be loaded.',
          )
        }
      })
      .finally(() => {
        if (!controller.signal.aborted && requestId === savedListSeq.current) {
          setSavedListLoading(false)
        }
      })
    return () => controller.abort()
  }, [active, attempt, savedListAttempt, savedListSyncKey, enabledSavedListKey])

  const savedListById = new Map((savedListData?.lists ?? []).map(entry => [entry.id, entry]))
  const missingSavedListIds = new Set(savedListData?.missing_list_ids ?? [])

  function renderSection(section: DashboardSectionPref) {
    const savedListId = parseSavedListSectionId(section.id)
    if (savedListId) {
      return (
        <SavedListDashboardSection
          key={section.id}
          listId={savedListId}
          mode={section.mode ?? 'all'}
          entry={savedListById.get(savedListId) ?? null}
          deleted={missingSavedListIds.has(savedListId)}
          loading={savedListLoading}
          storageUnavailable={savedListStorageUnavailable}
          error={savedListError}
          onRetry={
            enabledSavedListIds.length <= MAX_SAVED_LIST_DASHBOARD_SECTIONS
              ? () => setSavedListAttempt(n => n + 1)
              : undefined
          }
        />
      )
    }
    if (loading || error || !data) return null
    switch (section.id) {
      case 'dinner': {
        const nextPlanned = data.upcoming_meals
          .slice(1)
          .filter(day => day.available && day.planned && day.meals.length > 0)
          .slice(0, 2)
        const primaryRecipe = data.dinner_tonight.available
          ? data.dinner_tonight.meals.find(meal => meal.type === 'recipe' && meal.recipe_id && meal.recipe_id > 0) ?? null
          : null
        const dinnerSummary = !data.dinner_tonight.available
          ? 'Dinner information unavailable'
          : data.dinner_tonight.planned && data.dinner_tonight.meals.length > 0
            ? data.dinner_tonight.meals.map(meal => meal.name).join(', ')
            : 'Nothing planned for tonight'
        return (
          <CollapsibleSection
            key="dinner"
            id="home.dinner"
            headingId="dash-dinner-heading"
            title="Dinner tonight"
            icon="flame"
            tone="featured"
            className="col-7 dinner"
            defaultExpanded={true}
            collapsedSummary={dinnerSummary}
            status={data.dinner_tonight.available && data.dinner_tonight.planned ? 'Planned' : 'Open'}
          >
            <div className="dinner-name">
              {data.dinner_tonight.available && !data.dinner_tonight.planned ? (
                'Nothing planned for tonight.'
              ) : (
                <MealNames day={data.dinner_tonight} />
              )}
            </div>
            {active && primaryRecipe?.recipe_id && <TonightReadiness recipeId={primaryRecipe.recipe_id} />}
            {nextPlanned.length > 0 && (
              <p className="muted dinner-next">
                Coming up:{' '}
                {nextPlanned
                  .map(
                    day =>
                      `${formatDay(day.date, { weekday: 'short' })} — ${day.meals.map(m => m.name).join(', ')}`
                  )
                  .join(' · ')}
              </p>
            )}
            <div className="panel-foot-actions">
              {primaryRecipe?.recipe_id ? (
                <>
                  <button
                    type="button"
                    className="primary"
                    onClick={() => onStartCooking(primaryRecipe.recipe_id!)}
                  >
                    <Icon name="flame" />
                    <span>Start cooking</span>
                  </button>
                  <a className="panel-cta" href="#meals">
                    Plan dinners
                  </a>
                </>
              ) : (
                <a className="panel-cta panel-cta-primary" href="#meals">
                  <Icon name="calendar" />
                  <span>Plan dinner</span>
                </a>
              )}
            </div>
          </CollapsibleSection>
        )
      }

      case 'groceries': {
        const remaining = data.shopping_list.remaining_items ?? 0
        const total = data.shopping_list.total_items ?? 0
        const previewItems = data.shopping_list.items
          .slice()
          .sort((a, b) => Number(a.done) - Number(b.done))
          .slice(0, 4)
        const shoppingSummary = data.shopping_list.available
          ? `${remaining} ${remaining === 1 ? 'item' : 'items'} remaining · ${total} total`
          : 'Shopping list temporarily unavailable'
        return (
          <CollapsibleSection
            key="groceries"
            id="home.groceries"
            headingId="dash-groceries-heading"
            title={`Shopping list${data.shopping_list.name ? ` · ${data.shopping_list.name}` : ''}`}
            icon="shopping"
            className="col-5 groceries"
            defaultExpanded={true}
            collapsedSummary={shoppingSummary}
            status={data.shopping_list.available ? `${remaining} left` : 'Unavailable'}
          >
            {data.shopping_list.available ? (
              <>
                <p className="count">
                  {remaining}
                  <span>
                    {remaining === 1 ? 'item remaining' : 'items remaining'} · {total} total
                  </span>
                </p>
                {previewItems.length > 0 && (
                  <ul className="ticket-preview">
                    {previewItems.map(item => (
                      <li key={item.id} className={item.done ? 'is-done' : ''}>
                        <span>
                          <strong>{item.name}</strong>
                          {item.note && item.note !== item.name ? ` · ${item.note}` : ''}
                        </span>
                        {item.amount !== null && <span className="mono-qty">{item.amount}</span>}
                      </li>
                    ))}
                  </ul>
                )}
              </>
            ) : (
              <p className="muted">Shopping list information is temporarily unavailable.</p>
            )}
            <div className="panel-foot-actions">
              <a className="panel-cta panel-cta-primary panel-cta-full" href="#groceries">
                Open shopping list <span aria-hidden="true">→</span>
              </a>
            </div>
          </CollapsibleSection>
        )
      }

      case 'week': {
        const plannedDays = data.upcoming_meals.filter(day => day.available && day.planned && day.meals.length > 0).length
        const weekSummary =
          plannedDays > 0
            ? `${plannedDays} of ${data.upcoming_meals.length} days planned`
            : 'No meals planned in the next 7 days'
        return (
          <CollapsibleSection
            key="week"
            id="home.week"
            headingId="dash-week-heading"
            title="Upcoming meals"
            icon="calendar"
            className="col-6 week"
            defaultExpanded={true}
            collapsedSummary={weekSummary}
            status="Next 7 days"
          >
            <ol className="days">
              {data.upcoming_meals.map((day, index) => (
                <li key={day.date} className={index === 0 ? 'is-today' : ''}>
                  <div className="day">
                    <strong>{index === 0 ? 'Today' : formatDay(day.date, { weekday: 'short' })}</strong>
                    <time dateTime={day.date}>{formatDay(day.date, { month: 'short', day: 'numeric' })}</time>
                  </div>
                  <div className="day-meals">
                    <MealNames day={day} />
                  </div>
                </li>
              ))}
            </ol>
            <div className="panel-foot-actions">
              <a className="panel-cta" href="#meals">
                Open meal planner <span aria-hidden="true">→</span>
              </a>
            </div>
          </CollapsibleSection>
        )
      }

      case 'lowstock': {
        const lowCount = data.inventory.low_stock.length
        const lowSummary = !data.inventory.available
          ? 'Pantry information temporarily unavailable'
          : lowCount === 0
            ? 'Everything is well stocked right now'
            : data.inventory.low_stock
                .slice(0, 3)
                .map(item => item.name)
                .join(', ')
        return (
          <CollapsibleSection
            key="lowstock"
            id="home.lowstock"
            headingId="dash-low-heading"
            title="Needs attention in your pantry"
            icon="pantry"
            tone={data.inventory.available && lowCount > 0 ? 'alert' : 'default'}
            className="col-6 inventory"
            defaultExpanded={true}
            collapsedSummary={lowSummary}
            status={
              data.inventory.available
                ? `${lowCount} ${lowCount === 1 ? 'item' : 'items'}`
                : 'Unavailable'
            }
          >
            {!data.inventory.available ? (
              <p className="muted">Pantry information is temporarily unavailable.</p>
            ) : lowCount === 0 ? (
              <p className="muted">Everything is well stocked right now.</p>
            ) : (
              <ul className="stock">
                {data.inventory.low_stock.map(item => (
                  <li key={item.id}>
                    <strong>{item.name}</strong>
                    <Badge tone="warn" icon="alert">
                      Running low · {item.amount_missing} short
                    </Badge>
                    <button type="button" className="btn-sm btn-soft" onClick={() => onShopFor(item.id, item.name, item.amount_missing)}>
                      Add to shopping
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <div className="panel-foot-actions">
              <a className="panel-cta" href="#inventory">
                Open pantry <span aria-hidden="true">→</span>
              </a>
            </div>
          </CollapsibleSection>
        )
      }

      case 'actions':
        return (
          <CollapsibleSection
            key="actions"
            id="home.actions"
            headingId="dash-actions-heading"
            title="Quick actions"
            icon="home"
            className="col-6"
            defaultExpanded={true}
            collapsedSummary="Shopping, Pantry, Meals, Recipes, Add food"
            status="Shortcuts"
          >
            <nav className="dashboard-shortcuts" aria-label="Household shortcuts">
              <a className="shortcut-btn" href="#groceries">
                <Icon name="shopping" />
                <span>Shopping list</span>
              </a>
              <a className="shortcut-btn" href="#inventory">
                <Icon name="pantry" />
                <span>Check pantry</span>
              </a>
              <a className="shortcut-btn" href="#meals">
                <Icon name="meals" />
                <span>Plan meals</span>
              </a>
              <a className="shortcut-btn" href="#recipes">
                <Icon name="recipes" />
                <span>Browse recipes</span>
              </a>
            </nav>
            <div className="quick-secondary">
              <button type="button" className="btn-sm" onClick={onAddProduct}>
                <Icon name="plus" />
                <span>Add food</span>
              </button>
              <a className="panel-cta-inline" href="#settings">
                Customize home →
              </a>
            </div>
          </CollapsibleSection>
        )
    }
  }

  return (
    <main tabIndex={-1} className="home-page">
      <div className="home-hero">
        <div className="header-strip-text">
          <p className="home-greeting-date" title={data ? `Household timezone: ${data.timezone}` : undefined}>
            {timeGreeting()}
            {data ? ` · ${formatDay(data.today, { weekday: 'long', month: 'long', day: 'numeric' })}` : ''}
          </p>
          <h1 tabIndex={-1}>{preferences.householdName}</h1>
        </div>
        <div className="home-hero-actions">
          <button
            type="button"
            className="btn-sm"
            disabled={hasVisibleBuiltIn ? loading : savedListLoading}
            onClick={refresh}
          >
            <Icon name="refresh" />
            <span>Refresh</span>
          </button>
          <a
            className="home-settings-gear"
            href="#settings"
            aria-label="Open Settings"
            title="Settings"
          >
            <Icon name="settings" />
            <span>Settings</span>
          </a>
        </div>
      </div>

      {hasVisibleBuiltIn && loading && <LoadingState message="Loading your household..." />}
      {hasVisibleBuiltIn && error && (
        <ErrorState
          title="Could not load Home"
          message={error}
          action={
            <button type="button" className="primary" onClick={retryBuiltIn}>
              Try again
            </button>
          }
        />
      )}

      {visibleSections.length === 0 ? (
        <section className="panel">
          <div className="panel-bar">
            <h2>Home sections hidden</h2>
            <span>0 shown</span>
          </div>
          <div className="panel-body">
            <p className="muted">All Home sections are currently hidden on this device.</p>
            <div className="panel-foot-actions">
              <a className="panel-cta panel-cta-primary" href="#settings">
                Open Settings →
              </a>
            </div>
          </div>
        </section>
      ) : (
        <>
          {!loading && !error && data && data.notices.length > 0 && (
            <aside className="message" aria-label="Data availability">
              {data.notices.map(notice => (
                <p key={notice}>{notice}</p>
              ))}
            </aside>
          )}
          {((!loading && !error && data) || enabledSavedListIds.length > 0) && (
            <div className="dashboard">{visibleSections.map(section => renderSection(section))}</div>
          )}
        </>
      )}

      <footer>Pantrybox · Powered by Grocy</footer>
    </main>
  )
}

const QUEUES_KEY = 'recipes.shoppingQueues'
const VALID_ROUTES = ['#groceries', '#meals', '#recipes', '#recipes/new', '#products', '#inventory', '#settings']
const ROUTE_ALIASES: Record<string, string> = {
  '#shopping': '#groceries',
  '#pantry': '#inventory',
}

function recipeDetailId(hash: string): number | null {
  const match = /^#recipes\/([1-9]\d*)$/.exec(hash)
  if (!match) return null
  const id = Number(match[1])
  return Number.isSafeInteger(id) ? id : null
}

function currentRoute(): string {
  const raw = window.location.hash
  const hash = Object.hasOwn(ROUTE_ALIASES, raw) ? ROUTE_ALIASES[raw] : raw
  if (hash !== raw) window.history.replaceState(null, '', hash)
  return isCookingRoute(hash) || shoppingQueueId(hash) !== null || VALID_ROUTES.includes(hash) || recipeDetailId(hash) !== null || editId(hash) !== null || ingredientReviewId(hash) !== null ? hash : '#'
}

function editId(hash: string) {
  return hash.endsWith('/edit') ? recipeDetailId(hash.slice(0, -5)) : null
}

function AppShell() {
  const { preferences } = usePreferences()
  const [creating, setCreating] = useState(false)
  const [productRevision, setProductRevision] = useState(0)
  const [recipeRevision, setRecipeRevision] = useState(0)
  const [savedListRevision, setSavedListRevision] = useState(0)
  const [inventoryRevision, setInventoryRevision] = useState(0)
  const [locationRevision, setLocationRevision] = useState(0)
  const [inventoryHandoff, setInventoryHandoff] = useState<InventoryHandoff | null>(null)
  // The cooking ingredient sent to Inventory regains focus when its session is reopened.
  const [cookingFocus, setCookingFocus] = useState<{ route: string; productId: number; returned: boolean } | null>(null)
  const clearCookingFocus = useCallback(() => setCookingFocus(null), [])
  const [groceryHandoff, setGroceryHandoff] = useSessionDraft<GroceryHandoff | null>('groceries.request', null, restoreRecipeSuggestion)
  const [dinnerHandoff, setDinnerHandoff] = useSessionDraft<DinnerHandoff | null>('meals.incoming', null, restoreDinnerHandoff)
  const [planningDetail, setPlanningDetail] = useState<number | null>(null)
  const [plannedSource, setPlannedSource] = useSessionDraft<{ dinner: DinnerReview; day: string } | null>('meals.detailSource', null, value => {
    if (!value || typeof value !== 'object' || !('day' in value) || typeof value.day !== 'string' || !('dinner' in value)) return null
    const dinner = restoreDinnerReview(value.dinner)
    return dinner?.source === 'saved' ? { dinner, day: value.day } : null
  })
  const [cooking, setCooking] = useSessionDraft<Record<string, CookingSession>>('recipes.cooking', {}, restoreCooking)
  function startCooking(recipeId: number, dinner: DinnerReview | null, back: string, initial: string | null) {
    const route = cookingRoute(recipeId, dinner, back)
    setCooking(previous => ({ ...previous, [route]: openCooking(previous[route], recipeId, dinner, back, initial) }))
    window.location.hash = route
  }
  const [queues, setQueues] = useSessionDraft<Record<string, ShoppingQueue>>(QUEUES_KEY, {}, restoreQueues)
  const [storageAvailable] = useState(sessionStorageAvailable)
  const [groceryRevision, setGroceryRevision] = useState(0)
  function openShoppingQueue(recipeId: number, origin: string, servings: string | null) {
    const token = Object.values(queues).find(queue => queue.origin === origin && queue.recipeId === recipeId)?.token ?? reviewToken()
    setQueues(previous => ({ ...previous, [token]: openQueue(previous[token], token, recipeId, origin, servings) }))
    window.location.hash = queueRoute(recipeId, token)
  }
  const nextRequest = useRef(groceryHandoff?.requestId ?? 0)
  const [reviews, setReviews] = useSessionDraft<Record<string, DinnerReview>>('meals.ingredientReviews', {}, value => {
    const result: Record<string, DinnerReview> = {}
    for (const item of Object.values(value && typeof value === 'object' ? value : {})) {
      const review = restoreDinnerReview(item)
      if (review) result[review.token] = review
    }
    return result
  })
  const [returnTask, setReturnTask] = useState<(DinnerReview & { cooking?: boolean }) | null>(null)
  const initialLandingApplied = useRef(false)

  const [page, setPage] = useState(() => {
    if (!window.location.hash && preferences.landingScreen !== '#') {
      return preferences.landingScreen
    }
    return currentRoute()
  })
  const [visited, setVisited] = useState(() => new Set([page]))
  const [notice, setNotice] = useState('')
  const detailId = recipeDetailId(page)
  const queueToken = shoppingQueueId(page) ? page.split('/').at(-1)! : ''
  const updateQueue = useCallback((change: (queue: ShoppingQueue) => ShoppingQueue) => setQueues(previous => {
    if (!previous[queueToken]) return previous
    const next = change(previous[queueToken])
    return next === previous[queueToken] ? previous : { ...previous, [queueToken]: next }
  }), [queueToken, setQueues])
  const mountedDetail = detailId ?? (page === '#meals' ? planningDetail : null)

  useEffect(() => {
    if (!initialLandingApplied.current) {
      initialLandingApplied.current = true
      if (!window.location.hash && preferences.landingScreen !== '#') {
        window.history.replaceState(null, '', preferences.landingScreen)
      }
    }
  }, [preferences.landingScreen])

  useEffect(() => {
    const titles: Record<string, string> = {
      '#': 'Home',
      '#groceries': 'Shopping',
      '#meals': 'Meals',
      '#recipes': 'Recipes',
      '#recipes/new': 'Add recipe',
      '#products': 'Food catalog',
      '#inventory': 'Pantry',
      '#settings': 'Settings',
    }
    document.title = `${isCookingRoute(page) ? 'Cooking mode' : shoppingQueueId(page) ? 'Shopping queue' : ingredientReviewId(page) ? 'Check ingredients' : editId(page) !== null ? 'Edit recipe' : detailId !== null ? 'Recipe details' : titles[page] ?? 'Home'} | Pantrybox`

    const onHashChange = () => {
      if (document.querySelector('dialog[open]')) {
        window.history.replaceState(null, '', page)
        return
      }
      const next = currentRoute()
      const previousReview = reviews[page.split('/').at(-1) ?? '']
      const cookedDinner = cooking[page]?.dinner
      const dinnerReturn = cookedDinner ? { ...cookedDinner, cooking: true }
        : previousReview?.recipeId === ingredientReviewId(page) ? previousReview : null
      setReturnTask(next === '#meals' ? dinnerReturn : null)
      if (next !== '#meals' && next !== '#recipes/' + plannedSource?.dinner.recipeId) {
        setPlannedSource(null)
        setPlanningDetail(null)
      }
      if (recipeDetailId(next) === null) setVisited(previous => new Set([...previous, next]))
      setPage(next)
      setNotice('')
      requestAnimationFrame(() => {
        // Keep the user's place when retracing a recipe browsing session.
        const returnLink = shoppingQueueId(page) && queues[page.split('/').at(-1) ?? '']?.origin === next
          ? document.querySelector<HTMLElement>('.screen:not([hidden]) [data-queue-open]')
          : next === '#recipes' && detailId !== null
          ? document.getElementById(`recipe-link-${detailId}`)
          : ingredientReviewId(page) && recipeDetailId(next) === ingredientReviewId(page) ? document.getElementById(`check-ingredients-${recipeDetailId(next)}`)
          : next === '#meals' && page === '#recipes' ? document.getElementById('browse-recipes')
          : next === '#meals' && detailId ? document.querySelector<HTMLElement>('.meal-page [data-dinner-focus]') ??
            (plannedSource?.dinner.recipeId === detailId ? document.getElementById(`planned-recipe-${plannedSource.dinner.target}`) : null)
          : null
        if (returnLink) {
          returnLink.focus()
        } else {
          document.querySelector<HTMLElement>('.screen:not([hidden]) h1')?.focus()
          window.scrollTo(0, 0)
        }
      })
    }
    window.addEventListener('hashchange', onHashChange)
    return () => window.removeEventListener('hashchange', onHashChange)
  }, [page, detailId, plannedSource, reviews, cooking, queues, setPlannedSource])

  function planDinner(recipe: RecipeOption) {
    setPlanningDetail(recipe.id)
    setDinnerHandoff({ requestId: Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-'),
      destination: 'meals', origin: `#recipes/${recipe.id}`, recipeId: recipe.id, recipeName: recipe.name,
      ...(plannedSource?.dinner.recipeId === recipe.id && { date: plannedSource.day }),
      ...(validAmount(recipe.base_servings) && { suggestedServings: recipe.base_servings }) })
    window.location.hash = '#meals'
  }

  function handleInventoryAction(product: ProductOption, action: 'add' | 'consume', origin: WorkflowOrigin, amount?: number, recipeUse?: RecipeUse) {
    setInventoryHandoff({ requestId: ++nextRequest.current, destination: 'inventory', origin, action, product: asProductOption(product),
      ...(validAmount(amount) ? { amount } : {}), ...(recipeUse && { recipeUse }) })
    setVisited(previous => new Set([...previous, '#inventory']))
    window.location.hash = '#inventory'
  }

  function handleGroceryAction(product: ProductOption, origin: WorkflowOrigin, suggestedAmount?: number) {
    setGroceryHandoff({ requestId: ++nextRequest.current, destination: 'groceries', origin, product: asProductOption(product), ...(validAmount(suggestedAmount) ? { suggestedAmount } : {}) })
    setVisited(previous => new Set([...previous, '#groceries']))
    window.location.hash = '#groceries'
  }

  async function handleLowStock(id: number, name: string, missing: number) {
    try {
      const current = await getProductDetails(id)
      if (!current.active || !current.unit_id) {
        setNotice(`${name} cannot be added to groceries until its product settings are reviewed.`)
        return
      }
      handleGroceryAction(current, '#', missing)
    } catch {
      setNotice(`Could not load ${name}. Refresh the dashboard before trying again.`)
    }
  }

  return (
    <div className="app-shell">
      <AppHeader
        page={page}
        onAdd={() => {
          setNotice('')
          setCreating(true)
        }}
      />
      <div className="app-content">
      <div className={`app-notice${notice ? ' has-notice' : ''}`} role="status">
        {notice}
      </div>
      {visited.has('#') && (
        <div className="screen" hidden={page !== '#'}>
          <DashboardHome
            active={page === '#'}
            savedListSyncKey={savedListRevision + productRevision + inventoryRevision}
            onShopFor={(id, name, missing) => void handleLowStock(id, name, missing)}
            onStartCooking={recipeId => startCooking(recipeId, null, '#', null)}
            onAddProduct={() => {
              setNotice('')
              setCreating(true)
            }}
          />
        </div>
      )}
      {visited.has('#groceries') && (
        <div className="screen" hidden={page !== '#groceries'}>
          <Groceries
            productRevision={productRevision}
            onProductCreated={() => setProductRevision(n => n + 1)}
            onPutAway={(product, amount) => handleInventoryAction(product, 'add', '#groceries', amount)}
            prefill={page === '#groceries' ? groceryHandoff : null}
            onPrefillHandled={() => setGroceryHandoff(null)}
            onReturn={origin => { window.location.hash = origin }}
            listRevision={groceryRevision}
          />
        </div>
      )}
      {visited.has('#inventory') && (
        <div className="screen" hidden={page !== '#inventory'}>
          <Inventory
            productRevision={productRevision}
            savedListRevision={savedListRevision}
            locationRevision={locationRevision}
            onProductCreated={() => setProductRevision(n => n + 1)}
            onInventoryChanged={() => setInventoryRevision(n => n + 1)}
            onLocationsChanged={() => setLocationRevision(n => n + 1)}
            prefill={inventoryHandoff}
            onPrefillHandled={() => setInventoryHandoff(null)}
            onShopFor={product => handleGroceryAction(product, '#inventory')}
            onReturn={origin => {
              setCookingFocus(previous => previous?.route === origin ? { ...previous, returned: true } : null)
              window.location.hash = origin
            }}
          />
        </div>
      )}
      {isCookingRoute(page) && <div className="screen">
        {cooking[page] ? <CookingMode key={page} session={cooking[page]}
          onQueue={() => openShoppingQueue(cooking[page].recipeId, page, cooking[page].servings)}
          onRecordUse={(product, use) => {
            setCookingFocus({ route: page, productId: product.id, returned: false })
            handleInventoryAction(product, 'consume', page as WorkflowOrigin, undefined, use)
          }}
          focusProduct={cookingFocus?.returned && cookingFocus.route === page ? cookingFocus.productId : null}
          onFocused={clearCookingFocus}
          update={change => setCooking(previous => ({ ...previous, [page]: change(previous[page]) }))}/>
          : <main><h1 tabIndex={-1}>Cooking session unavailable</h1><p>Open cooking again from your recipe or dinner. Reload recovery requires session storage in this tab.</p>
            <nav className="meal-actions" aria-label="Cooking recovery"><a href="#meals">Back to dinners</a><a href="#recipes">Browse recipes</a></nav></main>}
      </div>}
      {shoppingQueueId(page) && <div className="screen">
        {queues[queueToken]?.recipeId === shoppingQueueId(page) ? <ShoppingQueueView key={page} queue={queues[queueToken]}
          update={updateQueue} storage={storageAvailable}
          checkpoint={queue => {
            // Written synchronously so a reload during the request still shows the uncertainty.
            saveSessionDraftNow(QUEUES_KEY, { ...queues, [queue.token]: queue })
            setQueues(previous => ({ ...previous, [queue.token]: queue }))
          }}
          onIndividual={(product, amount) => handleGroceryAction(product, page as WorkflowOrigin, amount)}
          onListChanged={() => setGroceryRevision(n => n + 1)} />
          : <main className="recipe-page"><h1 tabIndex={-1}>Shopping queue unavailable</h1>
            <p>This tab could not restore the shopping queue. Reload recovery requires session storage in this tab. If an addition was interrupted, check the list in Groceries before adding it again.</p>
            <nav className="meal-actions" aria-label="Shopping queue recovery"><a href={`#recipes/${shoppingQueueId(page)}/ingredients`}>Back to ingredient review</a>
              <a href="#groceries">Open groceries</a><a href="#meals">Back to dinners</a></nav></main>}
      </div>}
      {visited.has('#meals') && (
        <div className="screen" hidden={page !== '#meals'}>
          <Meals incoming={page === '#meals' ? dinnerHandoff : null} onHandled={() => setDinnerHandoff(null)}
            returning={page === '#meals' ? returnTask : null} onReturned={() => setReturnTask(null)}
            onReview={(context, cook) => {
              const token = reviewToken()
              if (cook) return startCooking(context.recipeId, { ...context, token }, '#meals', context.servings)
              setReviews(previous => ({ ...previous, [token]: { ...context, token } }))
              window.location.hash = `#recipes/${context.recipeId}/ingredients/dinner/${token}`
            }}
            onOpenPlannedRecipe={(context, day) => {
              const dinner = { ...context, token: reviewToken() }
              setPlannedSource({ dinner, day })
              setReviews(previous => ({ ...previous, [dinner.token]: dinner }))
            }} />
        </div>
      )}
      {visited.has('#recipes') && (
        <div className="screen" hidden={page !== '#recipes'}>
          <RecipeLibrary revision={recipeRevision} />
        </div>
      )}
      {visited.has('#recipes/new') && (
        <div className="screen" hidden={page !== '#recipes/new'}>
          <RecipeEditor revision={productRevision} onProductCreated={() => setProductRevision(n => n + 1)}
            onSaved={id => {
              setVisited(previous => { const next = new Set(previous); next.delete('#recipes/new'); return next })
              setRecipeRevision(n => n + 1)
              window.location.hash = `#recipes/${id}`
            }} />
        </div>
      )}
      {[...visited].map(route => {
        const reviewId = ingredientReviewId(route)
        const token = route.includes('/ingredients/dinner/') ? route.split('/').at(-1) : undefined
        const context = token && reviews[token]?.recipeId === reviewId ? reviews[token] : null
        if (reviewId && token && !context) return page === route && <main className="screen recipe-page" key={route}><h1 tabIndex={-1}>Dinner review unavailable</h1>
          <p>This tab could not restore the original dinner. Open it again from the planner.</p><a href="#meals">Back to dinners</a></main>
        if (reviewId) return <div key={route} className="screen" hidden={page !== route}>
          <IngredientReview id={reviewId} active={page === route} onShop={handleGroceryAction} context={context}
            onQueue={servings => openShoppingQueue(reviewId, route, servings)}
            onCook={servings => startCooking(reviewId, context, route, servings)}
            onContextServings={servings => { if (context) setReviews(previous => ({ ...previous, [context.token]: { ...context, servings } })) }} />
        </div>
        const id = editId(route)
        if (!id) return null
        return <div key={route} className="screen" hidden={page !== route}>
          <EditRecipe id={id} revision={productRevision} onProductCreated={() => setProductRevision(n => n + 1)}
            onExit={saved => {
              setVisited(previous => { const next = new Set(previous); next.delete(route); return next })
              if (saved) setRecipeRevision(n => n + 1)
              if (window.location.hash === route) window.location.hash = `#recipes/${id}`
            }}/>
        </div>
      })}
      {mountedDetail !== null && (
        <div className="screen" hidden={detailId === null}>
          <RecipeDetailView key={mountedDetail} id={mountedDetail} onPlan={planDinner} fromMeals={visited.has('#meals') || plannedSource?.dinner.recipeId === mountedDetail}
            reviewHref={plannedSource?.dinner.recipeId === mountedDetail
              ? `#recipes/${mountedDetail}/ingredients/dinner/${plannedSource.dinner.token}` : `#recipes/${mountedDetail}/ingredients`}
            onCook={() => {
              const dinner = plannedSource?.dinner.recipeId === mountedDetail ? plannedSource.dinner : null
              startCooking(mountedDetail, dinner, dinner ? '#meals' : page, dinner?.servings ?? null)
            }} />
        </div>
      )}
      {visited.has('#products') && (
        <div className="screen" hidden={page !== '#products'}>
          <Products
            revision={productRevision}
            savedListRevision={savedListRevision}
            locationRevision={locationRevision}
            onSavedListsChanged={() => setSavedListRevision(n => n + 1)}
            onLocationsChanged={() => setLocationRevision(n => n + 1)}
            onSaved={() => setProductRevision(n => n + 1)}
            onInventoryAction={(product, action) => handleInventoryAction(product, action, '#products')}
            onAddProduct={() => {
              setNotice('')
              setCreating(true)
            }}
          />
        </div>
      )}
      {visited.has('#settings') && (
        <div className="screen" hidden={page !== '#settings'}>
          <Settings
            productRevision={productRevision}
            savedListRevision={savedListRevision}
            locationRevision={locationRevision}
            onProductCreated={() => setProductRevision(n => n + 1)}
            onSavedListsChanged={() => setSavedListRevision(n => n + 1)}
            onLocationsChanged={() => setLocationRevision(n => n + 1)}
          />
        </div>
      )}
      {creating && (
        <ProductCreationDialog
          onCancel={() => setCreating(false)}
          onLocationsChanged={() => setLocationRevision(n => n + 1)}
          onChoose={(product, created) => {
            setProductRevision(n => n + 1)
            setCreating(false)
            setNotice(
              created
                ? `Food saved: ${product.name}. Ready to use when you need it.`
                : `${product.name} already exists and is ready to use.`
            )
          }}
        />
      )}
      </div>
    </div>
  )
}

export default function App() {
  return (
    <PreferencesProvider>
      <AppShell />
    </PreferencesProvider>
  )
}
