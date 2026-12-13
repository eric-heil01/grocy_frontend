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

1. **`GET /api/saved-lists/export`** (optional repeated `list_ids=<uuid>`, max `200`):
   - Reads all lists (or only requested lists; `404` if any requested ID is missing) from one consistent SQLite `read_transaction` snapshot.
   - Hydrates product names and stock-unit metadata via one bulk Grocy read (`objects/products`, `objects/quantity_units`).
   - If Grocy is unavailable, returns a metadata-only export (`grocy_metadata_complete: false`, `product_name: null`, `stock_unit_id: null`, `stock_unit_name: null`) with an explicit warning; missing metadata is never fabricated.
2. **`POST /api/saved-lists/import/preview`** (read-only):
   - Streams and enforces the `512 KiB` size limit (`413 payload_too_large`), validates JSON/schema/limits, detects ID and normalized-name conflicts against SQLite, proposes safe destination product matches against Grocy, and returns a SHA-256 `preview_fingerprint` over current SQLite saved-list state and the Grocy product catalog.
   - Never mutates SQLite or Grocy.
3. **`POST /api/saved-lists/import/confirm`** (`201 Created`):
   - Accepts `{ preview_fingerprint, lists }` with explicit per-list actions (`create`, `create_copy`, `skip`) and per-item actions (`map`, `skip`).
   - Verifies all mapped destination products exist and are active in Grocy **outside** the SQLite write transaction (blocks with `502 grocy_unavailable` if Grocy is unreachable when mapped products exist).
   - Revalidates `preview_fingerprint`, UUID conflicts, normalized name conflicts, and duplicate destination products inside one atomic SQLite `BEGIN IMMEDIATE` transaction.

## Resource limits

| Limit | Value |
| --- | --- |
| Max import file / request size | `512 KiB` (`524,288` bytes) |
| Max lists per export | `200` |
| Max lists per import | `50` |
| Max items per imported list | `250` |
| Max total items per import | `1,000` |

## Safe product-matching rules (`backend/app/saved_list_portability.py`)

Numeric Grocy product IDs and numeric stock-unit IDs are installation-specific and are **never** trusted alone:

- **`exact_match`:** Active destination product matches `grocy_product_id`, normalized `product_name`, **and** normalized `stock_unit_name`.
- **`name_unit_match`:** Different numeric ID, but a unique active destination product matches normalized `product_name` and normalized `stock_unit_name`.
- **`ambiguous`:** Multiple active products share the normalized name, stock-unit name does not match or is missing, or source `product_name` was omitted (metadata-only export). Requires manual selection via `ProductPicker` or explicit skip.
- **`inactive`:** Matching destination product is inactive in Grocy; requires selecting an active product or skipping.
- **`missing`:** No matching active product found (explicitly warns when another product occupies the source numeric ID). Requires manual selection or skipping.
- **`grocy_unavailable`:** Grocy could not be reached; confirmation of mapped items is blocked until Grocy is available.

Measurement conversions are never inferred, products are never auto-created, and multiple items resolving to the same destination product within one list are explicitly blocked (`422 duplicate_destination_product`) rather than silently collapsed.

## Conflict handling & transaction safeguards

- **Non-destructive only:** Existing lists are never overwritten, merged, replaced, or deleted.
- **UUID preservation vs. copy:** Non-conflicting lists default to `create` (preserving original UUID); lists with an existing UUID or normalized name conflict require either `create_copy` (assigns a fresh server UUID and non-conflicting name) or `skip`.
- **Staleness detection:** Any change to SQLite saved lists or the destination Grocy catalog between preview and confirmation invalidates `preview_fingerprint` and returns `409 stale_preview`, requiring a fresh preview while preserving unfinished UI selections.
- **Atomicity & race boundary:** All list and membership inserts (`revision = 1`, contiguous `display_position`) execute in a single SQLite `BEGIN IMMEDIATE` transaction; any failure rolls back the entire import. Grocy verification intentionally runs outside the SQLite write transaction so no database lock is held during HTTP I/O; as a result, a narrow race window remains if a destination product is deleted or deactivated in Grocy between verification and the local SQLite commit (handled gracefully on subsequent reads as `missing`/`inactive` without corrupting SQLite).
- **Uncertain-write recovery:** Import confirmation is never retried automatically. If an uncertain response occurs, the UI locks further import writes (`savedLists.import.recovery` in `sessionStorage`) and requires an explicit **Refresh saved lists** before trying again.
- **No dashboard auto-enablement:** Imported lists never modify device dashboard preferences (`pantrybox.preferences.v1`).

## Automated tests created or updated (not executed)

- **Backend (`backend/tests/test_saved_lists.py`):** All-list and selected-list export structure/order/filename/`Cache-Control: no-store`, exclusion of sensitive config and unrelated domain data, Grocy-unavailable metadata-only export, invalid JSON/unsupported version/size/collection limits, cross-installation matching (`exact_match`, `name_unit_match`, conflicting numeric ID, numeric unit-ID non-equivalence, ambiguous, inactive), round-trip restore, name/UUID conflicts, skipped items, duplicate destination rejection, staleness detection (`409 stale_preview`), atomic multi-list rollback, offline Grocy blocking (`502`), and zero Grocy mutations.
- **Frontend unit (`frontend/tests/saved-lists-api.test.mjs`):** `exportSavedLists`, `previewSavedListImport`, and `confirmSavedListImport` contract validation, `> 512 KiB` client guard, `stale_preview` mapping, and uncertain-write single-attempt enforcement.
- **Browser (`frontend/tests/browser/saved-list-portability.spec.ts`):** Desktop & mobile export download, round-trip import without enabling dashboard sections, cross-installation name/unit matching, conflict copy resolution, `ProductPicker` manual resolution + duplicate destination block + explicit item skip, uncertain-write `500` recovery lock + refresh unlock, zero Grocy mutations, and layout overflow checks.

Automated tests were created or updated but were not executed; GitHub Actions will perform validation.

## Remaining limitations

- JSON export/import covers saved-list definitions only and does not back up Grocy data, stock, or local device preferences.
- A narrow race boundary exists between read-only Grocy product verification and local SQLite transaction commit (documented above).
- Live Grocy 4.5.0 runtime compatibility remains **UNVERIFIED**.
