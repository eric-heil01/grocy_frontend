# Phase 9F4 — Saved-List JSON Import/Export

Implements safe, portable, non-destructive JSON export and reviewed transactional import for Pantrybox shared household saved lists.

> **Important:** JSON export/import is a portability tool for saved-list definitions only—it is **not** a substitute for full SQLite (`pantrybox.db`) and Grocy database backups.

Live Grocy 4.5.0 runtime compatibility remains **UNVERIFIED**.

## JSON schema and versioning

- **Format identifier:** `pantrybox.saved-lists`
- **Supported schema version:** `1` (unsupported versions or unknown fields are rejected with `422`)
- **Timestamped filename:** `pantrybox-saved-lists-YYYYMMDDTHHMMSSZ.json` (`Content-Disposition: attachment`)
- **Excluded by design:** Stock quantities, groceries, recipes, dinner plans, device dashboard/appearance preferences, API keys, Grocy URLs, TRMNL settings, and server configuration.

```json
{
  "format": "pantrybox.saved-lists",
  "schema_version": 1,
  "exported_at": "2026-12-12T18:55:00Z",
  "grocy_metadata_complete": true,
  "warnings": [],
  "lists": [
    {
      "id": "11111111-2222-4333-8444-555555555555",
      "name": "Household essentials",
      "items": [
        {
          "position": 0,
          "grocy_product_id": 10,
          "product_name": "Milk",
          "stock_unit_id": 5,
          "stock_unit_name": "bottle"
        }
      ]
    }
  ]
}
```

## Endpoint contracts (`backend/app/routes/saved_lists.py`)

All routes are registered ahead of `/{list_id}` and return `Cache-Control: no-store`. No export files are persisted on the server.

1. **`GET /api/saved-lists/export`** (optional repeated `list_ids=<uuid>`, max `50`):
   - Reads all lists (or only requested lists; `404` if any requested ID is missing) from one consistent SQLite `read_transaction` snapshot.
   - Enforces the unified portability limits before returning (`422 export_limit_exceeded` if `> 50` lists, any list has `> 250` items, `> 1,000` total items, or the pretty-printed JSON exceeds `512 KiB`; never silently truncates).
   - Empty exports (`0` lists) return `200` with `lists: []` and an explicit warning that empty export files cannot be imported.
   - Hydrates product names and stock-unit metadata via one bulk Grocy read (`objects/products`, `objects/quantity_units`).
   - If Grocy is unavailable, returns a metadata-only export (`grocy_metadata_complete: false`, `product_name: null`, `stock_unit_id: null`, `stock_unit_name: null`) with an explicit warning; missing metadata is never fabricated.
2. **`POST /api/saved-lists/import/preview`** (read-only; optional repeated `verify_product_ids=<int>`, max `1,000`):
   - Streams and enforces the `512 KiB` body limit (`413 payload_too_large`), validates JSON/schema/limits, detects ID and normalized-name conflicts against SQLite, builds a reusable `ProductMatchIndex` once per preview to propose safe destination product matches, returns fresh `verified_products` metadata for any requested `verify_product_ids` without extra Grocy HTTP requests, and returns `source_document_hash` plus a stateless `preview_fingerprint` binding the source document, source list/item structure, local SQLite state, and Grocy catalog.
   - Never mutates SQLite or Grocy.
3. **`POST /api/saved-lists/import/confirm`** (`201 Created`):
   - Streams and enforces the `512 KiB` body limit (`413 payload_too_large`) before JSON parsing (`parse_confirm_bytes()`), accepting `{ source_document_hash, preview_fingerprint, lists }` with explicit per-list actions (`create`, `create_copy`, `skip`) and contiguous per-item actions (`map`, `skip`).
   - Reconstructs the canonical source list/item structure directly from `lists` and verifies all mapped destination products are active in Grocy **outside** the SQLite write transaction (blocking with `502 grocy_unavailable` if Grocy is unreachable when mapped products exist).
   - Recomputes `preview_fingerprint` (binding source document + structure + fresh SQLite headers + Grocy catalog) and rechecks UUID/name conflicts and duplicate destination products inside one atomic SQLite `BEGIN IMMEDIATE` transaction.

## Resource limits

All portability operations share one consistent contract so every successfully generated nonempty export is structurally acceptable to `/api/saved-lists/import/preview`. Ordinary saved-list management is not restricted by these portability limits.

| Limit | Value |
| --- | --- |
| Max export JSON / import preview / confirmation body size | `512 KiB` (`524,288` bytes) |
| Max lists per export or import | `50` |
| Max items per exported or imported list | `250` |
| Max total items per export or import | `1,000` |

## Safe product-matching & mapping invalidation (`saved_list_portability.py`, `importDraftReconcile.ts`)

`ProductMatchIndex.build()` traverses the destination Grocy catalog **once** per preview to index active and inactive products by ID, normalized name, and `(normalized name, normalized stock-unit name)`. Numeric Grocy product IDs and numeric stock-unit IDs are installation-specific and are **never** trusted alone:

- **`exact_match`:** Active destination product matches `grocy_product_id`, normalized `product_name`, **and** normalized `stock_unit_name`.
- **`name_unit_match`:** Different numeric ID, but a unique active destination product matches normalized `product_name` and normalized `stock_unit_name`.
- **`ambiguous`:** Multiple active products share the normalized name, stock-unit name does not match or is missing, or source `product_name` was omitted (metadata-only export). Requires manual selection via `ProductPicker` or explicit skip.
- **`inactive`:** Matching destination product is inactive in Grocy; requires selecting an active product or skipping.
- **`missing`:** No matching active product found (explicitly warns when another product occupies the source numeric ID). Requires manual selection or skipping.
- **`grocy_unavailable`:** Grocy could not be reached; confirmation of mapped items is blocked until Grocy is available.
- **Mapping revalidation on refresh (`buildImportDrafts()`):** When refreshing a preview, the client sends retained mapped product IDs via `verify_product_ids` and compares each retained automatic or manual selection against fresh destination metadata (ID, active status, exact name, `unit_id`, and `unit_name`). Any changed, deactivated, missing, or unverifiable mapping is invalidated with an explicit error without silently substituting another product, while unaffected mappings, renamed list targets, and explicit skip decisions are preserved. Both `409 stale_preview` and failed preview refreshes block confirmation (`previewStale`) until a fresh preview succeeds.

Measurement conversions are never inferred, products are never auto-created, and multiple items resolving to the same destination product within one list are explicitly blocked (`422 duplicate_destination_product`) rather than silently collapsed.

## Conflict handling & transaction safeguards

- **Non-destructive only:** Existing lists are never overwritten, merged, replaced, or deleted.
- **UUID preservation vs. copy:** Non-conflicting lists default to `create` (preserving original UUID); lists with an existing UUID or normalized name conflict require either `create_copy` (assigns a fresh server UUID and non-conflicting name) or `skip`.
- **Source-bound staleness detection (not authentication):** `preview_fingerprint` binds the validated source document hash, exact source list IDs and contiguous `(source_position, source_grocy_product_id)` memberships, SQLite saved-list state, and Grocy catalog. It detects state drift and mismatched/omitted/substituted confirmation plans (`409 stale_preview`) without introducing new database tables; it is an integrity/freshness check, not an authentication mechanism.
- **Atomicity & race boundary:** All list and membership inserts (`revision = 1`, contiguous `display_position`) execute in a single SQLite `BEGIN IMMEDIATE` transaction; any failure rolls back the entire import. Grocy verification intentionally runs outside the SQLite write transaction so no database lock is held during HTTP I/O; as a result, a narrow race window remains if a destination product is deleted or deactivated in Grocy between verification and the local SQLite commit (handled gracefully on subsequent reads as `missing`/`inactive` without corrupting SQLite).
- **Uncertain-write recovery:** Import confirmation is never retried automatically. If an uncertain response occurs, the UI locks further import writes (`savedLists.import.recovery` in `sessionStorage`) and requires an explicit **Refresh saved lists** before trying again.
- **No dashboard auto-enablement:** Imported lists never modify device dashboard preferences (`pantrybox.preferences.v1`).

## Automated tests created or updated (not executed)

- **Backend (`backend/tests/test_saved_lists.py`):** All-list and selected-list export structure/order/filename/`Cache-Control: no-store`, exclusion of sensitive config and unrelated domain data, Grocy-unavailable metadata-only export, empty export warning + import rejection, unified `50`-list / `250`-item / `1,000`-item / `512 KiB` export limits (including oversized individual list returning `422 export_limit_exceeded` rather than `500`), invalid JSON/unsupported version/size/collection limits, single `ProductMatchIndex.build()` call per preview + `verify_product_ids` metadata lookup, cross-installation matching, source-bound confirmation rejecting altered `source_document_hash`/omitted memberships/substituted lists (`409 stale_preview`), bounded confirmation body (`413 payload_too_large` & `422` + `Cache-Control: no-store`), round-trip restore, conflicts, skipped items, duplicate destination blocking, atomic rollback, offline Grocy blocking (`502`), and zero Grocy mutations.
- **Frontend unit (`frontend/tests/saved-lists-api.test.mjs`, `frontend/tests/import-draft-reconcile.test.mjs`):** `exportSavedLists`/`previewSavedListImport` (`verify_product_ids`)/`confirmSavedListImport` (`source_document_hash`, `> 512 KiB` client guard, `export_limit_exceeded`, `stale_preview`, uncertain-write single-attempt check); mapping invalidation on destination product rename, unit change, deactivation, deletion, and Grocy unavailability while preserving unaffected mappings, edited names, and explicit skips.
- **Browser (`frontend/tests/browser/saved-list-portability.spec.ts`):** Desktop & mobile export download, round-trip import without enabling dashboard sections, cross-installation name/unit matching, conflict copy handling, `ProductPicker` manual mapping + duplicate-destination block + explicit item skip, uncertain-write `500` recovery lock + refresh unlock, `stale_preview` and failed preview refresh blocking confirmation, destination product rename invalidating retained mapping while preserving unaffected choices, zero Grocy mutations, and layout overflow checks.

Automated tests were created or updated but were not executed; GitHub Actions will perform validation.

## Remaining limitations

- JSON export/import covers saved-list definitions only and does not back up Grocy data, stock, or local device preferences.
- A narrow race boundary exists between read-only Grocy product verification and local SQLite transaction commit (documented above).
- Live Grocy 4.5.0 runtime compatibility remains **UNVERIFIED**.
