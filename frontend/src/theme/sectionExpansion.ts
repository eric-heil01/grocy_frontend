export const SECTION_STORAGE_KEY = 'pantrybox.sections.v1'
export const MAX_PERSISTED_SECTIONS = 200

const VALID_SECTION_ID_RE = /^[a-z0-9][a-z0-9:._-]{0,127}$/i
const SAVED_LIST_SECTION_EXPANSION_RE =
  /^home\.saved-list:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const PANTRY_LOCATION_PREFIX = 'pantry.location.'

export function legacyLocationGroupSlug(label: string): string {
  const slug = label
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return slug || 'other'
}

/**
 * Migrate unambiguous legacy slug-based Pantry location expansion preferences
 * (`pantry.location.<slug>`) to stable ID-based keys (`pantry.location.id:<id>`
 * and `pantry.location.special:*`). Ambiguous slugs (matching 0 or 2+ locations)
 * are never guessed and leave those sections on their default expansion.
 */
export function migratePantryLocationExpansion(
  state: SectionExpansionPrefs,
  locations: ReadonlyArray<{ id: number; name: string }>,
): SectionExpansionPrefs {
  const slugToIds = new Map<string, number[]>()
  for (const loc of locations) {
    if (!Number.isSafeInteger(loc.id) || loc.id <= 0 || !loc.name.trim()) continue
    const slug = legacyLocationGroupSlug(loc.name)
    const list = slugToIds.get(slug)
    if (list) {
      if (!list.includes(loc.id)) list.push(loc.id)
    } else {
      slugToIds.set(slug, [loc.id])
    }
  }

  let changed = false
  const nextSections: Record<string, boolean> = { ...state.sections }

  for (const [key, value] of Object.entries(state.sections)) {
    if (!key.startsWith(PANTRY_LOCATION_PREFIX)) continue
    const suffix = key.slice(PANTRY_LOCATION_PREFIX.length)
    if (suffix.startsWith('id:') || suffix.startsWith('special:')) continue

    let targetKey: string | null = null
    if (suffix === 'multiple-locations') {
      targetKey = `${PANTRY_LOCATION_PREFIX}special:multiple`
    } else if (suffix === 'location-unavailable') {
      targetKey = `${PANTRY_LOCATION_PREFIX}special:unavailable`
    } else {
      const ids = slugToIds.get(suffix)
      if (ids && ids.length === 1) {
        targetKey = `${PANTRY_LOCATION_PREFIX}id:${ids[0]}`
      }
    }

    if (targetKey) {
      if (!Object.hasOwn(nextSections, targetKey)) {
        nextSections[targetKey] = value
      }
      delete nextSections[key]
      changed = true
    }
  }

  if (!changed) return state
  return normalizeSectionExpansion({ version: 1, sections: nextSections })
}

export interface SectionExpansionPrefs {
  version: 1
  sections: Record<string, boolean>
}

export const DEFAULT_SECTION_EXPANSION: SectionExpansionPrefs = {
  version: 1,
  sections: {},
}

export function canonicalSectionId(id: unknown): string | null {
  if (typeof id !== 'string') return null
  const trimmed = id.trim()
  if (!trimmed || !VALID_SECTION_ID_RE.test(trimmed)) return null
  const savedMatch = SAVED_LIST_SECTION_EXPANSION_RE.exec(trimmed)
  if (savedMatch) {
    return `home.saved-list:${savedMatch[1].toLowerCase()}`
  }
  return trimmed
}

export function savedListExpansionId(listId: string): string {
  const normalized = listId.trim().toLowerCase()
  return `home.saved-list:${UUID_RE.test(normalized) ? normalized : normalized.replace(/[^a-z0-9_-]/g, '')}`
}

export function normalizeSectionExpansion(raw: unknown): SectionExpansionPrefs {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { version: 1, sections: {} }
  }
  const record = raw as Record<string, unknown>
  // Reject unknown future schema versions safely by falling back to defaults.
  if (record.version !== undefined && record.version !== 1) {
    return { version: 1, sections: {} }
  }
  const source = record.sections
  if (!source || typeof source !== 'object' || Array.isArray(source)) {
    return { version: 1, sections: {} }
  }

  const entries: [string, boolean][] = []
  const seen = new Set<string>()
  for (const [rawKey, value] of Object.entries(source)) {
    if (typeof value !== 'boolean') continue
    const key = canonicalSectionId(rawKey)
    if (!key) continue
    if (seen.has(key)) {
      const idx = entries.findIndex(([existing]) => existing === key)
      if (idx >= 0) entries.splice(idx, 1)
    }
    seen.add(key)
    entries.push([key, value])
  }

  const bounded =
    entries.length > MAX_PERSISTED_SECTIONS
      ? entries.slice(entries.length - MAX_PERSISTED_SECTIONS)
      : entries

  const sections: Record<string, boolean> = {}
  for (const [key, value] of bounded) {
    sections[key] = value
  }
  return { version: 1, sections }
}

export function setSectionExpansionEntry(
  state: SectionExpansionPrefs,
  id: string,
  expanded: boolean,
): SectionExpansionPrefs {
  const key = canonicalSectionId(id)
  if (!key) return state
  if (state.sections[key] === expanded) return state

  const entries = Object.entries(state.sections).filter(([existing]) => existing !== key)
  entries.push([key, expanded])
  const bounded =
    entries.length > MAX_PERSISTED_SECTIONS
      ? entries.slice(entries.length - MAX_PERSISTED_SECTIONS)
      : entries

  const sections: Record<string, boolean> = {}
  for (const [entryKey, value] of bounded) {
    sections[entryKey] = value
  }
  return { version: 1, sections }
}

export function resolveSectionExpanded(
  state: Pick<SectionExpansionPrefs, 'sections'>,
  id: string,
  defaultExpanded: boolean,
): boolean {
  const key = canonicalSectionId(id)
  if (!key) return defaultExpanded
  return Object.hasOwn(state.sections, key) ? state.sections[key] : defaultExpanded
}

export function loadSectionExpansion(
  storage?: Pick<Storage, 'getItem'>,
): SectionExpansionPrefs {
  try {
    const source = storage ?? (typeof window !== 'undefined' ? window.localStorage : undefined)
    const raw = source?.getItem(SECTION_STORAGE_KEY)
    if (!raw) return { version: 1, sections: {} }
    return normalizeSectionExpansion(JSON.parse(raw))
  } catch {
    return { version: 1, sections: {} }
  }
}

export function saveSectionExpansion(
  state: SectionExpansionPrefs,
  storage?: Pick<Storage, 'setItem'>,
): void {
  try {
    const target = storage ?? (typeof window !== 'undefined' ? window.localStorage : undefined)
    target?.setItem(SECTION_STORAGE_KEY, JSON.stringify(state))
  } catch {
    // Ignore storage quota or private-mode failures cleanly.
  }
}
