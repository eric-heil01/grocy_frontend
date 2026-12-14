import { useEffect, useRef, useState } from 'react'
import { CollapsibleSection } from './components/ui'
import LocationManager from './LocationManager'
import MeasurementManager from './MeasurementManager'
import SavedListManager from './SavedListManager'
import { getSavedLists } from './savedListsApi'
import type { SavedListSummary } from './savedListsApi'
import { buildCustomTheme, DEFAULT_CUSTOM_COLORS } from './theme/colorContrast'
import { DARK_THEMES, getTheme, LIGHT_THEMES, THEMES } from './theme/themes'
import type { ThemeId } from './theme/themes'
import {
  isBuiltInDashboardSectionId,
  MAX_SAVED_LIST_DASHBOARD_SECTIONS,
  parseSavedListSectionId,
} from './theme/preferences'
import type {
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
  dinner: { title: "Tonight's dinner", description: 'Featured dinner card with cooking readiness and upcoming preview' },
  groceries: { title: 'Shopping list', description: 'Remaining item count and top items to pick up' },
  week: { title: 'Upcoming meals', description: 'Today and the next six days at a glance' },
  lowstock: { title: 'Needs attention in your pantry', description: 'Foods running low or out of stock' },
  actions: { title: 'Quick actions', description: 'Direct shortcuts to shopping, pantry, meals, and recipes' },
}

export default function Settings({
  productRevision = 0,
  savedListRevision = 0,
  locationRevision = 0,
  onProductCreated,
  onSavedListsChanged,
  onLocationsChanged,
}: {
  productRevision?: number
  savedListRevision?: number
  locationRevision?: number
  onProductCreated?: () => void
  onSavedListsChanged?: () => void
  onLocationsChanged?: () => void
}) {
  const [showLocations, setShowLocations] = useState(false)
  const [locationsAttention, setLocationsAttention] = useState(false)
  const [showMeasurements, setShowMeasurements] = useState(false)
  const [showSavedLists, setShowSavedLists] = useState(false)
  const [savedLists, setSavedLists] = useState<SavedListSummary[] | null>(null)
  const [loadingSavedLists, setLoadingSavedLists] = useState(true)
  const [savedListsUnavailable, setSavedListsUnavailable] = useState(false)
  const [savedListsReload, setSavedListsReload] = useState(0)
  const [selectedAddListId, setSelectedAddListId] = useState('')
  const savedListsSectionRef = useRef<HTMLDivElement>(null)
  const savedListsReqSeq = useRef(0)
  const {
    preferences,
    effectiveTheme,
    effectiveAppearance,
    setSectionExpanded,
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
    { value: '#', label: 'Home' },
    { value: '#groceries', label: 'Shopping' },
    { value: '#inventory', label: 'Pantry' },
    { value: '#meals', label: 'Meals' },
    { value: '#recipes', label: 'Recipes' },
    { value: '#products', label: 'Food catalog' },
  ]
  const customPreview = buildCustomTheme(preferences.customTheme)
  const isAutoMode = preferences.appearance === 'system'
  const showCustomBuilder = isAutoMode
    ? preferences.autoLightTheme === 'custom' || preferences.autoDarkTheme === 'custom'
    : preferences.theme === 'custom'
  const activeThemeLabel =
    effectiveTheme === 'custom' ? 'Custom theme' : getTheme(effectiveTheme).name
  const densityLabel = densities.find(option => option.value === preferences.density)?.label ?? 'Comfortable'
  const textSizeLabel = textSizes.find(option => option.value === preferences.textSize)?.label ?? 'Standard'
  const visibleSectionCount = preferences.dashboardSections.filter(section => section.visible).length
  const appearanceSummary = `${isAutoMode ? `Auto (${activeThemeLabel})` : activeThemeLabel} · ${densityLabel} · ${textSizeLabel} text`
  const householdSummary = `${preferences.householdName} · ${visibleSectionCount} of ${preferences.dashboardSections.length} Home sections shown`
  const savedListsSummary =
    savedLists !== null
      ? `${savedLists.length} saved ${savedLists.length === 1 ? 'list' : 'lists'} · JSON export & import`
      : 'Shared food collections & JSON backups'

  function updateCustomColor(field: 'accent' | 'background' | 'surface', value: string) {
    const nextCustom = { ...preferences.customTheme, [field]: value }
    if (isAutoMode) {
      updatePreferences({ customTheme: nextCustom })
      return
    }
    const nextBuilt = buildCustomTheme(nextCustom)
    updatePreferences({
      theme: 'custom',
      appearance: nextBuilt.isDark ? 'dark' : 'light',
      customTheme: nextCustom,
    })
  }

  return (
    <main tabIndex={-1} className="settings-page">
      <div className="header-strip">
        <div className="header-strip-text">
          <p className="mono-meta">Preferences &amp; household setup</p>
          <h1 tabIndex={-1}>Settings</h1>
          <p className="header-strip-sub">
            Personalize your theme and Home screen on this device, or manage shared household measurements and saved lists.
          </p>
        </div>
        <div className="header-strip-actions">
          <button type="button" className="btn-sm" onClick={resetPreferences}>
            Reset defaults
          </button>
        </div>
      </div>

      <div className="settings-stack">
        <CollapsibleSection
          id="settings.appearance"
          headingId="settings-theme-heading"
          title="Appearance"
          icon="palette"
          tone="featured"
          defaultExpanded={false}
          collapsedSummary={appearanceSummary}
          status={
            isAutoMode
              ? `Auto · ${effectiveAppearance === 'dark' ? 'Dark' : 'Light'}`
              : effectiveAppearance === 'dark'
                ? 'Dark'
                : 'Light'
          }
        >
            <div className="pref-group appearance-mode-group">
              <span className="mono-meta" id="appearance-mode-label">
                Theme mode
              </span>
              <div className="seg-box" role="group" aria-labelledby="appearance-mode-label">
                <button
                  type="button"
                  aria-pressed={!isAutoMode}
                  onClick={() =>
                    updatePreferences({
                      theme: effectiveTheme,
                      appearance: effectiveAppearance,
                    })
                  }
                >
                  Fixed theme
                </button>
                <button
                  type="button"
                  aria-pressed={isAutoMode}
                  onClick={() => updatePreferences({ appearance: 'system' })}
                >
                  Match device (Auto)
                </button>
              </div>
            </div>

            {isAutoMode ? (
              <div className="auto-theme-panel" aria-label="Automatic theme preferences">
                <p className="auto-theme-status" role="status">
                  Automatically switches when your device changes between light and dark mode. Active now:{' '}
                  <strong>{activeThemeLabel}</strong> ({effectiveAppearance === 'dark' ? 'Dark' : 'Light'}).
                </p>
                <div className="pref-two-col">
                  <div className="pref-group">
                    <label htmlFor="auto-light-theme" className="mono-meta">
                      Light mode theme
                    </label>
                    <select
                      id="auto-light-theme"
                      value={preferences.autoLightTheme}
                      onChange={event =>
                        updatePreferences({ autoLightTheme: event.target.value as ThemeId })
                      }
                    >
                      {LIGHT_THEMES.map(theme => (
                        <option key={theme.id} value={theme.id}>
                          {theme.name}
                        </option>
                      ))}
                      <option value="custom">Custom theme</option>
                    </select>
                  </div>
                  <div className="pref-group">
                    <label htmlFor="auto-dark-theme" className="mono-meta">
                      Dark mode theme
                    </label>
                    <select
                      id="auto-dark-theme"
                      value={preferences.autoDarkTheme}
                      onChange={event =>
                        updatePreferences({ autoDarkTheme: event.target.value as ThemeId })
                      }
                    >
                      {DARK_THEMES.map(theme => (
                        <option key={theme.id} value={theme.id}>
                          {theme.name}
                        </option>
                      ))}
                      <option value="custom">Custom theme</option>
                    </select>
                  </div>
                </div>
              </div>
            ) : (
              <fieldset className="theme-picker-fieldset">
                <legend className="mono-meta settings-sublabel">Theme</legend>
                <div className="theme-picker-grid">
                  {THEMES.map(theme => {
                    const selected = preferences.theme === theme.id
                    return (
                      <label
                        key={theme.id}
                        className={`theme-tile${selected ? ' is-selected' : ''}`}
                      >
                        <input
                          type="radio"
                          className="theme-radio-input"
                          name="pantrybox-theme"
                          value={theme.id}
                          checked={selected}
                          onChange={() =>
                            updatePreferences({
                              theme: theme.id,
                              appearance: theme.defaultDark ? 'dark' : 'light',
                            })
                          }
                        />
                        <span
                          className="theme-swatch-bar"
                          data-theme-preview={theme.id}
                          aria-hidden="true"
                        >
                          <span className="theme-preview-card">
                            <span className="theme-preview-pill" />
                            <span className="theme-preview-btn" />
                          </span>
                          <span className="swatch-mode">{theme.modeBadge}</span>
                        </span>
                        <span className="theme-tile-copy">
                          <strong>{theme.name}</strong>
                          <small>{theme.description}</small>
                        </span>
                      </label>
                    )
                  })}

                  <label
                    className={`theme-tile${preferences.theme === 'custom' ? ' is-selected' : ''}`}
                  >
                    <input
                      type="radio"
                      className="theme-radio-input"
                      name="pantrybox-theme"
                      value="custom"
                      checked={preferences.theme === 'custom'}
                      onChange={() =>
                        updatePreferences({
                          theme: 'custom',
                          appearance: customPreview.isDark ? 'dark' : 'light',
                        })
                      }
                    />
                    <span
                      className="theme-swatch-bar"
                      aria-hidden="true"
                      style={{
                        background: customPreview.tokens['--bg-canvas'],
                        borderColor: customPreview.tokens['--accent-soft-border'],
                      }}
                    >
                      <span
                        className="theme-preview-card"
                        style={{
                          background: customPreview.tokens['--bg-surface'],
                          color: customPreview.tokens['--ink'],
                        }}
                      >
                        <span
                          className="theme-preview-pill"
                          style={{ background: customPreview.tokens['--accent-soft'] }}
                        />
                        <span
                          className="theme-preview-btn"
                          style={{ background: customPreview.tokens['--accent'] }}
                        />
                      </span>
                      <span className="swatch-mode" style={{ color: customPreview.tokens['--ink'] }}>
                        Custom
                      </span>
                    </span>
                    <span className="theme-tile-copy">
                      <strong>Custom theme</strong>
                      <small>Pick your own accent, background, and card colors with automatic readability checks.</small>
                    </span>
                  </label>
                </div>
              </fieldset>
            )}

            {showCustomBuilder && (
              <div className="custom-theme-builder" aria-label="Custom theme colors">
                <div className="custom-theme-head">
                  <div>
                    <h3>Customize your colors</h3>
                    <small>Text, borders, and focus colors adjust automatically to keep every screen easy to read.</small>
                  </div>
                  <button
                    type="button"
                    className="btn-sm"
                    onClick={() =>
                      updatePreferences(
                        isAutoMode
                          ? { customTheme: { ...DEFAULT_CUSTOM_COLORS } }
                          : {
                              theme: 'custom',
                              appearance: 'light',
                              customTheme: { ...DEFAULT_CUSTOM_COLORS },
                            },
                      )
                    }
                  >
                    Reset custom colors
                  </button>
                </div>
                <div className="custom-color-grid">
                  <label className="color-picker-field">
                    <span className="mono-meta">Accent color</span>
                    <span className="color-picker-control">
                      <input
                        type="color"
                        aria-label="Accent color"
                        value={preferences.customTheme.accent}
                        onChange={event => updateCustomColor('accent', event.target.value)}
                      />
                      <span className="mono-qty">{preferences.customTheme.accent}</span>
                    </span>
                  </label>
                  <label className="color-picker-field">
                    <span className="mono-meta">Background color</span>
                    <span className="color-picker-control">
                      <input
                        type="color"
                        aria-label="Background color"
                        value={preferences.customTheme.background}
                        onChange={event => updateCustomColor('background', event.target.value)}
                      />
                      <span className="mono-qty">{preferences.customTheme.background}</span>
                    </span>
                  </label>
                  <label className="color-picker-field">
                    <span className="mono-meta">Card surface color</span>
                    <span className="color-picker-control">
                      <input
                        type="color"
                        aria-label="Card surface color"
                        value={preferences.customTheme.surface}
                        onChange={event => updateCustomColor('surface', event.target.value)}
                      />
                      <span className="mono-qty">{preferences.customTheme.surface}</span>
                    </span>
                  </label>
                </div>
                {customPreview.warnings.length > 0 && (
                  <aside className="message" role="status" aria-label="Contrast adjustment notice">
                    {customPreview.warnings.map(warning => (
                      <p key={warning}>{warning}</p>
                    ))}
                  </aside>
                )}
              </div>
            )}

            <div className="pref-two-col">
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
                <span className="mono-meta">Start screen</span>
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
        </CollapsibleSection>

        <CollapsibleSection
          id="settings.household"
          headingId="settings-household-heading"
          title="Household preferences"
          icon="home"
          defaultExpanded={false}
          forceExpanded={overSavedListLimit}
          collapsedSummary={householdSummary}
          status="This device"
        >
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
                      setSectionExpanded('settings.saved-lists', true)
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
                  <div className="dash-adder-field">
                    <label htmlFor="settings-add-saved-list" className="mono-meta">
                      Add a saved list to this dashboard
                    </label>
                    <select
                      id="settings-add-saved-list"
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
                  </div>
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
        </CollapsibleSection>

        <CollapsibleSection
          id="settings.pantry"
          headingId="settings-measurements-heading"
          title="Pantry preferences & measurements"
          icon="pantry"
          defaultExpanded={false}
          forceExpanded={showLocations && locationsAttention}
          collapsedSummary="Food catalog & shared measurement units · Storage locations"
          status="Shared household"
        >
          <p className="muted saved-lists-intro">
            Manage your household storage locations, food catalog, and shared measurement units used across shopping, pantry, and recipes.
          </p>
          <div className="settings-inline-actions">
            <button
              type="button"
              className="btn-sm primary"
              aria-expanded={showLocations}
              onClick={() => setShowLocations(open => !open)}
            >
              Manage storage locations
            </button>
            <button
              type="button"
              className="btn-sm"
              aria-expanded={showMeasurements}
              onClick={() => setShowMeasurements(open => !open)}
            >
              Manage measurements
            </button>
            <a className="panel-cta" href="#products">
              Open food catalog →
            </a>
          </div>
          {showLocations && (
            <LocationManager
              locationRevision={locationRevision}
              onLocationsChanged={onLocationsChanged}
              onAttentionChange={setLocationsAttention}
            />
          )}
          {showMeasurements && <MeasurementManager />}
        </CollapsibleSection>

        <CollapsibleSection
          id="settings.saved-lists"
          sectionRef={savedListsSectionRef}
          headingId="settings-saved-lists-heading"
          title="Saved lists & backups"
          icon="list"
          defaultExpanded={false}
          collapsedSummary={savedListsSummary}
          count={savedLists !== null ? savedLists.length : undefined}
          status="Shared household"
        >
          <p className="muted saved-lists-intro">
            Saved lists are reusable food collections shared across your household, with reviewed JSON export and import. They are separate from shopping lists and device appearance settings.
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
        </CollapsibleSection>

        <CollapsibleSection
          id="settings.about"
          headingId="settings-about-heading"
          title="About Pantrybox"
          icon="info"
          defaultExpanded={false}
          collapsedSummary="Grocy connection & local device privacy"
          status="Household companion"
        >
          <p className="muted">
            Pantrybox connects to your household Grocy server for shopping lists, pantry stock, meal plans, and recipes. Appearance themes, custom colors, text size, spacing, and Home layout are saved only on this device and never modify Grocy records or TRMNL displays.
          </p>
        </CollapsibleSection>
      </div>

      <footer>Pantrybox · Powered by Grocy</footer>
    </main>
  )
}
