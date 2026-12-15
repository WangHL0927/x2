import type { Page } from '@/api/types'

const prefix = 'x2.edit.v1:'
const lifetime = 7 * 24 * 60 * 60 * 1000
export type Caret = { field: 'title' | 'body'; offset: number; scroll: number }
type Changes = { rev: number; caret?: Caret; title?: string; body?: string }
export type LocalEdit = Changes & { key: string; updated: number }

export function editScope(userId: string, page: Pick<Page, 'id' | 'space'>) {
  return `${prefix}${userId}:${JSON.stringify([page.space, page.id])}:`
}

function read(key: string): LocalEdit | undefined {
  const raw = localStorage.getItem(key)
  if (!raw) return
  try {
    const value = JSON.parse(raw)
    if (
      Number.isSafeInteger(value?.rev) &&
      value.rev > 0 &&
      Number.isSafeInteger(value.updated) &&
      value.updated > Date.now() - lifetime &&
      value.updated <= Date.now() + 60000 &&
      (value.title === undefined || typeof value.title === 'string') &&
      (value.body === undefined || typeof value.body === 'string') &&
      (value.title !== undefined || value.body !== undefined)
    ) {
      const caret = value.caret
      if (
        !['title', 'body'].includes(caret?.field) ||
        !Number.isSafeInteger(caret.offset) ||
        !Number.isFinite(caret.scroll)
      )
        delete value.caret
      return { ...value, key }
    }
  } catch {
    // Ignore a damaged entry without affecting other pages.
  }
  return undefined
}

export function localEdits(scope: string, page: Page) {
  const items: LocalEdit[] = []
  for (const key of Object.keys(localStorage)) {
    if (!key.startsWith(scope)) continue
    const edit = read(key)
    if (!edit) {
      localStorage.removeItem(key)
      continue
    }
    if (
      page.rev >= edit.rev &&
      (edit.title ?? page.title) === page.title &&
      (edit.body ?? page.body) === page.body
    ) {
      localStorage.removeItem(key)
      continue
    }
    items.push(edit)
  }
  return items.sort((a, b) => b.updated - a.updated)
}

// Only the tab that was interrupted should reopen the editor on its own.
export function activeEdit(scope: string) {
  return sessionStorage.getItem(scope)
}

export function editBackup(scope?: string, restored?: LocalEdit) {
  let last = restored
  function ownsCopy() {
    return last && read(last.key)?.updated === last.updated
  }
  function pause() {
    if (scope && activeEdit(scope) === last?.key) sessionStorage.removeItem(scope)
  }
  function clear() {
    try {
      if (last && ownsCopy()) localStorage.removeItem(last.key)
      pause()
      last = undefined
      return true
    } catch {
      return false
    }
  }
  function write(changes: Changes) {
    if (!scope) return false
    try {
      const same = last && ownsCopy()
      if (
        !same ||
        !last ||
        last.rev !== changes.rev ||
        last.title !== changes.title ||
        last.body !== changes.body
      ) {
        // A second tab may have continued the same copy. Keep both versions.
        const key =
          same && last ? last.key : scope + crypto.getRandomValues(new Uint32Array(4)).join('-')
        const updated = Math.max(Date.now(), (last?.updated ?? 0) + 1)
        localStorage.setItem(key, JSON.stringify({ ...changes, updated }))
        last = { ...changes, key, updated }
      }
      sessionStorage.setItem(scope, last.key)
      return true
    } catch {
      return false
    }
  }
  return { write, clear, pause }
}
