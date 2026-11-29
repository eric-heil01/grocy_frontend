# Editing household recipes

Open a recipe in **Meals → Browse recipes**, then choose **Edit recipe**. The editor keeps changes in a per-recipe draft. **Save changes** shows the intended updates, additions and removals. **Confirm changes** sends those changes to Grocy. Real-Grocy integration is **UNVERIFIED**. The implementation was checked against Grocy v4.5.0 source and tested with an isolated in-memory fixture.

## What can be edited

| Part of a recipe | Editing behavior |
| --- | --- |
| Recipe header | Change the name or positive base servings of a `type=normal` recipe. The existing ID, desired servings, picture, userfields and other header fields are preserved. Meal-plan day, week and shadow records are excluded on the server. |
| Preparation instructions | Empty descriptions, literal text that round-trips unchanged, and the simple paragraph/line-break format produced by this app can be edited. Other HTML is shown as readable text with a formatting notice. The original description is omitted from unrelated updates. |
| Ordinary ingredients | Add a row, switch products, change quantity, edit a plain-text note, or explicitly remove a position. Existing rows are addressed by Grocy position ID, even when two rows have the same product. Changing a quantity can omit the existing note entirely. |
| Measurements and extra settings | Quantities use the active product's current stock unit. A different preferred unit, single-unit stock check, formula, special stock handling or unrecognized position field blocks product and quantity changes for that row. Notes can be changed independently. Removal requires a simple row without a group or custom data. |
| Included recipes | Direct nesting links stay in Grocy. The editor identifies their presence and leaves their servings, child recipes and child ingredients intact. |
| Ingredient order | Move up and Move down preserve the order of the draft, including across navigation and refresh. New positions are submitted in their relative draft order. Grocy v4.5.0 exposes no saved position-order field. Reopening a saved recipe uses Grocy's order. |

### Upstream contract

Grocy's generic `PUT objects/{entity}/{id}` passes the supplied fields to the existing row's update method. This supports changing only the intended columns. A normal recipe uses `objects/recipes/{id}`. Each direct ingredient has its own `recipes_pos.id` and a parent `recipe_id`. Additions use `POST objects/recipes_pos` and require a positive `created_object_id` receipt. Explicit removal uses `DELETE objects/recipes_pos/{position_id}`. [Grocy v4.5.0 OpenAPI](https://github.com/grocy/grocy/blob/v4.5.0/grocy.openapi.json) · [Generic entity controller](https://github.com/grocy/grocy/blob/v4.5.0/controllers/GenericEntityApiController.php)

The native recipe form and service distinguish direct positions from `recipes_nestings`. In ordinary mode a position's raw amount is in stock units, even when `qu_id` expresses a different preferred display unit. Single-unit stock checking and variable amounts have separate semantics. The editor preserves these representations and leaves unit conversions to Grocy. The schema identifies positions independently of their placement on screen. [Native recipe form](https://github.com/grocy/grocy/blob/v4.5.0/views/recipeform.blade.php) · [Recipes service](https://github.com/grocy/grocy/blob/v4.5.0/services/RecipesService.php) · [Position schema](https://github.com/grocy/grocy/blob/v4.5.0/migrations/0045.sql)

Grocy stores preparation in the HTML `description` field and sanitizes incoming strings. For supported instructions the app uses Phase 6B1's paragraph encoder, numeric character references for literal special characters, and line breaks. It verifies the stored representation after a write. New names and notes accept literal text and reject HTML character references. The library's text projection is for display. It cannot reconstruct arbitrary markup. [Request sanitization](https://github.com/grocy/grocy/blob/v4.5.0/controllers/BaseApiController.php)

## Frontend editing API

| Method and route | Contract |
| --- | --- |
| `GET /api/recipe-edits/{recipe_id}` | Returns editable detail, a snapshot version, instruction and row capabilities, and an indicator for included recipes. |
| `POST /api/recipe-edits/{recipe_id}/review` | Requires the version. Accepts changed header fields, `rows` with product, stock unit and amount, optional row notes, a `notes` map for note-only edits, and explicit `removed` position IDs. A new row has a null or omitted ID. An omitted existing position is untouched. Produces an opaque ticket and ordered review without writing to Grocy. |
| `POST /api/recipe-edits/reviews/{ticket}/confirm` | Applies the reviewed changes in sequence. Returns the state, ordered descriptions, number of verified steps and whether another explicit confirmation is available. |
| `GET /api/recipe-edits/reviews/{ticket}` | **Check saved steps** reads the current records and compares them with the last verified snapshot and pending step. |
| `POST /api/recipe-edits/reviews/{ticket}/close` | Closes a ticket and abandons its remaining steps. The editor asks the user to compare the saved recipe in Grocy before discarding a draft with a possible write. This endpoint only clears local recovery state. |

The snapshot covers the entire raw header, all direct positions and all direct nesting links. The backend checks record identity, ownership and uniqueness, then fingerprints the snapshot. Review rejects a different version with HTTP 409. Product, unit and stock-handling settings are checked at review and again before a quantity change or removal. HTTP 422 covers invalid or unsupported changes, 410 an unavailable ticket and 423 another unfinished save for the recipe.

## Interruption and recovery

The server records a pending step before issuing its write. Between steps, it compares the full read-back to the expected state, including unrelated fields and records. For a new ingredient it also checks that Grocy returned a new ID belonging to the recipe. Verified steps are retained on the ticket. Recovery never compensates by removing an added row or restoring an old value.

| Result | What to do |
| --- | --- |
| Complete | The editor returns to the recipe after all steps verify. |
| Stale | Compare the draft with the current recipe. Reopen a fresh draft to apply changes to the newer version. |
| Partial | Choose **Check saved steps**. Where Grocy matches the verified steps, **Confirm changes** can apply the remaining steps. |
| Uncertain | Check the saved steps. A known position or header may be verified by its ID and the complete expected snapshot. If a POST receipt was lost, matching product names or amounts cannot identify the new row. Inspect Grocy manually before closing the draft. |

Confirmations are serialized in this backend process. A pending or partly completed ticket blocks competing confirmations for the same recipe. Tickets expire after 24 hours of inactivity and are lost on restart. A single backend worker is required for this in-memory recovery history. A lost or expired history requires manual comparison with Grocy. Snapshot checks detect changes at read boundaries. Grocy provides no atomic compare-and-swap or multi-object transaction across these requests, so an external writer can change a record between a check and a write.

## Session drafts and product creation

The tab stores each draft under `pantrybox.draft.v1.recipes.edit.<recipe_id>.v1`. It records the original recipe version, raw input strings, selected products, Grocy position IDs, stable row keys, row order, removals and a possible save ticket. In-app navigation keeps visited editors mounted. Session storage restores input after refresh when available. The browser can warn on unload while a draft is dirty. A restored ticket enables a read-back check. A reviewed confirmation is never restored or submitted automatically.

**Create new product** uses the same product picker, dialog and typed return context as recipe creation. The context carries the editor route, draft, row and focus target. On success the real product ID goes to that row and focus goes to its quantity. Cancel restores focus to the create button. Both paths retain partial quantities and notes. A product save creates its definition separately from the recipe confirmation. On draft restoration, the editor checks editable selections against current products and stock units.

## Phase 6B1 implementation record

The new-recipe editor at `#recipes/new` keeps its own versioned `recipes.new.v1` session draft, with a draft ID and a stable key per ingredient. It supports one to 100 ingredient rows, including repeated products. It checks selected product IDs and stock units, permits fractional positive amounts, and preserves an unfinished recipe through contextual product creation.

Preparation uses `POST /api/recipe-creations`. Saving uses `POST /api/recipe-creations/{ticket}/save`. The browser checkpoints the ticket before that request. The server creates one normal recipe with base and desired servings initially equal, then creates its direct positions in entered order. It records the returned IDs and verifies the header and acknowledged positions. `GET /api/recipe-creations/{ticket}` checks progress. After verification, `POST /api/recipe-creations/{ticket}/continue` can add outstanding positions. An unacknowledged insert requires manual comparison. Possible matching IDs are hints and never authorize replay. These tickets are also process-local.

## Files changed

| Area | Files |
| --- | --- |
| Backend | `backend/app/recipe_editing.py`, `backend/app/routes/recipe_edits.py`, `backend/app/main.py` |
| Editor and navigation | `frontend/src/EditRecipe.tsx`, `frontend/src/recipeEditApi.ts`, `frontend/src/recipeDraft.ts`, `frontend/src/Recipes.tsx`, `frontend/src/App.tsx`, `frontend/src/App.css` |
| Isolated tests and fixture | `backend/tests/test_recipe_editing.py`, `backend/tests/mock_grocy.py`, `backend/tests/preview.py`, `frontend/tests/browser/recipe-editing.spec.ts` |
| Documentation | `README.md`, `docs/phase-6b2-recipe-editing.md` |

## Verification and remaining compatibility work

The mock backend covers field-level writes, preserved formatting and metadata, internal recipe exclusion, stale versions, partial saves, lost receipts and explicit recovery. Browser tests exercise creating a sixth product alongside five existing ingredients, cancellation and focus, separate recipe drafts, refresh, review, confirmation and interrupted saves.

The reported larger-text regression was a 394px document at a 390px viewport. The shared header now uses its compact controls up to 410px. The original six layout assertions are retained. Additional editor cases exercise all three themes at 320, 390, 768 and 1280px.

| Local check | Result |
| --- | --- |
| Backend unittest discovery | 83 passed |
| Frontend unit tests | 25 passed |
| Lint, TypeScript typecheck and Vite production build | Passed |
| Full Playwright suite, desktop and mobile Chromium | 156 passed, including the six original larger-text cases |

The next phase should verify compatibility against an explicitly authorized disposable Grocy installation. Record its version, API permissions and feature settings. Compare raw records for a normal recipe and one with nested recipes, alternate units, custom fields and formatted instructions. Exercise an interrupted save and compare recipe, grocery and stock records before and after. Installed sanitization, triggers, permission behavior and interactions with other writers remain unverified.
