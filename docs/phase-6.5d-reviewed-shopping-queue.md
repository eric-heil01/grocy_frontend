# Phase 6.5D — Reviewed recipe shopping queue

Choose **Review missing groceries** from ingredient review or cooking mode to gather several missing ingredients in one place. You select products, choose a shopping list, review each quantity and note, and then add the products **one at a time**. Each product has its own **Add** button. Nothing is written automatically or in bulk. Writes are never retried.

## User workflow

1. **Open the queue.** It uses the serving count from the screen you came from: the review's **Servings to check** or cooking mode's **Cooking servings**, including dinner-supplied values. The header shows the recipe and the servings assessed.
2. **Select products.** The queue reads `GET /api/recipe-library/{id}/requirements` and lists every eligible shortage with its exact amount, stock unit and the shopping-list context reported by the requirements service. Eligible shortages that are not on any list are preselected. A product that is already on a list is shown but **not** preselected. Its listed amount is never subtracted from the shortage.
3. **Review.** Choose **Review N selected**. Pick an existing shopping list. Each product shows its open and checked-off entries on that list, read from `GET /api/shopping-lists/{id}/items`. Edit the quantity (in the product's stock unit) and an optional note, or **Remove** the product from the queue. **Change selection** returns to step 2 and keeps your edits.
4. **Add individually.** Each button names the exact action, for example **Add 2 bottle Tea to Weekly shop**. After a confirmed success the queue re-reads the list, marks the product as added, keeps the remaining items and moves focus to the next product that is not yet added.
5. **Return.** **Return to ingredient review** or **Return to cooking** goes back to the originating screen and focuses its **Review missing groceries** button.

### Ingredients that need manual review

The queue never invents a quantity. These ingredients appear under **Needs manual review** and cannot be selected:

- included (nested) recipes
- variable amounts
- recipe units that differ from the stock unit
- special stock or quantity settings (linked or parent products, `not_check_stock_fulfillment`, rounding, single-unit checks)
- unavailable products
- unverified stock
- shortages whose exact value cannot be entered as a grocery quantity (for example, recurring fractions)

All of these classifications come from the existing requirements service. Any such row that has a product offers **Open {name} in groceries**. That uses the existing individual handoff: the grocery form asks before replacing an unfinished draft, and **Return to shopping queue** comes back.

## API behaviour

No backend endpoint was added. The queue reuses these existing contracts:

| Step | Request | Writes |
| --- | --- | --- |
| Shortages and context | `GET /api/recipe-library/{id}/requirements?servings=…` | none |
| Lists and entries | `GET /api/shopping-lists`, `GET /api/shopping-lists/{id}/items` | none |
| Revalidation before each Add | `GET /api/product-catalog/{productId}` | none |
| Confirmed Add | `POST /api/shopping-lists/{id}/items` with `{product_id, amount, note, expected_unit_id}` | one shopping entry |

Grocy's automatic recipe-to-shopping-list operation is not used. Each successful Add creates a separate entry, exactly as the grocery screen does. Existing entries are never merged or edited, and no stock, recipe or meal-plan request is sent. Opening, selecting, editing, removing, changing lists and navigating issue only reads.

## Revalidation and partial success

Before each submission the queue re-reads the product. A product that is inactive, or whose stock unit differs from the reviewed unit, is marked **Needs review** and nothing is sent. The POST carries `expected_unit_id`, so the backend also rejects a unit change that happens between that check and the write (`409`).

After a fresh read of shortages, a changed product returns to the queue with its current unit and a **reset** amount. You must review it and choose Add again.

| Result | Meaning | Queue behaviour |
| --- | --- | --- |
| `201` and list re-read succeeds | Confirmed | Item marked added; focus moves on; list and shortages re-read |
| `409`, `422`, `404` | The backend rejected the request before writing | Item marked **Needs review** or **Not added**; other items stay available |
| Other HTTP error, network failure, timeout, aborted response | Unknown whether Grocy stored the entry | **Queue paused** (see below) |
| `201` but list re-read fails | Write reported, result unverified | **Queue paused** |

Confirmed additions stay recorded. A product added by this queue cannot be selected again. Use the individual grocery form if you need more.

## Failure recovery

A session checkpoint naming the product, amount, unit, list and note is written **synchronously** to session storage before each POST. It remains in place until the outcome is confirmed or deliberately resolved. While it exists:

- every Add, list change and selection change is disabled
- the warning names the attempted addition and why its outcome is unknown: no reliable response, failed re-read, or the tab was reloaded while sending
- nothing is retried and no compensating write is issued

**Refresh {list} and compare** re-reads that list and shows the product's current entries. Only after this deliberate refresh can you choose **It was added. Mark as done** or **It was not added. Keep in queue**. Choosing "not added" returns the item for review; a new Add still needs your click. If the list no longer exists, only "not added" is offered. Reloading the page restores the warning from the checkpoint.

## Draft and context preservation

The queue is stored per tab under the session draft key `recipes.shoppingQueues`. Each queue is bound to its token, recipe and originating route (`#recipes/{id}/shop/{token}`). It keeps the reviewing step, selection, chosen list, edited quantities and notes, confirmed results and any pending checkpoint. Shortages and shopping entries are always re-read; they are never restored from storage.

- Reopening from the same review or cooking screen resumes the same queue. If that screen's serving count has changed and the queue already has progress, you are asked to **Keep this queue** or **Start over** for the new count. Starting over keeps the record of confirmed additions.
- The originating screens keep their own state, so returning restores the review's servings, dinner context and return link, the cooking servings and checklist, and, through those screens, the saved dinner or unfinished dinner form (date, recipe search, selection and servings).
- The queue never writes into the grocery form's drafts. The individual fallback uses the existing handoff, which asks before replacing an unfinished grocery item. A mounted grocery screen re-reads its list after a queue write.
- **Without session storage**, the queue works in memory and displays a notice. A reload loses the queue and any checkpoint, and the route then shows **Shopping queue unavailable**, telling you to check Groceries before adding again.

## Known limitations

- **Real-Grocy integration is UNVERIFIED.** All automated tests use the isolated in-memory Grocy fixture.
- The backend's checks run before Grocy's write and are not an atomic compare-and-swap. Another household member can change products or lists between review and Add.
- An unconfirmed write's outcome is determined only by the user's comparison. If someone else adds a matching entry at the same time, the comparison can mislead.
- Shopping-list context comes from the requirements read at the time and is not subtracted. Two dinners that share ingredients are assessed separately.
- Queue progress is tab-local. It does not sync across devices or tabs.
- A completed queue item cannot be added again from the queue. Use the individual grocery form.

## Test results

Local run on Windows, Python 3.11 virtualenv and Node 22, against the isolated mock fixture only:

- Backend: `python -m unittest discover -s tests`: 92 tests passed (no backend changes)
- Frontend unit tests (`npm test`): 35 tests passed (29 existing plus 6 new), including `tests/shopping-queue.test.mjs` for eligibility, default selection, item rebuilding, reopening and serving changes, restoration validation, changed-unit reconciliation and amount parsing.
- Lint, typecheck and production build: clean
- Playwright (`npm run test:browser`, desktop and mobile Chromium): 204 passed (190 existing plus 14 new). `tests/browser/shopping-queue.spec.ts` covers:
  - multiple eligible shortages across two shopping lists, with existing entries
  - quantity and note editing and validation
  - individual confirmations with exact request payloads, partial completion, focus movement, refresh recovery, and return to the review with its servings
  - repeated products (two positions for one product) and unsupported rows
  - changed units, by pre-check and by backend `409`
  - failed writes, lost responses, failed post-write reloads, and a reload during an in-flight write
  - a grocery draft conflict
  - cooking checklist, unfinished dinner draft and saved dinner preservation
  - blocked session storage
  - zero writes before confirmation, no automatic retry, and unchanged stock

  The failed post-write reload is simulated at the browser boundary after a real fixture write, because the fixture's global "fail next read" switch races with concurrent reads.
