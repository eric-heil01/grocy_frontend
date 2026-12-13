# Phase 9F2B — Saved-List Management Interface

Frontend management interface for shared household saved lists built on top of the Phase 9F2A SQLite backend API, plus three targeted backend hardening corrections. Filtering in Products/Inventory, stock attention calculations, dynamic dashboard sections, and Phase 9F4 JSON import/export remain out of scope for this stage.

Live Grocy compatibility remains **UNVERIFIED**.

## Implemented interface

- **Settings entry point (`frontend/src/Settings.tsx`, `frontend/src/Settings.css`):** Added a **Household saved lists** (`SHARED HOUSEHOLD`) panel in Settings alongside **Household measurements**, clearly separated from device-specific appearance and dashboard layout preferences. The manager mounts on demand via **Manage saved lists**, preserving Settings' zero-network-write behavior when only changing local preferences.
- **Saved-list manager (`frontend/src/SavedListManager.tsx`):**
  - **Browse & create:** Lists all household saved lists with item counts (never creating predefined lists automatically), validates names and flags duplicates before and on submission, and opens newly created lists immediately.
  - **Rename & delete:** Uses the list's current `revision` for optimistic concurrency (`expected_revision`). Deletion requires explicit inline confirmation stating that deleting a saved list does not affect products, groceries, recipes, or inventory.
  - **Membership management:** Reuses `ProductPicker` (including contextual `Create new product` via `ProductCreationDialog`, wired to `App.tsx`'s `productRevision`), allows products to belong to multiple lists, prevents duplicate additions in both UI and API, and removes single memberships without deleting the underlying Grocy product.
  - **Accessible reordering:** Move-up (`↑`) and move-down (`↓`) buttons submit the complete ordered `product_ids` collection with `expected_revision` and preserve the existing order on failure.
  - **Distinct degraded states:** Clearly distinguishes loading, empty catalog, empty list, saved-list storage unavailable (`503`), Grocy unavailable (`grocy_available: false`), inactive Grocy product, confirmed missing Grocy product, and temporarily unavailable product metadata (never fabricating stock counts or silently purging items). Rename, delete, and membership removal continue working when Grocy is unavailable.
  - **Responsive & accessible:** Stacks cleanly on mobile viewports without horizontal overflow and reuses Pantrybox theme variables, typography, labels, and status/alert regions.

## Typed frontend API client (`frontend/src/savedListsApi.ts`)

Supports all eight `/api/saved-lists` endpoints (`getSavedLists`, `createSavedList`, `getSavedListDetail`, `renameSavedList`, `deleteSavedList`, `addSavedListProduct`, `removeSavedListProduct`, `reorderSavedListProducts`) with:

- UUIDv4 and safe positive integer validation before issuing requests.
- `AbortSignal` forwarding on read operations.
- Strict runtime response validation (`SavedListSummary`, `SavedListDetail`, `SavedListProduct`, `SavedListDeleteResult`).
- Application-owned sanitized error classification (`SavedListError` with `validation`, `duplicate`, `stale`, `not_found`, `product_not_found`, `membership_not_found`, `inactive_product`, `storage_unavailable`, `grocy_unavailable`, `uncertain`) and an `uncertain` flag. Mutations are never retried automatically.

## Minor backend corrections

1. **Safe positive integer bounds (`backend/app/saved_list_models.py`, `backend/app/routes/saved_lists.py`):** Bounded `ProductId`, `Revision`, `ProductIdPath`, and `ExpectedRevisionQuery` to `1..9_007_199_254_740_991` (`Number.MAX_SAFE_INTEGER`, compatible with JavaScript and SQLite `INTEGER`).
2. **Malformed Grocy metadata tolerance (`backend/app/saved_lists.py`):** Added `_safe_positive_id` and `_safe_named_map` during hydration so malformed Grocy measurement (`qu_id_stock`) or location (`location_id`) identifiers degrade to `None` instead of causing unhandled exceptions.
3. **`Cache-Control: no-store` on error responses (`backend/app/main.py`, `backend/app/saved_lists.py`):** Added an HTTP middleware scoped to `/api/saved-lists` and `/api/saved-lists/*` (plus header on `fail()`) so `404`, `409`, `422` (`RequestValidationError` and service errors), `502`, and `503` responses all carry `Cache-Control: no-store`.

## Error & recovery behavior

- Saved lists are always loaded from `/api/saved-lists` (never stored authoritatively in `localStorage`). Only the active list selection UUID and an uncertain-write recovery flag are held in tab `sessionStorage`.
- **Stale revisions (`409 stale`):** Prompts the user to click **Refresh saved lists** to load the latest version made on another device without overwriting newer edits.
- **Uncertain writes (`500`/network/post-write reload failure):** Persists a session lock and pauses further writes until an explicit **Refresh saved lists** succeeds.

## Automated tests created (not executed)

- **Backend (`backend/tests/test_saved_lists.py`):** Added regression tests for oversized/invalid product IDs, `Cache-Control: no-store` on all error status codes, and malformed Grocy unit/location metadata during hydration.
- **Frontend unit (`frontend/tests/saved-lists-api.test.mjs`):** Covers all 8 API contracts, response/argument validation, `AbortSignal`, error mapping, non-retry on uncertain writes, and `normalizeSavedListName`.
- **Browser (`frontend/tests/browser/saved-lists.spec.ts`, using isolated temporary SQLite in `backend/tests/preview.py`):** Covers desktop and mobile list creation, rename, shared multi-list membership, duplicate guard, reordering, removal, confirmed deletion, unavailable Grocy fallback + offline edits, stale revision handling, local settings preservation, and zero Grocy mutations.

Tests were not executed locally; GitHub Actions will perform validation.

## Remaining limitations

- Product-screen membership controls, Products/Inventory saved-list filters, stock hydration, "needs attention" calculations, and dynamic dashboard sections are deferred to subsequent Phase 9F stages.
- JSON import/export is deferred to Phase 9F4.
- Live Grocy 4.5.0 integration remains **UNVERIFIED**.
