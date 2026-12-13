# Phase 9F3A — Dynamic Saved-List Dashboard Sections

Implements read-only reusable dashboard sections backed by an efficient single-pass bulk saved-list stock endpoint, integrated into `DashboardHome` with stable `saved-list:<uuid>` section identifiers ready for Phase 9F3B customization controls. User-facing customization UI, automatic shopping additions, and Phase 9F4 JSON import/export remain out of scope.

Live Grocy 4.5.0 runtime compatibility remains **UNVERIFIED**.

## Bulk endpoint contract (`GET /api/saved-lists/dashboard`)

Registered before `GET /api/saved-lists/{list_id}` in `backend/app/routes/saved_lists.py` so the static path never conflicts with the UUID detail route.

- **Query parameters:** Repeated `list_ids=<uuid>` (`min_length=1`, `max_length=25`; validated as UUIDs; duplicates deduplicated while preserving request order). Invalid UUIDs, missing `list_ids`, or `> 25` IDs return `422`.
- **Headers:** `Cache-Control: no-store` on both success and error responses.
- **Persistence read:** `SavedListStore.get_many_raw()` reads only the requested lists and their ordered memberships (`ORDER BY list_id ASC, display_position ASC, grocy_product_id ASC`) inside one SQLite `read_transaction` snapshot. No stock quantities are persisted in SQLite.
- **Single Grocy hydration pass:** `SavedListService._load_hydration_context(include_stock=True)` (shared with `GET /api/saved-lists/{list_id}`) performs one parallel Grocy read (`objects/products`, `objects/quantity_units`, `objects/locations`, `system/config`, `stock`, `objects/stock`) per bulk request, runs the stabilized `resolve_product_stock_totals()` once, and caches per-product assessments across overlapping lists. Requests whose found lists have zero memberships skip Grocy HTTP calls altogether.
- **Response (`SavedListDashboardResponse`):**
  ```json
  {
    "grocy_available": true,
    "stock_available": true,
    "lists": [
      {
        "id": "<uuid>",
        "name": "Morning",
        "revision": 2,
        "product_ids": [10, 11],
        "item_count": 2,
        "created_at": "...",
        "updated_at": "...",
        "grocy_available": true,
        "stock_available": true,
        "attention_count": 1,
        "unavailable_count": 0,
        "items": [ ... ]
      }
    ],
    "missing_list_ids": ["<deleted-uuid>"]
  }
  ```

## Dashboard component architecture & display modes (`SavedListDashboardSection.tsx`)

- **Component:** Read-only `SavedListDashboardSection` renders a standard `.panel.col-6` card matching existing Pantrybox dashboard themes, density, text-size preferences, and keyboard accessibility.
- **Authoritative data:** Uses backend `stock_status`, `needs_attention`, `current_stock`, `unit_name`, `is_aggregated_stock`, `attention_count`, and `unavailable_count` directly via `partitionSavedListDashboardItems()` in `frontend/src/stockStatus.ts` (no competing stock-calculation engine). Preserves each list's membership order in both display modes.
- **Display modes:**
  - `all`: Displays every saved-list member with name, known quantity/unit (never fabricated), optional `Linked stock` stamp, and text status badge.
  - `attention`: Displays only confirmed attention items (`out_of_stock` and `running_low`, `needs_attention === true`) in the primary list. Separately reports unassessed products (`"{n} product(s) could not be assessed."`), never shows `"All active products are stocked."` when assessments are incomplete, distinguishes empty lists (`"This saved list has no products yet."`) from fully stocked lists, and never counts unavailable, inactive, or missing products as confirmed shortages.

## Integration points for Phase 9F3B (`preferences.ts`, `App.tsx`, `Settings.tsx`)

- **Stable section IDs:** `saved-list:<uuid>` (`savedListSectionId()`, `parseSavedListSectionId()`, `isBuiltInDashboardSectionId()` in `frontend/src/theme/preferences.ts`), with optional `mode?: 'all' | 'attention'` (defaulting to `'all'`) on `DashboardSectionPref`.
- **Disabled by default:** `DEFAULT_DASHBOARD_SECTIONS` still contains only the five built-in sections. Existing device preferences remain valid, and `DashboardHome` issues **zero** `/api/saved-lists/dashboard` requests unless at least one `saved-list:<uuid>` section is visible.
- **Settings guard:** `Settings.tsx` continues showing only built-in sections until Phase 9F3B adds user-facing saved-list dashboard customization controls.

## Refresh behavior & failure isolation (`App.tsx`, `Inventory.tsx`)

- **Lazy bulk fetch:** When `DashboardHome` is active and one or more saved-list sections are visible, a single `getSavedListDashboard(enabledIds, signal)` call loads all enabled sections.
- **Mutation-driven refresh:** `AppShell` passes `savedListSyncKey = savedListRevision + productRevision + inventoryRevision` to `DashboardHome` (with `Inventory.tsx` invoking `onInventoryChanged` on confirmed purchases/consumptions). Returning to Home or clicking **Refresh** reloads fresh assessments without background polling or WebSockets.
- **Outdated request protection:** Each fetch uses both `AbortController` and a monotonic request sequence ref (`savedListSeq`) so stale async responses cannot overwrite newer state.
- **Failure isolation:** Saved-list fetches run independently of `GET /api/dashboard`. Storage `503` or fetch errors clear stale saved-list stock snapshots (never displaying outdated numbers as current) and show an isolated error + **Retry** panel while built-in dashboard sections continue rendering normally. Deleted lists render a dedicated `Saved list removed` notice; Grocy/stock unavailability renders a clear notice without fabricating `0` stock.

## Automated tests created or updated (not executed)

- **Backend (`backend/tests/test_saved_lists.py`):** Bulk retrieval across multiple lists with overlapping products in different orders, single Grocy hydration pass assertion, empty-list zero-Grocy optimization, deleted list reporting (`missing_list_ids`), `Cache-Control: no-store`, UUID/size `422` validation, Grocy degradation, and SQLite `503` failure isolation from `/api/dashboard`.
- **Frontend unit (`frontend/tests/saved-lists-api.test.mjs`, `frontend/tests/stock-status.test.mjs`, `frontend/tests/preferences.test.mjs`):** `getSavedListDashboard()` contract/validation/error mapping, `partitionSavedListDashboardItems()` ordering and partial/inactive/missing separation, and `saved-list:<uuid>` preference normalization + disabled-by-default invariants.
- **Browser (`frontend/tests/browser/saved-list-dashboard.spec.ts`):** Zero saved-list dashboard requests when disabled, single bulk request across multiple enabled sections (`all`, `attention`, empty, deleted), partial-assessment warnings and `Linked stock` badge, outdated async response protection, automatic refresh after Settings rename and Inventory purchase, `503` storage and Grocy failure isolation preserving built-in sections, and desktop/mobile layout overflow checks.

Automated tests were created or updated but were not executed; GitHub Actions will perform validation.

## Remaining limitations

- User-facing controls to enable, reorder, hide, or change the display mode of saved-list dashboard sections are deferred to Phase 9F3B.
- Dashboard saved-list sections are intentionally read-only in Phase 9F3A.
- Live Grocy 4.5.0 runtime compatibility remains **UNVERIFIED**.
