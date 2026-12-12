# Phase 9F2A — Saved-List Persistence and Backend API

Backend-only implementation of the approved [Phase 9F1 saved-list persistence architecture](phase-9f1-saved-list-architecture.md). Introduces a minimal Pantrybox-owned SQLite metadata database (Python stdlib `sqlite3`, zero added dependencies) and FastAPI routes under `/api/saved-lists`. Frontend UI, stock/attention calculations, and Phase 9F4 JSON import/export are intentionally excluded.

Live Grocy compatibility remains **UNVERIFIED** against a real Grocy instance.

## Final SQLite schema (version 1)

Implemented in `backend/app/database.py`:

```sql
CREATE TABLE schema_migrations (
    version INTEGER PRIMARY KEY NOT NULL,
    applied_at TEXT NOT NULL
);

CREATE TABLE saved_lists (
    id TEXT PRIMARY KEY NOT NULL,                 -- Server-generated UUIDv4
    name TEXT NOT NULL,                           -- 1..100 printable chars, no control chars
    name_key TEXT NOT NULL UNIQUE,                -- NFKC + casefold + collapsed whitespace
    revision INTEGER NOT NULL DEFAULT 1 CHECK(revision >= 1),
    created_at TEXT NOT NULL,                     -- UTC ISO-8601
    updated_at TEXT NOT NULL                      -- UTC ISO-8601
);

CREATE TABLE saved_list_products (
    list_id TEXT NOT NULL REFERENCES saved_lists(id) ON DELETE CASCADE,
    grocy_product_id INTEGER NOT NULL CHECK(grocy_product_id > 0),
    display_position INTEGER NOT NULL DEFAULT 0 CHECK(display_position >= 0),
    added_at TEXT NOT NULL,                       -- UTC ISO-8601
    PRIMARY KEY (list_id, grocy_product_id)
);

CREATE INDEX idx_saved_list_products_product
    ON saved_list_products (grocy_product_id);
```

No authoritative Grocy attributes (product names, quantities, units, locations) are stored in SQLite.

## Database configuration & deployment

- **Environment variable:** `PANTRYBOX_DB_PATH`
  - **Docker container default:** `/data/pantrybox.db` (set in `backend/Dockerfile` and `compose.yaml` via `${PANTRYBOX_DB_PATH:-/data/pantrybox.db}`).
  - **Native development default:** `backend/data/pantrybox.db` (gitignored alongside `*.db*` WAL/SHM/journal files).
  - `:memory:` and `file:` URI paths are rejected so storage never silently degrades to ephemeral memory.
- **Persistent Docker volume:** `compose.yaml` mounts the named volume `pantrybox_data:/data` on the `api` service only. Existing overrides (`compose.grocy-network.yaml`) remain compatible, and Grocy's container/storage is untouched.
- **Automatic initialization & upgrades:** On first saved-list access (or explicit `initialize_database()`), the parent directory is created if missing, schema version `1` is applied atomically inside `BEGIN IMMEDIATE`, and repeated initialization is a no-op. Existing installations upgrading require no manual DB setup.
- **Connection pragmas:** Every connection sets `PRAGMA foreign_keys = ON`, `PRAGMA busy_timeout = 5000`, `PRAGMA journal_mode = WAL`, and `PRAGMA synchronous = NORMAL` with `isolation_level=None` (explicit `BEGIN DEFERRED` / `BEGIN IMMEDIATE`). Blocking SQLite calls run off the event loop via `asyncio.to_thread`.

## API contracts (`/api/saved-lists`)

All responses include `Cache-Control: no-store`. Request bodies use `extra="forbid"`. List IDs are validated UUIDs; product IDs and revisions are strict positive integers.

| Method | Route | Request | Response | Key error codes |
| --- | --- | --- | --- | --- |
| `GET` | `/api/saved-lists` | — | `200` `list[SavedListSummary]` (`id`, `name`, `revision`, `product_ids`, `item_count`, `created_at`, `updated_at`) | `503 storage_unavailable` |
| `POST` | `/api/saved-lists` | `{ name }` | `201` `SavedListSummary` | `409 duplicate`, `422`, `503` |
| `GET` | `/api/saved-lists/{list_id}` | — | `200` `SavedListDetail` (`grocy_available`, ordered `items[]` with `status`) | `404 not_found`, `422`, `503` |
| `PATCH` | `/api/saved-lists/{list_id}` | `{ name, expected_revision }` | `200` `SavedListSummary` | `404`, `409 stale` / `duplicate`, `422`, `503` |
| `DELETE` | `/api/saved-lists/{list_id}?expected_revision=N` | query `expected_revision` | `200` `{ ok: true, id }` | `404`, `409 stale`, `422`, `503` |
| `POST` | `/api/saved-lists/{list_id}/products` | `{ grocy_product_id }` | `201` `SavedListSummary` | `404 not_found` / `product_not_found`, `409 duplicate`, `422 inactive_product`, `502`/`503` |
| `DELETE` | `/api/saved-lists/{list_id}/products/{product_id}` | — | `200` `SavedListSummary` | `404 not_found` / `membership_not_found`, `422`, `503` |
| `PUT` | `/api/saved-lists/{list_id}/order` | `{ product_ids, expected_revision }` | `200` `SavedListSummary` | `404`, `409 stale`, `422 validation`, `503` |

Deterministic ordering: lists are ordered by `(name_key ASC, id ASC)`; memberships are ordered by `(display_position ASC, grocy_product_id ASC)`.

## Revision & concurrency behavior

- `revision` starts at `1` and increments with `updated_at` on every meaningful mutation (rename, add membership, remove membership, reorder).
- No-op renames (exact same display `name`) and no-op reorders (exact same order) return the current summary without incrementing `revision`.
- Rename, delete, and reorder require `expected_revision` and reject stale values with `409 stale` inside an atomic `BEGIN IMMEDIATE` transaction.
- Duplicate membership additions return `409 duplicate` (enforced by SQLite's composite primary key and pre-check).
- `POST /api/saved-lists/{list_id}/products` verifies the Grocy product **outside** any SQLite write transaction so Grocy HTTP latency never holds a SQLite write lock; SQLite's `BEGIN IMMEDIATE` + constraints (supplemented by `app.state.saved_list_lock`) guarantee consistency on commit.

## Grocy authority boundaries & failure isolation

- Saved-list endpoints **never** write to Grocy.
- Adding a product requires a live `GET objects/products/{id}` confirmation that the product exists and is active; if Grocy is unreachable or unconfigured, unverified products are rejected (`502`/`503`).
- Removing a membership and deleting a list never contact Grocy and succeed even when Grocy is down.
- `GET /api/saved-lists/{list_id}` hydrates memberships via a single parallel bulk catalog read (`objects/products`, `objects/quantity_units`, `objects/locations`) — never per-product calls — distinguishing four item states: `active`, `inactive`, `missing` (confirmed absent in Grocy), and `unavailable` (`grocy_available: false` when Grocy cannot be queried reliably). Stale references are never silently purged.
- **Database failure isolation:** If `PANTRYBOX_DB_PATH` is unwritable, corrupt, invalid, or contains a `schema_migrations` version newer than `1`, Pantrybox never deletes, overwrites, or resets the file (newer schemas are detected before WAL pragma writes) and never falls back to `:memory:`. Saved-list routes return sanitized `503 storage_unavailable` while `/health`, Groceries, Inventory, Products, Meals, Recipes, and Measurements continue normally.

## Backup, restore, and operational notes

- **Separate from Grocy backups:** Existing Grocy backups (`grocy.db`) do **not** automatically include Pantrybox's `pantrybox.db`. Back up the `pantrybox_data` Docker volume (or local `PANTRYBOX_DB_PATH`) alongside Grocy.
- **SQLite-safe backup (WAL warning):** Because the database uses WAL mode (`pantrybox.db`, `pantrybox.db-wal`, `pantrybox.db-shm`), **do not copy `pantrybox.db` with `cp` while the API container is actively writing**, which can produce a corrupt or incomplete snapshot. Use SQLite's online backup API from inside the container or stop the API container first:
  ```sh
  docker compose exec -T api python -c "import sqlite3; src=sqlite3.connect('/data/pantrybox.db'); dst=sqlite3.connect('/tmp/pantrybox-backup.db'); src.backup(dst); dst.close(); src.close()"
  docker compose cp api:/tmp/pantrybox-backup.db ./pantrybox-backup.db
  docker compose exec -T api rm -f /tmp/pantrybox-backup.db
  ```
- **Restore:** Stop the `api` container, replace `/data/pantrybox.db` (removing any stale `-wal`/`-shm` sidecar files from the previous database), and start `api`.
- **Storage permissions & deployment:** The current `python:3.12-slim` API container runs as root and owns `/data`. If hardened to a non-root user in a future change, ensure `/data` permissions match the container UID. SQLite WAL assumes single-host local filesystem storage (not NFS/SMB).

## Automated tests created (not executed)

Created [backend/tests/test_saved_lists.py](../backend/tests/test_saved_lists.py) covering: first-start and repeated initialization, reopen persistence, UUIDv4 IDs, list CRUD, normalized duplicate names, validation, many-to-many sharing, duplicate membership prevention, Grocy-independent removal and cascade deletion, deterministic ordering, valid/invalid/no-op reorders, revision increments and stale rejections, concurrent multi-threaded SQLite writes, missing/inactive/unreachable Grocy product checks, four-state hydration, DB unavailability and newer-schema isolation, and zero Grocy mutations. **Not executed locally; GitHub Actions will validate.**

## Remaining limitations

- **Grocy product ID scoping:** `grocy_product_id` values are scoped to one Grocy database. Replacing Grocy with a fresh or renumbered database can cause saved-list references to point to missing or different products until reconciled (JSON import/export is planned for Phase 9F4).
- **Deferred work:** Frontend UI, product/inventory filtering, dynamic dashboard sections, stock attention calculations, and JSON import/export are out of scope for Phase 9F2A.
- **Live Grocy compatibility:** Unverified against a live Grocy 4.5.0 instance.
