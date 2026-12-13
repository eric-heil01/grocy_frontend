# Pantrybox Consumer Experience Redesign — Progress Log

## Overview

This document tracks the sequential consumer experience redesign and pre-deployment stabilization of Pantrybox (`eric-heil01/grocy_frontend`), transforming the frontend from an inventory-style administrative dashboard into an intuitive, mobile-first household management application while preserving all Grocy backend integrations, API contracts, safety guarantees, draft persistence, and TRMNL independence.

## Milestones

| Milestone | Scope | Status |
| --- | --- | --- |
| **R1 — Audit** | Inspect repository, routes, API contracts, state, tests, and establish plan | Done |
| **R2 — Design system** | Centralized tokens, typography, spacing, reusable UI primitives, `docs/DESIGN_SYSTEM.md` | Done |
| **R3 — Theme engine** | 5 built-in themes (`Everyday`, `Family Planner`, `Cookbook`, `Blush`, `Midnight`), custom theme builder with WCAG 2.2 AA contrast validation & automatic fallbacks, legacy preference migration | Done |
| **R4 — Application shell** | Persistent 5-tab mobile bottom nav (Home, Shopping, Pantry, Meals, Recipes), desktop persistent left sidebar (`>= 1024px`), Home Settings gear, extended FAB pattern, compatibility redirects, safe areas | Done |
| **R5 — Home and Shopping** | Warm household Home overview (greeting, tonight's dinner + readiness/Start cooking, remaining shopping, attention items, upcoming meals) and checklist-first Shopping experience with search, collapsible completed items, safe Undo toast for check-off, and extended FAB | Done |
| **R6 — Pantry and Meals** | Approachable Pantry with storage-location & running-low filter chips, saved-list filter, `QuantityStepper`, consumer cards, food-catalog access, and family-oriented weekly Meal Planner with Today highlighting | Done |
| **R7 — Recipes and Cooking Mode** | Consumer digital cookbook recipe browsing/details and distraction-free kitchen Cooking Mode with interactive step progression while preserving individual inventory consumption confirmation and recipe safety limits | Done |
| **R8 — Settings and remaining workflows** | Categorized consumer Settings (`Appearance`, `Household preferences`, `Pantry preferences & measurements`, `Saved lists & backups`, `About Pantrybox`) and migration of Food Catalog (`Products`), `ProductPicker`, and `ProductCreationDialog` | Done |
| **R9 — Validation and cleanup** | Backend unit tests, frontend unit tests, lint, typecheck, production build, full Playwright desktop/mobile E2E suite, responsive checks (`320px`–`1440px`), theme contrast verification, and visual screenshot inspection | Done |
| **R10A — Pre-deployment stabilization** | Strict custom contrast guarantees (`#808080`, extreme colors, hover & border contrast), restored automatic system appearance switching, native radio-group keyboard accessibility, single-source-of-truth CSS theme tokens, and real-reload browser validation | Done |
| **R10B — Expandable sections & progressive disclosure** | Reusable `CollapsibleSection` component, separately versioned per-device expansion persistence (`pantrybox.sections.v1`), standardized collapsible sections across Settings, Home (built-in + UUID saved-list cards), Shopping, Pantry (mutually exclusive storage groups + multi-batch details), Meals, Recipes, Cooking Mode, and forms/catalog, plus unit & desktop/mobile browser regression coverage | Done |

---

## Completed Work

### R1–R9 — Consumer Redesign
- Established design tokens (`frontend/src/styles/tokens.css`), 28 icons (`frontend/src/Icon.tsx`), reusable UI primitives (`frontend/src/components/ui/`), and `docs/DESIGN_SYSTEM.md`.
- Implemented 5 built-in themes (`everyday`, `family-planner`, `cookbook`, `blush`, `midnight`) and custom theme builder, removing legacy theme stylesheets.
- Built persistent 5-tab mobile bottom navigation (`Home`, `Shopping`, `Pantry`, `Meals`, `Recipes`), persistent desktop left sidebar (`>= 1024px`), Settings gear from Home, compatibility redirects (`#shopping` → `#groceries`, `#pantry` → `#inventory`), and standardized extended FABs (`Add item`, `Add food`, `Plan meal`, `Add recipe`).
- Redesigned Home, Shopping, Pantry, Meals, Recipes, Cooking Mode, Food Catalog, and Settings while preserving all Grocy API contracts, safety confirmations, uncertain-write recovery locks, draft persistence, Saved Lists, Measurements, and TRMNL isolation.

### R10A — Pre-deployment Stabilization
- **Custom theme contrast hardening (`frontend/src/theme/colorContrast.ts`):**
  - Updated `ensureContrast()` to evaluate both light and dark poles and report honestly (`met: boolean`) rather than silently returning a failing fallback.
  - Added polarity and mid-tone adjustment for incompatible card surfaces and backgrounds (including `#808080` medium gray and conflicting light/dark combinations) before deriving text and borders, emitting clear consumer warnings whenever adjustments are applied.
  - Enforced WCAG 2.2 AA contrast across all generated tokens: `>= 4.5:1` for `--ink`, `--ink-muted`, `--accent-soft-ink`, and `--accent-ink` on both `--accent` and `--accent-hover`; `>= 3.0:1` for `--accent`/`--accent-hover` on surfaces, `--border-strong` (WCAG 1.4.11), and `--focus-ring`.
- **Automatic system appearance restored (`preferences.ts`, `PreferencesContext.tsx`, `usePreferences.ts`, `index.html`, `Settings.tsx`):**
  - Added `Theme mode` toggle (`Fixed theme` vs `Match device (Auto)`) with configurable `Light mode theme` (default `Everyday`) and `Dark mode theme` (default `Midnight`), supporting `Custom theme` in either slot.
  - Restored `resolveEffectiveTheme()` and `resolveEffectiveAppearance()` so `appearance: "system"` responds live to OS `(prefers-color-scheme: dark)` changes without a page reload and prevents flash via the updated pre-paint boot script in `frontend/index.html`.
  - Migrated v1 `appearance: "system"` preferences cleanly (preserving preferred light themes such as `graphite-copper` → `cookbook` alongside household name, dashboard layout, saved-list sections, text size, spacing, and start screen).
  - Decoupled `savePreferences` from `systemDark` changes in `PreferencesContext.tsx` so OS switches do not needlessly rewrite `localStorage`.
- **Theme selection accessibility (`Settings.tsx`, `Settings.css`):**
  - Replaced `<button role="radio">` cards with native `<input type="radio" name="pantrybox-theme">` inputs inside `<fieldset>` / `<legend>`, providing full browser-native single-Tab stop, Arrow-key selection with wrap-around, screen-reader state announcements, and `3px` `:focus-visible` card outlines.
- **Single-source-of-truth theme definitions (`themes.ts`, `styles/themes/*.css`):**
  - Eliminated duplicated JS `swatches` from `themes.ts` (resolving the prior Family Planner `#7564A5` vs `#6A589C` drift).
  - Exposed `[data-theme-preview="<id>"]` alongside `:root[data-theme="<id>"]` in all 5 built-in CSS theme files so Settings preview swatches render directly from actual applied CSS tokens.
  - Deepened `--border-strong` across all 5 built-in themes so form controls and secondary button borders meet WCAG 1.4.11 (`>= 3.0:1`).
- **Strengthened unit & browser validation (`preferences.test.mjs`, `redesign-experience.spec.ts`):**
  - Validated parsed built-in CSS files directly (not preview swatches) and added deterministic contrast tests for `#808080`, mid-light gray, extreme white/black, polarity conflicts, and low-contrast accents.
  - Removed `addInitScript` interference from persistence tests and verified real `page.reload()` persistence for built-in themes, custom themes, automatic system switching, v1 system migration, live `emulateMedia` changes without reload, radio-group Arrow/Tab keyboard navigation, and computed browser CSS contrast across all built-in and custom edge-case themes.

### R10B — Expandable Sections and Progressive Disclosure
- **Reusable `CollapsibleSection` primitive (`frontend/src/components/ui/CollapsibleSection.tsx`, `frontend/src/styles/ui.css`):**
  - Supports title, optional icon, subtitle, collapsed summary, item count, status indicator, stable section ID, controlled/uncontrolled expansion, `forceExpanded` override (for active search matches or error alerts without clobbering saved preferences), multi-expand, `panel` / `subtle` / `inline` variants, and `default` / `featured` / `alert` header tones.
  - Uses WAI-ARIA disclosure/accordion semantics: semantic heading (`h2`–`h4`) containing a full-width `<button type="button" aria-expanded aria-controls>` outside a sibling `<div role="region" hidden={!isExpanded}>`. Keeps children mounted under `hidden` so collapsing never discards local form drafts, removes hidden descendants from tab order, restores focus to the trigger if collapsed programmatically while focused inside, auto-expands on HTML5 `onInvalidCapture`, preserves `>= 48px` touch targets, and gates chevron/hover animations behind `@media (prefers-reduced-motion: no-preference)`.
- **Separately versioned per-device persistence (`frontend/src/theme/sectionExpansion.ts`, `PreferencesContext.tsx`, `usePreferences.ts`):**
  - Persists expansion state locally in `localStorage` under `pantrybox.sections.v1` (schema version `1`, bounded at 200 entries, boolean values only, canonical lowercase UUID normalization for `home.saved-list:<uuid>`).
  - Safely recovers from corrupted JSON, unknown schema versions, invalid keys, and storage quota/private-mode errors without touching Grocy records, shared household data, or TRMNL configuration.
  - Resetting defaults in Settings clears persisted section states cleanly back to defaults.
- **Screen-by-screen progressive disclosure rollout:**
  - **Settings (`Settings.tsx`):** All 5 major categories (`Appearance`, `Household preferences`, `Pantry preferences & measurements`, `Saved lists & backups`, `About Pantrybox`) default to collapsed on first visit with live configuration summaries, contextual auto-expand (`Create a saved list`), and forced visibility on over-limit errors.
  - **Home (`App.tsx`, `SavedListDashboardSection.tsx`):** All built-in sections (`Dinner tonight`, `Shopping list`, `Needs attention in your pantry`, `Upcoming meals`, `Quick actions`) and dynamic UUID saved-list sections default to expanded, persist independently across reloads, remain strictly distinct from hiding/removing dashboard sections, and keep error/deleted notices visible.
  - **Shopping (`Groceries.tsx`):** Standardized `Still needed` / `Pantry foods` / `Quick notes` (expanded by default) and `Checked off` (collapsed by default) using `CollapsibleSection`; checking off an item expands `Checked off` to expose `Put away →`; active search automatically reveals matches inside collapsed groups; primary `Add an item` form and extended `Add item` FAB remain accessible at all times.
  - **Pantry (`Inventory.tsx`):** Groups stocked products into mutually exclusive storage-location sections (placing multi-location foods under `Multiple locations` to prevent duplicate inventory entries), wraps saved-list views cleanly, and offers inline collapsible `Batch details` on multi-batch cards while keeping food names, totals, badges, and primary actions visible; active search/filters auto-reveal collapsed groups.
  - **Meals (`Meals.tsx`):** Individual days are independently expandable (`Today` expanded by default, other days collapsed with meal summaries); contextual create/edit/handoff/save-move/return flows auto-expand the relevant day; removal confirmations and note validation issues stay visible; collapsing preserves unfinished drafts.
  - **Recipes, Cooking Mode, Food Catalog & remaining workflows (`Recipes.tsx`, `CookingMode.tsx`, `RecipeEditor.tsx`, `EditRecipe.tsx`, `ProductForm.tsx`, `ProductSavedLists.tsx`, `ShoppingQueue.tsx`):** Converted recipe `Ingredients`/`Instructions` and Cooking Mode `Ingredients` (never hiding active cooking instructions or safety confirmations; auto-expanding on validation/read errors or Pantry return focus); consolidated `<details>` ("More options") in `RecipeEditor`, `EditRecipe`, and `ProductForm`; made `ProductSavedLists` and `ShoppingQueue` manual-review lists expandable without wrapping individual ordinary controls.

---

## Remaining Work

None for the redesign, R10A stabilization, and R10B expandable-sections scope.

---

## Validation Results

All automated checks below ran against the local test suite and in-memory mock FastAPI Grocy preview server (no live Grocy instance or TRMNL webhook was touched):

| Check | Command | Result |
| --- | --- | --- |
| **Frontend unit & CSS contrast tests** | `cd frontend; npm test` | **77 passed**, 0 failed (includes 5 new `section-expansion.test.mjs` suites) |
| **Frontend lint** | `cd frontend; npm run lint` | **0 errors** (10 pre-existing `set-state-in-effect` warnings; 0 new warnings) |
| **Frontend typecheck** | `cd frontend; npm run typecheck` | **Passed** (`tsc -b`) |
| **Frontend production build** | `cd frontend; npm run build` | **Passed** (`dist/assets/index-*.css` 74.25 kB, `index-*.js` 546.10 kB) |
| **Full Playwright E2E suite (desktop + mobile Chromium)** | `cd frontend; npx playwright test --reporter=list` | **290 passed**, 0 failed (6.4m; includes 14 new desktop/mobile tests in `expandable-sections.spec.ts`) |
| **Backend unit tests** *(last run after R9; backend untouched in R10A/R10B)* | `cd backend; .venv/Scripts/python -m unittest discover -s tests -v` | **213 passed**, 0 failed |

---

## Decisions and Deviations

1. **Navigation routes & compatibility redirects:** Preserved all canonical hash routes (`#`, `#groceries`, `#inventory`, `#meals`, `#recipes`, `#products`, `#settings`) and added redirects from `#shopping` → `#groceries` and `#pantry` → `#inventory`.
2. **Global `New food` vs Pantry `Add food` FAB:** Kept the header/sidebar quick-create action labeled `New food` (catalog definition) to distinguish it from Pantry's extended `Add food` FAB (recording purchased stock).
3. **No fabricated data:** Shopping groups by real status and `Pantry foods` vs `Quick notes`; Recipes use neutral icon placeholders because existing backend contracts do not expose grocery categories or recipe media.
4. **Deferred polish:** Bottom sheet adoption for secondary mobile forms and additional interaction refinements remain intentionally deferred per R10A scope.

---

## Remaining Limitations

- **Live Grocy integration testing:** All E2E browser validation ran against the local mock FastAPI preview server; a read-only smoke test against a live/staging Grocy server should be performed prior to production rollout.
- **Pre-existing lint warnings:** 10 pre-existing `react(set-state-in-effect)` warnings remain in unchanged hooks (0 lint errors).
- **Bundle chunk size warning:** Vite reports the single minified JS chunk is `546.1 kB` (`151.7 kB` gzip); route-level lazy loading is an optional future optimization.
- **Per-device expansion scope:** Section expansion states (`pantrybox.sections.v1`) are intentionally local per browser/device (capped at 200 entries) and do not sync across devices; Meals day keys (`meals.day.<YYYY-MM-DD>`) naturally rotate out via the bounded cap as weeks pass.
- **Deferred features:** Bottom-sheet adoption across quick-add/edit flows, Grocy product-group aisle grouping, and recipe photography remain deferred beyond R10B.

---

## Next Steps for Deployment

1. Review and commit the R10B expandable-sections changes.
2. Perform a non-destructive read-only smoke test against a staging or household Grocy instance (verifying live data rendering, expandable section persistence, fixed/auto theme switching, and reload persistence).
3. Deploy using the repository's standard Docker Compose / frontend build workflow when authorized.
