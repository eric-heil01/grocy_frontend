import type { MealChanges, PlannedMeal, RecipeOption } from './api'
import { asString } from './sessionDraft.ts'

/** A dinner is either an existing recipe or a quick free-text note (Phase 9A). */
export type DinnerKind = 'recipe' | 'note'
export interface DinnerDraft {
  kind: DinnerKind
  day: string
  query: string
  recipe: RecipeOption | null
  servings: string
  note: string
}
export const NOTE_MAX_LENGTH = 500
const CALENDAR_DATE = /^\d{4}-\d{2}-\d{2}$/

export function dinnerKind(entry: PlannedMeal | null): DinnerKind {
  return entry?.type === 'note' ? 'note' : 'recipe'
}

/** The note text an existing entry currently has, for prefilling and change detection. */
export function entryNote(entry: PlannedMeal | null): string {
  return entry?.type === 'note' ? (entry.note ?? '') : ''
}

export function blankDinnerDraft(day: string, entry: PlannedMeal | null): DinnerDraft {
  const recipe = entry?.recipe_id ? { id: entry.recipe_id, name: entry.name, base_servings: null } : null
  return { kind: dinnerKind(entry), day, query: '', recipe, servings: String(entry?.recipe_servings ?? 1), note: entryNote(entry) }
}

/** Restore a saved draft. The kind of an existing entry is fixed by Grocy, never by the draft. */
export function normalizeDinnerDraft(value: unknown, initial: DinnerDraft, entry: PlannedMeal | null = null): DinnerDraft {
  if (!value || typeof value !== 'object') return initial
  const item = value as Record<string, unknown>
  const candidate = item.recipe && typeof item.recipe === 'object' ? item.recipe as Record<string, unknown> : null
  const recipe = candidate && Number.isSafeInteger(candidate.id) && Number(candidate.id) > 0 && typeof candidate.name === 'string'
    ? { id: Number(candidate.id), name: candidate.name, base_servings: typeof candidate.base_servings === 'number' ? candidate.base_servings : null }
    : null
  const day = asString(item.day, initial.day)
  const kind: DinnerKind = entry ? dinnerKind(entry) : item.kind === 'note' ? 'note' : item.kind === 'recipe' ? 'recipe' : initial.kind
  return {
    kind,
    day: day === '' || CALENDAR_DATE.test(day) ? day : initial.day,
    query: asString(item.query).slice(0, 100),
    recipe,
    servings: asString(item.servings, initial.servings),
    note: asString(item.note, initial.note).slice(0, NOTE_MAX_LENGTH),
  }
}

/** Why a note cannot be saved yet, or null when it is acceptable. Mirrors the server's rules. */
export function noteProblem(note: string): string | null {
  const text = note.trim()
  if (!text) return 'Enter what dinner will be, such as "Leftovers" or "Dinner at Amilias".'
  if (text.length > NOTE_MAX_LENGTH) return `Keep the dinner note to ${NOTE_MAX_LENGTH} characters.`
  if (/[<>]/.test(text) || [...text].some(ch => ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127)) {
    return 'Use plain text without angle brackets or line breaks.'
  }
  if (/&(?:#\d+|#x[0-9a-f]+|[a-z][a-z0-9]*);/i.test(text)) return 'Use plain text without HTML character codes.'
  return null
}

/** Whether the form can be submitted at all; detailed note problems are shown separately. */
export function dinnerReady(draft: DinnerDraft): boolean {
  if (!CALENDAR_DATE.test(draft.day)) return false
  return draft.kind === 'note' ? noteProblem(draft.note) === null : draft.recipe !== null
}

/**
 * The exact fields to send. A new dinner sends its whole type; an existing one sends only
 * what changed. Returns null when an existing entry is unchanged. The entry type never changes.
 */
export function dinnerChanges(draft: DinnerDraft, entry: PlannedMeal | null, initialDay: string): MealChanges | null {
  if (!dinnerReady(draft)) throw new Error(draft.kind === 'note' ? (noteProblem(draft.note) ?? 'Check the dinner note.') : 'Choose a recipe from the search results.')
  const changes: MealChanges = {}
  if (draft.kind === 'note') {
    const note = draft.note.trim()
    if (!entry) return { type: 'note', day: draft.day, note }
    if (draft.day !== initialDay) changes.day = draft.day
    if (note !== entryNote(entry)) changes.note = note
  } else {
    const recipe = draft.recipe!
    if (!entry || draft.day !== initialDay) changes.day = draft.day
    if (!entry || recipe.id !== entry.recipe_id) changes.recipe_id = recipe.id
    if (!entry || Number(draft.servings) !== entry.recipe_servings) changes.recipe_servings = Number(draft.servings)
  }
  return Object.keys(changes).length ? changes : null
}
