import Icon from './Icon'
import type { IconName } from './Icon'
import { usePreferences } from './theme/usePreferences'

export default function AppHeader({ page, onAdd }: { page: string; onAdd: () => void }) {
  const { preferences } = usePreferences()
  const sections: { href: string; label: string; icon: IconName }[] = [
    { href: '#', label: 'Home', icon: 'home' },
    { href: '#groceries', label: 'Groceries', icon: 'groceries' },
    { href: '#inventory', label: 'Inventory', icon: 'inventory' },
    { href: '#meals', label: 'Meals', icon: 'meals' },
    { href: '#products', label: 'Products', icon: 'products' },
  ]
  function currentItem(href: string) {
    if (page === href) return 'page'
    if (href === '#meals' && (page === '#recipes' || page.startsWith('#recipes/'))) return 'location'
  }
  const desktopLinks = sections.map(({ href, label }) => (
    <a key={href} href={href} aria-current={currentItem(href)}>
      <span>{label}</span>
    </a>
  ))
  const mobileLinks = sections.map(({ href, label, icon }) => (
    <a key={href} href={href} aria-current={currentItem(href)}>
      <Icon name={icon} />
      <span>{label}</span>
    </a>
  ))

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
      <header className="app-header-wrap">
        <div className="app-header">
          <a className="brand" href="#" aria-label="Pantrybox home">
            <span className="brand-stamp">PANTRYBOX</span>
            <span className="brand-meta">{preferences.householdName} // GROCY</span>
          </a>
          <nav className="desktop-navigation" aria-label="Main navigation">
            {desktopLinks}
          </nav>
          <div className="header-actions">
            <a
              className={`settings-link${page === '#settings' ? ' is-active' : ''}`}
              href="#settings"
              aria-label="Settings"
              aria-current={page === '#settings' ? 'page' : undefined}
              title="Appearance & Settings"
            >
              <Icon name="settings" />
            </a>
            <button type="button" className="header-add-btn" onClick={onAdd}>
              <Icon name="plus" />
              <span>Add product</span>
            </button>
          </div>
        </div>
      </header>
      <nav className="mobile-navigation" aria-label="Main navigation">
        {mobileLinks}
      </nav>
    </>
  )
}
