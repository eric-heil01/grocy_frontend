# Phase 9 Milestone 2 — Household, purchase and recipe measurements

Pantrybox uses Grocy's household quantity units and verified direct relationships for purchases, inventory and normal recipe ingredients. Grocy remains the sole source of truth. Phase 9E2 is implemented in the working tree. GitHub Actions validation is pending and real-Grocy 4.5.0 integration remains **UNVERIFIED**.

## Phase 9D — Household measurement management

- **Shared catalog & curated presets:** `GET /api/measurements` reads existing Grocy quantity units without initializing or seeding a household, and returns curated presets grouped into Count, Packaging, Weight, Volume, and Cooking.
- **Explicit standard markers:** A preset identifies a standard dimension only when explicitly chosen during creation and recorded in Grocy's `description` field as `Pantrybox measurement standard v1 [<key>]`. Editing the singular or plural name clears the preset selection so custom measurements never receive a standard marker.
- **Duplicate & uncertainty safeguards:** `POST /api/measurements` serializes writes via `app.state.measurement_lock`, normalizes names (`NFKC`, case-folded, alphanumeric) across both active and inactive units, rejects duplicates with `409 duplicate`, verifies the created record by reading it back, and returns `502 uncertain` without retrying on inconclusive responses.
- **Entry points:**
  - **Settings → Household measurements → Manage measurements** (`Settings.tsx` + `MeasurementManager.tsx`)
  - **Products → Add product → Add a measurement** (`ProductForm.tsx`) and **Purchase measurement setup → Add a measurement** (`PurchaseMeasurementSetup.tsx`), preserving unfinished product drafts on return.

## Phase 9E1 — Purchase measurement configuration and workflows

### API contracts

| Method | Route | Purpose |
| --- | --- | --- |
| `GET` | `/api/measurements` | List existing Grocy quantity units and curated presets |
| `POST` | `/api/measurements` | Create one active Grocy quantity unit with duplicate and read-back verification |
| `GET` | `/api/measurements/standard?from_unit_id=…&to_unit_id=…` | Return exact standard decimal factor (`{ "factor": "16" }` or `null`) for marked preset pairs on Grocy 4.5.0 |
| `GET` | `/api/measurements/products/{product_id}` | List verified direct conversion options for a product, each with exact rational factors, `decimal_places`, and a SHA-256 `fingerprint` |
| `POST` | `/api/measurements/products/{product_id}/preview` | Validate `{ unit_id, amount, fingerprint }` and return exact canonical `stock_amount` without mutating Grocy |
| `GET` | `/api/product-catalog/{product_id}/purchase-measurement` | Read-only preflight review returning `state` (`needs_conversion`, `conversion_exists`, or `complete`) and current `ProductDetails` |
| `POST` | `/api/product-catalog/{product_id}/purchase-measurement` | Serialized, verified two-step additive purchase setup: creates product-scoped conversion (if missing) and updates `qu_id_purchase` |

### Product management (`PurchaseMeasurementSetup.tsx`, `Products.tsx`)

- Available for active, independent products whose `qu_id_purchase` currently equals `qu_id_stock`.
- Auto-populates exact standard ratios when both units carry Pantrybox standard markers in the same dimension (for example, `1 Pound = 16 Ounce`) and rejects conflicting ratios.
- Enforces an explicit read-only **Review** step before **Confirm**, showing whether a new conversion will be created or an existing verified conversion will be reused.
- Persists pending purchase setup state in `sessionStorage` before writing. If the two-step write (`POST objects/quantity_unit_conversions` followed by `PUT objects/products/{id}`) fails or loses its response, writes are locked without automatic retry and **Check saved status** calls the read-only review endpoint to determine whether nothing was saved, only the conversion was saved (`conversion_exists`), or both steps finished (`complete`).
- Products that already have a different purchase measurement remain read-only for unit changes (with the verified ratio displayed when available).

### Inventory (`Inventory.tsx`, `StockMeasurementInput.tsx`)

- **I bought some** (`purchase=true`) offers the product's canonical stock unit and, when verified, its configured purchase measurement.
- **I used some** (`purchase=false`) offers the canonical stock unit and any verified direct conversion option for the product.
- Selecting an alternate unit previews the exact canonical stock quantity via `POST /api/measurements/products/{id}/preview`, displays both entered and canonical stock quantities on the Review screen, validates selected-batch sufficiency against the canonical stock amount, and submits canonical `amount` + `unit_id` + `ReviewedMeasurement` evidence (`unit_id`, `amount`, `fingerprint`) to `/api/inventory/products/{id}/add` or `/consume`.
- Alternate unit selections are stored in session drafts (`stockMeasurementDraft.ts`) bound to `productId`, `unitId`, and `fingerprint`; damaged or stale drafts block submission until re-reviewed or switched back to the stock unit.

### Groceries (`Groceries.tsx`, `StockMeasurementInput.tsx`)

- **Add an item** (`purchase=true`) allows entering a product in its stock unit or verified purchase measurement, previews the canonical stock quantity before submission, and writes canonical `amount` with `qu_id` set to the reviewed purchase unit.
- `GET /api/shopping-lists/{list_id}/items` computes exact `display_amount` and `display_unit_name` via `from_stock()` when Grocy's preferred `qu_id` has a verified direct conversion and divides cleanly without rounding; otherwise it falls back cleanly to canonical stock units.
- `ItemRow` displays verified purchase quantities alongside canonical stock quantities (for example, `2 pack (12 bottle)`), while editing and **Put away →** retain canonical stock semantics.

## Exact arithmetic, fingerprints, and mutation safeguards

- **Exact rational/decimal arithmetic:** `MeasurementService` computes conversions using `fractions.Fraction` and `decimal.Decimal` (`wire_decimal`), rejecting non-terminating decimals, values exceeding Grocy's `stock_decimal_places_amounts`, and values that cannot round-trip through IEEE-754 / SQLite `REAL` (`15` significant digits) without rounding.
- **Conversion fingerprints:** Every `MeasurementOption` carries a SHA-256 fingerprint over the product's unit IDs, unit metadata, stock decimal places, exact ratio, and raw conversion definition IDs/factors. Any mutation with `measurement` verifies the fingerprint, unit eligibility, and exact `to_stock(amount) == stock_amount` on the server before writing.
- **Existing guards preserved:** Per-product locks (`inventory_locks`), `measurement_lock`, product version checks (`expected_version`), automatic-shopping-list checks (`shopping_list_auto_add_below_min_stock_amount`), read-back verification, and no automatic write retries all remain active.

## Remaining compatibility limitations & deferred work

- **Grocy version requirement:** Alternative measurement previews, standard ratios, and purchase measurement setup require Grocy `4.5.0` (`GET /api/system/info`). Unsupported versions retain canonical stock-unit workflows safely.
- **Real-Grocy verification pending (UNVERIFIED):** Behavior against a live disposable Grocy 4.5.0 instance — specifically SQLite reciprocal factor serialization (`quantity_unit_conversions`), `quantity_unit_conversions_resolved` cache refresh timing immediately after `POST`, and `user/settings` `stock_decimal_places_amounts` formatting — must be verified before household rollout.
- **Direct conversions only:** Indirect/chained conversion paths (`path != "/from/to/"`), unclassified global conversions, non-standard 1:1 conversions, and inconsistent forward/reverse factors are intentionally excluded.
- **Independent product requirement for purchase setup:** Additive purchase measurement setup refuses products with tare weight handling, `no_own_stock`, parent/child product relationships, barcodes, differing consume/price units, or existing recipe/shopping rows using non-stock units.
- **No unit editing/deletion or purchase unit reassignment:** Changing an existing product's stock unit or reassigning an already-different purchase unit must be done in Grocy.

## Phase 9E2 — Recipe measurements

**Native quantity semantics.** In Grocy 4.5.0 the normal recipe form uses the stock unit as its destination. The amount picker converts the entered display amount into the hidden `amount` field. The form removes `display_amount` before its object POST or PUT and saves the selected unit in `qu_id`. The edit form reopens with that same stored amount and preferred ID. Single-unit stock checking instead allows arbitrary units with factor one and requires manual review. [Recipe position form](https://github.com/grocy/grocy/blob/v4.5.0/public/viewjs/recipeposform.js) · [Amount picker](https://github.com/grocy/grocy/blob/v4.5.0/public/viewjs/components/productamountpicker.js) · [Edit form](https://github.com/grocy/grocy/blob/v4.5.0/views/recipeposform.blade.php) · [Generic object API](https://github.com/grocy/grocy/blob/v4.5.0/grocy.openapi.json).

**Creation and editing.** The ingredient contract keeps `unit_id` and `amount` canonical. Optional `measurement` carries the preferred ID, original decimal text and fingerprint. For one pound at 16 ounces per pound, the normal position stores `amount=16` and the pound ID in `qu_id`. The evidence belongs to the preparation or edit ticket. Each affected write resolves current evidence, checks exact arithmetic and reads back the position. Interrupted writes retain their existing receipts and snapshot protections. A changed conversion stops further writes. An untouched optional row is omitted and a name alone still creates a recipe.

**Ingredient entry.** The editor offers verified direct units, including units other than the purchase unit. Changing a selected product or measurement clears its quantity. Draft restoration keeps the decimal text and selected relationship and requests a fresh preview. The product measurement catalog and preview accept `?recipe=true` to exclude parent products and enforce a reversible preferred quantity. On an eligible product, the existing purchase setup can establish a relationship through explicit review. A general editor for additional recipe-only relationships is deferred. Recipe saving never creates a relationship.

**Assessment, shopping and cooking.** Normal positions already contain stock quantities. Pantrybox sums repeated products, scales by requested/base servings and compares against stock. One pound plus four ounces for two servings becomes 40 ounces for four. With 30 ounces available, the queue suggests ten ounces. Verified open grocery entries contribute their stored stock amounts to shopping context. Completed entries are excluded. The queue rechecks the reviewed converted requirement and shortage before the individual addition. Cooking shows exactly representable preferred amounts and the canonical requirement. Inventory reviews the actual amount and selected batch, then rechecks the converted assessment, precision and stock version before consumption.

**Limits.** Nested recipes, variable amounts, linked stock, special stock-check or rounding modes, unavailable stock and unresolved relationships stay in manual review. Exact canonical stock amounts can still be displayed when division into a preferred display unit recurs. Unsupported versions retain stock-unit-only workflows. External Grocy edits can occur between the final preflight and a native write. Object receipts and read-back remain necessary.

**CI coverage.** The Phase 9E1 locator now scopes inventory searches, quantities and previews to the active add/use region. The grocery screen remains mounted and hidden to preserve its draft. Added backend, frontend and desktop/mobile browser scenarios cover native persistence, mixed-unit scaling, precision, stale or interrupted writes, restored drafts, reviewed shopping and batch use. Tests were created or updated but were not executed, as requested. GitHub Actions validation is pending.

### Disposable Grocy 4.5.0 verification before release

1. Use a disposable instance. Record its stock precision and configure a direct 16-ounce/pound relationship. Inspect both raw directions and the resolved paths after setup.
2. Create a two-serving recipe with one pound and four ounces of the same product. Inspect both position IDs, amounts (16 and 4) and preferred unit IDs. Reopen and edit in both interfaces. Repeat with a recipe-only direct unit and an ingredient-free recipe.
3. Stock 30 ounces, plan four servings and verify 40 required and ten missing. Confirm one ten-ounce grocery addition to the selected list. Compare existing open and completed entries and stock before and after.
4. In Cooking Mode select one batch and review a half-pound use. Confirm an eight-ounce deduction, the matching transaction and the remaining batch balance.
5. Change or remove a disposable relationship between review and confirmation. Check that recipe saves, queue additions and deductions pause. Interrupt a multi-position save and compare IDs before continuing. Check single-unit, nested and precision-limited examples for manual review.

## Phase 9 stabilization

- All four Playwright failure snapshots showed the setup form and the expected pack or Pound option. The exact label-text lookup included nested option text. The browser tests now select the setup, grocery and inventory comboboxes by their exact accessible names.
- Inventory now keeps the selected unit with the entered quantity when switching activities. The browser scenario leaves and reopens an addition of two packs, checks its 12-bottle preview and confirms the resulting stock after purchase and use.
- Returning to product details now preserves an uncertain purchase setup until a status check. Only a completed save response counts as success. Regression cases cover an unapplied write, a saved conversion with a failed read-back, and incomplete save responses. The browser test checks for exactly one conversion creation and one product update.
- On Original TRMNL, upcoming titles fit one line. The rendering spec checks literal HTML-like text, absence of injected elements, and the ellipsis on a separate long note. Dinner notes remain private by default.
- Source review traced canonical amounts through grocery and inventory writes, including server-side fingerprint, direction and exact-quantity checks. Unsupported Grocy versions retain the stock-unit path. GitHub Actions validation is pending for both browser sizes and TRMNL displays. Real-Grocy compatibility remains **UNVERIFIED**.
