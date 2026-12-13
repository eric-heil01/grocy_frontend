import { useEffect, useRef, useState } from 'react'
import { addGroceryItem, getGroceryEntries, getGroceryLists, getProductDetails, GroceryRequestError } from './api'
import type { GroceryEntries, GroceryItem, GroceryLists, ProductOption } from './api'
import { isCookingRoute } from './cookingSession'
import { useRequirements } from './useRequirements'
import type { Requirement } from './useRequirements'
import { acceptIncoming, buildItems, classify, defaultSelection, markItem, nextPending, parseAmount, reconcileChanged } from './shoppingQueueState'
import type { QueueItem, ShoppingQueue } from './shoppingQueueState'
import { CollapsibleSection } from './components/ui'

type Props = {
  queue: ShoppingQueue
  update: (change: (queue: ShoppingQueue) => ShoppingQueue) => void
  /** Persist synchronously before a write is attempted. */
  checkpoint: (queue: ShoppingQueue) => void
  storage: boolean
  onIndividual: (product: ProductOption, amount?: number) => void
  onListChanged: () => void
}

const servingText = (value: string | null) => value === null ? "the recipe's base servings" : value === '' ? 'a blank serving count' : `${value} servings`

function shoppingContext(row: Requirement | undefined) {
  if (!row) return null
  if (!row.shopping_entries) return 'Not on any shopping list at the last check.'
  return row.shopping_amount === null
    ? `Already on shopping lists: ${row.shopping_entries} ${row.shopping_entries === 1 ? 'entry' : 'entries'}; check their quantities.`
    : `Already on shopping lists: ${row.shopping_amount} ${row.unit_name ?? ''} in ${row.shopping_entries} ${row.shopping_entries === 1 ? 'entry' : 'entries'}. This is not subtracted from the shortage.`
}

function EntryList({ entries, productId, unitName }: { entries: GroceryItem[]; productId: number; unitName: string | null }) {
  const matching = entries.filter(entry => entry.product_id === productId)
  if (!matching.length) return null
  return <ul className="queue-entries">{matching.map(entry => <li key={entry.id}>
    {entry.amount ?? 'Quantity unavailable'} {entry.unit_name ?? unitName ?? ''}{entry.note ? ` · ${entry.note}` : ''}{entry.done ? ' · checked off (not counted as stock)' : ''}
  </li>)}</ul>
}

export default function ShoppingQueueView({ queue, update, checkpoint, storage, onIndividual, onListChanged }: Props) {
  const { data, valid, error, refresh } = useRequirements(queue.recipeId, queue.servings)
  const [lists, setLists] = useState<GroceryLists | null>(null)
  const [listsError, setListsError] = useState('')
  const [listsAttempt, setListsAttempt] = useState(0)
  const [entriesAttempt, setEntriesAttempt] = useState(0)
  const [entryState, setEntryState] = useState<{ key: string; data?: GroceryEntries; error?: string } | null>(null)
  const [busy, setBusy] = useState<number | null>(null)
  const [status, setStatus] = useState('')
  const [comparison, setComparison] = useState<{ state: 'loading' | 'ready' | 'missing' | 'error'; entries?: GroceryEntries } | null>(null)
  const lock = useRef(false)

  const classified = data ? classify(data) : null
  const rows = new Map(classified?.eligible.map(c => [c.productId, c.row]))
  const completedIds = queue.items.filter(item => item.status === 'completed').map(item => item.productId)
  const selected = (queue.selected ?? (classified ? defaultSelection(classified.eligible, queue.items) : []))
    .filter(id => !completedIds.includes(id) && (!classified || classified.eligible.some(c => c.productId === id)))
  const pending = queue.pending
  const uncertain = pending !== null && busy === null
  const reviewing = queue.step === 'review'
  const listMissing = Boolean(lists && queue.listId !== null && !lists.lists.some(list => list.id === queue.listId))
  const listId = !lists ? null : queue.listId === null ? lists.default_list_id ?? lists.lists[0]?.id ?? null : listMissing ? null : queue.listId
  const list = lists?.lists.find(item => item.id === listId) ?? null
  const entriesKey = `${listId}:${entriesAttempt}`
  const entries = entryState?.key === entriesKey ? entryState.data ?? null : null
  const entriesError = entryState?.key === entriesKey ? entryState.error ?? '' : ''
  const backLabel = isCookingRoute(queue.origin) ? 'Return to cooking' : 'Return to ingredient review'

  // A changed product is offered again only with its refreshed unit and a reset amount.
  useEffect(() => { if (data) update(q => reconcileChanged(q, classify(data).eligible)) }, [data, update])

  useEffect(() => {
    if (!reviewing) return
    const controller = new AbortController()
    getGroceryLists(controller.signal).then(result => { setLists(result); setListsError('') })
      .catch(() => { if (!controller.signal.aborted) setListsError('Could not load shopping lists. Nothing was added.') })
    return () => controller.abort()
  }, [reviewing, listsAttempt])

  useEffect(() => {
    if (!reviewing || listId === null) return
    const controller = new AbortController()
    const key = `${listId}:${entriesAttempt}`
    getGroceryEntries(listId, controller.signal).then(result => setEntryState({ key, data: result }))
      .catch(() => { if (!controller.signal.aborted) setEntryState({ key, error: 'Could not read this shopping list. Refresh before adding.' }) })
    return () => controller.abort()
  }, [reviewing, listId, entriesAttempt])

  function focusLater(id: string) {
    requestAnimationFrame(() => document.getElementById(id)?.focus())
  }

  useEffect(() => {
    if (pending && busy === null) {
      document.getElementById('queue-uncertain')?.focus()
    }
  }, [pending, busy])

  function refreshAll() {
    if (lock.current) return
    setStatus('')
    refresh()
    setListsAttempt(n => n + 1)
    setEntriesAttempt(n => n + 1)
  }

  async function add(item: QueueItem) {
    const amount = parseAmount(item.amount)
    if (lock.current || queue.pending || !list || !entries || amount === null || item.status === 'completed' || item.status === 'changed') return
    lock.current = true
    setBusy(item.productId)
    setStatus(`Checking ${item.name} before adding…`)
    const note = item.note.trim()
    try {
      let current
      try {
        current = await getProductDetails(item.productId)
      } catch {
        update(q => markItem(q, item.productId, { status: 'failed', message: 'Its product details could not be verified. Nothing was added.' }))
        setStatus('')
        return
      }
      if (!current.active || current.unit_id !== item.unitId) {
        update(q => markItem(q, item.productId, { status: 'changed', message: current.active
          ? `Its stock unit changed${current.unit_name ? ` to ${current.unit_name}` : ''}. Refresh shortages and review the quantity before adding.`
          : 'This product is no longer active. Review it in Products.' }))
        setStatus(`${item.name} changed. Nothing was added.`)
        return
      }
      const attempt = { productId: item.productId, name: item.name, unitName: item.unitName, listId: list.id, listName: list.name,
        amount, note, outcome: 'sending' as const }
      checkpoint({ ...queue, pending: attempt })
      setStatus(`Adding ${item.name} to ${list.name}…`)
      let saved = false
      try {
        await addGroceryItem(list.id, { product_id: item.productId, amount, note, expected_unit_id: item.unitId,
          ...(item.measurementVersion && { recipe_review: { recipe_id: queue.recipeId, servings: queue.servings,
            stock_amount: item.amount, version: item.measurementVersion, shortage: item.shortage } }) })
        saved = true
        const refreshed = await getGroceryEntries(list.id)
        setEntryState({ key: entriesKey, data: refreshed })
        const next = nextPending(queue.items, item.productId)
        update(q => ({ ...markItem(q, item.productId, { status: 'completed', message: '',
          result: { listId: list.id, listName: list.name, amount, note } }), pending: null }))
        onListChanged()
        refresh()
        setStatus(`${item.name} added to ${list.name}.${next ? ` Next: ${next.name}.` : ' Every queued grocery has been handled.'}`)
        focusLater(next ? `queue-item-${next.productId}` : 'queue-progress')
      } catch (reason) {
        if (!saved && reason instanceof GroceryRequestError && reason.definite) {
          update(q => ({ ...markItem(q, item.productId, { status: reason.status === 409 ? 'changed' : 'failed',
            message: (reason.status === 409 && item.measurementVersion ? 'The recipe measurement or shortage changed. Refresh shortages and review this item. '
              : reason.status === 409 ? 'Its stock unit changed. Refresh shortages and review the quantity before adding. '
              : reason.message + ' ') + 'Nothing was added.' }), pending: null }))
          setStatus(`${item.name} was not added.`)
        } else {
          // The write may have happened. Keep the checkpoint and pause the queue.
          update(q => ({ ...q, pending: { ...attempt, outcome: saved ? 'reload-failed' : 'unconfirmed' } }))
          setComparison(null)
          setStatus('')
          onListChanged()
          focusLater('queue-uncertain')
        }
      }
    } finally {
      lock.current = false
      setBusy(null)
    }
  }

  async function compare() {
    if (!pending || lock.current) return
    setComparison({ state: 'loading' })
    try {
      setComparison({ state: 'ready', entries: await getGroceryEntries(pending.listId) })
    } catch (reason) {
      setComparison({ state: reason instanceof GroceryRequestError && reason.status === 404 ? 'missing' : 'error' })
    }
  }

  function resolve(added: boolean) {
    if (!pending || !comparison || (comparison.state !== 'ready' && !(comparison.state === 'missing' && !added))) return
    const p = pending
    update(q => ({ ...markItem(q, p.productId, added
      ? { status: 'completed', message: 'Marked as added after you compared the list.', result: { listId: p.listId, listName: p.listName, amount: p.amount, note: p.note } }
      : { status: 'pending', message: 'Not found when you compared the list. Choose Add again only if you still need it.' }), pending: null }))
    if (comparison.entries && comparison.entries.id === listId) setEntryState({ key: entriesKey, data: comparison.entries })
    setComparison(null)
    setStatus(added ? `${p.name} recorded as added.` : `${p.name} returned to the queue. Nothing was added.`)
    refresh()
    focusLater(`queue-item-${p.productId}`)
  }

  const completedCount = queue.items.filter(item => item.status === 'completed').length

  return <main className="recipe-page shopping-queue" tabIndex={-1}>
    <div className="header-strip">
      <div><p>Shopping queue</p><h1 tabIndex={-1}>Review missing groceries</h1>{data && <p>{data.recipe_name} · {servingText(data.requested_servings)}</p>}</div>
      <a className="panel-cta" href={queue.origin}>{backLabel}</a>
    </div>
    <p className="message">Nothing is added until you choose <strong>Add</strong> for each product. Quantities use each product's stock unit. Amounts already on shopping lists are shown but never subtracted.</p>
    {!storage && <p className="message" role="note"><strong>Session storage is unavailable in this tab.</strong> The queue works until you reload or close this tab. After that, its progress and any interrupted addition cannot be recovered here. Check the list in Groceries before adding again.</p>}

    {queue.incoming && <aside className="message" aria-label="Serving count changed">
      <p>This queue was prepared for {servingText(queue.servings)}. The {isCookingRoute(queue.origin) ? 'cooking session' : 'ingredient review'} now uses {servingText(queue.incoming.servings)}.</p>
      <div className="recipe-row-actions">
        <button type="button" disabled={Boolean(pending) || busy !== null} onClick={() => update(acceptIncoming)}>Start over for {servingText(queue.incoming.servings)}</button>
        <button type="button" onClick={() => update(q => ({ ...q, incoming: null }))}>Keep this queue</button>
      </div>
      <p>Starting over keeps the record of groceries already added.</p>
    </aside>}

    {pending && busy === null && <section className="message error queue-uncertain" role="alert" aria-labelledby="queue-uncertain">
      <h2 id="queue-uncertain" tabIndex={-1}>Check whether {pending.name} was added</h2>
      <p>{pending.outcome === 'reload-failed' ? 'Grocy accepted the request, but the list could not be reloaded afterwards.'
        : pending.outcome === 'sending' ? 'This tab was reloaded or closed while the addition was being sent.'
        : 'No reliable response was received.'} Adding <strong>{pending.amount} {pending.unitName} of {pending.name}</strong> to <strong>{pending.listName}</strong>{pending.note && ` with the note “${pending.note}”`} may or may not have been saved.</p>
      <p>The queue is paused. Nothing will be retried or undone automatically. Refresh the list, compare its entries, then choose what happened.</p>
      <button type="button" disabled={comparison?.state === 'loading'} onClick={() => void compare()}>Refresh {pending.listName} and compare</button>
      {comparison?.state === 'loading' && <p role="status">Reading {pending.listName}…</p>}
      {comparison?.state === 'error' && <p>Could not read {pending.listName}. Try the refresh again.</p>}
      {comparison?.state === 'missing' && <p>{pending.listName} is no longer available, so this addition cannot be on it.</p>}
      {comparison?.state === 'ready' && comparison.entries && <>
        <p>{pending.name} entries on {comparison.entries.name} now:</p>
        {comparison.entries.items.some(entry => entry.product_id === pending.productId)
          ? <EntryList entries={comparison.entries.items} productId={pending.productId} unitName={pending.unitName} />
          : <p><strong>No {pending.name} entries.</strong></p>}
      </>}
      {(comparison?.state === 'ready' || comparison?.state === 'missing') && <div className="recipe-row-actions">
        {comparison.state === 'ready' && <button type="button" onClick={() => resolve(true)}>It was added. Mark as done</button>}
        <button type="button" onClick={() => resolve(false)}>It was not added. Keep in queue</button>
      </div>}
    </section>}

    <p className="queue-status" role="status">{status}</p>

    {/* Reviewed items depend only on the queue, so refreshing shortages never hides them. */}
    {(!reviewing || !queue.items.length) && !valid ? <p role="alert">Enter a positive serving count in the {isCookingRoute(queue.origin) ? 'cooking session' : 'ingredient review'} first.</p>
      : reviewing && error ? <p role="alert">{error} Shopping-list context for these products may be out of date.</p> : null}
    {!reviewing ? !valid ? null
      : error ? <div role="alert" className="message error"><p>{error}</p><button type="button" onClick={refreshAll}>Refresh shortages</button></div>
      : !classified ? <p role="status">Checking current stock and shopping lists…</p> : <>
        <section className="panel recipe-fields" aria-labelledby="queue-eligible">
          <h2 id="queue-eligible">Missing groceries you can queue</h2>
          {!classified.eligible.length && <p>No missing ingredients can be queued. Anything that needs attention is listed below.</p>}
          <ul className="queue-candidates">{classified.eligible.map(c => {
            const done = queue.items.find(item => item.productId === c.productId && item.status === 'completed')
            return <li key={c.productId}>
              <label><input type="checkbox" checked={!done && selected.includes(c.productId)} disabled={Boolean(done) || uncertain}
                onChange={event => {
                  const on = event.target.checked
                  update(q => ({ ...q, selected: on ? [...selected, c.productId] : selected.filter(id => id !== c.productId) }))
                }}/><strong>{c.name}</strong></label>
              <p>Missing {c.shortage} {c.unitName}</p>
              <p>{shoppingContext(c.row)}</p>
              {done?.result && <p><strong>Added in this queue:</strong> {done.result.amount} {done.unitName} to {done.result.listName}. Use the individual grocery form to add more.</p>}
            </li>
          })}</ul>
          <div className="recipe-row-actions">
            <button type="button" className="primary" disabled={!selected.length || uncertain}
              onClick={() => update(q => buildItems(q, classified.eligible, selected))}>Review {selected.length} selected</button>
            <button type="button" onClick={refreshAll}>Refresh shortages</button>
          </div>
        </section>
        {classified.manual.length > 0 && <CollapsibleSection
          id="queue.manual"
          headingId="queue-manual"
          title="Needs manual review"
          icon="alert"
          count={classified.manual.length}
          defaultExpanded={true}
          persist={false}
          className="recipe-fields"
          collapsedSummary={`${classified.manual.length} ${classified.manual.length === 1 ? 'item' : 'items'} requiring manual review`}
        >
          <p>These ingredients are never queued automatically. Check them in Grocy, or use the individual grocery form.</p>
          <ul className="queue-candidates">{classified.manual.map(row => <li key={row.key}>
            <strong>{row.name}</strong><p>{row.reason}</p>
            {row.productId !== null && <button type="button" disabled={uncertain} onClick={() => onIndividual({ id: row.productId!, name: row.name,
              unit_id: row.unitId, unit_name: row.unitName })}>Open {row.name} in groceries</button>}
          </li>)}</ul>
        </CollapsibleSection>}
        {classified.enough > 0 && <p>{classified.enough} {classified.enough === 1 ? 'ingredient has' : 'ingredients have'} enough in stock.</p>}
      </> : <>
        <section className="panel recipe-fields" aria-label="Queue destination">
          {listsError ? <p role="alert">{listsError}</p> : !lists ? <p role="status">Loading shopping lists…</p>
            : !lists.lists.length ? <p>No shopping lists exist. Create one in Grocy before adding groceries.</p> : <>
              {listMissing && <p role="alert">The list chosen earlier is no longer available. Choose a list.</p>}
              <label>Shopping list<select value={listId ?? ''} disabled={busy !== null || uncertain}
                onChange={event => { const id = Number(event.target.value); update(q => ({ ...q, listId: id })); setStatus('') }}>
                {listId === null && <option value="">Choose a list</option>}
                {lists.lists.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
              </select></label>
              {entriesError && <p role="alert">{entriesError}</p>}
              {list && !entries && !entriesError && <p role="status">Reading {list.name}…</p>}
            </>}
          <p id="queue-progress" tabIndex={-1}><strong>{completedCount} of {queue.items.length} added.</strong>{completedCount === queue.items.length && queue.items.length > 0 && ' Every queued grocery has been handled.'}</p>
          <div className="recipe-row-actions">
            <button type="button" disabled={busy !== null || uncertain} onClick={() => update(q => ({ ...q, step: 'select' }))}>Change selection</button>
            <button type="button" disabled={busy !== null} onClick={refreshAll}>Refresh list and shortages</button>
          </div>
        </section>
        {!queue.items.length && <p>The queue is empty. Choose <strong>Change selection</strong> to add products.</p>}
        {queue.items.map(item => {
          const amount = parseAmount(item.amount)
          const row = rows.get(item.productId)
          const onList = entries?.items.filter(entry => entry.product_id === item.productId) ?? []
          const label = item.status === 'completed' ? `Added to ${item.result!.listName}: ${item.result!.amount} ${item.unitName ?? ''}`
            : item.status === 'changed' ? 'Needs review' : item.status === 'failed' ? 'Not added'
            : busy === item.productId ? 'Adding…' : pending?.productId === item.productId ? 'Outcome uncertain' : 'Ready to review'
          return <section key={item.productId} className={`panel recipe-fields queue-item${item.status === 'completed' ? ' is-complete' : ''}`}
            aria-labelledby={`queue-item-${item.productId}`}>
            <h2 id={`queue-item-${item.productId}`} tabIndex={-1}>{item.name}</h2>
            <p><strong>{label}</strong>{item.message && ` · ${item.message}`}</p>
            <p>Recipe shortage: {item.shortage} {item.unitName}</p>
            {entries && list && (onList.length
              ? <><p>Already on {list.name} ({onList.length} {onList.length === 1 ? 'entry' : 'entries'}). Add creates a separate entry.</p>
                <EntryList entries={entries.items} productId={item.productId} unitName={item.unitName} /></>
              : <p>Not on {list.name}.</p>)}
            {row && <p>{shoppingContext(row)}</p>}
            {item.status !== 'completed' && <>
              <div className="add-fields">
                <label>Quantity ({item.unitName ?? 'stock units'})<input type="number" inputMode="decimal" min="0.000000001" max="1000000000" step="any"
                  value={item.amount} disabled={busy !== null || pending?.productId === item.productId}
                  onChange={event => { const value = event.target.value; update(q => markItem(q, item.productId, { amount: value })) }}/></label>
                <label>Note (optional)<input maxLength={2000} value={item.note} disabled={busy !== null || pending?.productId === item.productId}
                  onChange={event => { const value = event.target.value; update(q => markItem(q, item.productId, { note: value })) }}/></label>
              </div>
              {amount === null && <p role="alert">Enter a quantity greater than 0 and up to 1,000,000,000.</p>}
              <div className="recipe-row-actions">
                <button type="button" className="primary"
                  disabled={busy !== null || Boolean(pending) || !entries || !list || amount === null || item.status === 'changed'}
                  onClick={() => void add(item)}>Add {amount ?? ''} {item.unitName ?? ''} {item.name} to {list?.name ?? 'list'}</button>
                <button type="button" disabled={busy !== null || pending?.productId === item.productId}
                  onClick={() => update(q => ({ ...q, items: q.items.filter(i => i.productId !== item.productId),
                    selected: (q.selected ?? selected).filter(id => id !== item.productId) }))}>Remove {item.name} from queue</button>
              </div>
            </>}
          </section>
        })}
      </>}
  </main>
}
