# Phase 9F2C — Saved-List Product and Inventory Integration

Integrates shared household saved lists into **Products** and **Inventory**, implements reusable stock- and attention-status semantics ready for Phase 9F3 dashboard sections, connects lightweight cross-screen refresh synchronization, and resolves three Phase 9F2B review findings. Dynamic dashboard sections, dashboard preference changes, and Phase 9F4 JSON import/export remain out of scope.

Live Grocy 4.5.0 compatibility remains **UNVERIFIED**.

## Corrections to Phase 9F2B (`frontend/src/SavedListManager.tsx`)

1. **Detail state & selection race fix:** Switching saved lists immediately clears previous list details and tracks request sequence IDs alongside `AbortController` so outdated responses cannot overwrite the current selection. Failed detail requests render a dedicated error and **Retry loading list** action rather than leaving the prior list editable.
2. **Stale revision write protection:** Receiving `409 stale` records `staleListId` and disables all mutation controls on that list until an explicit read-only **Refresh saved lists** succeeds (preserving separate session-backed uncertain-write recovery).
3. **Distinct empty vs. unavailable catalog states:** Loading, initial retrieval failure (`lists === null`, showing an alert + **Retry loading lists**), successfully loaded empty (`lists.length === 0`), and populated states are rendered distinctly.

## Products integration (`Products.tsx`, `ProductSavedLists.tsx`, `Products.css`)

- **Saved-list filtering:** Added a **Filter by saved list** selector (defaulting to **All products**) in `Browse products` that combines with product name search, displays an active-filter bar with **Show all products**, explains empty results cleanly, preserves ordinary browsing/searching when saved-list storage is unavailable, and returns to **All products** with a notice if the selected list was deleted elsewhere.
- **Membership management:** Added a **Saved lists** section to product details showing all lists containing the product, individual **Remove** actions (affecting only the selected list and never deleting the Grocy product), and an **Add to saved list** selector for active products (allowing overlapping multi-list membership).
- **Contextual saved-list creation:** Added an inline **Create saved list** workflow inside product details that preserves the open product and unrelated inputs, validates names/duplicates, and after creating the list returns to the product with an explicit **Add `<product>` to `<list>`** action rather than combining list creation and membership addition into a hidden two-step write.

## Inventory integration (`Inventory.tsx`, `Inventory.css`)

- **Saved-list filtering:** Added a **Filter by saved list** selector (defaulting to **All products**) to `What you have`, combining with inventory search while leaving unfinished purchase/consumption drafts and product pickers completely untouched.
- **Stocked, out-of-stock, and degraded members:** When a saved list is selected, `Inventory` requests `GET /api/saved-lists/{list_id}?include_stock=true` and displays stocked members with their batches and actions, genuinely out-of-stock members (`0` stock, including zero-minimum products) with `+ Bought more` / `Add to groceries`, and clearly labeled `Stock unavailable`, `Inactive`, and `Missing in Grocy` states without fabricating `0` stock.
- **Unavailable/deleted lists:** Preserves ordinary inventory browsing if saved-list storage is unavailable and returns to **All products** with a notice if a selected list was deleted.

## Stock and attention-status semantics (`backend/app/stock_status.py`, `frontend/src/stockStatus.ts`)

- **Approved rule (expiry excluded):**
  - `out_of_stock` (`needs_attention: true`): `current_stock == 0`, including when `min_stock_amount == 0`.
  - `running_low` (`needs_attention: true`): `0 < current_stock < min_stock_amount` (or Grocy `stock/volatile` `missing_products`).
  - `in_stock` (`needs_attention: false`): `current_stock > 0` and `current_stock >= min_stock_amount`.
  - `unavailable` (`needs_attention: null`): stock or minimum is unknown, disabled (`FEATURE_FLAG_STOCK` off), failed, or inconsistent — **never** inferred as zero.
  - `inactive` / `missing` (`needs_attention: null`): distinct non-active Grocy product states.
- **Bulk hydration (`GET /api/saved-lists/{list_id}?include_stock=true`):** Reuses a single parallel bulk read (`system/config`, `stock`, `objects/stock`, `stock/volatile`) alongside catalog hydration (no per-product calls, no stock duplicated in SQLite). Zero stock is inferred only when both `stock` and `objects/stock` succeed and agree the product has no stock. Linked parent products (`no_own_stock` or child products) use Grocy's `amount_aggregated` when provided, sum same-unit child stock when safe, and degrade to `unavailable` if cross-unit aggregation is required without `amount_aggregated`.

## Shared refresh behavior (`App.tsx`)

- Added `savedListRevision` in `AppShell`, passed to `Settings`, `Products`, and `Inventory`, and incremented on confirmed saved-list mutations (`onSavedListsChanged`) so changes propagate across screens without polling, WebSockets, or new state dependencies.

## Automated tests created (not executed)

- **Backend (`backend/tests/test_saved_lists.py`):** Stock-status truth-table tests, `include_stock=true` hydration (in stock, running low, zero-min out of stock, inactive, missing), failed-stock degradation (`unavailable`, never `0`), linked parent/child stock handling (same-unit vs. cross-unit unavailable), and zero Grocy writes.
- **Frontend unit (`frontend/tests/stock-status.test.mjs`, `frontend/tests/saved-lists-api.test.mjs`):** Stock-status classification truth table, labels, attention helper, and `includeStock` client query/response validation.
- **Browser (`frontend/tests/browser/saved-lists.spec.ts`, `frontend/tests/browser/saved-lists-integration.spec.ts`):** Phase 9F2B regression checks (failed detail fetch, stale-revision write lock, unavailable vs. empty catalog) plus desktop/mobile Products filtering + overlapping memberships + contextual list creation + deleted-list reset + Inventory filtering (including zero-min out-of-stock, preserved draft, unavailable stock never shown as zero) + zero Grocy writes.

Tests were not executed locally; GitHub Actions will perform validation.

## Remaining limitations

- Dynamic dashboard saved-list sections and per-device dashboard preferences are deferred to Phase 9F3.
- JSON import/export of saved lists is deferred to Phase 9F4.
- Live Grocy 4.5.0 behavior (`GET /api/stock` `amount_aggregated` and `objects/stock` consistency on real linked products) remains **UNVERIFIED**.
