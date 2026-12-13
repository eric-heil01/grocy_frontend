# Phase 9F3B — Dashboard Customization

Exposes per-device dashboard customization for shared household saved-list sections inside **Settings → Household & Dashboard Layout**, extends the local `PreferencesProvider` with saved-list section management actions, and resolves all four Phase 9F3A source-review findings. Phase 9F4 JSON import/export, cloud preference sync, and live Grocy mutation features remain out of scope.

Live Grocy 4.5.0 runtime compatibility remains **UNVERIFIED**.

## Phase 9F3A review findings resolved

1. **Independent dashboard rendering (`frontend/src/App.tsx`):** Decoupled built-in `/api/dashboard` rendering from `/api/saved-lists/dashboard`. Built-in sections and saved-list sections now have independent loading, error, and retry states (`Try again` vs. per-section `Retry`) while preserving configured `visibleSections` ordering. A failure in `/api/dashboard` no longer hides enabled saved-list cards, and a saved-list failure never blocks built-in cards.
2. **No stale stock presentation during refresh (`frontend/src/SavedListDashboardSection.tsx`):** While a refresh is in flight (`loading === true`), saved-list cards render a clean `REFRESHING` placeholder (`Refreshing saved-list stock...`) instead of continuing to present prior quantities or attention counts as current, while keeping `AbortController` + monotonic sequence protection intact.
3. **Strict bulk response validation (`frontend/src/savedListsApi.ts`):** Strengthened `getSavedListDashboard()` validation to verify that every requested UUID appears in either `lists` or `missing_list_ids` (never both, no duplicates, no unexpected IDs), `entry.product_ids` matches `entry.items` in exact order without duplicates, top-level and per-entry availability flags agree, and `attention_count` / `unavailable_count` match the returned item assessments.
4. **Enforced 25-section limit without silent discard (`frontend/src/theme/preferences.ts`, `PreferencesContext.tsx`, `Settings.tsx`, `App.tsx`):** Removed silent truncation in `normalizeDashboardSections()`. Normal UI prevents configuring more than `25` saved-list sections with clear status messaging (`"{n} OF 25 CONFIGURED"` and disabled add controls at the limit). If a stored preference file already exceeds 25 entries, all configured sections are preserved and both Settings and Dashboard display an explicit alert instructing the user to remove extra sections rather than silently dropping data or issuing an invalid bulk request.

## Dashboard customization interface (`Settings.tsx`, `Settings.css`)

- **Unified ordered section list:** Built-in sections and configured `saved-list:<uuid>` sections appear in one ordered list under **02 // Household & Dashboard Layout (THIS DEVICE ONLY)** so users can reorder saved lists alongside built-in panels with the existing accessible `↑` / `↓` buttons and `Shown` / `Hidden` toggles (no drag-and-drop dependencies).
- **Adding & removing saved-list sections:** Users pick from unconfigured household saved lists (preventing duplicate sections) and click **Add to dashboard** (defaulting to `All items`). Removing a section only updates local device preferences and never deletes the underlying shared household saved list.
- **Per-section display mode:** Each configured saved-list section provides a `Display mode` selector switching between `All items` (`all`) and `Needs attention` (`attention`) using the authoritative backend stock assessments without affecting memberships, inventory, groceries, or other devices.
- **Contextual creation workflow:** When no household saved lists exist yet, Settings displays a **Create a saved list** action that expands and scrolls to `SavedListManager`. Creating a list updates `savedListRevision` so the new list immediately appears in the dashboard selector without a page reload and without auto-enabling it on the dashboard.

## Device-specific persistence (`preferences.ts`, `PreferencesContext.tsx`, `usePreferences.ts`)

- Stored in the existing browser-local `pantrybox.preferences.v1` key under `dashboardSections` using stable `saved-list:<uuid>` entries (`{ id, visible, mode }`).
- Added `addSavedListSection`, `removeSavedListSection`, and `setSavedListSectionMode` to `PreferencesProvider`.
- Existing built-in preferences remain valid; saved-list sections remain disabled by default on existing and new devices.
- Renaming a shared saved list automatically preserves its UUID-based dashboard configuration and display mode.
- Resetting local device preferences (`Reset to defaults`) restores only the five built-in sections and never deletes shared household saved lists.

## Deleted vs. temporarily unavailable lists

- **Confirmed deletion:** When `GET /api/saved-lists` succeeds and a configured UUID is absent, Settings labels the entry `Deleted saved list`, explains it no longer exists in the household, disables mode editing, and lets the user **Remove** it while preserving unrelated preferences.
- **Temporary unavailability:** When `GET /api/saved-lists` fails (e.g., SQLite `503`), Settings preserves every configured saved-list section without marking any as deleted, keeps built-in section controls usable, and provides a **Refresh saved lists** button.

## Automated tests created or updated (not executed)

- **Frontend unit (`frontend/tests/saved-lists-api.test.mjs`, `frontend/tests/preferences.test.mjs`):** Strict `getSavedListDashboard()` rejection of unaccounted/duplicate/unexpected/overlapping list IDs, mismatched `product_ids`/`items`, and inconsistent `attention_count`/`unavailable_count`; non-truncating preservation of `> 25` stored saved-list sections in `normalizeDashboardSections()`.
- **Browser (`frontend/tests/browser/saved-list-dashboard.spec.ts`):** Independent saved-list rendering during `/api/dashboard` failure; hiding stale quantities during refresh; full Settings customization workflow (contextual create without auto-enable, add/reorder/toggle/mode change, persistence across reload, fresh-context device isolation, UUID survival across rename, `503` storage unavailability preserving settings + recovery, confirmed deletion removal vs. non-destructive section removal, 25-section limit warnings in Settings and Dashboard, zero unintended Grocy mutations, and desktop/mobile layout checks).

Automated tests were created or updated but were not executed; GitHub Actions will perform validation.

## Remaining limitations

- JSON import/export of saved lists is deferred to Phase 9F4.
- Saved-list dashboard sections remain read-only (no inline stock mutations or grocery actions).
- Live Grocy 4.5.0 runtime compatibility remains **UNVERIFIED**.
