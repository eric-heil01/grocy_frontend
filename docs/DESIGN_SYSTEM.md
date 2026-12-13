# Pantrybox Design System

`docs/DESIGN_SYSTEM.md` is the authoritative UI, theming, interaction, and accessibility standard for all Pantrybox frontend development.

## 1. Design Philosophy

Pantrybox is a mobile-first household organizer for busy parents, everyday shoppers, and nontechnical consumers. Every screen follows ten principles:

1. **Familiarity over originality** — standard mobile patterns (bottom tab bar, extended FAB, checklist rows, cards, bottom sheets).
2. **Mobile-first & one-handed usability** — comfortable thumb-zone controls and ≥ `48 × 48px` primary touch targets.
3. **Minimal cognitive load** — calm visual hierarchy, clear section headings, soft elevation, generous whitespace.
4. **Everyday household terminology** — Home, Shopping, Pantry, Meals, Recipes, Running low, Measurement, Where it's stored.
5. **Progressive disclosure** — advanced options (food catalog details, purchase conversions, measurements, saved-list JSON portability) live behind clear links and expandable sections.
6. **Consistent interactions** — identical search fields, quantity steppers, confirmations, loading/empty/error states, and back links across screens.
7. **Accessibility by default** — WCAG 2.2 AA contrast, keyboard navigation, visible focus rings, screen-reader labels, reduced-motion support, and text scaling.
8. **Draft preservation** — nested contextual workflows (e.g., creating a missing food while adding to Shopping or editing a Recipe) preserve unfinished inputs.
9. **Discoverable primary actions** — extended FABs with icon + text label on screens with a clear primary creation action.
10. **Real data only** — never display fabricated prep times, inventory counts, servings, or decorative stock photos presented as household data.

---

## 2. Semantic Design Tokens

All visual tokens live in `frontend/src/styles/tokens.css`. **Never hardcode theme-specific hex values inside screen components or feature stylesheets.**

### Color Tokens
- **Surfaces:** `--bg-canvas`, `--bg-surface`, `--bg-surface-elevated`, `--bg-subtle`, `--bg-bar`
- **Text:** `--ink`, `--ink-muted`, `--ink-inverse`
- **Borders:** `--border-soft`, `--border-strong`
- **Brand / Interactive:** `--accent`, `--accent-hover`, `--accent-ink`, `--accent-soft`, `--accent-soft-ink`, `--accent-soft-border`
- **Navigation:** `--nav-bg`, `--nav-active-bg`, `--nav-active-ink`, `--nav-active-accent`
- **Semantic Status:** `--status-ok` / `-bg` / `-border`, `--status-warn` / `-bg` / `-border`, `--status-danger` / `-bg` / `-border`, `--status-info` / `-bg` / `-border`
- **Storage Indicators:** `--loc-cold` / `-bg`, `--loc-dry` / `-bg`
- **Interactive States:** `--focus-ring`, `--disabled-bg`, `--disabled-ink`, `--backdrop`

### Typography Scale
- Font stack: `--font-sans` (system sans-serif) with `font-variant-numeric: tabular-nums` for quantities (`.mono-qty`).
- Scale: `--text-xs` (`0.75rem`), `--text-sm` (`0.875rem`), `--text-base` (`1rem`), `--text-lg` (`1.125rem`), `--text-xl` (`1.35rem`), `--text-2xl` (`1.65rem`), `--text-3xl` (`2rem`).
- Sentence-case headings (`h1`, `h2`, `h3`) for warmth and legibility; uppercase reserved only for subtle micro-labels (`.mono-meta`).
- User text scaling via `html[data-text-size="standard" | "large" | "larger"]` (`16px` / `18px` / `20px` root font-size).

### Spacing, Radii, Shadows & Touch Targets
- **Spacing:** 4px base scale (`--space-1` through `--space-10`), density-adjusted panel/row padding (`--pad-panel`, `--pad-row`, `--gap-grid`) via `html[data-density="comfortable" | "compact"]`.
- **Border Radii:** `--radius-xs` (`6px`), `--radius-sm` (`8px`), `--radius-md` (`12px`), `--radius-lg` (`16px`), `--radius-xl` (`22px`), `--radius-pill` (`999px`).
- **Shadows:** `--shadow-xs`, `--shadow-sm`, `--shadow-md`, `--shadow-lg`, `--shadow-fab`.
- **Touch Targets:** `--touch-min: 48px`, `--control-h: 48px`, `--control-h-sm: 40px`.

---

## 3. Theme Engine & Customization

Pantrybox provides five built-in themes, automatic system appearance switching, and user-created custom themes stored per device in `localStorage` (`pantrybox.preferences.v1`). Theme selection never touches Grocy data or TRMNL rendering.

| Theme ID | Display Name | Background | Surface | Primary | Text | Accent Tint |
| --- | --- | --- | --- | --- | --- | --- |
| `everyday` *(default)* | Everyday | `#F5F7FA` | `#FFFFFF` | `#315C95` | `#26374D` | `#DCE8F6` |
| `family-planner` | Family Planner | `#F5F2FA` | `#FFFFFF` | `#6A589C` | `#3C344A` | `#E8DFF6` |
| `cookbook` | Cookbook | `#FAF6F2` | `#FFFFFF` | `#A24E34` | `#37332F` | `#F2DCD0` |
| `blush` | Blush | `#FFF3F7` | `#FFFFFF` | `#B43E72` | `#482838` | `#F8D8E7` |
| `midnight` | Midnight | `#141922` | `#222A36` | `#90B9F4` | `#EDF2F9` | `#33445C` |

### Fixed & Automatic System Appearance
- **Fixed theme:** Users choose a single theme using a native `<fieldset>` + `<input type="radio">` group supporting single-Tab focus entry and Arrow-key selection.
- **Match device (Auto):** Follows `prefers-color-scheme` live without page reloads, switching between configurable **Light mode** (default: `Everyday`) and **Dark mode** (default: `Midnight`) themes (including `Custom theme`).
- Legacy v1 theme IDs (`slate-cobalt`, `graphite-copper`, `midnight-pantry`) and v1 `appearance: "system"` / `"dark"` preferences migrate cleanly while preserving all other device preferences.

### Custom Themes
- Users pick custom **Primary/Accent**, **Background**, and **Surface** colors in **Settings → Appearance**.
- The theme engine (`frontend/src/theme/colorContrast.ts`) evaluates both light and dark poles and validates all generated combinations:
  - Adjusts mid-tone or polarity-conflicting surfaces/backgrounds (such as `#808080`) before deriving text and borders so no failing fallback is ever returned silently.
  - Enforces WCAG 2.2 AA contrast (`>= 4.5:1` for normal/muted text and button labels on both normal and hover states; `>= 3:1` for `--border-strong`, accent surfaces, and `--focus-ring`).
  - Displays clear inline notices whenever user-selected colors are adjusted for readability.

### Adding a New Built-in Theme
1. Add the theme token stylesheet in `frontend/src/styles/themes/<id>.css` targeting both `:root[data-theme="<id>"]` and `[data-theme-preview="<id>"]` so Settings previews use the exact applied CSS tokens with zero color duplication.
2. Import it in `frontend/src/index.css`.
3. Register its metadata (`id`, `name`, `description`, `modeBadge`, `defaultDark`, `themeColor`) in `frontend/src/theme/themes.ts` and add its ID to the zero-flash boot script in `frontend/index.html`.
No screen component modifications are required.

---

## 4. Reusable Components (`frontend/src/components/ui/`)

| Component | Purpose | Usage Notes |
| --- | --- | --- |
| `Badge` | Status & storage pills (`neutral`, `accent`, `ok`, `warn`, `danger`, `cold`, `dry`) | Pair with descriptive text and optional icon; never use color alone. |
| `BottomSheet` | Short mobile tasks (quick add, quick edit, quantity/filter selections) | Renders as a bottom sheet on `< 768px` and centered modal on desktop using native `<dialog>` with backdrop, Escape close, focus restoration, and safe-area padding. |
| `CollapsibleSection` | Standardized expandable / collapsible section (`panel`, `subtle`, `inline` variants; `default`, `featured`, `alert` tones) | Semantic heading + full-width `<button aria-expanded aria-controls>` outside a `role="region"` content container; supports icon, count, status, collapsed summary, multi-expand, `forceExpanded` for search/errors, and optional per-device persistence (`pantrybox.sections.v1`). |
| `ConfirmDialog` | Consequential / destructive confirmations | Use for permanent removals; never add confirmation to harmless reversible actions. |
| `Fab` | Extended Floating Action Button (`icon` + visible label) | Positioned bottom-right above mobile bottom nav; omit on screens without a clear primary action. |
| `QuantityStepper` | `48 × 48px` `-` / `+` steppers paired with direct decimal input | Always preserve direct keyboard numeric entry alongside stepper buttons. |
| `SearchField` | Standardized search input with icon and clear button | Provide a clear `<label>` (visible or `hideLabel` for compact bars). |
| `LoadingState`, `EmptyState`, `ErrorState` | Consistent screen feedback | `LoadingState` uses `role="status"`, `ErrorState` uses `role="alert"` and retry action. |
| `Toast` | Non-blocking status & safe Undo notifications | Offer `onUndo` **only** when the action can be safely reversed without side effects (e.g., checking/unchecking a shopping item). |

### Expandable Sections & Progressive Disclosure (`CollapsibleSection`)
- **Structure & ARIA:** Wrap a full-width `<button type="button" aria-expanded aria-controls>` inside a semantic heading (`h2`–`h4`) paired with a sibling `<div role="region" hidden={!isExpanded}>`. Keeping the toggle outside `role="region"` keeps region content clean for assistive technologies and read-only assertions while native `hidden` removes collapsed descendants from tab order without unmounting or discarding drafts.
- **Defaults by context:**
  - **Settings:** All 5 top-level categories default to **collapsed** on first visit and display concise configuration summaries in their headers.
  - **Home:** All built-in and dynamic UUID saved-list sections default to **expanded**; collapsing is strictly separate from hiding or removing a dashboard section.
  - **Shopping:** Unpurchased item groups default to **expanded**; `Checked off` defaults to **collapsed**.
  - **Pantry:** Mutually exclusive storage-location groups (preventing duplicate inventory entries when a product spans multiple locations) and saved-list groups default to **expanded**; multi-batch cards offer inline batch disclosure without hiding food names, quantities, status badges, or primary actions.
  - **Meals:** Today defaults to **expanded**; other days default to **collapsed** with planned meal summaries. Contextual create/edit/move/return flows auto-expand the target day.
  - **Recipes & Cooking Mode:** Essential recipe sections default to **expanded**. In Cooking Mode, active preparation instructions and safety confirmations are never hidden; `Ingredients` is independently collapsible and auto-expands for validation/read errors or Pantry return focus.
- **Safety & Discoverability:** Multiple sections may stay expanded simultaneously. Active search matches (`forceExpanded`), constraint/form validation errors (`onInvalidCapture` / error auto-expand), and contextual workflows automatically reveal their containing sections. Collapsing never discards unfinished drafts.
- **Persistence:** Uncontrolled expansion states persist per device in `localStorage` under the separately versioned key `pantrybox.sections.v1` (bounded, sanitized, canonical lowercase UUIDs for `home.saved-list:<uuid>`). Invalid, corrupted, or unknown-version payloads fall back cleanly without modifying Grocy or TRMNL.
- **Touch targets & Motion:** Panel headers maintain `>= 48px` touch height; chevron rotation and background transitions are gated behind `@media (prefers-reduced-motion: no-preference)`.

---

## 5. Navigation & Responsive Breakpoints

- **Primary destinations (5):** `Home` (`#`), `Shopping` (`#groceries`), `Pantry` (`#inventory`), `Meals` (`#meals`), `Recipes` (`#recipes`).
- **Settings (`#settings`):** Accessed via a recognizable gear icon on Home (and always available in the desktop sidebar).
- **Food catalog (`#products`):** Preserved deep link, accessible from Pantry and Settings.
- **Compatibility redirects:** `#shopping` → `#groceries`, `#pantry` → `#inventory`.
- **Breakpoints:**
  - `< 768px` (mobile: tested at `320px`, `375px`, `390px`): single-column cards, persistent bottom tab bar (`68px + env(safe-area-inset-bottom)`), bottom sheets, extended FAB above nav.
  - `768px – 1023px` (tablet: tested at `768px`): responsive two-column grids where appropriate, persistent bottom tab bar.
  - `>= 1024px` (desktop: tested at `1024px`, `1280px`, `1440px`): persistent left navigation sidebar (`248px`), multi-column layouts, modal sheets.

---

## 6. Accessibility Requirements

- **Contrast:** WCAG 2.2 AA (`>= 4.5:1` normal text and primary buttons, `>= 3:1` UI components and focus indicators) across all 5 built-in themes and custom themes.
- **Keyboard & Focus:** Skip-to-content link, visible `3px` `--focus-ring` on `:focus-visible`, focus management on route return and dialog open/close, no gesture-only actions.
- **Motion:** All animations and transitions gated behind `@media (prefers-reduced-motion: no-preference)`.
- **Safe Areas & Overflow:** `viewport-fit=cover` with `env(safe-area-inset-*)` padding; zero horizontal overflow across `320px`–`1440px` even at `Larger` text size.
