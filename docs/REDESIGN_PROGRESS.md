# Pantrybox Consumer Experience Redesign — Progress Log

## Overview

This document tracks the sequential consumer experience redesign of Pantrybox (`eric-heil01/grocy_frontend`), transforming the frontend from an inventory-style dashboard ("Concept B" heavy-bordered administrative aesthetic) into an approachable, mobile-first household management application while preserving all Grocy backend integrations, safety guarantees, draft persistence, and TRMNL independence.

## Milestones

| Milestone | Scope | Status |
| --- | --- | --- |
| **R1 — Audit** | Inspect repository, routes, API contracts, state, tests, and establish plan | Done |
| **R2 — Design system** | Centralized tokens, typography, spacing, reusable UI primitives, `docs/DESIGN_SYSTEM.md` | In progress |
| **R3 — Theme engine** | 5 built-in themes (`Everyday`, `Family Planner`, `Cookbook`, `Blush`, `Midnight`), custom theme builder with WCAG contrast validation/fallbacks, legacy preference migration | Pending |
| **R4 — Application shell** | Persistent 5-tab mobile bottom nav (Home, Shopping, Pantry, Meals, Recipes), desktop persistent sidebar, Home Settings gear, extended FAB pattern, compatibility redirects, safe areas | Pending |
| **R5 — Home and Shopping** | Warm household Home overview (greeting, tonight's dinner + readiness/Start cooking, remaining shopping, attention items, upcoming meals) and checklist-first Shopping experience with search, collapsible completed items, Undo for check-off, and quick-add sheet | Pending |
| **R6 — Pantry and Meals** | Approachable Pantry with location/saved-list filters, quantity steppers, card layout, food-catalog access, and family-oriented weekly Meal Planner | Pending |
| **R7 — Recipes and Cooking Mode** | Consumer cookbook recipe browsing/details and distraction-free kitchen Cooking Mode preserving individual inventory consumption confirmation and recipe safety limits | Pending |
| **R8 — Settings and remaining workflows** | Categorized consumer Settings (Appearance, Household preferences, Pantry & food setup, About Pantrybox) and migration of remaining forms/dialogs/managers | Pending |
| **R9 — Validation and cleanup** | Unit tests, lint, typecheck, production build, full Playwright desktop/mobile E2E suite, responsive checks (`320px`–`1440px`), theme contrast verification, screenshot inspection | Pending |

---

## R1 — Audit Summary

### Repository & Architecture
- **Frontend stack:** React 19.3, TypeScript 7.0, Vite 8.3, `oxlint`, Node built-in test runner (`npm test`), Playwright Chromium E2E (`npm run test:browser`), zero external UI component dependencies.
- **Routing & draft preservation:** Custom hash router in `frontend/src/App.tsx` keeping visited `.screen` containers mounted with `hidden` so unfinished forms survive route switching, paired with `useSessionDraft` (`sessionStorage`) for tab refresh recovery and `useUnsavedChanges` (`beforeunload`).
- **Backend & API contracts (`backend/app/*`):** FastAPI service proxying Grocy with strict Pydantic validation + minimal SQLite DB (`pantrybox.db`) for shared Saved Lists. No backend changes are needed; all existing API routes and contracts remain intact.
- **TRMNL isolation:** `trmnl/` and `backend/app/trmnl_projection.py` are completely independent of frontend CSS/themes/local preferences.
- **Working tree:** Clean on `main` at audit start.

### Existing Functionality That Must Survive
1. **Home (`#`):** Household name, household-timezone date, Dinner tonight, Shopping list count & preview, Upcoming 7-day dinners, Running-low restock alerts with `Add to groceries` handoff, Quick actions, customizable Saved List dashboard sections (`saved-list:<uuid>` with `all`/`attention` modes and error/deleted/unavailable states), availability notices, manual refresh.
2. **Shopping (`#groceries`):** Multi-list switching, Add item (existing food via `ProductPicker` + `StockMeasurementInput`, or free-text quick note), per-list session draft preservation, check-off/uncheck without silent stock mutation, inline edit (quantity + note) and confirmed removal, optional draft-safe `Put away` handoff into Pantry, incoming handoffs with draft-conflict prompt, uncertain-write recovery lock.
3. **Pantry (`#inventory`) & Food Catalog (`#products`):** Browse stocked items with locations, batches, expiry/package dates, opened state, running-low badges; Saved-list filter (with out-of-stock/unavailable-stock reconciliation in `stockStatus.ts`); `I bought some` and `I used some` with batch selection, review-and-confirm step, `StockMeasurementInput`, contextual product creation, `Add to groceries` handoff, cooking return handoffs, uncertain-write recovery lock; full Food Catalog (`#products`) with edit food, purchase measurement setup, and saved-list membership management.
4. **Meals (`#meals`):** 7-day week navigation in `HOUSEHOLD_TIMEZONE`, multiple meals per day (recipe dinners, dinner notes, read-only Grocy entries), add/edit/reschedule/confirmed removal, recipe search, `Check ingredients` and `Start cooking` handoffs from saved dinners and unfinished drafts, incoming `Plan for dinner` conflict choices, stacked draft preservation, uncertain-write recovery.
5. **Recipes (`#recipes`, `#recipes/new`, `#recipes/:id`, `#recipes/:id/edit`, `#recipes/:id/ingredients`, `#recipes/:id/shop/:token`, `#recipes/:id/cook...`):** Searchable library, recipe detail view (with ingredient-free recipe support), full recipe creation (`RecipeEditor`) and reviewed editing (`EditRecipe`) with contextual product creation preserving unfinished inputs and recovery tickets, `IngredientReview`, reviewed `ShoppingQueue` with per-item Add and uncertain-write comparison, `CookingMode` with scaled servings, local preparation checklist, and per-ingredient `Record use in inventory` handoff (no whole-recipe deletion or whole-recipe auto-consumption).
6. **Settings (`#settings`):** Local device preferences (`pantrybox.preferences.v1`), household display name, landing screen, dashboard section visibility/order/saved-list sections, shared Household Measurements (`MeasurementManager`), shared Saved Lists (`SavedListManager` + `SavedListPortability` JSON export/import).

### Baseline Validation (Pre-Redesign)
- `npm test`: Passed
- `npm run lint`: 0 errors (10 pre-existing `set-state-in-effect` warnings)
- `npm run typecheck`: Passed
- `npm run build`: Passed (`dist/` built cleanly)

### Constraints & Real-Data Boundaries
- Backend `GroceryItem` does not include Grocy product groups/categories, and `RecipeOption` does not include images or cooking times — we will not fabricate categories, prep times, or stock photography. Grouping on Shopping uses real status/product-vs-note/list data; Recipes use clean neutral cookbook placeholders.
- Backend endpoints have strict contracts; all redesign enhancements stay strictly within the frontend and existing APIs.

---

## Completed Work

- **R1 — Audit:** Completed repository audit, mapped all routes, components, API models, state management, and baseline tests. Created `docs/REDESIGN_PROGRESS.md`.

## Remaining Work

- **R2 — Design system**
- **R3 — Theme engine**
- **R4 — Application shell**
- **R5 — Home and Shopping**
- **R6 — Pantry and Meals**
- **R7 — Recipes and Cooking Mode**
- **R8 — Settings and remaining workflows**
- **R9 — Validation and cleanup**

## Decisions and Deviations

- **Navigation routes preserved:** The 5 primary destinations are `Home` (`#`), `Shopping` (`#groceries`), `Pantry` (`#inventory`), `Meals` (`#meals`), and `Recipes` (`#recipes`). Compatibility redirects map `#shopping` → `#groceries` and `#pantry` → `#inventory`. The `#products` Food Catalog route remains fully functional and directly linked from Pantry and Settings.
- **Legacy theme migration:** Existing `localStorage` preferences using `slate-cobalt`, `graphite-copper`, or `midnight-pantry` will map cleanly to `everyday`, `cookbook`, and `midnight` respectively, while fresh devices default to `everyday` (light).

## Validation Results

- Baseline unit tests, lint, typecheck, and build passed before modifications.

## Known Issues

- None logged yet.

## Instructions for Resuming

If resuming from this point, proceed to **R2 — Design system**: establish the consumer-oriented design tokens (`frontend/src/styles/tokens.css`), reusable UI components (`frontend/src/components/`), and `docs/DESIGN_SYSTEM.md`.
