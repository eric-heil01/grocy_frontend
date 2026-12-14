# Phase F1A — Storage Location Management Backend

Backend foundation for household storage locations (GitHub Issue #2). Grocy remains the sole source of truth for storage locations; Pantrybox's SQLite database stores no duplicate location records. Real-Grocy v4.5.0 integration remains **UNVERIFIED** (deferred to public release preparation).

## Implemented endpoints

All endpoints return `Cache-Control: no-store` via `get_grocy` and use explicit Pydantic schemas (`backend/app/location_models.py`). Mutations serialize through `app.state.location_lock`.

| Method | Route | Status | Purpose |
| --- | --- | --- | --- |
| `GET` | `/api/locations` | `200` | List all Grocy storage locations (active and inactive), sorted by case-folded name then ID |
| `GET` | `/api/locations/{location_id}` | `200` | Read one Grocy storage location by positive integer ID |
| `POST` | `/api/locations` | `201` | Create an active storage location with duplicate check and read-back verification |
| `PATCH` | `/api/locations/{location_id}` | `200` | Partially update `name`, `description`, and/or `is_freezer` using optimistic concurrency (`expected_version`) and read-back verification |
| `DELETE` | `/api/locations/{location_id}` | `405` | **Unavailable (blocked on Grocy v4.5.0)** — route intentionally omitted |

### Schemas

- **`LocationDetails` (response):** `{ id, name, description, is_freezer, active, version }`
  - `id`: stable positive Grocy integer ID (never changes on rename).
  - `description`: `string | null` (empty/whitespace normalized to `null`).
  - `is_freezer`: boolean (`locations.is_freezer`).
  - `active`: read-only boolean (`locations.active`).
  - `version`: 64-character SHA-256 hex digest of the raw Grocy row excluding transport-only `userfields`.
- **`LocationCreate` (POST body):** `{ name, description?, is_freezer? }` (`is_freezer` defaults to `false`).
- **`LocationUpdate` (PATCH body):** `{ expected_version, name?, description?, is_freezer? }` (at least one editable field required; `description` may be `null` or `""` to clear).

## Grocy v4.5.0 API mappings

Verified against tagged Grocy `v4.5.0` source (`grocy.openapi.json`, `controllers/GenericEntityApiController.php`, `controllers/BaseApiController.php`, `views/locationform.blade.php`, and migrations `0002.sql`, `0097.sql`, `0218.sql`):

| Pantrybox endpoint | Upstream Grocy v4.5.0 calls |
| --- | --- |
| `GET /api/locations` | `GET /api/objects/locations` |
| `GET /api/locations/{location_id}` | `GET /api/objects/locations/{location_id}` |
| `POST /api/locations` | `GET /api/objects/locations` (duplicate check) → `POST /api/objects/locations` (`{ name, is_freezer: 0\|1, active: 1, description? }`) → `GET /api/objects/locations/{created_object_id}` (read-back) |
| `PATCH /api/locations/{location_id}` | `GET /api/objects/locations/{location_id}` (version check) → `GET /api/objects/locations` (duplicate check when renaming) → `PUT /api/objects/locations/{location_id}` (changed fields only; empty `description` sent as `""`) → `GET /api/objects/locations/{location_id}` (read-back) |

Note on `BaseApiController::GetParsedAndFilteredRequestBody`: Grocy runs `HTMLPurifier` on non-boolean, non-array fields (`null` becomes `""`), and `GetObject` always attaches `userfields` while `GetObjects` omits `userfields` when no location userfields exist. Stripping `userfields` from `version` keeps list and detail versions identical, and normalizing `""`/`null` to `null` keeps read-back verification consistent.

## Validation rules & mutation recovery

- **Name:** Trimmed; 1–100 characters; printable plain text only (rejects control characters, tabs, newlines, null bytes); must contain at least one letter or number (`422` otherwise).
- **Duplicate / equivalent names:** Normalized via `NFKC` + case-fold + alphanumeric-only (`name_key`) across both active and inactive locations. Collisions return `409` `{ code: "duplicate", location_id, message }`. Self-renaming (e.g., case adjustment on the same ID) is allowed.
- **Description:** Optional; trimmed; CRLF normalized to LF; max 500 characters; rejects control characters other than `\n`; blank/empty values clear the field to `null`.
- **Supported editable fields only:** `extra="forbid"` rejects `id`, `active`, `userfields`, `row_created_timestamp`, and any unknown keys with `422`. `is_freezer` requires a strict boolean (`StrictBool`).
- **IDs & missing records:** Non-positive or non-integer `location_id` returns `422`; nonexistent Grocy IDs return `404`.
- **Optimistic concurrency:** `PATCH` requires `expected_version`. External or concurrent edits return `409` `{ code: "stale", message }` before any upstream `PUT`.
- **Uncertain writes & error sanitization:** Upstream errors, timeouts, malformed JSON, bad receipts, or read-back mismatches during `POST`/`PATCH` return `502` `{ code: "uncertain", message }` with **zero automatic retries** and never leak `GROCY_API_KEY`, `GROCY_URL`, or upstream error bodies. Missing/invalid Grocy configuration returns `503`.

## Deletion safety findings

**Decision: blocked on Grocy v4.5.0.** Following the Phase 6B3 recipe-deletion safety standard, `DELETE /api/locations/{location_id}` is left unavailable (`405 Method Not Allowed`).

Evidence from Grocy v4.5.0 tagged upstream source and an isolated two-connection SQLite experiment running all 246 tagged migrations (`PRAGMA foreign_keys = ON`):

1. **Unconditional delete route:** `GenericEntityApiController::DeleteObject` (`DELETE /api/objects/locations/{id}`) checks `PERMISSION_MASTER_DATA_EDIT`, loads the row by ID, and calls `$row->delete()` with no expected version, reference check, or conditional precondition.
2. **No schema-level integrity:** Across all 37 tables in Grocy v4.5.0 there are **zero** foreign-key constraints and **zero** triggers on `locations`.
3. **Silent orphaning and view disappearance:** Deleting a referenced location succeeds without error and orphans:
   - `products.location_id` (`NOT NULL`) and `products.default_consume_location_id`
   - `stock.location_id` (making affected batches non-selectable in Pantrybox inventory)
   - `stock_log.location_id` (transaction history)
   - `cache__products_last_purchased.location_id`
   - `userfield_values` for `entity = 'locations'`
   - `user_settings` entries (`product_presets_location_id`) across household users (not fully inspectable via `/api/user/settings`)
   - In Grocy's own views, `uihelper_stock_current_overview`, `stock_current_locations`, and `uihelper_stock_journal` use `INNER JOIN locations l ON ... = l.id`, so deleting a referenced location silently drops affected products, stock-location rows, and journal history from those views.
4. **Unavoidable TOCTOU race:** A preflight dependency check followed by `DELETE /api/objects/locations/{id}` is not atomic. A competing write from Grocy's native UI or another API client between the final check and `DELETE` commits a new product/stock/history reference that Grocy then silently orphans. Pantrybox's process-local `location_lock` cannot serialize external Grocy writers.

**Prerequisite to revisit deletion:** An atomic Grocy-side check-and-delete contract (or transactional precondition) that rejects deletion when any product, stock, stock log, userfield, or user setting references the location in the same transaction, verified on an authorized disposable Grocy v4.5.0 instance under concurrent writer orderings.

## Test results

- **Focused location suite:** `python -m unittest discover -s tests -p test_locations.py -v` — **11 / 11 passed** (`0.405s`).
  - Covers retrieval/sorting/`no-store`, list-vs-detail `version` parity with omitted `userfields`, create + trim + read-back without side effects, invalid/duplicate/equivalent names (including inactive locations and unsupported fields), partial edits preserving ID and untouched fields, self-rename, description clearing, `is_freezer` toggling, stale version rejection, concurrent `POST`/`PATCH` lock serialization, invalid/missing IDs, explicit `405` deletion blocking for both referenced and unreferenced locations, Grocy unavailability/corrupt records/missing config sanitization, uncertain write non-retry + refresh recovery, and end-to-end product & inventory compatibility across location creation and renaming.
- **Full backend regression suite:** `python -m unittest discover -s tests` — **224 / 224 passed** (`7.542s`).
- Mock testing validates Pantrybox's contracts and safety guards; it does not establish real-Grocy destructive-operation safety.

## Compatibility limitations

- **Real-Grocy v4.5.0 verification pending (UNVERIFIED):** Must be exercised against an authorized disposable Grocy v4.5.0 instance during public release preparation (including HTMLPurifier behavior on punctuation, `is_freezer` serialization, and `userfields` parity).
- **Inactive locations:** `GET /api/locations` returns both active and inactive locations (with `active: false`) so users and validation can avoid duplicate names. Deactivating/reactivating locations is intentionally not exposed in F1A; existing `ProductService.setup()` and `InventoryService.details()` continue to list Grocy's `objects/locations` unchanged.
- **No deletion:** Storage locations must be managed conservatively (rename/edit in Pantrybox; deletion is not exposed).

## Frontend integration requirements for F1B

1. **List & display:** Call `GET /api/locations` to render storage locations with name, optional description, freezer indicator (`is_freezer`), and inactive badge when `active === false`.
2. **Create flow:** Call `POST /api/locations` with `{ name, description?, is_freezer }`. Trim display inputs, surface `409 duplicate` clearly (linking/highlighting the conflicting `location_id`), and refresh dependent selectors (`/api/product-catalog/options`, inventory views) after creation.
3. **Edit / rename flow:** Capture `version` from the loaded `LocationDetails` and send `PATCH /api/locations/{id}` with `expected_version` plus only changed fields. Send `description: null` (or `""`) to clear a description. Handle `409 stale` by prompting explicit refresh before re-applying edits.
4. **Uncertain write recovery:** On `502` with `detail.code === "uncertain"`, **never auto-retry**; lock the form/button and prompt the user to refresh `GET /api/locations` to confirm whether the change saved.
5. **No delete button:** Do not render a location delete action in F1B. If helpful, note that locations can be renamed safely while keeping existing products and inventory linked to the same location ID.
6. **Draft preservation:** When adding a location contextually from product/inventory forms, preserve in-progress form state and select the newly created location ID on return (matching the Phase 9D measurement-creation pattern).
