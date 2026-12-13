import { CollapsibleSection } from './components/ui'
import type { SavedListDashboardEntry, SavedListProduct } from './savedListsApi'
import {
  authoritativeStockStatus,
  isAttentionStatus,
  partitionSavedListDashboardItems,
  stockStatusLabel,
} from './stockStatus'
import type { SavedListDisplayMode } from './theme/preferences'
import { savedListExpansionId } from './theme/sectionExpansion'

export interface SavedListDashboardSectionProps {
  listId: string
  mode: SavedListDisplayMode
  entry: SavedListDashboardEntry | null
  deleted: boolean
  loading: boolean
  storageUnavailable: boolean
  error: string
  onRetry?: () => void
}

function itemLabel(item: SavedListProduct): string {
  if (item.name) return item.name
  if (item.status === 'missing') return `Removed product (#${item.grocy_product_id})`
  return `Product #${item.grocy_product_id}`
}

function renderItemRow(item: SavedListProduct) {
  const label = itemLabel(item)
  const status = authoritativeStockStatus(item)
  const hasKnownStock =
    item.status === 'active' &&
    typeof item.current_stock === 'number' &&
    Number.isFinite(item.current_stock)
  const statusText = stockStatusLabel(status, hasKnownStock)
  const warn = isAttentionStatus(status) || status === 'missing'

  return (
    <li key={item.grocy_product_id} className="saved-list-dash-row">
      <div className="saved-list-dash-item">
        <strong>{label}</strong>
        <div className="saved-list-dash-meta">
          {hasKnownStock && (
            <span className="mono-qty">
              {item.current_stock} {item.unit_name ?? (status === 'out_of_stock' ? 'units' : 'Unit unavailable')}
            </span>
          )}
          {item.is_aggregated_stock === true && <span className="stamp">Linked stock</span>}
          <span className={`stamp${warn ? ' stamp-warn' : ''}`}>{statusText}</span>
        </div>
      </div>
    </li>
  )
}

export default function SavedListDashboardSection({
  listId,
  mode,
  entry,
  deleted,
  loading,
  storageUnavailable,
  error,
  onRetry,
}: SavedListDashboardSectionProps) {
  const headingId = `dash-saved-list-${listId}`
  const sectionId = savedListExpansionId(listId)

  if (loading) {
    return (
      <CollapsibleSection
        id={sectionId}
        headingId={headingId}
        title={entry ? entry.name : 'Saved list'}
        icon="list"
        className="col-6 saved-list-dash-panel"
        defaultExpanded={true}
        status={entry ? 'REFRESHING' : 'LOADING'}
        ariaBusy={true}
        dataAttributes={{
          'data-saved-list-id': listId,
          'data-display-mode': mode,
        }}
      >
        <p role="status" className="muted">
          {entry ? 'Refreshing saved-list stock...' : 'Loading saved list...'}
        </p>
      </CollapsibleSection>
    )
  }

  if (deleted) {
    return (
      <CollapsibleSection
        id={sectionId}
        headingId={headingId}
        title="Saved list removed"
        icon="list"
        className="col-6 saved-list-dash-panel"
        defaultExpanded={true}
        forceExpanded={true}
        status="DELETED"
        dataAttributes={{
          'data-saved-list-id': listId,
          'data-display-mode': mode,
        }}
      >
        <p className="muted">
          This saved list is no longer available. It may have been deleted on another household device.
        </p>
      </CollapsibleSection>
    )
  }

  if (storageUnavailable && !entry) {
    return (
      <CollapsibleSection
        id={sectionId}
        headingId={headingId}
        title="Saved list"
        icon="list"
        className="col-6 saved-list-dash-panel"
        defaultExpanded={true}
        forceExpanded={true}
        status="UNAVAILABLE"
        dataAttributes={{
          'data-saved-list-id': listId,
          'data-display-mode': mode,
        }}
      >
        <p role="alert" className="muted">
          Saved-list storage is currently unavailable. Other dashboard sections remain available.
        </p>
        {onRetry && (
          <div className="panel-foot-actions">
            <button type="button" className="btn-sm" disabled={loading} onClick={onRetry}>
              Retry
            </button>
          </div>
        )}
      </CollapsibleSection>
    )
  }

  if (error && !entry) {
    return (
      <CollapsibleSection
        id={sectionId}
        headingId={headingId}
        title="Saved list"
        icon="list"
        className="col-6 saved-list-dash-panel"
        defaultExpanded={true}
        forceExpanded={true}
        status="UNAVAILABLE"
        dataAttributes={{
          'data-saved-list-id': listId,
          'data-display-mode': mode,
        }}
      >
        <p role="alert" className="muted">
          {error}
        </p>
        {onRetry && (
          <div className="panel-foot-actions">
            <button type="button" className="btn-sm" disabled={loading} onClick={onRetry}>
              Retry
            </button>
          </div>
        )}
      </CollapsibleSection>
    )
  }

  if (!entry) {
    return (
      <CollapsibleSection
        id={sectionId}
        headingId={headingId}
        title="Saved list"
        icon="list"
        className="col-6 saved-list-dash-panel"
        defaultExpanded={true}
        status="LOADING"
        ariaBusy={true}
        dataAttributes={{
          'data-saved-list-id': listId,
          'data-display-mode': mode,
        }}
      >
        <p role="status" className="muted">
          Loading saved list...
        </p>
      </CollapsibleSection>
    )
  }

  const partition = partitionSavedListDashboardItems(entry.items)
  const unassessedCount = Math.max(entry.unavailable_count, partition.unassessedCount)
  const stockUnavailable = !entry.grocy_available || entry.stock_available === false
  const hasAttention = entry.attention_count > 0
  const displayedItems = mode === 'attention' ? partition.attentionItems : entry.items
  const barSummary = stockUnavailable
    ? 'UNAVAILABLE'
    : entry.item_count === 0
      ? '0 ITEMS'
      : `${entry.attention_count} ATTENTION · ${entry.item_count} ${entry.item_count === 1 ? 'ITEM' : 'ITEMS'}`
  const collapsedSummary = stockUnavailable
    ? 'Stock information temporarily unavailable'
    : `${entry.item_count} ${entry.item_count === 1 ? 'product' : 'products'} · ${entry.attention_count} needing attention`

  return (
    <CollapsibleSection
      id={sectionId}
      headingId={headingId}
      title={entry.name}
      icon="list"
      tone={hasAttention ? 'alert' : 'default'}
      className="col-6 saved-list-dash-panel"
      defaultExpanded={true}
      collapsedSummary={collapsedSummary}
      status={barSummary}
      dataAttributes={{
        'data-saved-list-id': entry.id,
        'data-display-mode': mode,
      }}
    >
      <p className="mono-meta saved-list-dash-summary">
        {entry.item_count} {entry.item_count === 1 ? 'product' : 'products'}
        {!stockUnavailable && (
          <>
            {' · '}
            {entry.attention_count} needing attention
          </>
        )}
        {mode === 'attention' ? ' · Attention view' : ' · All items'}
      </p>

      {!entry.grocy_available && (
        <p role="status" className="muted saved-list-dash-notice">
          Grocy is temporarily unavailable. Product details and stock cannot be verified right now.
        </p>
      )}
      {entry.grocy_available && entry.stock_available === false && (
        <p role="status" className="muted saved-list-dash-notice">
          Stock information is temporarily unavailable. Items are not assumed to be out of stock.
        </p>
      )}

      {entry.item_count === 0 ? (
        <p className="muted">This saved list has no products yet.</p>
      ) : mode === 'attention' ? (
        <>
          {displayedItems.length > 0 ? (
            <ul className="saved-list-dash-items" aria-label={`${entry.name} items needing attention`}>
              {displayedItems.map(renderItemRow)}
            </ul>
          ) : unassessedCount > 0 ? (
            <p className="muted">
              No confirmed shortages, but {unassessedCount}{' '}
              {unassessedCount === 1 ? 'product' : 'products'} could not be assessed.
            </p>
          ) : partition.confirmedInStockCount > 0 ? (
            <p className="muted">All active products are stocked.</p>
          ) : (
            <p className="muted">
              No active products need attention ({partition.inactiveOrMissingCount} inactive or missing in Grocy).
            </p>
          )}

          {displayedItems.length > 0 && unassessedCount > 0 && (
            <p className="muted saved-list-dash-note">
              {unassessedCount} {unassessedCount === 1 ? 'product' : 'products'} could not be assessed.
            </p>
          )}
          {(displayedItems.length > 0 || partition.confirmedInStockCount > 0 || unassessedCount > 0) &&
            partition.inactiveOrMissingCount > 0 && (
              <p className="muted saved-list-dash-note">
                {partition.inactiveOrMissingCount}{' '}
                {partition.inactiveOrMissingCount === 1 ? 'product is' : 'products are'} inactive or missing in Grocy.
              </p>
            )}
        </>
      ) : (
        <ul className="saved-list-dash-items" aria-label={`${entry.name} products`}>
          {displayedItems.map(renderItemRow)}
        </ul>
      )}
    </CollapsibleSection>
  )
}
