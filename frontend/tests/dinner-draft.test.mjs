import test from 'node:test'
import assert from 'node:assert/strict'
import { NOTE_MAX_LENGTH, blankDinnerDraft, dinnerChanges, dinnerReady, normalizeDinnerDraft, noteProblem } from '../src/dinnerDraft.ts'

const pasta = { id: 20, name: 'Pasta', base_servings: 2 }
const recipeEntry = { id: 7, name: 'Pasta', recipe_id: 20, type: 'recipe', recipe_servings: 2, note: null }
const noteEntry = { id: 8, name: 'Leftovers', recipe_id: null, type: 'note', recipe_servings: null, note: 'Leftovers' }

test('a new dinner starts as a recipe dinner and an existing entry fixes its own kind', () => {
  assert.equal(blankDinnerDraft('2026-12-31', null).kind, 'recipe')
  assert.deepEqual(blankDinnerDraft('2026-12-31', noteEntry), { kind: 'note', day: '2026-12-31', query: '', recipe: null, servings: '1', note: 'Leftovers' })
  assert.deepEqual(blankDinnerDraft('2026-12-31', recipeEntry).recipe, { id: 20, name: 'Pasta', base_servings: null })
})

test('dinner type selection and note text survive a restored draft, but never change a saved entry type', () => {
  const initial = blankDinnerDraft('2026-12-31', null)
  const restored = normalizeDinnerDraft({ kind: 'note', day: '2027-01-02', note: 'Taco Bell', query: 'par' }, initial)
  assert.equal(restored.kind, 'note')
  assert.equal(restored.note, 'Taco Bell')
  assert.equal(restored.day, '2027-01-02')
  assert.equal(normalizeDinnerDraft({ kind: 'mystery' }, initial).kind, 'recipe')
  assert.equal(normalizeDinnerDraft({ kind: 'recipe', note: 'x' }, blankDinnerDraft('2026-12-31', noteEntry), noteEntry).kind, 'note')
  assert.equal(normalizeDinnerDraft({ kind: 'note' }, blankDinnerDraft('2026-12-31', recipeEntry), recipeEntry).kind, 'recipe')
  assert.equal(normalizeDinnerDraft({ note: 'y'.repeat(NOTE_MAX_LENGTH + 50) }, initial).note.length, NOTE_MAX_LENGTH)
  assert.equal(normalizeDinnerDraft({ note: 42 }, initial).note, '')
  assert.equal(normalizeDinnerDraft('garbage', initial), initial)
})

test('dinner-note validation rejects blank, oversized, markup and control text', () => {
  assert.equal(noteProblem('Dinner at Amilias'), null)
  assert.equal(noteProblem("Mac & cheese at Sam's"), null)
  assert.equal(noteProblem('x'.repeat(NOTE_MAX_LENGTH)), null)
  for (const bad of ['', '   ', '\t', 'x'.repeat(NOTE_MAX_LENGTH + 1), '<b>Pizza</b>', 'Mac &amp; cheese', 'Line one\nline two', 'Bell\u0000', 'Tab\u007f']) {
    assert.ok(noteProblem(bad), JSON.stringify(bad))
  }
  const draft = { ...blankDinnerDraft('2026-12-31', null), kind: 'note', note: '  Pizza night  ' }
  assert.ok(dinnerReady(draft))
  assert.ok(!dinnerReady({ ...draft, note: '  ' }))
  assert.ok(!dinnerReady({ ...draft, day: '' }))
  assert.ok(!dinnerReady({ ...draft, kind: 'recipe' }))
  assert.ok(dinnerReady({ ...draft, kind: 'recipe', recipe: pasta }))
})

test('creating sends a whole note or a whole recipe dinner; recipe payloads keep their original shape', () => {
  const base = blankDinnerDraft('2026-12-31', null)
  assert.deepEqual(dinnerChanges({ ...base, kind: 'note', note: '  Taco Bell ' }, null, '2026-12-31'), { type: 'note', day: '2026-12-31', note: 'Taco Bell' })
  assert.deepEqual(dinnerChanges({ ...base, recipe: pasta, servings: '2.5' }, null, '2026-12-31'), { day: '2026-12-31', recipe_id: 20, recipe_servings: 2.5 })
  assert.throws(() => dinnerChanges({ ...base, kind: 'note', note: '<x>' }, null, '2026-12-31'), /plain text/)
  assert.throws(() => dinnerChanges(base, null, '2026-12-31'), /Choose a recipe/)
})

test('editing sends only the changed note text or date and never a type', () => {
  const draft = blankDinnerDraft('2026-12-31', noteEntry)
  assert.equal(dinnerChanges(draft, noteEntry, '2026-12-31'), null)
  assert.deepEqual(dinnerChanges({ ...draft, note: 'Pizza night' }, noteEntry, '2026-12-31'), { note: 'Pizza night' })
  assert.deepEqual(dinnerChanges({ ...draft, day: '2027-01-02' }, noteEntry, '2026-12-31'), { day: '2027-01-02' })
  assert.deepEqual(dinnerChanges({ ...draft, day: '2027-01-02', note: ' Leftovers ' }, noteEntry, '2026-12-31'), { day: '2027-01-02' })
  const recipeDraft = blankDinnerDraft('2026-12-31', recipeEntry)
  assert.equal(dinnerChanges(recipeDraft, recipeEntry, '2026-12-31'), null)
  assert.deepEqual(dinnerChanges({ ...recipeDraft, servings: '3.5' }, recipeEntry, '2026-12-31'), { recipe_servings: 3.5 })
  for (const changes of [dinnerChanges({ ...draft, note: 'x' }, noteEntry, '2026-12-31'), dinnerChanges({ ...recipeDraft, day: '2027-01-02' }, recipeEntry, '2026-12-31')]) {
    assert.ok(!('type' in changes))
  }
})
