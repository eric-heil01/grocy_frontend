# Phase 7 — Connected cooking and inventory

While cooking, you can record that you used an ingredient. You choose the actual stock batch and amount in the existing Inventory **I used some** form, confirm that one stock operation, and return directly to the same unfinished cooking session. There is no whole-recipe or multi-product consumption. Each stock change is a separate, explicitly confirmed, single-product, single-batch operation.

## User workflow

1. In cooking mode, a calculated ingredient shows its required amount, stock and a **Record use in inventory** button.
2. The button opens Inventory in **I used some** mode with the recipe's product selected. A **Recipe reference** notice shows what the recipe needs for the current serving count, for example "Cocoa needs 2 bottle for 4 servings". That figure is never submitted. **The quantity field is blank and no batch is selected.**
3. Choose the batch you actually used (place, quantity, package date, opened state and note). Then enter the amount and choose **Review use**. The review names the product, amount, stock unit, place, package date and expected remaining total.
4. **Confirm use** sends one consume request. To use more from another batch, select it and review and confirm again. Every batch gets its own operation.
5. **Return to cooking** reopens the same cooking route with the same serving input and preparation checkmarks. Instructions, stock and requirements are re-read, and focus returns to that ingredient's button. From there, cooking's existing **Return to planned dinner** or **Return to dinner draft** link goes back to the original dinner.

Recording use never marks an ingredient as prepared, and checking an ingredient never changes stock.

## Inventory API reuse

No backend code changed and no recipe-consumption endpoint was added. The flow uses the Phase 5 contracts unchanged:

| Step | Request |
| --- | --- |
| Product stock, batches and version | `GET /api/inventory/products/{product_id}` (and `GET /api/inventory` for the overview) |
| Confirmed use | `POST /api/inventory/products/{product_id}/consume` with `{amount, unit_id, expected_version, entry_id}` |
| Cooking re-read on return | `GET /api/recipe-library/{id}` and `GET /api/recipe-library/{id}/requirements?servings=…` |

The backend's existing safeguards apply to every cooking-originated request:

- product validation and unsupported-configuration refusal
- reviewed-version and stock-unit checks
- the selected entry must be selectable and have enough quantity
- the automatic-shopping-list guard (`shopping_list_auto_add_below_min_stock_amount` must be off)
- the per-product mutation lock
- log verification of product, place, batch and signed amount

Upstream it sends `stock/products/{id}/consume` with the batch's `stock_entry_id` token, an explicit `location_id`, `spoiled: false` and `allow_subproduct_substitution: false`. Grocy's whole-recipe consumption endpoint is never called.

## Stock and batch selection

The handoff carries only a product identity, the exact cooking route and reference text. Inventory reads current batches itself. A batch is never chosen automatically, even when only one exists. No location, unit conversion or quantity is inferred. Amounts are in the product's stock unit, which the requirements service has already matched to the recipe unit for supported rows. Unselectable batches (ambiguous tokens, special handling) stay disabled, as in Phase 5. A product with no selectable stock shows that message and cannot be reviewed.

## Draft preservation

- **Cooking session:** cooking routes and their sessions are unchanged. They are `#recipes/{id}/cook`, `/cook/review`, `/cook/saved/{entry}` and `/cook/draft/{formKey}`. Each session stores its serving input, checkmarks and dinner binding in session storage. Two dinners sharing a recipe have different routes, so each returns to its own session.
- **Typed handoff:** `InventoryHandoff` now accepts a validated cooking origin (`cookingRecipeId`) and an optional `recipeUse` reference. A restored handoff is rejected if:
  - a cooking origin asks to add stock or carries a quantity
  - the reference describes a different product
  - the route is not a valid cooking route
- **Inventory session keys:** the incoming handoff (`inventory.incoming`), the return route (`inventory.return`), the recipe reference (`inventory.recipeUse`) and the last settled product (`inventory.settled`) are now per-tab session drafts. A refresh keeps the conflict choice and the way back to cooking.
- **Conflicts:** if Inventory has unfinished inputs, the incoming ingredient shows **Replace it with {product}?** with **Use {product}** and **Keep current draft**. "Unfinished" means:
  - any typed search, quantity, batch, date or note
  - a product chosen by hand
  - a pending recovery

  Inputs left exactly as the last applied handoff or confirmed operation left them (same product, nothing else entered) are not treated as unfinished. Recording the next ingredient therefore doesn't ask needlessly. **Return to cooking** remains available even if you keep the current draft.
- **Dinner drafts:** the unfinished dinner form, saved-dinner context, ingredient review and shopping queue are untouched. Inventory never writes into them.

## Uncertain-write recovery

The Phase 5 behavior is reused unchanged:

- A known pre-write rejection unlocks for correction: validation, insufficient quantity, unsupported, or configuration.
- A **stale** version, an uncertain upstream result, a lost response or a failed post-write reload sets the persisted `inventory.recovery` lock and keeps the attempted change summary ("Using 1 bottle of Milk at Cupboard").
- While locked, review and confirmation are disabled. This also applies to further cooking handoffs: they always ask, and after **Use** the form stays disabled.
- Only a successful **Refresh inventory** unlocks. Compare the refreshed quantities with the summary. A refresh shows current stock; it does **not** prove whether, or which, earlier request caused a change.
- Nothing is retried or compensated automatically. Navigating back to cooking is allowed and re-reads stock there.

## Unsupported situations

Cooking mode offers **Record use in inventory** only for rows the requirements service calculated (`enough` or `missing`) with an identified product, stock unit and required amount. It never offers the action for:

- nested recipes
- variable amounts
- incompatible units
- linked, parent or substituted stock
- special stock or quantity settings
- missing or unidentified products
- unverified stock
- an invalid serving count

These rows keep their manual-review warning and add "No inventory quantity is suggested". You can still open Inventory independently from navigation and record use yourself. No amount is proposed there.

## Test results

Local run on Windows against the isolated in-memory mock Grocy only:

- Backend `python -m unittest discover -s tests`: 92 passed (no backend changes; existing inventory safeguard tests included)
- Frontend `npm test`: 38 passed (35 existing plus 3 new), including `tests/inventory-handoff.test.mjs`, which covers:
  - cooking-origin validation for all four session identities
  - handoff restoration (no quantity, consume only, same product)
  - the unfinished-draft rule
- `npm run lint`, `npm run typecheck`, `npm run build`: clean
- `npm run test:browser` (desktop and mobile Chromium): 216 passed (204 existing plus 12 new). `tests/browser/cooking-inventory.spec.ts` covers:
  - cooking-to-inventory navigation with zero writes
  - a blank quantity and no preselected batch
  - review before writing and the exact single consume payload sent upstream
  - return to the same session with re-read availability, the checklist kept and no automatic checkmark, instructions kept, and focus restored
  - saved-dinner return focus
  - two dinners sharing a recipe, and two batches confirmed separately
  - an unfinished inventory draft kept through refresh, and an unfinished dinner draft preserved
  - a product with no stock
  - stale-version rejection and the explicit refresh
  - a failed write, then a lost response after persistence, with the recovery lock surviving reload and no retries
  - unsupported, unidentified and invalid-serving rows with no action

## Real-Grocy verification required

**Real-Grocy integration remains UNVERIFIED.** Stock consumption has only been exercised against the mock. Before household use, complete the [Phase 5 disposable-instance checklist](phase-5-inventory.md#disposable-grocy-verification-before-household-mutations) on an authorized, disposable Grocy installation. Also record:

- a cooking-originated consume of a partial batch and of a full batch, checking that only the selected `stock_id` and place change and that the stock log shows the exact signed amount
- that recipe requirements re-read after consumption reflect the persisted stock, including opened entries and products whose `not_check_stock_fulfillment_for_recipes` or parent settings put them in manual review
- that consuming below the minimum stock adds nothing to any shopping list while automatic additions are off, and that the backend refuses consumption while they are on
- a timeout during consume and a delayed completion, recovered only by refreshing and comparing the stock log, with no duplicate transaction
- that recipe, meal-plan and shopping-list records are unchanged by any consume
