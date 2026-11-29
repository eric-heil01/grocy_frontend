import { useEffect, useState } from 'react'
import type { Dispatch, SetStateAction } from 'react'

const PREFIX = 'pantrybox.draft.v1.'

/**
 * Per-tab input persistence. This intentionally never stores Grocy credentials,
 * reviewed stock snapshots, or approval to execute a mutation.
 */
export function useSessionDraft<T>(
  key: string,
  initialValue: T,
  normalize: (input: unknown) => T
): [T, Dispatch<SetStateAction<T>>] {
  const [value, setValue] = useState<T>(() => {
    try {
      const saved = window.sessionStorage.getItem(PREFIX + key)
      return saved === null ? initialValue : normalize(JSON.parse(saved))
    } catch {
      return initialValue
    }
  })

  useEffect(() => {
    try {
      window.sessionStorage.setItem(PREFIX + key, JSON.stringify(value))
    } catch {
      // Private-mode / storage-disabled browsers still retain in-memory drafts.
    }
  }, [key, value])

  return [value, setValue]
}

export function clearSessionDraft(key: string) {
  try { window.sessionStorage.removeItem(PREFIX + key) } catch { /* Storage may be disabled. */ }
}

/** Mark a possible write before awaiting the network, including during unload. */
export function saveSessionDraftNow(key: string, value: unknown) {
  try { window.sessionStorage.setItem(PREFIX + key, JSON.stringify(value)) } catch { /* Storage may be disabled. */ }
}

export function readSessionDraft(key: string): unknown {
  try {
    const raw = window.sessionStorage.getItem(PREFIX + key)
    return raw === null ? null : JSON.parse(raw)
  } catch { return null }
}

export function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback
}

export function asProduct(value: unknown): { id: number; name: string; unit_id: number | null; unit_name: string | null } | null {
  if (!value || typeof value !== 'object') return null
  const item = value as Record<string, unknown>
  if (!Number.isSafeInteger(item.id) || Number(item.id) <= 0 || typeof item.name !== 'string') return null
  if (item.unit_id !== null && (!Number.isSafeInteger(item.unit_id) || Number(item.unit_id) <= 0)) return null
  return { id: Number(item.id), name: item.name, unit_id: item.unit_id as number | null, unit_name: typeof item.unit_name === 'string' ? item.unit_name : null }
}

/** Whether this tab can persist drafts and write checkpoints across a reload. */
export function sessionStorageAvailable(): boolean {
  try {
    window.sessionStorage.setItem(PREFIX + 'probe', '1')
    window.sessionStorage.removeItem(PREFIX + 'probe')
    return true
  } catch { return false }
}
