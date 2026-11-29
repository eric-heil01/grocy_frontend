# Phase 5.6 — Connected workflows and draft safety

## Scope and current actions

This phase connects existing Grocy features. It does **not** implement recipe CRUD, recipe fulfillment, new infrastructure or automatic stock/shopping mutations.

| Source | Action | Destination | Required write boundary |
| --- | --- | --- | --- |
| Grocery picker | Create/select missing product | Unfinished grocery form | Product definition only; Add to list separately |
| Inventory purchase picker | Create/select missing product | Unfinished stock-add form | Product definition only; stock review separately |
| Checked grocery item | Put away | Inventory addition with recorded quantity | Independent review and confirmation |
| Dashboard running-low item | Add to groceries | Grocery product/shortage draft | Choose list, review amount, press Add to list |
| Inventory product | Add to groceries | Grocery form with blank amount | Explicit list/quantity and Add to list |
| Inventory product | Bought more / Used some | Inventory add/consume form | Explicit review and confirmation |
| Product details | Bought some / Used some | Inventory add/consume form | Explicit review and confirmation; no batch inferred |

Previously visited screens stay mounted. Target pages offer a return action; an incoming request prompts before replacing an existing grocery/inventory draft. Changing lists after a shopping handoff requires choosing whether to apply the suggestion to that destination list.

## Reusable contract

`frontend/src/workflows.ts` defines typed grocery/inventory handoffs with a request ID, origin, product identity and intended action. The dashboard's `amount_missing` is an editable stock-unit suggestion, not a confirmed order. Only a checked purchase can prefill the corresponding inventory amount.

The future recipe editor will use `EntitySelection<T>` and `EntityReturnContext` to resume a specific ingredient row after product creation or cancellation, preserving recipe draft and focus. This phase defines the contract but does **not** build recipe CRUD or add recipe-writing endpoints.

## Draft recovery and uncertain writes

`frontend/src/sessionDraft.ts` saves unfinished inputs in per-tab `sessionStorage` under versioned keys. Covered inputs include grocery additions per list, grocery row edits, selected list, inventory purchase/use, meal form and week, and product editing. Household appearance preferences remain separate in `localStorage`. No draft or preference record is written to Grocy.

Only editable input and entity identity are restored. Review/confirmation panels and stale stock-version snapshots are **not** restored as approvals. Restored grocery products are checked against current details; inventory selections re-fetch current stock. Backend preflight continues validating stock versions and fields before writes.

A conservative recovery marker is persisted synchronously **before** attempting a mutation. It clears only after confirmed write plus successful read-back, or after an explicit successful refresh following an uncertain result. Reload never retries writes. Inventory also preserves a summary of the attempted product, quantity and location for comparison. A refresh alone cannot prove whether an earlier timeout happened before or after a write; examine the current records before repeating an action.

Storage-disabled/private browser modes fall back to in-memory drafts and browser unload warnings. Session draft persistence is per-tab, not cross-device synchronization, an offline queue or a shared user account.

## Safety and outstanding verification

- Product definitions, shopping entries, stock purchases and consumption remain independent operations.
- Checking off shopping items never changes inventory, and creating a product never adds stock.
- Handoffs invent no unit conversions, dates, locations or batches.
- Shopping lists still permit multiple separate entries for a product; no automatic merge is attempted.
- Inactive, unitless and unsupported product configurations can block contextual actions.
- Grocy changes by another client remain possible; the backend's preflight is not an atomic compare-and-swap.
- **Real Grocy compatibility is unverified.** All automated verification must use the isolated in-memory Grocy fixture until a specifically authorized disposable installation is available.

## Verification commands

```sh
cd backend
python -m unittest discover -s tests -v

cd ../frontend
npm ci
npm test
npm run lint
npm run typecheck
npm run build
npx playwright install chromium
npm run test:browser
```

The focused browser scenarios are in `frontend/tests/browser/connected-workflows.spec.ts`, alongside the existing regression suites. A working local Chromium can optionally be selected with `E2E_CHROMIUM_PATH=/path/to/chromium npm run test:browser`; the default CI browser remains unchanged. Run responsive, keyboard/focus, themes and larger-text checks before release.
