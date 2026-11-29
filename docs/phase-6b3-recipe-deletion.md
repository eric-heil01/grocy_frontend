# Phase 6B3 — Recipe deletion safety review

**Decision: blocked on Grocy v4.5.0.** Deleting a recipe can also delete a dinner that another person scheduled after the frontend's final dependency check. An isolated two-connection SQLite experiment reproduced that outcome using the tagged Grocy migrations. This meets the assignment's stop condition. The application exposes no whole-recipe deletion action, endpoint or configuration switch. Real-Grocy integration remains **UNVERIFIED**.

## What Grocy deletes

Grocy's own recipe screen calls `DELETE /api/objects/recipes/{id}`. The generic controller checks recipe permission, looks up the row by ID and calls its delete method. The documented success response is HTTP 204. The operation accepts an entity and ID. It has no expected version, recipe-type predicate, reference count, or conditional request contract. Recipe permission is sufficient for this route even though a database trigger can affect the meal plan. [Native recipe screen](https://github.com/grocy/grocy/blob/v4.5.0/public/viewjs/recipes.js) · [Generic controller](https://github.com/grocy/grocy/blob/v4.5.0/controllers/GenericEntityApiController.php) · [OpenAPI](https://github.com/grocy/grocy/blob/v4.5.0/grocy.openapi.json)

| Relationship | Effect of the native header deletion |
| --- | --- |
| Scheduled dinners | The `remove_recipe_from_meal_plans` trigger deletes **every** meal-plan row whose `recipe_id` matches the deleted ID. It has no date, section, completion or entry-type filter. [Migration 0089](https://github.com/grocy/grocy/blob/v4.5.0/migrations/0089.sql) |
| Internal recipes | Meal-plan triggers maintain day, week and shadow recipes and nesting links to the scheduled recipe. Removing a dinner invokes internal-recipe maintenance. Checking the normal-recipe library alone misses these references. [Migration 0139](https://github.com/grocy/grocy/blob/v4.5.0/migrations/0139.sql) |
| Direct ingredients | A direct position carries `recipes_pos.recipe_id`. Deleting an unscheduled header in the tagged SQL schema left its ingredient position behind. [Position schema](https://github.com/grocy/grocy/blob/v4.5.0/migrations/0045.sql) |
| Included recipes | Both directions matter. `recipes_nestings.recipe_id` identifies the parent and `includes_recipe_id` the child. An unscheduled header deletion left both incoming and outgoing links behind. The uniqueness constraint on the pair does not enforce referential integrity. [Nesting schema](https://github.com/grocy/grocy/blob/v4.5.0/migrations/0043.sql) |
| Stock history | `stock_log.recipe_id` can identify the recipe associated with a transaction. The mock history row survived with a reference to the deleted ID. A future eligibility check must account for history without rewriting it. [Stock log schema](https://github.com/grocy/grocy/blob/v4.5.0/migrations/0157.sql) |
| Other recipe data | Custom values are associated with an entity, field and object ID. Pictures are managed separately by the native form. The generic delete method provides no cleanup contract for either. Their treatment would need verification before describing a permanent deletion to a household. [Userfields service](https://github.com/grocy/grocy/blob/v4.5.0/services/UserfieldsService.php) · [Native form](https://github.com/grocy/grocy/blob/v4.5.0/public/viewjs/recipeform.js) |

The final tagged SQL schema declares no foreign keys on the recipes, positions, nestings, meal-plan or stock-log tables. Enabling SQLite foreign-key enforcement did not prevent either observed outcome. Stock consumption and adding missing ingredients to a shopping list have separate API operations. The recipe-header deletion trigger examined here acts on meal-plan entries.

## Isolated verification

The baseline was clean on `main` at `2e97a9e0bee0f3d494120cc99a68127205285880`. The schema experiment loaded all 246 SQL migrations from the official v4.5.0 source archive into memory and seeded synthetic rows. Two SQLite connections shared that memory and committed independently. This exercised the tagged SQL, outside the Grocy HTTP server and PHP migration runtime.

1. The first connection found zero dinners and zero nesting references for a normal recipe with no ingredients.
2. The second connection scheduled it and committed. The dinner existed, along with day, week and shadow parents referencing the recipe.
3. The first connection deleted the header by ID, matching the generic controller's write. The dinner count went from one to zero.
4. A separate unscheduled normal recipe had one ingredient, an incoming link, an outgoing link and a stock-history entry. After header deletion all four records still referenced the missing recipe.

All baseline checks passed. Backend unittest discovery ran 83 tests, the frontend unit suite ran 25, and Playwright ran 156 desktop and mobile cases. Lint, TypeScript typecheck and the production build also passed. These counts cover the existing application. The deletion findings come from the independent schema experiment above.

## Why the existing safeguards cannot enable deletion

A versioned review and a second round of reads would catch a dependency committed **before** the final check. The experiment puts the dinner **between** that check and the write. A FastAPI lock covers requests handled by that process. Grocy's native planner and other API clients use independent connections. Even a reviewed empty recipe has this race.

Typing the recipe name and focusing Cancel would protect against user mistakes. A default-off switch would control access. Neither changes the database operation once enabled. After a timeout, read-back can establish current absence, but cannot identify which writer removed the recipe or recover a lost dinner. Retrying the DELETE or making compensating writes would compound the uncertainty.

**Supported deletion scenarios in this release: none.** The stop condition was reached before implementing confirmation, recovery, a live-enable flag, draft clearing or deletion-specific UI tests. The existing creation and editing workflows remain available. No deployment configuration was changed.

## Verification required to resume

The prerequisite is a Grocy-side operation that checks the expected normal recipe and all blocking references in the same transaction as deletion and defines the exact handling of owned rows. It must reject a competing dinner or nesting reference without removing it. Once such a contract exists, verify both writer orderings on an authorized disposable Grocy, compare ingredient, nesting, history, custom-field, meal, stock and grocery records, and test a lost HTTP response. An isolated happy-path deletion alone cannot establish this guarantee.
