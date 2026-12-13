import { useEffect, useRef, useState } from 'react'
import MeasurementManager from './MeasurementManager'
import SavedListManager from './SavedListManager'
import { getSavedLists } from './savedListsApi'
import type { SavedListSummary } from './savedListsApi'
import { THEMES } from './theme/themes'
import {
  isBuiltInDashboardSectionId,
  MAX_SAVED_LIST_DASHBOARD_SECTIONS,
  parseSavedListSectionId,
} from './theme/preferences'
import type {
  AppearanceMode,
  BuiltInDashboardSectionId,
  Density,
  LandingRoute,
  SavedListDashboardSectionId,
  SavedListDisplayMode,
  TextSize,
} from './theme/preferences'
import { usePreferences } from './theme/usePreferences'
import './Settings.css'

const SECTION_META: Record<BuiltInDashboardSectionId, { title: string; description: string }> = {
  dinner: { title: "Tonight's dinner", description: 'Featured supper board and upcoming preview' },
  groceries: { title: 'Shopping list', description: 'Remaining item count and top items to pick up' },
  week: { title: 'Upcoming dinners', description: 'Today and the next six days at a glance' },
  lowstock: { title: 'Restock alerts', description: 'Items below their minimum cupboard level' },
  actions: { title: 'Quick actions', description: 'Direct shortcuts to add groceries, log stock, or customize' },
}

export default function Settings({
  productRevision = 0,
  savedListRevision = 0,
  onProductCreated,
  onSavedListsChanged,
}: {
  productRevision?: number
  savedListRevision?: number
  onProductCreated?: () => void
  onSavedListsChanged?: () => void
}) {
  const [showMeasurements, setShowMeasurements] = useState(false)
  const [showSavedLists, setShowSavedLists] = useState(false)
  const [savedLists, setSavedLists] = useState<SavedListSummary[] | null>(null)
  const [loadingSavedLists, setLoadingSavedLists] = useState(true)
  const [savedListsUnavailable, setSavedListsUnavailable] = useState(false)
  const [savedListsReload, setSavedListsReload] = useState(0)
  const [selectedAddListId, setSelectedAddListId] = useState('')
  const savedListsSectionRef = useRef<HTMLElement>(null)
  const savedListsReqSeq = useRef(0)
  const {
    preferences,
    effectiveAppearance,
    updatePreferences,
    moveDashboardSection,
    toggleDashboardSection,
    addSavedListSection,
    removeSavedListSection,
    setSavedListSectionMode,
    resetPreferences,
  } = usePreferences()

  useEffect(() => {
    const controller = new AbortController()
    const requestId = ++savedListsReqSeq.current
    setLoadingSavedLists(true)
    getSavedLists(controller.signal)
      .then(result => {
        if (controller.signal.aborted || requestId !== savedListsReqSeq.current) return
        setSavedLists(result)
        setSavedListsUnavailable(false)
        setSelectedAddListId(previous => (previous && result.some(item => item.id === previous) ? previous : ''))
      })
      .catch(() => {
        if (controller.signal.aborted || requestId !== savedListsReqSeq.current) return
        setSavedListsUnavailable(true)
      })
      .finally(() => {
        if (!controller.signal.aborted && requestId === savedListsReqSeq.current) {
          setLoadingSavedLists(false)
        }
      })
    return () => controller.abort()
  }, [savedListRevision, savedListsReload])

  const configuredSavedListIds = new Set(
    preferences.dashboardSections
      .map(section => parseSavedListSectionId(section.id))
      .filter((id): id is string => id !== null),
  )
  const configuredSavedListCount = configuredSavedListIds.size
  const atSavedListLimit = configuredSavedListCount >= MAX_SAVED_LIST_DASHBOARD_SECTIONS
  const overSavedListLimit = configuredSavedListCount > MAX_SAVED_LIST_DASHBOARD_SECTIONS
  const savedListById = new Map((savedLists ?? []).map(item => [item.id, item]))
  const addableLists = (savedLists ?? []).filter(item => !configuredSavedListIds.has(item.id))

  const appearances: { value: AppearanceMode; label: string }[] = [
    { value: 'light', label: 'Light' },
    { value: 'dark', label: 'Dark' },
    { value: 'system', label: 'System' },
  ]
  const textSizes: { value: TextSize; label: string }[] = [
    { value: 'standard', label: 'Standard' },
    { value: 'large', label: 'Large' },
    { value: 'larger', label: 'Larger' },
  ]
  const densities: { value: Density; label: string }[] = [
    { value: 'comfortable', label: 'Comfortable' },
    { value: 'compact', label: 'Compact' },
  ]
  const landings: { value: LandingRoute; label: string }[] = [
    { value: '#', label: 'Home (Dashboard)' },
    { value: '#groceries', label: 'Groceries' },
    { value: '#inventory', label: 'Inventory' },
    { value: '#meals', label: 'Meals' },
    { value: '#products', label: 'Products' },
  ]

  return (
    <main tabIndex={-1} className="settings-page">
      <div className="header-strip">
        <div className="header-strip-text">
          <p className="mono-meta">LOCAL APPEARANCE &amp; HOUSEHOLD LAYOUT</p>
          <h1 tabIndex={-1}>Appearance &amp; Settings</h1>
          <p className="header-strip-sub">
            Personalize this device or manage shared household measurements and saved lists.
          </p>
        </div>
        <div className="header-strip-actions">
          <button type="button" className="btn-sm" onClick={resetPreferences}>
            Reset defaults
          </button>
        </div>
      </div>

      <div className="settings-stack">
        <section className="panel" aria-labelledby="settings-theme-heading">
          <div className="panel-bar featured">
            <span id="settings-theme-heading">01 // Theme &amp; Readability</span>
            <span>ACTIVE: {effectiveAppearance.toUpperCase()}</span>
          </div>
          <div className="panel-body">
            <p className="mono-meta settings-sublabel">Color palette</p>
            <div className="theme-picker-grid" role="radiogroup" aria-label="Color palette">
              {THEMES.map(theme => {
                const selected = preferences.theme === theme.id
                return (
                  <button
                    key={theme.id}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    className={`theme-tile${selected ? ' is-selected' : ''}`}
                    onClick={() => updatePreferences({ theme: theme.id })}
                  >
                    <span
                      className="theme-swatch-bar"
                      style={{ background: theme.swatches.canvas, borderColor: theme.swatches.border }}
                    >
                      <span className="swatch-dots" aria-hidden="true">
                        <span className="swatch-dot" style={{ background: theme.swatches.accent }} />
                        <span className="swatch-dot" style={{ background: theme.swatches.border }} />
                        <span className="swatch-dot" style={{ background: theme.swatches.warn }} />
                      </span>
                      <span className="swatch-mode" style={{ color: theme.swatches.ink }}>
                        {theme.modeBadge}
                      </span>
                    </span>
                    <span className="theme-tile-copy">
                      <strong>{theme.name}</strong>
                      <small>{theme.description}</small>
                    </span>
                  </button>
                )
              })}
            </div>

            <div className="pref-two-col">
              <div className="pref-group">
                <span className="mono-meta" id="appearance-label">
                  Appearance mode
                </span>
                <div className="seg-box" role="group" aria-labelledby="appearance-label">
                  {appearances.map(option => (
                    <button
                      key={option.value}
                      type="button"
                      aria-pressed={preferences.appearance === option.value}
                      disabled={preferences.theme === 'midnight-pantry' && option.value === 'light'}
                      onClick={() => updatePreferences({ appearance: option.value })}
                    >
                      {option.label}
                    </button>
                  ))}
                </div>
                {preferences.theme === 'midnight-pantry' && (
                  <small>Midnight Pantry is a dedicated dark theme. Choose Slate &amp; Cobalt or Graphite &amp; Copper for light mode.</small>
                )}
              </div>

              <div className="pref-group">
                <span className="mono-meta" id="text-size-label">
                  Text size
                </span>
                <div className="seg-box" role="group" aria-labelledby="text-size-label">
                  {textSizes.map(option => (
                    <button
                      key={option.value}
                      type="button"
                      aria-pressed={preferences.textSize === option.value}
                      onClick={() => updatePreferences({ textSize: option.value })}
                    >
                      {option.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="pref-group">
                <span className="mono-meta" id="density-label">
                  Spacing density
                </span>
                <div className="seg-box" role="group" aria-labelledby="density-label">
                  {densities.map(option => (
                    <button
                      key={option.value}
                      type="button"
                      aria-pressed={preferences.density === option.value}
                      onClick={() => updatePreferences({ density: option.value })}
                    >
                      {option.label}
                    </button>
                  ))}
                </div>
              </div>

              <label className="pref-group">
                <span className="mono-meta">Preferred landing screen</span>
                <select
                  value={preferences.landingScreen}
                  onChange={event => updatePreferences({ landingScreen: event.target.value as LandingRoute })}
                >
                  {landings.map(option => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          </div>
        </section>

        <section className="panel" aria-labelledby="settings-household-heading">
          <div className="panel-bar">
            <span id="settings-household-heading">02 // Household &amp; Dashboard Layout</span>
            <span>THIS DEVICE ONLY</span>
          </div>
          <div className="panel-body">
            <label className="pref-group household-name-field">
              <span className="mono-meta">Household display name</span>
              <input
                type="text"
                maxLength={60}
                value={preferences.householdName}
                onChange={event => updatePreferences({ householdName: event.target.value })}
                placeholder="My Household"
              />
            </label>

            <p className="mono-meta settings-sublabel">
              Dashboard sections (reorder, hide, or configure saved lists for this device)
            </p>
            <ul className="dash-section-list" aria-label="Configured dashboard sections">
              {preferences.dashboardSections.map((section, index) => {
                if (isBuiltInDashboardSectionId(section.id)) {
                  const meta = SECTION_META[section.id]
                  return (
                    <li key={section.id} className="dash-section-row">
                      <div className="dash-section-copy">
                        <strong>{meta.title}</strong>
                        <small>{meta.description}</small>
                      </div>
                      <div className="dash-section-controls">
                        <button
                          type="button"
                          className="btn-sm move-btn"
                          disabled={index === 0}
                          aria-label={`Move ${meta.title} up`}
                          onClick={() => moveDashboardSection(section.id, -1)}
                        >
                          ↑
                        </button>
                        <button
                          type="button"
                          className="btn-sm move-btn"
                          disabled={index === preferences.dashboardSections.length - 1}
                          aria-label={`Move ${meta.title} down`}
                          onClick={() => moveDashboardSection(section.id, 1)}
                        >
                          ↓
                        </button>
                        <button
                          type="button"
                          className={`btn-sm${section.visible ? ' btn-soft' : ''}`}
                          aria-pressed={section.visible}
                          onClick={() => toggleDashboardSection(section.id)}
                        >
                          {section.visible ? 'Shown' : 'Hidden'}
                        </button>
                      </div>
                    </li>
                  )
                }

                const listUuid = parseSavedListSectionId(section.id)
                const catalogList = listUuid ? savedListById.get(listUuid) ?? null : null
                const confirmedDeleted = savedLists !== null && !savedListsUnavailable && catalogList === null
                const title = catalogList
                  ? catalogList.name
                  : confirmedDeleted
                    ? 'Deleted saved list'
                    : 'Saved list'
                const description = catalogList
                  ? `Saved list · ${catalogList.item_count} ${catalogList.item_count === 1 ? 'item' : 'items'} · This device only`
                  : confirmedDeleted
                    ? 'This saved list no longer exists in your household. Remove it from this device\u2019s dashboard when ready.'
                    : 'Saved-list details are currently unavailable. Your dashboard setting is preserved.'

                return (
                  <li key={section.id} className="dash-section-row">
                    <div className="dash-section-copy">
                      <div className="dash-section-title">
                        <strong>{title}</strong>
                        <span className={`stamp${confirmedDeleted ? ' stamp-warn' : ''}`}>
                          {confirmedDeleted ? 'Deleted' : 'Saved list'}
                        </span>
                      </div>
                      <small>{description}</small>
                    </div>
                    <div className="dash-section-controls">
                      <select
                        className="dash-mode-select"
                        aria-label={`Display mode for ${title}`}
                        value={section.mode ?? 'all'}
                        disabled={confirmedDeleted}
                        onChange={event =>
                          setSavedListSectionMode(
                            section.id as SavedListDashboardSectionId,
                            event.target.value as SavedListDisplayMode,
                          )
                        }
                      >
                        <option value="all">All items</option>
                        <option value="attention">Needs attention</option>
                      </select>
                      <button
                        type="button"
                        className="btn-sm move-btn"
                        disabled={index === 0}
                        aria-label={`Move ${title} up`}
                        onClick={() => moveDashboardSection(section.id, -1)}
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        className="btn-sm move-btn"
                        disabled={index === preferences.dashboardSections.length - 1}
                        aria-label={`Move ${title} down`}
                        onClick={() => moveDashboardSection(section.id, 1)}
                      >
                        ↓
                      </button>
                      <button
                        type="button"
                        className={`btn-sm${section.visible ? ' btn-soft' : ''}`}
                        aria-pressed={section.visible}
                        onClick={() => toggleDashboardSection(section.id)}
                      >
                        {section.visible ? 'Shown' : 'Hidden'}
                      </button>
                      <button
                        type="button"
                        className="btn-sm"
                        aria-label={`Remove ${title} from dashboard`}
                        onClick={() => removeSavedListSection(section.id as SavedListDashboardSectionId)}
                      >
                        Remove
                      </button>
                    </div>
                  </li>
                )
              })}
            </ul>

            <div className="dash-saved-list-adder" aria-label="Add saved lists to dashboard">
              <div className="dash-adder-head">
                <p className="mono-meta settings-sublabel">Saved-list dashboard sections (this device)</p>
                {configuredSavedListCount > 0 && (
                  <span className="mono-meta">
                    {configuredSavedListCount} OF {MAX_SAVED_LIST_DASHBOARD_SECTIONS} CONFIGURED
                  </span>
                )}
              </div>

              {overSavedListLimit && (
                <p role="alert" className="message error">
                  You have {configuredSavedListCount} saved-list sections configured, which exceeds the maximum of{' '}
                  {MAX_SAVED_LIST_DASHBOARD_SECTIONS}. Remove{' '}
                  {configuredSavedListCount - MAX_SAVED_LIST_DASHBOARD_SECTIONS}{' '}
                  {configuredSavedListCount - MAX_SAVED_LIST_DASHBOARD_SECTIONS === 1 ? 'section' : 'sections'} so
                  saved-list cards can load on the dashboard.
                </p>
              )}

              {savedListsUnavailable ? (
                <div role="status" className="message">
                  <p>
                    Saved lists could not be loaded right now. Existing dashboard sections are preserved and built-in
                    sections remain editable.
                  </p>
                  <button
                    type="button"
                    className="btn-sm"
                    disabled={loadingSavedLists}
                    onClick={() => setSavedListsReload(n => n + 1)}
                  >
                    Refresh saved lists
                  </button>
                </div>
              ) : loadingSavedLists && savedLists === null ? (
                <p role="status" className="muted">
                  Loading household saved lists...
                </p>
              ) : savedLists !== null && savedLists.length === 0 ? (
                <div className="dash-saved-list-empty">
                  <p className="muted">
                    No household saved lists exist yet. Create a saved list first, then add it to this device&apos;s
                    dashboard.
                  </p>
                  <button
                    type="button"
                    className="btn-sm"
                    onClick={() => {
                      setShowSavedLists(true)
                      requestAnimationFrame(() =>
                        savedListsSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }),
                      )
                    }}
                  >
                    Create a saved list
                  </button>
                </div>
              ) : addableLists.length === 0 ? (
                <p className="muted">All household saved lists are already on this device&apos;s dashboard.</p>
              ) : (
                <div className="dash-adder-controls">
                  <label>
                    <span className="mono-meta">Add a saved list to this dashboard</span>
                    <select
                      value={selectedAddListId}
                      disabled={atSavedListLimit}
                      onChange={event => setSelectedAddListId(event.target.value)}
                    >
                      <option value="">Choose a saved list</option>
                      {addableLists.map(list => (
                        <option key={list.id} value={list.id}>
                          {list.name} ({list.item_count} {list.item_count === 1 ? 'item' : 'items'})
                        </option>
                      ))}
                    </select>
                  </label>
                  <button
                    type="button"
                    className="btn-sm primary"
                    disabled={atSavedListLimit || !selectedAddListId}
                    onClick={() => {
                      if (!selectedAddListId) return
                      addSavedListSection(selectedAddListId, 'all')
                      setSelectedAddListId('')
                    }}
                  >
                    Add to dashboard
                  </button>
                </div>
              )}

              {atSavedListLimit && !overSavedListLimit && (
                <p role="status" className="muted">
                  Maximum of {MAX_SAVED_LIST_DASHBOARD_SECTIONS} saved-list sections reached. Remove a section from
                  this dashboard before adding another.
                </p>
              )}

              <small className="muted dash-adder-note">
                Added sections default to All items. Removing a section or resetting device preferences only changes
                this browser&apos;s dashboard and never deletes shared household saved lists.
              </small>
            </div>

            <aside className="scope-callout" aria-label="Preference storage notice">
              <strong>Grocy-safe, this device only:</strong> Theme, appearance mode, text size, spacing density,
              landing screen, household name, and dashboard layout (including saved-list sections and display modes)
              are stored locally in this browser.
            </aside>
          </div>
        </section>
        <section className="panel" aria-labelledby="settings-measurements-heading">
          <div className="panel-bar">
            <span id="settings-measurements-heading">Household measurements</span>
            <span>SHARED HOUSEHOLD</span>
          </div>
          <div className="panel-body">
            <button type="button" className="btn-sm" aria-expanded={showMeasurements}
              onClick={() => setShowMeasurements(open => !open)}>Manage measurements</button>
            {showMeasurements && <MeasurementManager />}
          </div>
        </section>
        <section ref={savedListsSectionRef} className="panel" aria-labelledby="settings-saved-lists-heading">
          <div className="panel-bar">
            <span id="settings-saved-lists-heading">Household saved lists</span>
            <span>SHARED HOUSEHOLD</span>
          </div>
          <div className="panel-body">
            <p className="muted saved-lists-intro">
              Saved lists are reusable product collections shared across your household. They are separate from grocery
              lists and from this device&apos;s appearance and dashboard preferences.
            </p>
            <button
              type="button"
              className="btn-sm"
              aria-expanded={showSavedLists}
              onClick={() => setShowSavedLists(open => !open)}
            >
              Manage saved lists
            </button>
            {showSavedLists && (
              <SavedListManager
                productRevision={productRevision}
                savedListRevision={savedListRevision}
                onProductCreated={onProductCreated}
                onSavedListsChanged={onSavedListsChanged}
              />
            )}
          </div>
        </section>
      </div>

      <footer>Pantrybox // Powered by Grocy</footer>
    </main>
  )
}
