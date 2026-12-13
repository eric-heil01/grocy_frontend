import { useState } from 'react'
import MeasurementManager from './MeasurementManager'
import SavedListManager from './SavedListManager'
import { THEMES } from './theme/themes'
import { isBuiltInDashboardSectionId } from './theme/preferences'
import type { AppearanceMode, BuiltInDashboardSectionId, Density, LandingRoute, TextSize } from './theme/preferences'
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
  const {
    preferences,
    effectiveAppearance,
    updatePreferences,
    moveDashboardSection,
    toggleDashboardSection,
    resetPreferences,
  } = usePreferences()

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
            <span>LEVEL 2 CUSTOMIZATION</span>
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

            <p className="mono-meta settings-sublabel">Dashboard sections (reorder or hide)</p>
            <ul className="dash-section-list">
              {preferences.dashboardSections
                .filter(section => isBuiltInDashboardSectionId(section.id))
                .map((section, index, builtInList) => {
                  const meta = SECTION_META[section.id as BuiltInDashboardSectionId]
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
                          disabled={index === builtInList.length - 1}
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
                })}
            </ul>

            <aside className="scope-callout" aria-label="Preference storage notice">
              <strong>Grocy-safe storage:</strong> Theme, appearance mode, text size, spacing density, landing screen,
              household name, and dashboard layout are stored locally in this browser.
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
        <section className="panel" aria-labelledby="settings-saved-lists-heading">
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
