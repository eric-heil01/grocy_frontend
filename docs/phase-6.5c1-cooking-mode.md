# Phase 6.5C1 — Read-only cooking mode

Choose **Start cooking** to open the ingredient checklist and preparation instructions. On a phone the sections stack. Wider screens show them side by side when space permits. Each ingredient label is a keyboard-accessible checkbox with a touch target at least 44 CSS pixels tall. Instructions retain the recipe library's readable text and line breaks.

| Where cooking starts | Starting servings | Return destination |
| --- | --- | --- |
| Recipe library detail | Recipe base servings when available | Recipe detail |
| Saved recipe dinner, directly or through its recipe name | That entry's planned servings | Original planner week and dinner |
| Unfinished dinner addition or edit | Current form input, including a blank or invalid value | Original form with date, search, selection and servings preserved |
| Ingredient review | Current review input | Same review, including its dinner and grocery return context |

Changing **Cooking servings** updates the cooking assessment. The originating dinner and review retain their inputs. Reopening the same cooking task resumes its serving edit if the originating input is unchanged. If that input has changed, cooking starts with the new value.

## What the checklist means

The recipe name and instructions come from `GET /api/recipe-library/{id}`. Both cooking and ingredient review use `GET /api/recipe-library/{id}/requirements`, with an optional positive decimal `servings` query. The requirements service calculates quantities in supported stock units and reports known shortages. It retains manual review for variable quantities, incompatible units, special stock settings, unknown data, and included recipes. For manual items the view labels original recipe amounts separately from verified requirements. A preparation checkmark records the user's local action, even when availability is uncertain.

**Refresh recipe and stock** repeats both reads. A failed assessment hides the previous stock figures. Instructions can still load independently. A missing recipe or invalid serving count leaves the return action available. No cooking gesture sends a Grocy mutation. The existing grocery workflow still requires its own explicit confirmation.

## Session identity and recovery

Cooking uses `#recipes/{id}/cook` for the standalone recipe and `/cook/review` for standalone ingredient review. Dinner routes add `/saved/{entryId}` or `/draft/{formKey}` to the cooking route. The saved record binds the route to its recipe, origin and return target. Two dinners sharing a recipe keep independent progress.

The session draft stores cooking inputs and checked ingredient identities in tab-local session storage. A check applies to the assessed serving count and ingredient definition. Changing servings shows the checks for that quantity. Returning to the earlier quantity restores its checks. **Reset preparation progress** clears every check for that cooking session. Fresh availability and instructions come from the backend on each visit.

If storage is unavailable, the running app retains the session in memory. Reloading then loses the session. The recovery screen links back to dinners and recipes. Cooking links alone do not transfer a checklist to another browser or household member.

## Verification

Frontend unit tests cover origin validation, session identity and serving edits. The desktop and mobile Chromium regressions exercise scaled quantities, readable instructions, keyboard checks, reset, read failures, unsupported ingredients, missing recipes, blocked storage, distinct dinners, and return to unfinished additions and edits. They compare mock Grocy write logs before and after cooking. The existing backend requirements tests exercise the stock arithmetic and conservative manual-review decisions. **Real-Grocy integration remains UNVERIFIED.**

## Prerequisites for Phase 6.5C2

- Establish which ingredients, units, conversions, locations and stock entries can be consumed unambiguously. Define how the user resolves nested recipes, variable quantities, substitutions and unavailable stock.
- Design a separate review and confirmation that names each product, quantity, unit and stock entry. Re-read the stock and detect intervening changes before submitting a confirmed operation.
- Verify the target Grocy version's consumption semantics, permissions and side effects on an authorized disposable instance. Establish recovery for partial success, timeouts and duplicate submissions before enabling writes.
- Test concurrent stock changes, retries and reconciliation against the actual stock journal. Local preparation checks carry no authorization to consume anything.
