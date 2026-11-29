# Phase 6A — Read-only recipe library

Open **Meals → Browse recipes** or `/#recipes`. A recipe has its own link at `/#recipes/{id}`. The dinner planner stays mounted while browsing, so its chosen week, open form, date, recipe and servings survive the round trip. The two screens also work independently. Opening a recipe requires no dinner-section configuration.

## Application API

| Method and route | Response |
| --- | --- |
| `GET /api/recipe-library` | All normal household recipes in name order. Optional `q` matches part of a name, case-insensitively. |
| `GET /api/recipe-library/{id}` | One normal recipe with preparation text and its direct ingredient positions. |
| `GET /api/recipes?q=...` | Existing dinner picker, with its original response shape and limit of 30 matches. |

Each library summary contains a positive integer `id`, a `name` and nullable numeric `base_servings`. Detail adds `instructions` (plain text or null) and `ingredients` (an array).

| Ingredient fields | Interpretation |
| --- | --- |
| `id` | Grocy position ID when available. A recipe may list the same product on multiple rows. |
| `product_id`, `product_name` | A valid reference can outlive its product, leaving the ID present and the name null. |
| `amount`, `unit_id`, `unit_name` | The stored nonnegative amount and its validated unit. A missing amount or unit is null. |
| `preferred_unit_id`, `preferred_unit_name` | Grocy's selected position unit when it resolves in the unit catalog. This can differ from the unit for the stored amount. |
| `variable_amount`, `note` | Optional text. When present, the variable amount takes precedence for household display. |

| HTTP status | Meaning |
| --- | --- |
| 200 | A successful read. An empty list or a recipe with zero direct positions is valid. |
| 404 | The requested recipe is missing or outside the household library. |
| 422 | The path ID or search parameter failed request validation. |
| 502 | An upstream read failed or returned an unsupported response. The client can retry the read. |
| 503 | The backend lacks a valid Grocy connection configuration. |

## Mapping the Grocy data

The reference version is **Grocy v4.5.0**. Its generic API exposes collections and individual objects. The OpenAPI document lists the entity names and supports `query[]` filters, but leaves generic recipe and position response fields underspecified. The service and native forms supply the field-level evidence below. [OpenAPI specification](https://github.com/grocy/grocy/blob/v4.5.0/grocy.openapi.json) · [Generic entity controller](https://github.com/grocy/grocy/blob/v4.5.0/controllers/GenericEntityApiController.php)

- **Membership.** `objects/recipes` contains manually authored `normal` recipes and three internal types. Grocy uses `mealplan-day` for a calendar day, `mealplan-week` for a calendar week and `mealplan-shadow` for an individual plan entry's fulfillment. Only the literal `normal` qualifies for list or detail. [RecipesService](https://github.com/grocy/grocy/blob/v4.5.0/services/RecipesService.php)
- **Servings and preparation.** `base_servings` is the yield for the authored ingredient amounts. `description` is Grocy's rich-text preparation field. The API extracts readable text and the browser renders it as text. Formatting, links and embedded media can be lost. The detail projection is unsuitable for overwriting an existing rich-text description. [Native recipe form](https://github.com/grocy/grocy/blob/v4.5.0/views/recipeform.blade.php)
- **Ingredients.** `objects/recipes_pos` associates each position with its parent via `recipe_id`. Product names and stock units come from `objects/products`. Unit labels come from `objects/quantity_units`. The library reads direct positions for the base yield. Grocy models included recipes separately in `recipes_nestings`. A recipe composed of other recipes can therefore have zero direct ingredients. [Recipe controller](https://github.com/grocy/grocy/blob/v4.5.0/controllers/RecipesController.php) · [RecipesService](https://github.com/grocy/grocy/blob/v4.5.0/services/RecipesService.php)
- **Units.** For ordinary positions, the stored amount is in the product's stock unit. Grocy's form can display it in the position's `qu_id` by applying a product-specific conversion. For `only_check_single_unit_in_stock = 1`, the amount uses the chosen position unit directly. Phase 6A displays the stored value in its identifiable unit. A missing or ambiguous unit stays unknown. In Grocy's household reader, a nonblank `variable_amount` such as “to taste” replaces the numeric display. [Ingredient form](https://github.com/grocy/grocy/blob/v4.5.0/views/recipeposform.blade.php) · [Quantity picker](https://github.com/grocy/grocy/blob/v4.5.0/public/viewjs/components/productamountpicker.js) · [Household recipe view](https://github.com/grocy/grocy/blob/v4.5.0/views/recipes.blade.php)

## Phase 6B design for adding a missing product

This is a proposed contract for a later manual editor. Phase 6A provides the read projection. Editing existing records will also require the original preparation content, current unit references and an explicit change set to preserve untouched Grocy fields.

1. Keep one versioned, per-tab recipe draft with a stable draft ID, name, servings input, instructions and ordered ingredient rows. Give each row a client-generated key that survives reordering, duplicate products and refresh. Keep its optional Grocy position ID separately. Save partially typed amounts and search terms as entered.
2. Bind a controlled `ProductPicker` to each row. When its creation dialog opens, retain the mounted editor and its session draft. Capture an `EntityReturnContext` with the editor origin, draft key, row-specific product field key and focus key. Scope any nested product-form draft to this context so two unfinished rows with the same product search can resume independently.
3. Adapt the existing `ProductCreationDialog` callbacks to `EntitySelection<ProductOption>`. A confirmed creation returns the saved product's actual ID with `created: true`. Choosing an existing match returns its ID with `created: false`. Cancellation returns `status: 'cancelled'`. Apply a selection only if the same draft and row still exist. Update that row's product and search label, preserving the other input, including incomplete rows. Revalidate a previously chosen unit if its product changes.
4. On close, restore focus via the captured row key. On cancellation return to the invoking control. On selection focus that row's next input and announce the chosen product. After refresh, restore editable fields, verify selected IDs against Grocy and resolve the same row before resuming. Product creation remains its own explicit operation. An uncertain result requires the existing explicit refresh and reconciliation before choosing or creating again. Recipe saving will be a separate user action.

Two owner decisions affect the first editor's scope. Should it support Grocy's preferred display units from the outset, or start with stock units and protect advanced existing positions from lossy edits? Should users be able to edit existing rich-text preparation, or start with plain text for newly authored recipes while preserving existing formatting?

## Verification boundary

**Real-Grocy compatibility is UNVERIFIED.** Backend tests use an isolated HTTP transport. Browser tests use the local mock preview and controlled responses for loading and failure cases. Installed Grocy versions, API-key permissions, rich-text variants and unit configurations still need verification on an authorized disposable instance. Phase 6A has no recipe mutation routes, cooking, fulfillment, stock consumption or shopping-list generation.
