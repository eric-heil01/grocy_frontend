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

---

## Phase 9F2D stabilization

Addresses stock reconciliation, minimum-stock handling, linked-product aggregation, attention-rule authority, and Inventory display consistency findings from the Phase 9F2C review.

### Verified upstream Grocy v4.5.0 source semantics (vs. unverified live runtime)

Inspected directly in `grocy/grocy@v4.5.0` (`migrations/0106.sql`, `migrations/0233.sql`, `services/StockService.php`, `controllers/StockApiController.php`):

- `GET /api/stock` (`stock_current` view, `StockService::GetCurrentStock()`) returns at most one row per active product (`PDO::FETCH_GROUP`), omits zero-stock products (`HAVING SUM(s.amount) > 0`), reports strictly own stock in `amount`, and reports parent+child aggregated stock in `amount_aggregated` via `products_resolved` (single-level parent mapping, active products only). Grocy's SQL uses `IFNULL(qucr.factor, 1.0)` when a cross-unit conversion is missing.
- `GET /api/objects/stock` returns individual own-stock batch rows (`product_id`, `amount`).
- `GET /api/stock/volatile` (`StockService::GetMissingProducts()`) incorporates `treat_opened_as_out_of_stock` and `cumulate_min_stock_amount_of_sub_products`, which can conflict with Pantrybox's approved attention rule.
- **Verification boundary:** Upstream source behavior is verified from Grocy v4.5.0 source files; **live Grocy runtime compatibility remains UNVERIFIED**.

### Defects identified and resolved

1. **Contradictory stock endpoint reconciliation (`backend/app/stock_status.py`):** Replaced first-wins stock selection with exact `Decimal` reconciliation between `GET stock` (`amount`) and summed `GET objects/stock` entries. Duplicate `GET stock` rows, malformed quantities, `no_own_stock = 1` with positive own stock, and own-stock disagreements are isolated to affected products (`unavailable`) without degrading unrelated products. Corrupt `objects/stock` rows invalidate snapshot completeness (`stock_available = false`). Zero is inferred only when both responses succeed cleanly and agree no own or linked stock exists.
2. **Missing and malformed minimum stock (`backend/app/saved_lists.py`, `backend/app/stock_status.py`):** Stopped defaulting missing `min_stock_amount` to `0`. Missing or malformed minimums remain `None` (unknown). Verified `0` stock still resolves to `out_of_stock` (`needs_attention: true`) even with an unknown minimum; positive stock with an unknown minimum preserves `current_stock` while marking `stock_status: "unavailable"` and `needs_attention: null`.
3. **Linked-product aggregation double-counting & hierarchy safeguards (`backend/app/stock_status.py`, `backend/app/saved_list_models.py`):** Removed intermediate-child `amount_aggregated` summation. `_collect_active_subtree()` visits each active descendant once and sums only reconciled **own** stock, never mixing subtree totals with descendant own stock. Enforces matching `qu_id_stock` across stocked descendants (refusing unverified cross-unit conversions, even if Grocy's `IFNULL(..., 1.0)` emits an `amount_aggregated`), detects self-parent/missing-parent/cyclic graphs and invalid child flags, reconciles with native `amount_aggregated` when provided, and exposes `is_aggregated_stock` on `SavedListProduct`.
4. **Removed Grocy `missing_products` override (`backend/app/stock_status.py`, `backend/app/saved_lists.py`, `frontend/src/stockStatus.ts`):** Removed `running_low_hint` / `stock/volatile` from saved-list hydration and attention classification so the backend enforces the exact approved truth table (`0 / any -> out_of_stock (true)`, `positive < min -> running_low (true)`, `positive >= min -> in_stock (false)`, `positive / unknown min -> unavailable (null)`, `unknown stock / any -> unavailable (null)`).
5. **Inventory display consistency (`frontend/src/stockStatus.ts`, `frontend/src/Inventory.tsx`, `frontend/src/Inventory.css`):** Added `reconcileInventoryMember()` to reconcile `GET /api/inventory` batches against `GET /api/saved-lists/{id}?include_stock=true`. Contradictory snapshots render `Stock unavailable` with a **Refresh inventory** action instead of conflicting quantities/badges; known stock with an unknown minimum displays the quantity alongside `Status unavailable`; truly unavailable stock never renders `0`; linked aggregate stock displays a `Linked stock` badge, keeps own batches labeled separately when present, and avoids direct single-batch consumption when no own batches exist.
6. **Focused integration fixes (`Inventory.tsx`, `Products.tsx`, `ProductSavedLists.tsx`, `SavedListManager.tsx`):** Cleared stale filtered detail immediately on list switch, added a `Show all products` escape hatch on saved-list detail errors, guarded `Products` saved-list refreshes with a request sequence ref, avoided state-updater side effects on deleted lists, exposed **Refresh saved lists** in `ProductSavedLists` when storage is unavailable, and pruned `404`-deleted list IDs from `SavedListManager`'s sidebar immediately.

### Remaining unsupported cases

- Cross-unit parent/child stock aggregation without a verified conversion factor remains unsupported and intentionally degrades to `unavailable`.
- Multi-level (`3+` level) hierarchies where Grocy's single-level `products_resolved` `amount_aggregated` disagrees with full-subtree own stock intentionally degrade to `unavailable` rather than guessing.
- Live Grocy 4.5.0 runtime behavior remains **UNVERIFIED**.

### Phase 9F2D tests created or updated (not executed)

- **Backend (`backend/tests/test_saved_lists.py`):** Exact `Decimal` agreement vs. isolated per-product contradiction/duplicate/malformed handling, corrupt `objects/stock` snapshot rejection, missing/malformed `min_stock_amount` (`0 / unknown -> out_of_stock`, `positive / unknown -> preserved stock + unavailable`), 3-level linked aggregation double-count prevention, `no_own_stock` enforcement, cyclic/self-parent/cross-unit rejection, and conflicting `stock/volatile` `missing_products` non-override.
- **Frontend unit (`frontend/tests/stock-status.test.mjs`, `frontend/tests/saved-lists-api.test.mjs`):** Final attention truth table, `Status unavailable` vs. `Stock unavailable` labels, `reconcileInventoryMember()` snapshot contradiction/unknown-minimum/linked-stock cases, and `is_aggregated_stock` response validation.
- **Browser (`frontend/tests/browser/saved-lists-integration.spec.ts`):** Contradictory snapshot refresh prompt (no `Out of stock` + positive quantity), preserved known quantity with `Status unavailable` when minimum is unknown, `Linked stock` separation without direct batch consumption, preserved own-stock consumption workflow, and zero Grocy mutations.

Automated tests were created or updated but were not executed; GitHub Actions will perform validation.
