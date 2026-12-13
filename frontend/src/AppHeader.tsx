import Icon from './Icon'
import type { IconName } from './Icon'
import { usePreferences } from './theme/usePreferences'

const PRIMARY_SECTIONS: { href: string; label: string; icon: IconName }[] = [
  { href: '#', label: 'Home', icon: 'home' },
  { href: '#groceries', label: 'Shopping', icon: 'shopping' },
  { href: '#inventory', label: 'Pantry', icon: 'pantry' },
  { href: '#meals', label: 'Meals', icon: 'meals' },
  { href: '#recipes', label: 'Recipes', icon: 'recipes' },
]

export default function AppHeader({ page, onAdd }: { page: string; onAdd: () => void }) {
  const { preferences } = usePreferences()

  function currentItem(href: string): 'page' | 'location' | undefined {
    if (page === href) return 'page'
    if (href === '#recipes' && page.startsWith('#recipes/')) return 'location'
    if (href === '#inventory' && page === '#products') return 'location'
    return undefined
  }

  return (
    <>
      <a
        className="skip-link"
        href="#main-content"
        onClick={event => {
          event.preventDefault()
          document.querySelector<HTMLElement>('.screen:not([hidden]) main')?.focus()
        }}
      >
        Skip to content
      </a>

      {/* Desktop Persistent Sidebar (>= 1024px) */}
      <aside className="app-sidebar" aria-label="Primary sidebar">
        <div className="sidebar-brand-block">
          <a className="brand" href="#" aria-label="Pantrybox home">
            <span className="brand-mark" aria-hidden="true">
              <Icon name="pantry" />
            </span>
            <span className="brand-copy">
              <span className="brand-name">Pantrybox</span>
              <span className="brand-household">{preferences.householdName}</span>
            </span>
          </a>
        </div>

        <nav className="desktop-navigation" aria-label="Main navigation">
          {PRIMARY_SECTIONS.map(({ href, label, icon }) => {
            const current = currentItem(href)
            return (
              <a key={href} href={href} aria-current={current} className={current ? 'is-current' : undefined}>
                <Icon name={icon} />
                <span>{label}</span>
              </a>
            )
          })}
        </nav>

        <div className="sidebar-footer">
          <button type="button" className="sidebar-add-btn btn-soft" onClick={onAdd}>
            <Icon name="plus" />
            <span>New food</span>
          </button>
          <a
            className={`sidebar-util-link${page === '#products' ? ' is-active' : ''}`}
            href="#products"
            aria-current={page === '#products' ? 'page' : undefined}
          >
            <Icon name="products" />
            <span>Food catalog</span>
          </a>
          <a
            className={`sidebar-util-link${page === '#settings' ? ' is-active' : ''}`}
            href="#settings"
            aria-label="Settings"
            aria-current={page === '#settings' ? 'page' : undefined}
          >
            <Icon name="settings" />
            <span>Settings</span>
          </a>
        </div>
      </aside>

      {/* Mobile & Tablet Top Bar (< 1024px) */}
      <header className="app-header-wrap">
        <div className="app-header">
          <a className="brand" href="#" aria-label="Pantrybox home">
            <span className="brand-mark" aria-hidden="true">
              <Icon name="pantry" />
            </span>
            <span className="brand-copy">
              <span className="brand-name">Pantrybox</span>
              <span className="brand-household">{preferences.householdName}</span>
            </span>
          </a>
          <div className="header-actions">
            <button type="button" className="header-add-btn btn-soft" onClick={onAdd}>
              <Icon name="plus" />
              <span>New food</span>
            </button>
            <a
              className={`settings-link${page === '#settings' ? ' is-active' : ''}`}
              href="#settings"
              aria-label="Settings"
              aria-current={page === '#settings' ? 'page' : undefined}
              title="Settings"
            >
              <Icon name="settings" />
            </a>
          </div>
        </div>
      </header>

      {/* Persistent Mobile & Tablet Bottom Navigation (< 1024px) */}
      <nav className="mobile-navigation" aria-label="Main navigation">
        {PRIMARY_SECTIONS.map(({ href, label, icon }) => {
          const current = currentItem(href)
          return (
            <a key={href} href={href} aria-current={current} className={current ? 'is-current' : undefined}>
              <span className="mobile-nav-pill" aria-hidden="true">
                <Icon name={icon} />
              </span>
              <span className="mobile-nav-label">{label}</span>
            </a>
          )
        })}
      </nav>
    </>
  )
}
