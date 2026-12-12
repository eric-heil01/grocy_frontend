# Phase 9F1 — Saved-List Persistence Architecture Decision

Status: **Approved with owner adjustments (backend implemented in [Phase 9F2A](phase-9f2a-saved-list-backend.md))**  
Target Grocy baseline: **v4.5.0** (upstream tag `grocy/grocy@v4.5.0`)  
Scope: Persistence investigation and architecture decision record.

### Approved adjustments applied for implementation

- **List identifiers:** Use server-generated UUIDv4 strings (`id TEXT PRIMARY KEY`) rather than auto-incrementing integers, supporting future portability and Phase 9F4 JSON import/export.
- **Revisions:** `revision` increments on every meaningful list metadata or membership change (rename, add, remove, reorder) and is required on rename, reorder, and delete.
- **Definition of "needs attention" (for future Phase 9F2B/9F3 dashboard views):** Out of stock (including products with a configured minimum of zero) **or** current stock below configured minimum. Expiry tracking is excluded.
- **JSON import/export:** Approved for a later assignment (Phase 9F4).

---

## 1. Approved requirements

Saved lists are reusable, manually curated collections of existing Grocy products (e.g., *Household essentials*, *Breakfast supplies*, *Baking supplies*, *Cleaning supplies*). They are **not** shopping lists; automatic favorites and usage-frequency calculations are out of scope.

- Create, rename, and delete named lists with stable identifiers.
- Many-to-many membership: a product can belong to multiple lists.
- Shared across all household devices; references existing Grocy `product_id` values without duplicating authoritative Grocy product/stock data.
- Removing membership never deletes a Grocy product; deleting a list never affects groceries, recipes, or inventory.
- Filter **Products** and **Inventory** views by saved list.
- Optional **Dashboard** sections with device-specific visibility, ordering, and display mode (*all items* vs. *items needing attention*).

---

## 2. Native Grocy mechanisms investigated (v4.5.0)

Inspected directly in `grocy/grocy@v4.5.0` source files (`grocy.openapi.json`, `routes.php`, `controllers/GenericEntityApiController.php`, `controllers/GenericEntityController.php`, `services/UserfieldsService.php`, and SQL `migrations/`):

1. **Product groups** (`product_groups`, `products.product_group_id`).
2. **User-defined fields on `products`** (`userfields`, `userfield_values`, `/api/userfields/{entity}/{objectId}`).
3. **User-defined entities & objects** (`userentities`, `userobjects`, `userfields`, `/api/objects/userobjects`).
4. **Shopping lists** (`shopping_lists`, `shopping_list`).
5. **Other native stores** (`user_settings`, `recipes`/`recipes_pos`, `locations`).

---

## 3. Evidence supporting or rejecting native Grocy mechanisms

All file references below are **verified directly in `grocy/grocy@v4.5.0` source** unless explicitly marked as an assumption.

| Mechanism | Verified upstream evidence (`grocy/grocy@v4.5.0`) | Decision |
| --- | --- | --- |
| **Product groups** | `migrations/0037.sql` & `0207.sql` define a single scalar `products.product_group_id INTEGER`; `grocy.openapi.json` (`ProductWithoutUserfields`) exposes one integer ID per product. Used by Grocy views (`migrations/0251.sql`, `0252.sql`). | **Rejected** — strictly 1-to-many; collides with existing household categories. |
| **Userfields on `products`** (`preset-checklist` or serialized text) | `UserfieldsService.php` defines 14 scalar/text field types (`checkbox`, `preset-checklist`, `text-multi-line`, etc.) with **no entity-reference type**. `SetValues()` blindly overwrites `userfield_values.value` (`UNIQUE(field_id, object_id)`) with no CAS/locking. `preset-checklist` binds values to preset names (not stable IDs). | **Rejected** — concurrent edits to the same product overwrite each other; renames/deletes require non-atomic fan-out updates across many products; exposes raw blobs in Grocy's UI. |
| **Userfields on `products`** (1 checkbox per list) | Requires creating/deleting `userfields` schema rows per list. `migrations/0183.sql` trigger `cascade_userfield_removal` contains a bug (`WHERE object_id = OLD.id AND field_id = OLD.id`), leaving orphaned `userfield_values` rows when a field is deleted. | **Rejected** — mutates Grocy schema on user actions, leaks orphaned rows on list deletion, pollutes product forms. |
| **Userentities + Userobjects** | `migrations/0085.sql`: `userobjects` has only `(id, userentity_id, row_created_timestamp)`; all attributes live in untyped `TEXT` `userfield_values` (`migrations/0178.sql`) under `entity = 'userentity-<name>'`. Creating one record requires two non-atomic HTTP calls (`POST /api/objects/userobjects` then `PUT /api/userfields/userentity-<name>/{id}`). `GenericEntityApiController::GetObjects('userobjects')` calls `UserfieldsService::GetFields('userobjects')`, returning zero fields (because fields are keyed to `'userentity-<name>'`, despite `migrations/0112.sql`'s view hack), so list queries cannot hydrate or filter userfields without N+1 calls. No composite uniqueness constraint, no FK, and **no `AFTER DELETE ON userobjects` trigger** (`migrations/0183.sql` cascades only `products`, `chores`, `batteries`), leaking orphans on every removal. | **Rejected** — non-atomic two-step writes, broken generic list hydration/filtering, duplicate-membership races, orphan leaks, and fragile coupling to Grocy admin UI (`userentities` can be edited/deleted in Grocy). |
| **Shopping lists** | `migrations/0062.sql`, `0087.sql`, `0251.sql`, `0252.sql`: Grocy aggregates `shopping_list` across all lists in `recipes_pos_resolved` and `uihelper_stock_current_overview` (`on_shopping_list`), and Pantrybox lists all `shopping_lists` on Groceries/Dashboard. | **Rejected** — interferes with Grocy shopping, recipe fulfillment, and Pantrybox groceries. |
| **Other (`user_settings`, `recipes`, `locations`)** | `user_settings` is a single-user key-value blob without CAS/locking (lost-update races, breaks with multiple Grocy users). `recipes` pollutes meal planning/fulfillment; `locations` is 1-to-many physical storage. | **Rejected** — concurrency hazards or semantic interference. |

**Conclusion of Investigation 1:** Grocy v4.5.0 provides **no safe native API mechanism** for transactional, race-free, many-to-many custom product collections without schema pollution, orphan leaks, or interference with core Grocy workflows.

---

## 4. SQLite fallback assessment

A minimal Pantrybox-owned SQLite metadata file (via Python 3.12's stdlib `sqlite3`, requiring **zero new Python dependencies** in `backend/requirements.txt`) directly satisfies every requirement:

- **Relational integrity:** Native many-to-many join table with composite `PRIMARY KEY (list_id, grocy_product_id)` preventing duplicates, and `ON DELETE CASCADE` from `saved_lists` to `saved_list_products` (`PRAGMA foreign_keys = ON`).
- **Strict authority boundary:** Stores only list metadata and `grocy_product_id` references—never product names, stock counts, units, or locations. Grocy remains the sole authority for all household product and stock data.
- **ACID transactions & concurrency:** `PRAGMA journal_mode = WAL`, `PRAGMA busy_timeout = 5000`, `BEGIN IMMEDIATE` write transactions, and an in-process `asyncio.Lock` (matching existing `measurement_lock` and `inventory_locks` in `backend/app/main.py`).
- **Stable identifiers:** Server-generated UUIDv4 primary keys (`TEXT PRIMARY KEY`) guarantee list IDs are never reused after deletion and remain portable across future JSON export/import (Phase 9F4).
- **Graceful handling of Grocy changes:** On read, IDs are hydrated against live Grocy `objects/products`. Inactive products are flagged; missing/deleted Grocy product IDs are **not** silently purged on read (protecting against transient Grocy errors or snapshot restores) and instead surface as removable "unavailable in Grocy" rows.
- **Portability & zero-config upgrades:** Works natively on Linux/macOS/Windows and inside `python:3.12-slim` Docker images with a single named Docker volume. Startup runs idempotent forward-only SQL migrations automatically; if local storage is unavailable, saved-list routes return `503` without affecting core Grocy features.

---

## 5. Comparison of viable approaches

| Criterion | Native Grocy (`userentities`/`userobjects`) | Native Grocy (`userfields` JSON blob) | Pantrybox-owned minimal SQLite |
| --- | --- | --- | --- |
| Many-to-many + uniqueness | No composite uniqueness; duplicate races | Per-product string; no cross-list atomicity | Native composite PK; zero duplicates |
| Atomic list create/rename/delete | 2+ HTTP calls; leaks orphan `userfield_values` | Fan-out N HTTP writes on delete/rename | Single ACID transaction with `ON DELETE CASCADE` |
| Concurrent household edits | Races on duplicate rows & partial creates | Lost updates on same product (`SetValues` overwrites) | Serialized WAL transactions + revision check |
| API query efficiency | N+1 `GET /userfields` per object | Bundled with `objects/products` | Single local query + existing Grocy reads |
| Grocy UI & upgrade safety | Pollutes master data; relies on undocumented view hack (`0112.sql`) | Exposes raw JSON in Grocy UI | Zero writes to Grocy; unaffected by Grocy schema changes |
| Backup & deployment | Included automatically in Grocy DB backup | Included automatically in Grocy DB backup | Requires persisting & backing up one small `pantrybox.db` volume |

---

## 6. Recommended persistence architecture and rationale

**Recommendation: Pantrybox-owned minimal SQLite metadata store** (using Python stdlib `sqlite3`, WAL mode, metadata-only schema).

**Rationale:**
1. Every native Grocy v4.5.0 mechanism fails on core safety invariants: `product_groups` cannot model many-to-many; `userfields` cannot avoid lost updates or schema/UI pollution; `userentities`/`userobjects` suffer from non-atomic two-step writes, broken bulk userfield hydration in `GenericEntityApiController::GetObjects()`, missing uniqueness constraints, and missing delete-cascade triggers.
2. SQLite adds zero runtime packages (`sqlite3` is in Python 3.12 stdlib), zero external database containers, and keeps Grocy 100% untouched—preserving Pantrybox's core principle of never mutating Grocy outside explicit, verified household actions.
3. The sole trade-off—one persistent Docker volume (`pantrybox_data`) to include in backups—is small, well-understood, and strictly safer than polluting or corrupting a household's authoritative Grocy database.

---

## 7. Proposed minimal data model

```sql
CREATE TABLE schema_migrations (
  version INTEGER PRIMARY KEY NOT NULL,
  applied_at TEXT NOT NULL
);

CREATE TABLE saved_lists (
  id TEXT PRIMARY KEY NOT NULL, -- UUIDv4 generated server-side
  name TEXT NOT NULL,
  name_key TEXT NOT NULL UNIQUE, -- NFKC + casefold + collapsed whitespace
  revision INTEGER NOT NULL DEFAULT 1 CHECK(revision >= 1),
  created_at TEXT NOT NULL,      -- UTC ISO-8601
  updated_at TEXT NOT NULL       -- UTC ISO-8601
);

CREATE TABLE saved_list_products (
  list_id TEXT NOT NULL REFERENCES saved_lists(id) ON DELETE CASCADE,
  grocy_product_id INTEGER NOT NULL CHECK(grocy_product_id > 0),
  display_position INTEGER NOT NULL DEFAULT 0 CHECK(display_position >= 0),
  added_at TEXT NOT NULL,        -- UTC ISO-8601
  PRIMARY KEY (list_id, grocy_product_id)
);

CREATE INDEX idx_saved_list_products_product ON saved_list_products(grocy_product_id);
```

- `name_key` enforces case/Unicode-insensitive unique list names (consistent with `products.py` and `measurements.py`).
- `revision` enables optimistic concurrency checks (`expected_revision`) on rename, reorder, and delete.
- No Grocy product attributes are stored.

---

## 8. Concurrency and data-integrity considerations

- **Connection pragmas:** Enable `PRAGMA foreign_keys = ON`, `PRAGMA journal_mode = WAL`, `PRAGMA synchronous = NORMAL`, and `PRAGMA busy_timeout = 5000` on every connection.
- **Write serialization:** Use `BEGIN IMMEDIATE` inside a FastAPI `app.state.saved_list_lock` (`asyncio.Lock`) and run blocking `sqlite3` calls via `asyncio.to_thread` so the event loop stays responsive.
- **Optimistic concurrency:** Rename, reorder, and delete accept `expected_revision` and reject stale requests with `409 stale` before mutating. Individual add/remove membership operations are idempotent-safe or return explicit `409 duplicate` / `404` without corrupting siblings.
- **Product validation on add:** Verify `grocy_product_id` exists (and is active) in Grocy via `GET objects/products/{id}` before inserting into `saved_list_products`; never write to Grocy.
- **Orphan / deleted-product resilience:** Reads join hydrated Grocy catalog maps in Python. Missing Grocy IDs return `status: "unavailable"` so users can inspect and explicitly remove them rather than losing data silently during a Grocy outage or restore.

---

## 9. Backup, restore, and deployment implications

- **Docker Compose (future phase):** Add a named volume (`pantrybox_data:/data`) mounted on the `api` service in `compose.yaml` and a configurable `PANTRYBOX_DB_PATH` (default `/data/pantrybox.db` in container, `./data/pantrybox.db` natively).
- **Upgrades:** Existing installations upgrading to Phase 9F2 automatically initialize `pantrybox.db` on first start; no existing Grocy data is migrated or modified.
- **Backup & restore:** Operators must back up `pantrybox.db` alongside Grocy's `grocy.db` using SQLite-safe backups (`sqlite3 ... ".backup ..."` or stopped container) rather than copying an active WAL database mid-write. Because `grocy_product_id` is scoped to a single Grocy instance, restoring Grocy to a matching backup preserves all references; restoring an older Grocy snapshot degrades gracefully with removable "unavailable" items.
- **Runtime limitation:** SQLite WAL requires a local POSIX/Windows filesystem (not NFS/SMB) and assumes single-host deployment (matching Pantrybox's single-worker `uvicorn` container in `backend/Dockerfile`).

---

## 10. Proposed API contracts

All routes live under `/api/saved-lists`, return `Cache-Control: no-store`, reject unknown fields (`extra="forbid"`), and never mutate Grocy:

| Method | Route | Purpose |
| --- | --- | --- |
| `GET` | `/api/saved-lists` | List all saved lists with `id`, `name`, `revision`, `product_ids`, and `item_count` |
| `POST` | `/api/saved-lists` | Create a list `{ name }` (`201`, `409 duplicate`, `422` validation) |
| `GET` | `/api/saved-lists/{list_id}` | List details + live-hydrated Grocy product summaries (active/inactive/unavailable) and optional stock summary |
| `PATCH` | `/api/saved-lists/{list_id}` | Rename `{ name, expected_revision }` (`409 stale` / `409 duplicate`) |
| `DELETE` | `/api/saved-lists/{list_id}` | Delete list and cascade local memberships (`expected_revision` query/header or body; never touches Grocy) |
| `POST` | `/api/saved-lists/{list_id}/products` | Add `{ grocy_product_id }` after verifying active Grocy product (`201`, `409 duplicate`, `404`/`422`) |
| `DELETE` | `/api/saved-lists/{list_id}/products/{product_id}` | Remove one membership row (works even if product was deleted in Grocy) |
| `PUT` | `/api/saved-lists/{list_id}/order` | Optional explicit reorder `{ product_ids: [...], expected_revision }` |

*(Assumption: exact dashboard hydration payload—whether fetched per saved-list section via `GET /api/saved-lists/{list_id}` or bundled into a dedicated dashboard summary endpoint—should be finalized during Phase 9F2 design to avoid inflating `/api/dashboard` latency when no saved-list sections are enabled.)*

---

## 11. Frontend integration points

Verified in existing frontend modules (no files modified in this phase):

- **`frontend/src/theme/preferences.ts`:** `DashboardSectionId` is currently a fixed 5-item union (`'dinner' | 'groceries' | 'week' | 'lowstock' | 'actions'`) in `pantrybox.preferences.v1`. Extend `DashboardSectionPref` to support dynamic keys (`` `saved-list:${number}` ``) and per-section `displayMode?: 'all' | 'attention'` while keeping `normalizeDashboardSections()` resilient when a saved list is renamed or deleted.
- **`frontend/src/Settings.tsx`:**
  - `02 // Household & Dashboard Layout` (lines 184–249) already manages per-device dashboard section ordering and visibility; extend it to list saved lists (default hidden) with `All items` / `Needs attention` mode toggles.
  - `Household measurements` (lines 250–257) sets the UX precedent for shared household management in Settings; add a sibling **Household saved lists** management panel (create, rename, delete lists) clearly distinguished from local-only device preferences.
- **`frontend/src/App.tsx`:** `DashboardHome` (`renderSection`, lines 77–260) renders enabled `preferences.dashboardSections`; add a branch for `` `saved-list:${number}` `` sections. Add a `savedListRevision` counter in `AppShell` (alongside `productRevision` / `groceryRevision`) so edits immediately refresh Products, Inventory, Settings, and Dashboard.
- **`frontend/src/Products.tsx`:** Add a saved-list filter next to `Search products` in `Browse products` (lines 344–389), and a membership editor (add/remove product across saved lists) inside `Product details` (lines 275–342).
- **`frontend/src/Inventory.tsx`:** Add a saved-list filter inside `.overview-toolbar` alongside `Search inventory` (lines 723–744), clearly indicating when filtered list items are currently out of stock (`amount === 0`).

---

## 12. Remaining uncertainties and verification requirements

1. **Definition of "items needing attention" (resolved):** Out of stock (including `min_stock_amount == 0`) or current stock below `min_stock_amount`; expiry tracking is excluded.
2. **Container user & volume permissions (verify on non-root hardening):** `backend/Dockerfile` currently runs as root in `python:3.12-slim`; if hardened to a non-root user later, volume ownership for `/data` must be verified in Docker Compose CI.
3. **Live Grocy 4.5.0 verification (unverified):** All upstream findings remain verified against `grocy/grocy@v4.5.0` source code rather than a live Grocy runtime.
4. **Export / portability (resolved):** JSON import/export is scheduled for Phase 9F4.
