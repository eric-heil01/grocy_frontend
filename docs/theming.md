# Theming & Open-Source Customization Guide

Pantrybox (`grocy_frontend`) is built around a layered **semantic CSS design-token architecture** so households and open-source contributors can customize its appearance without modifying React components or touching Grocy records.

## Built-in Themes

| Theme ID | Name | Default Appearance | Notes |
| --- | --- | --- | --- |
| `slate-cobalt` | **Slate & Cobalt** | Light (pairs automatically with Midnight Pantry in Dark/System mode) | Default theme: cool light-slate canvas, pure white bordered panels, cobalt primary actions, restrained amber warnings. |
| `graphite-copper` | **Graphite & Copper** | Light (includes dark graphite + copper counterpart) | Neutral cool-gray canvas, near-black borders, burnt-orange copper primary accents. |
| `midnight-pantry` | **Midnight Pantry** | Dark | Dedicated layered dark charcoal theme with bright sky-blue (`#38bdf8`) and coral-amber (`#fb923c`) accents. |

## Where Preferences Are Stored

- **Browser-local preferences** (`localStorage` key `pantrybox.preferences.v1`): stores theme selection, light/dark/system appearance, text size (`standard`, `large`, `larger`), spacing density (`comfortable`, `compact`), preferred landing screen, household display name, and dashboard section visibility/order.
- **Grocy isolation guarantee:** Frontend preferences are **never** written to Grocy userfields, Grocy user settings, or Grocy database records. Resetting or clearing browser storage safely falls back to `DEFAULT_PREFERENCES`.

## How to Add a Custom Theme (3 Steps)

You do **not** need to edit any screen component (`App.tsx`, `Groceries.tsx`, `Inventory.tsx`, `Meals.tsx`, `Products.tsx`, or `Settings.tsx`).

### Step 1 — Create a Theme Token Stylesheet

Create `frontend/src/styles/themes/<your-theme>.css` defining the semantic custom properties under `:root[data-theme="<your-theme>"]` (and an optional `[data-appearance="dark"]` block):

```css
:root[data-theme="ocean-steel"] {
  /* Surfaces & ink */
  --bg-canvas: #eef2f6;
  --bg-surface: #ffffff;
  --bg-bar: #dfe7ef;
  --bg-subtle: #f7f9fc;
  --ink: #0f172a;
  --ink-muted: #475569;
  --ink-inverse: #ffffff;

  /* Structural borders */
  --border-strong: #1e293b;
  --border-soft: #cbd5e1;

  /* Brand & primary actions */
  --accent: #0f766e;
  --accent-hover: #115e59;
  --accent-ink: #ffffff;
  --accent-soft: #f0fdfa;
  --accent-soft-border: #5eead4;

  /* Header & featured bars */
  --brand-bg: #0f172a;
  --brand-ink: #ffffff;
  --nav-active-bg: #0f172a;
  --nav-active-ink: #ffffff;
  --nav-active-accent: transparent;
  --bar-featured-bg: #0f766e;
  --bar-featured-ink: #ffffff;
  --bar-alert-bg: #c2410c;
  --bar-alert-ink: #ffffff;

  /* Storage & semantic status tokens */
  --loc-cold: #0369a1;
  --loc-cold-bg: #f0f9ff;
  --loc-dry: #334155;
  --loc-dry-bg: #f1f5f9;
  --status-ok: #15803d;
  --status-ok-bg: #f0fdf4;
  --status-ok-ink: #ffffff;
  --status-warn: #c2410c;
  --status-warn-bg: #fff7ed;
  --status-danger: #b91c1c;
  --status-danger-bg: #fef2f2;

  /* Accessibility & shape */
  --focus-ring: #d97706;
  --backdrop: rgba(15, 23, 42, 0.62);
  --radius-md: 4px;
}
```

### Step 2 — Import the Stylesheet and Register Metadata

1. Import your CSS file in `frontend/src/index.css`.
2. Add your theme ID to `ThemeId` and append its metadata entry to `THEMES` in `frontend/src/theme/themes.ts`.
3. Add your theme ID to the zero-flash startup list in `frontend/index.html`.

### Step 3 — Verify Accessibility & Responsiveness

Every contributed theme must meet **WCAG 2.2 AA** before merging:
- **Contrast:** ≥ `4.5:1` for body text (`--ink` and `--ink-muted` on `--bg-surface`, `--bg-canvas`, `--bg-subtle`) and primary buttons (`--accent-ink` on `--accent`).
- **Focus indicator:** `--focus-ring` must have ≥ `3:1` contrast against both `--bg-canvas` and `--bg-surface`.
- **Non-color redundancy:** Never rely on color alone to distinguish active tabs, running-low items, or storage locations.
- **Automated checks:** Run `npm test`, `npm run lint`, `npm run typecheck`, `npm run build`, and `npm run test:browser` from `frontend/`.
