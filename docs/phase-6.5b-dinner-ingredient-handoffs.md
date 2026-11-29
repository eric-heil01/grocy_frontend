# Checking ingredients from dinner planning

Choose **Check ingredients** beside the planned dinner you want to check. Two dinners made from the same recipe can have different serving counts. Each opens with its own saved `recipe_servings`. When adding or editing dinner, select a recipe to make the same action available. Opening review uses the current serving input, including an empty field, and leaves the dinner form open.

**Servings to check** changes the preview only. **Return to planned dinner** or **Return to dinner draft** takes you back to the selected week and focuses the originating action when it is still available. The unfinished form retains its add or edit mode, date, recipe search, selection and serving text. A missing entry, failed read or unavailable recipe is reported. If the original task has changed, the current planner task stays in place.

## Requests and grocery confirmation

- A valid serving input triggers `GET /api/recipe-library/{id}/requirements?servings={count}`. An invalid input displays a correction and leaves the return link available. Opening review, changing servings, returning from Groceries and refreshing review read the assessment again. Stock and shopping totals are never restored from draft storage.
- The existing assessment flags nested recipes, unsupported units, special quantities and uncertain data for manual review. An eligible missing product can be sent individually to Groceries. The grocery form offers the suggested quantity and lets the user choose the list and final amount. An existing grocery draft prompts the user before replacing its inputs.
- Groceries reads lists and entries through `GET /api/shopping-lists` and `GET /api/shopping-lists/{id}/items`. **Add to list** explicitly submits one `POST /api/shopping-lists/{id}/items`. **Return to ingredient review** reopens the same check and reads current requirements, including amounts already on shopping lists.
- Returning to a saved dinner or an existing dinner being edited verifies the entry against `GET /api/meals?start={week}`. Navigation and preview issue no mutation requests. Dinner saving, cooking, stock consumption, batch shopping and recipe deletion are outside this handoff.

## Drafts and refresh

The contextual route is `#recipes/{id}/ingredients/dinner/{token}`. Its per-tab record holds the recipe ID, week, source, entry ID or stable dinner-form key, and review serving text. The recipe ID must match the route. A standalone recipe review keeps its own serving draft. Each dinner check gets a separate token, so adjusting one preview leaves the other reviews and the planner untouched.

The planner stores the form itself. A grocery suggestion carries the full review route through selection and return. With session storage available, refreshing in either review or Groceries preserves this chain. With storage disabled, navigation in the running tab still works. After reload, a context that cannot be recovered offers a route back to dinners. These contextual links depend on the originating tab's draft data.

## Verification and limits

The frontend workflow unit tests exercise origin validation, calendar dates and preservation of raw servings. The Playwright dinner-ingredients suite runs on desktop and mobile Chromium against an isolated in-memory fixture. It checks two dinners sharing a recipe, a conflicting standalone serving draft, unfinished additions and edits, missing entries and recipes, storage failure, refresh, and an individually confirmed grocery addition. Mock request logs distinguish navigation from the explicit grocery write.

**Real-Grocy integration is UNVERIFIED.** A requirements response describes stock and shopping at read time. Another household member can change either before a grocery addition is confirmed.
