# Plan a recipe for dinner

Open a household recipe and choose **Plan for dinner**. The dinner planner opens with that recipe selected. Change the date or servings, then choose **Save dinner** to add a meal-plan entry. Two saves can add two dinners on the same date, including two instances of the same recipe. **Return to [recipe name]** opens the originating recipe while keeping the dinner draft.

## What crosses between screens

`DinnerHandoff` in `frontend/src/workflows.ts` describes a single request to populate the planner.

| Field | Meaning |
| --- | --- |
| `requestId` | Unique browser-generated request ID, retained across refresh while the request is pending. |
| `origin`, `destination` | The originating `#recipes/{id}` route and the `meals` destination. Restoration checks that the origin matches the recipe ID. |
| `recipeId`, `recipeName` | The selected normal recipe's Grocy ID and its display name. The planner uses the ID for saving, including when names match. |
| `suggestedServings` | Positive base servings when available. A new dinner uses the planner's usual one-serving default otherwise. |
| `date` | The meal's calendar date when the user opened the recipe through a particular planned dinner. From the library, the initial date is the first day of the planner's selected period. Both are editable. |

The planner stays mounted while browsing recipes. The originating detail view stays mounted when opening the planner from **Plan for dinner**. Recipe names in planned dinner entries link back to their details. A keyboard handoff focuses the new form's date or the choice to keep an open dinner.

## When a form is already open

| Choice | Result |
| --- | --- |
| **Keep current plan** | Keeps the existing form, including its search text, selected recipe, date and servings. |
| **Replace recipe and search in this draft** | Applies the incoming recipe to an unfinished **addition**, clears its search text and keeps the entered date and servings. |
| **Start a separate dinner** | Opens a new addition and retains the earlier form. Saving or canceling the addition resumes that form. When the earlier form edits a saved dinner, its original meal-entry ID stays attached to it. |

Each browser tab keeps its selected week and its unfinished forms in session storage when available. The planner stores the input strings, so an empty date, a partially typed search or empty servings survive a round trip. It reads the previous release's separate editor and form records. With storage disabled, mounted React state still supports in-app navigation. A full page reload then loses the in-memory draft.

## Writes, validation and recovery

Opening the planner, browsing a planned recipe, applying a suggestion, canceling and returning only affect browser state or issue reads. **Save dinner** for a new addition uses the existing `POST /api/meals`. Only a form explicitly opened for an existing dinner uses `PATCH /api/meals/{entry_id}`. The meal service checks the dinner section and reads current normal recipes before the Grocy write. This also covers date-only and servings-only edits. A missing or internal recipe produces a selection error and preserves the form. The feature makes no stock, grocery or recipe writes.

The planner checkpoints its recovery flag before starting a mutation. A failed write or failed read-back pauses further saves. A new handoff and a browser reload both respect that flag. Use **Refresh dinners** and compare the plan before deciding whether to save again. A successful refresh establishes what is visible now. It cannot establish which request created an entry if a response was lost.

## Verification and limits

Automated coverage uses the isolated Grocy fixture. Browser cases inspect its request log, including zero writes before save, a single meal-plan POST per addition, multiple dinners per day, return navigation, draft conflicts, older session formats, unavailable recipes, lost responses, focus and larger text across all three themes.

| Local check | Result |
| --- | --- |
| Backend unittest suite | 84 passed |
| Frontend unit tests | 26 passed |
| Full Playwright suite, desktop and mobile Chromium | 174 passed, including 18 recipe-planning cases |
| Lint, typecheck and production build | Passed |

Real-Grocy compatibility remains **UNVERIFIED**. Recipe membership and dinner-section checks are separate from the write, so an external change can race the final request. The existing [Phase 6B3 deletion blocker](phase-6b3-recipe-deletion.md) still applies.

For Phase 6.5B, a read-only ingredient preview for the selected dinner and serving count would let the household review what it needs. Quantities with unsupported units, formulas or nesting would need explicit treatment before showing a total.

## Files changed

| Area | Files |
| --- | --- |
| Handoff, routing and API feedback | `frontend/src/workflows.ts`, `frontend/src/App.tsx`, `frontend/src/api.ts` |
| Recipe detail and dinner planner | `frontend/src/Recipes.tsx`, `frontend/src/Recipes.css`, `frontend/src/Meals.tsx`, `frontend/src/Meals.css` |
| Existing meal service | `backend/app/meal_planning.py` |
| Tests | `backend/tests/test_meals.py`, `frontend/tests/workflows.test.mjs`, `frontend/tests/browser/recipe-planning.spec.ts` |
| Documentation | `README.md`, `docs/phase-6.5a-recipe-planning-handoffs.md` |
