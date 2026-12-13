import { useEffect, useRef, useState } from 'react'
import type { ChangeEvent } from 'react'
import type { ProductOption } from './api'
import ProductPicker from './ProductPicker'
import {
  confirmSavedListImport,
  exportSavedLists,
  MAX_IMPORT_BYTES,
  normalizeSavedListName,
  previewSavedListImport,
  SavedListError,
} from './savedListsApi'
import type {
  ImportItemAction,
  ImportListAction,
  ImportPreviewItem,
  ImportPreviewList,
  SavedListImportConfirmRequest,
  SavedListImportPreview,
  SavedListImportResult,
  SavedListSummary,
} from './savedListsApi'
import { clearSessionDraft, readSessionDraft, saveSessionDraftNow } from './sessionDraft'

const IMPORT_RECOVERY_KEY = 'savedLists.import.recovery'

interface ItemDraft {
  action: ImportItemAction
  product: ProductOption | null
  pickerQuery: string
  picking: boolean
}

interface ListDraft {
  action: ImportListAction
  targetName: string
  items: Record<number, ItemDraft>
}

function matchBadge(item: ImportPreviewItem): { label: string; warn: boolean } {
  switch (item.match_status) {
    case 'exact_match':
      return { label: 'Exact match', warn: false }
    case 'name_unit_match':
      return { label: 'Matched by name & unit', warn: false }
    case 'ambiguous':
      return { label: 'Needs selection', warn: true }
    case 'inactive':
      return { label: 'Inactive in Grocy', warn: true }
    case 'missing':
      return { label: 'Not found', warn: true }
    case 'grocy_unavailable':
      return { label: 'Grocy unavailable', warn: true }
  }
}

function buildInitialDrafts(
  preview: SavedListImportPreview,
  previous?: Record<string, ListDraft>,
): Record<string, ListDraft> {
  const drafts: Record<string, ListDraft> = {}
  for (const list of preview.lists) {
    const prevList = previous?.[list.source_id]
    const allowedAction: ImportListAction =
      prevList && (list.conflict_status === 'none' || prevList.action !== 'create')
        ? prevList.action
        : list.suggested_action
    const targetName = prevList ? prevList.targetName : list.suggested_name
    const items: Record<number, ItemDraft> = {}
    for (const item of list.items) {
      const prevItem = prevList?.items[item.source_position]
      if (prevItem) {
        items[item.source_position] = prevItem
        continue
      }
      const proposed: ProductOption | null =
        item.proposed_product_id && item.proposed_product_name
          ? {
              id: item.proposed_product_id,
              name: item.proposed_product_name,
              unit_id: item.proposed_unit_id,
              unit_name: item.proposed_unit_name,
            }
          : null
      items[item.source_position] = {
        action: 'map',
        product: proposed,
        pickerQuery: item.source_product_name ?? '',
        picking: false,
      }
    }
    drafts[list.source_id] = { action: allowedAction, targetName, items }
  }
  return drafts
}

function conflictSummary(list: ImportPreviewList): string | null {
  switch (list.conflict_status) {
    case 'id_and_name_conflict':
      return `Matches existing list "${list.existing_list_name ?? list.source_name}" (same ID and name). Import as a renamed copy with a new ID, or skip.`
    case 'id_conflict':
      return `List ID already exists as "${list.existing_list_name ?? 'another list'}". Import as a new copy (assigns a new ID), or skip.`
    case 'name_conflict':
      return `A saved list named "${list.existing_list_name ?? list.source_name}" already exists. Choose a new name (assigns a new ID), or skip.`
    default:
      return null
  }
}

export default function SavedListPortability({
  lists,
  storageUnavailable,
  parentBusy,
  productRevision,
  onProductCreated,
  onRefreshLists,
  onImported,
}: {
  lists: SavedListSummary[] | null
  storageUnavailable: boolean
  parentBusy: boolean
  productRevision: number
  onProductCreated?: () => void
  onRefreshLists: () => Promise<boolean>
  onImported: () => Promise<void>
}) {
  // Export state
  const [exportScope, setExportScope] = useState<'all' | 'selected'>('all')
  const [selectedExportIds, setSelectedExportIds] = useState<string[]>([])
  const [exporting, setExporting] = useState(false)
  const [exportStatus, setExportStatus] = useState('')
  const [exportWarnings, setExportWarnings] = useState<string[]>([])
  const [exportError, setExportError] = useState('')

  // Import state
  const [rawImportText, setRawImportText] = useState('')
  const [importFilename, setImportFilename] = useState('')
  const [previewing, setPreviewing] = useState(false)
  const [importing, setImporting] = useState(false)
  const [pickerBusy, setPickerBusy] = useState(false)
  const [preview, setPreview] = useState<SavedListImportPreview | null>(null)
  const [drafts, setDrafts] = useState<Record<string, ListDraft>>({})
  const [importError, setImportError] = useState('')
  const [importResult, setImportResult] = useState<SavedListImportResult | null>(null)
  const [locked, setLocked] = useState(() => readSessionDraft(IMPORT_RECOVERY_KEY) === true)

  const fileInputRef = useRef<HTMLInputElement>(null)
  const previewSeq = useRef(0)
  const active = useRef(true)

  useEffect(() => {
    active.current = true
    return () => {
      active.current = false
    }
  }, [])

  const availableLists = lists ?? []
  const validSelectedExportIds = selectedExportIds.filter(id => availableLists.some(l => l.id === id))
  const existingNameKeys = new Set(availableLists.map(l => normalizeSavedListName(l.name)))

  function toggleExportSelection(listId: string) {
    setSelectedExportIds(previous =>
      previous.includes(listId) ? previous.filter(id => id !== listId) : [...previous, listId],
    )
  }

  async function handleExport() {
    if (exporting || parentBusy || storageUnavailable) return
    if (exportScope === 'selected' && validSelectedExportIds.length === 0) {
      setExportError('Select at least one saved list to export.')
      return
    }
    setExporting(true)
    setExportError('')
    setExportStatus('')
    setExportWarnings([])
    try {
      const { document: doc, filename } = await exportSavedLists(
        exportScope === 'selected' ? validSelectedExportIds : undefined,
      )
      if (!active.current) return
      const blob = new Blob([`${JSON.stringify(doc, null, 2)}\n`], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      try {
        const anchor = window.document.createElement('a')
        anchor.href = url
        anchor.download = filename
        anchor.click()
      } finally {
        URL.revokeObjectURL(url)
      }
      setExportWarnings(doc.warnings)
      setExportStatus(
        `Exported ${doc.lists.length} ${doc.lists.length === 1 ? 'saved list' : 'saved lists'} to ${filename}.`,
      )
    } catch (failure) {
      if (!active.current) return
      setExportError(
        failure instanceof SavedListError
          ? failure.message
          : 'Saved lists could not be exported right now.',
      )
    } finally {
      if (active.current) setExporting(false)
    }
  }

  async function runPreview(text: string, keepDrafts = false) {
    const reqId = ++previewSeq.current
    setPreviewing(true)
    setImportError('')
    setImportResult(null)
    try {
      const loaded = await previewSavedListImport(text)
      if (!active.current || reqId !== previewSeq.current) return
      setPreview(loaded)
      setDrafts(previous => buildInitialDrafts(loaded, keepDrafts ? previous : undefined))
    } catch (failure) {
      if (!active.current || reqId !== previewSeq.current) return
      if (!keepDrafts) {
        setPreview(null)
        setDrafts({})
      }
      setImportError(
        failure instanceof SavedListError
          ? failure.message
          : 'This import file could not be validated.',
      )
    } finally {
      if (active.current && reqId === previewSeq.current) setPreviewing(false)
    }
  }

  async function handleFileSelect(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    if (!file) return
    setImportError('')
    setImportResult(null)
    if (file.size > MAX_IMPORT_BYTES) {
      setPreview(null)
      setDrafts({})
      setRawImportText('')
      setImportFilename(file.name)
      setImportError('This import file exceeds the 512 KiB size limit.')
      return
    }
    try {
      const text = await file.text()
      if (!active.current) return
      setRawImportText(text)
      setImportFilename(file.name)
      await runPreview(text, false)
    } catch {
      if (!active.current) return
      setImportError('Could not read the selected file.')
    }
  }

  function updateListDraft(sourceId: string, patch: Partial<ListDraft>) {
    setDrafts(previous => {
      const current = previous[sourceId]
      if (!current) return previous
      return { ...previous, [sourceId]: { ...current, ...patch } }
    })
    setImportError('')
  }

  function updateItemDraft(sourceId: string, position: number, patch: Partial<ItemDraft>) {
    setDrafts(previous => {
      const current = previous[sourceId]
      const currentItem = current?.items[position]
      if (!current || !currentItem) return previous
      return {
        ...previous,
        [sourceId]: {
          ...current,
          items: {
            ...current.items,
            [position]: { ...currentItem, ...patch },
          },
        },
      }
    })
    setImportError('')
  }

  async function handleRecoveryRefresh() {
    if (importing || parentBusy) return
    setImportError('')
    const ok = await onRefreshLists()
    if (!active.current) return
    if (ok) {
      clearSessionDraft(IMPORT_RECOVERY_KEY)
      setLocked(false)
    }
  }

  // Evaluate real-time readiness across all lists in the preview.
  const planIssues: string[] = []
  let listsToCreate = 0
  let listsKeepingId = 0
  let listsNewCopyId = 0
  let listsSkipped = 0
  let itemsToImport = 0
  let itemsSkipped = 0

  const batchNameCounts = new Map<string, number>()
  if (preview) {
    for (const list of preview.lists) {
      const draft = drafts[list.source_id]
      if (!draft || draft.action === 'skip') continue
      const key = normalizeSavedListName(draft.targetName)
      if (key) batchNameCounts.set(key, (batchNameCounts.get(key) ?? 0) + 1)
    }

    for (const list of preview.lists) {
      const draft = drafts[list.source_id]
      if (!draft || draft.action === 'skip') {
        listsSkipped += 1
        continue
      }
      listsToCreate += 1
      if (draft.action === 'create') listsKeepingId += 1
      else listsNewCopyId += 1

      const trimmed = draft.targetName.trim()
      const key = normalizeSavedListName(trimmed)
      const unchangedNonConflicting =
        list.conflict_status === 'none' && key === normalizeSavedListName(list.source_name)
      if (!key) {
        planIssues.push(`Enter a name for "${list.source_name}".`)
      } else if (!unchangedNonConflicting && existingNameKeys.has(key)) {
        planIssues.push(`"${trimmed}" already exists. Rename as a copy or skip it.`)
      } else if ((batchNameCounts.get(key) ?? 0) > 1) {
        planIssues.push(`Two imported lists share the name "${trimmed}". Choose distinct names.`)
      }

      const seenDest = new Set<number>()
      for (const item of list.items) {
        const itemDraft = draft.items[item.source_position]
        if (!itemDraft || itemDraft.action === 'skip') {
          itemsSkipped += 1
          continue
        }
        if (!itemDraft.product) {
          planIssues.push(
            `Resolve or skip "${item.source_product_name ?? `Product #${item.source_grocy_product_id}`}" in "${trimmed || list.source_name}".`,
          )
          continue
        }
        if (seenDest.has(itemDraft.product.id)) {
          planIssues.push(
            `Duplicate destination product "${itemDraft.product.name}" in "${trimmed || list.source_name}". Remap or skip duplicates.`,
          )
          continue
        }
        seenDest.add(itemDraft.product.id)
        itemsToImport += 1
      }
    }
    if (listsToCreate === 0) {
      planIssues.push('Select at least one saved list to import.')
    }
    if (!preview.grocy_available && itemsToImport > 0) {
      planIssues.push('Grocy must be available to verify destination products before confirming.')
    }
  }

  const canConfirm = Boolean(
    preview &&
      !previewing &&
      !importing &&
      !pickerBusy &&
      !parentBusy &&
      !locked &&
      !storageUnavailable &&
      planIssues.length === 0,
  )

  async function handleConfirmImport() {
    if (!preview || !canConfirm) return
    const payload: SavedListImportConfirmRequest = {
      preview_fingerprint: preview.preview_fingerprint,
      lists: preview.lists.map(list => {
        const draft = drafts[list.source_id]
        const action: ImportListAction = draft?.action ?? 'skip'
        return {
          source_id: list.source_id,
          action,
          target_name: (draft?.targetName ?? list.suggested_name).trim() || list.source_name,
          items: list.items.map(item => {
            const itemDraft = draft?.items[item.source_position]
            if (!itemDraft || itemDraft.action === 'skip' || !itemDraft.product) {
              return {
                source_position: item.source_position,
                source_grocy_product_id: item.source_grocy_product_id,
                action: 'skip' as const,
                destination_product_id: null,
              }
            }
            return {
              source_position: item.source_position,
              source_grocy_product_id: item.source_grocy_product_id,
              action: 'map' as const,
              destination_product_id: itemDraft.product.id,
            }
          }),
        }
      }),
    }

    setImporting(true)
    setImportError('')
    saveSessionDraftNow(IMPORT_RECOVERY_KEY, true)
    let saved = false
    try {
      const result = await confirmSavedListImport(payload)
      saved = true
      await onImported()
      if (!active.current) return
      clearSessionDraft(IMPORT_RECOVERY_KEY)
      setLocked(false)
      setImportResult(result)
      setPreview(null)
      setDrafts({})
      setRawImportText('')
      setImportFilename('')
      if (fileInputRef.current) fileInputRef.current.value = ''
    } catch (failure) {
      if (!active.current) return
      const definitePreWrite = !saved && failure instanceof SavedListError && !failure.uncertain
      if (definitePreWrite) {
        clearSessionDraft(IMPORT_RECOVERY_KEY)
        setLocked(false)
      } else {
        setLocked(true)
      }
      setImportError(
        saved
          ? 'The import completed, but saved lists could not be reloaded. Refresh saved lists to inspect the imported lists before retrying.'
          : failure instanceof SavedListError
            ? failure.message
            : 'This import could not be confirmed. Refresh saved lists and inspect existing lists before importing again.',
      )
    } finally {
      if (active.current) setImporting(false)
    }
  }

  return (
    <section className="saved-list-portability" aria-label="Export and import saved lists">
      <div className="portability-block" aria-label="Export saved lists">
        <p className="mono-meta settings-sublabel">Export saved lists (JSON)</p>
        <p className="muted">
          Download portable saved-list definitions (UUIDs, names, and product metadata only—no stock quantities,
          groceries, preferences, or credentials). JSON export is not a substitute for full SQLite and Grocy backups.
        </p>

        <div className="portability-scope" role="radiogroup" aria-label="Export scope">
          <label className="portability-radio">
            <input
              type="radio"
              name="saved-list-export-scope"
              checked={exportScope === 'all'}
              disabled={exporting || storageUnavailable}
              onChange={() => {
                setExportScope('all')
                setExportError('')
              }}
            />
            <span>All saved lists ({availableLists.length})</span>
          </label>
          <label className="portability-radio">
            <input
              type="radio"
              name="saved-list-export-scope"
              checked={exportScope === 'selected'}
              disabled={exporting || storageUnavailable || availableLists.length === 0}
              onChange={() => {
                setExportScope('selected')
                setExportError('')
              }}
            />
            <span>Selected saved lists</span>
          </label>
        </div>

        {exportScope === 'selected' && availableLists.length > 0 && (
          <ul className="portability-export-select" aria-label="Select saved lists to export">
            {availableLists.map(list => (
              <li key={list.id}>
                <label className="portability-check">
                  <input
                    type="checkbox"
                    checked={validSelectedExportIds.includes(list.id)}
                    disabled={exporting || storageUnavailable}
                    onChange={() => toggleExportSelection(list.id)}
                  />
                  <span>
                    {list.name} ({list.item_count} {list.item_count === 1 ? 'item' : 'items'})
                  </span>
                </label>
              </li>
            ))}
          </ul>
        )}

        <div className="product-actions">
          <button
            type="button"
            className="btn-sm"
            disabled={
              exporting ||
              parentBusy ||
              storageUnavailable ||
              (exportScope === 'selected' && validSelectedExportIds.length === 0)
            }
            onClick={() => void handleExport()}
          >
            {exporting ? 'Exporting...' : 'Export JSON'}
          </button>
        </div>

        {exportError && (
          <p role="alert" className="message error">
            {exportError}
          </p>
        )}
        {exportStatus && <p role="status">{exportStatus}</p>}
        {exportWarnings.map(warning => (
          <p key={warning} role="status" className="message">
            {warning}
          </p>
        ))}
      </div>

      <div className="portability-block" aria-label="Import saved lists">
        <p className="mono-meta settings-sublabel">Import saved lists (JSON)</p>
        <p className="muted">
          Imports are non-destructive: existing saved lists are never overwritten, and every product mapping is
          reviewed before confirmation. Imported lists are not automatically added to device dashboards.
        </p>

        {locked && (
          <div role="alert" className="message error">
            <p>
              A previous import could not be confirmed. Refresh saved lists and inspect existing lists before
              importing again. No import is retried automatically.
            </p>
            <button
              type="button"
              className="btn-sm"
              disabled={importing || parentBusy}
              onClick={() => void handleRecoveryRefresh()}
            >
              Refresh saved lists
            </button>
          </div>
        )}

        <label className="portability-file-label">
          <span className="mono-meta">Select saved-lists JSON file (max 512 KiB)</span>
          <input
            ref={fileInputRef}
            type="file"
            accept=".json,application/json"
            disabled={previewing || importing || locked || storageUnavailable}
            onChange={event => void handleFileSelect(event)}
          />
        </label>

        {previewing && <p role="status">Validating and previewing import file...</p>}
        {importError && (
          <div role="alert" className="message error">
            <p>{importError}</p>
            {rawImportText && !locked && (
              <button
                type="button"
                className="btn-sm"
                disabled={previewing || importing}
                onClick={() => void runPreview(rawImportText, true)}
              >
                Refresh preview
              </button>
            )}
          </div>
        )}

        {importResult && (
          <div role="status" className="message">
            <p>
              Imported {importResult.created_lists.length}{' '}
              {importResult.created_lists.length === 1 ? 'saved list' : 'saved lists'}:{' '}
              <strong>{importResult.created_lists.map(l => l.name).join(', ')}</strong>.
              {importResult.skipped_list_count > 0 && ` ${importResult.skipped_list_count} list(s) skipped.`}
              {importResult.skipped_item_count > 0 && ` ${importResult.skipped_item_count} item(s) skipped.`}
            </p>
            <p className="muted">
              Imported lists were not added to your dashboard automatically. Use Household &amp; Dashboard Layout above
              to add them on this device if desired.
            </p>
          </div>
        )}

        {preview && (
          <section className="import-preview" aria-label="Import preview and confirmation">
            <div className="import-preview-head">
              <div>
                <h4>Import preview{importFilename ? `: ${importFilename}` : ''}</h4>
                <small className="muted">
                  Format {preview.format} v{preview.schema_version} · Exported {preview.exported_at}
                </small>
              </div>
              <div className="product-actions">
                <button
                  type="button"
                  className="btn-sm"
                  disabled={previewing || importing}
                  onClick={() => void runPreview(rawImportText, true)}
                >
                  Refresh preview
                </button>
                <button
                  type="button"
                  className="btn-sm"
                  disabled={importing}
                  onClick={() => {
                    setPreview(null)
                    setDrafts({})
                    setRawImportText('')
                    setImportFilename('')
                    setImportError('')
                    if (fileInputRef.current) fileInputRef.current.value = ''
                  }}
                >
                  Cancel import
                </button>
              </div>
            </div>

            {preview.warnings.map(warning => (
              <p key={warning} role="status" className="message">
                {warning}
              </p>
            ))}

            <div className="import-list-cards">
              {preview.lists.map(list => {
                const draft = drafts[list.source_id]
                if (!draft) return null
                const conflictNote = conflictSummary(list)
                const isSkipped = draft.action === 'skip'
                const dupCounts = new Map<number, number>()
                if (!isSkipped) {
                  for (const item of list.items) {
                    const idraft = draft.items[item.source_position]
                    if (idraft?.action === 'map' && idraft.product) {
                      dupCounts.set(idraft.product.id, (dupCounts.get(idraft.product.id) ?? 0) + 1)
                    }
                  }
                }

                return (
                  <article key={list.source_id} className="import-list-card" aria-label={`Import list ${list.source_name}`}>
                    <div className="import-list-card-head">
                      <div>
                        <strong>{list.source_name}</strong>
                        <small className="muted">
                          {' '}
                          · {list.items.length} {list.items.length === 1 ? 'item' : 'items'}
                        </small>
                      </div>
                      <select
                        aria-label={`Import action for ${list.source_name}`}
                        value={draft.action}
                        disabled={importing}
                        onChange={event =>
                          updateListDraft(list.source_id, { action: event.target.value as ImportListAction })
                        }
                      >
                        {list.conflict_status === 'none' && (
                          <option value="create">Create (keep original ID)</option>
                        )}
                        <option value="create_copy">Create as new copy (new ID)</option>
                        <option value="skip">Skip this list</option>
                      </select>
                    </div>

                    {conflictNote && (
                      <p role="status" className="message">
                        {conflictNote}
                      </p>
                    )}

                    {!isSkipped && (
                      <>
                        <label className="import-target-name">
                          <span className="mono-meta">Destination list name</span>
                          <input
                            type="text"
                            maxLength={100}
                            value={draft.targetName}
                            disabled={importing}
                            onChange={event =>
                              updateListDraft(list.source_id, { targetName: event.target.value })
                            }
                          />
                        </label>
                        {draft.action === 'create_copy' && (
                          <small className="muted">
                            A new unique saved-list ID will be assigned so existing lists remain untouched.
                          </small>
                        )}

                        {list.items.length === 0 ? (
                          <p className="muted">This saved list has no product memberships.</p>
                        ) : (
                          <ol className="import-item-list" aria-label={`Product mappings for ${list.source_name}`}>
                            {list.items.map(item => {
                              const itemDraft = draft.items[item.source_position]
                              if (!itemDraft) return null
                              const badge = matchBadge(item)
                              const isDup =
                                itemDraft.action === 'map' &&
                                itemDraft.product !== null &&
                                (dupCounts.get(itemDraft.product.id) ?? 0) > 1
                              const sourceLabel =
                                item.source_product_name ?? `Product #${item.source_grocy_product_id}`

                              return (
                                <li key={item.source_position} className="import-item-row">
                                  <div className="import-item-summary">
                                    <div className="import-item-title">
                                      <strong>{sourceLabel}</strong>
                                      <small className="muted">
                                        (source #{item.source_grocy_product_id}
                                        {item.source_stock_unit_name ? ` · ${item.source_stock_unit_name}` : ''})
                                      </small>
                                      <span className={`stamp${badge.warn ? ' stamp-warn' : ''}`}>{badge.label}</span>
                                    </div>
                                    <small className="muted">{item.note}</small>

                                    {itemDraft.action === 'skip' ? (
                                      <p className="muted">
                                        <strong>Skipped:</strong> This item will not be added to the imported list.
                                      </p>
                                    ) : itemDraft.product ? (
                                      <p>
                                        Maps to: <strong>{itemDraft.product.name}</strong> (#{itemDraft.product.id}
                                        {itemDraft.product.unit_name ? ` · ${itemDraft.product.unit_name}` : ''})
                                      </p>
                                    ) : (
                                      <p role="alert" className="muted">
                                        Choose a destination product or skip this item.
                                      </p>
                                    )}

                                    {isDup && (
                                      <p role="alert" className="message error">
                                        Duplicate destination product in this list. Remap or skip one of the duplicates.
                                      </p>
                                    )}

                                    {itemDraft.action === 'map' &&
                                      !itemDraft.product &&
                                      item.candidates.some(c => c.active) && (
                                        <div className="product-actions">
                                          {item.candidates
                                            .filter(c => c.active)
                                            .map(candidate => (
                                              <button
                                                key={candidate.product_id}
                                                type="button"
                                                className="btn-sm"
                                                disabled={importing}
                                                onClick={() =>
                                                  updateItemDraft(list.source_id, item.source_position, {
                                                    action: 'map',
                                                    product: {
                                                      id: candidate.product_id,
                                                      name: candidate.name,
                                                      unit_id: candidate.unit_id,
                                                      unit_name: candidate.unit_name,
                                                    },
                                                    picking: false,
                                                  })
                                                }
                                              >
                                                Use {candidate.name}
                                                {candidate.unit_name ? ` (${candidate.unit_name})` : ''}
                                              </button>
                                            ))}
                                        </div>
                                      )}

                                    {itemDraft.action === 'map' && itemDraft.picking && (
                                      <div className="import-item-picker">
                                        <ProductPicker
                                          query={itemDraft.pickerQuery}
                                          product={itemDraft.product}
                                          onChange={(nextQuery, nextProduct) =>
                                            updateItemDraft(list.source_id, item.source_position, {
                                              pickerQuery: nextQuery,
                                              product: nextProduct,
                                              picking: !nextProduct,
                                            })
                                          }
                                          disabled={importing}
                                          revision={productRevision}
                                          onCreated={() => onProductCreated?.()}
                                          onBusy={setPickerBusy}
                                        />
                                      </div>
                                    )}
                                  </div>

                                  <div className="import-item-controls">
                                    {itemDraft.action === 'map' ? (
                                      <>
                                        <button
                                          type="button"
                                          className="btn-sm"
                                          disabled={importing || !preview.grocy_available}
                                          onClick={() =>
                                            updateItemDraft(list.source_id, item.source_position, {
                                              picking: !itemDraft.picking,
                                            })
                                          }
                                        >
                                          {itemDraft.picking
                                            ? 'Close search'
                                            : itemDraft.product
                                              ? 'Change product'
                                              : 'Select product'}
                                        </button>
                                        <button
                                          type="button"
                                          className="btn-sm"
                                          disabled={importing}
                                          aria-label={`Skip ${sourceLabel}`}
                                          onClick={() =>
                                            updateItemDraft(list.source_id, item.source_position, {
                                              action: 'skip',
                                              picking: false,
                                            })
                                          }
                                        >
                                          Skip item
                                        </button>
                                      </>
                                    ) : (
                                      <button
                                        type="button"
                                        className="btn-sm"
                                        disabled={importing}
                                        onClick={() =>
                                          updateItemDraft(list.source_id, item.source_position, {
                                            action: 'map',
                                          })
                                        }
                                      >
                                        Include item
                                      </button>
                                    )}
                                  </div>
                                </li>
                              )
                            })}
                          </ol>
                        )}
                      </>
                    )}
                  </article>
                )
              })}
            </div>

            <div className="import-confirm-box" role="region" aria-label="Confirm saved-list import">
              <p>
                <strong>Review before importing:</strong> Creating {listsToCreate}{' '}
                {listsToCreate === 1 ? 'saved list' : 'saved lists'}
                {listsKeepingId > 0 && ` (${listsKeepingId} keeping original ID)`}
                {listsNewCopyId > 0 && ` (${listsNewCopyId} with new copy ID)`} with {itemsToImport}{' '}
                {itemsToImport === 1 ? 'product membership' : 'product memberships'}.
                {listsSkipped > 0 && ` ${listsSkipped} list(s) skipped.`}
                {itemsSkipped > 0 && ` ${itemsSkipped} item(s) skipped.`}
              </p>
              <p className="muted">
                Existing household lists, groceries, recipes, inventory, and device dashboard preferences will not be
                modified.
              </p>
              {planIssues.length > 0 && (
                <ul role="alert" className="import-issues">
                  {planIssues.slice(0, 5).map(issue => (
                    <li key={issue}>{issue}</li>
                  ))}
                </ul>
              )}
              <div className="product-actions">
                <button
                  type="button"
                  className="primary btn-sm"
                  disabled={!canConfirm}
                  onClick={() => void handleConfirmImport()}
                >
                  {importing ? 'Importing...' : 'Confirm import'}
                </button>
              </div>
            </div>
          </section>
        )}
      </div>
    </section>
  )
}
