import type {
  ImportItemAction,
  ImportListAction,
  ProductMatchCandidate,
  SavedListImportPreview,
} from './savedListsApi.ts'

export interface RetainedProductChoice {
  id: number
  name: string
  unit_id: number | null
  unit_name: string | null
}

export interface ImportItemDraft {
  action: ImportItemAction
  product: RetainedProductChoice | null
  pickerQuery: string
  picking: boolean
  invalidatedReason: string | null
}

export interface ImportListDraft {
  action: ImportListAction
  targetName: string
  items: Record<number, ImportItemDraft>
}

export function collectRetainedProductIds(drafts: Record<string, ImportListDraft>): number[] {
  const ids = new Set<number>()
  for (const list of Object.values(drafts)) {
    for (const item of Object.values(list.items)) {
      if (item.action === 'map' && item.product) {
        ids.add(item.product.id)
      }
    }
  }
  return [...ids]
}

function indexRefreshedProducts(preview: SavedListImportPreview): Map<number, ProductMatchCandidate> {
  const map = new Map<number, ProductMatchCandidate>()
  for (const candidate of preview.verified_products) {
    map.set(candidate.product_id, candidate)
  }
  for (const list of preview.lists) {
    for (const item of list.items) {
      for (const candidate of item.candidates) {
        if (!map.has(candidate.product_id)) {
          map.set(candidate.product_id, candidate)
        }
      }
      if (
        item.proposed_product_id !== null &&
        item.proposed_product_name !== null &&
        !map.has(item.proposed_product_id)
      ) {
        map.set(item.proposed_product_id, {
          product_id: item.proposed_product_id,
          name: item.proposed_product_name,
          unit_id: item.proposed_unit_id,
          unit_name: item.proposed_unit_name,
          active: true,
        })
      }
    }
  }
  return map
}

function validateRetainedProduct(
  retained: RetainedProductChoice,
  preview: SavedListImportPreview,
  refreshedById: Map<number, ProductMatchCandidate>,
): string | null {
  if (!preview.grocy_available) {
    return `Previous selection "${retained.name}" (#${retained.id}) could not be verified while Grocy is unavailable.`
  }
  const current = refreshedById.get(retained.id)
  if (!current) {
    return `Previous selection "${retained.name}" (#${retained.id}) is no longer available in Grocy. Choose another product or skip.`
  }
  if (!current.active) {
    return `Previous selection "${retained.name}" (#${retained.id}) is now inactive in Grocy. Choose an active product or skip.`
  }
  if (current.name !== retained.name) {
    return `Destination product #${retained.id} changed name from "${retained.name}" to "${current.name}". Re-select explicitly or skip.`
  }
  if (current.unit_id !== retained.unit_id || current.unit_name !== retained.unit_name) {
    return `Destination product "${retained.name}" (#${retained.id}) changed stock unit (${retained.unit_name ?? 'unknown'} to ${current.unit_name ?? 'unknown'}). Re-select explicitly or skip.`
  }
  return null
}

/**
 * Builds or refreshes import draft state from a preview response while strictly
 * revalidating retained product mappings against fresh destination metadata.
 * Never silently substitutes another destination product when a retained choice
 * becomes invalid.
 */
export function buildImportDrafts(
  preview: SavedListImportPreview,
  previous?: Record<string, ImportListDraft>,
): Record<string, ImportListDraft> {
  const refreshedById = indexRefreshedProducts(preview)
  const drafts: Record<string, ImportListDraft> = {}

  for (const list of preview.lists) {
    const prevList = previous?.[list.source_id]
    const allowedAction: ImportListAction =
      prevList && (list.conflict_status === 'none' || prevList.action !== 'create')
        ? prevList.action
        : list.suggested_action
    const targetName = prevList ? prevList.targetName : list.suggested_name
    const items: Record<number, ImportItemDraft> = {}

    for (const item of list.items) {
      const prevItem = prevList?.items[item.source_position]
      if (prevItem) {
        if (prevItem.action === 'skip') {
          const validProduct =
            prevItem.product && validateRetainedProduct(prevItem.product, preview, refreshedById) === null
              ? prevItem.product
              : null
          items[item.source_position] = {
            ...prevItem,
            product: validProduct,
            picking: false,
            invalidatedReason: null,
          }
          continue
        }
        if (prevItem.product) {
          const reason = validateRetainedProduct(prevItem.product, preview, refreshedById)
          if (reason === null) {
            items[item.source_position] = {
              ...prevItem,
              picking: false,
              invalidatedReason: null,
            }
          } else {
            // Invalidate stale/changed mapping without silently substituting another product.
            items[item.source_position] = {
              action: 'map',
              product: null,
              pickerQuery: item.source_product_name ?? '',
              picking: false,
              invalidatedReason: reason,
            }
          }
          continue
        }
        // Previously unresolved item remains unresolved (do not silently auto-fill over prior review).
        items[item.source_position] = {
          ...prevItem,
          picking: false,
        }
        continue
      }

      const proposed: RetainedProductChoice | null =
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
        invalidatedReason: null,
      }
    }

    drafts[list.source_id] = { action: allowedAction, targetName, items }
  }

  return drafts
}
