import type { Page } from '@/api/types'

const prefix = 'x2.edit.v1:'
const lifetime = 7 * 24 * 60 * 60 * 1000
export type Caret = { field: 'title' | 'body'; offset: number; scroll: number }
type Changes = { rev: number; caret?: Caret; title?: string; body?: string }
export type LocalEdit = Changes & { key: string; updated: number; owner?: string }

export function editScope(userId: string, page: Pick<Page, 'id' | 'space'>) {
  return `${prefix}${userId}:${JSON.stringify([page.space, page.id])}:`
}

function read(raw: string | null, key?: string): LocalEdit | undefined {
  if (!raw) return
  try {
    const value = JSON.parse(raw)
    const editKey = key ?? value?.key
    if (
      typeof editKey === 'string' &&
      (value?.owner === undefined || typeof value.owner === 'string') &&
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
      return { ...value, key: editKey }
    }
  } catch {
    // Ignore a damaged entry without affecting other pages.
  }
  return undefined
}

function alreadyPublished(edit: LocalEdit, page: Page) {
  return (
    page.rev >= edit.rev &&
    (edit.title ?? page.title) === page.title &&
    (edit.body ?? page.body) === page.body
  )
}

export function localEdits(scope: string, page: Page) {
  const items: LocalEdit[] = []
  for (const key of Object.keys(localStorage)) {
    if (!key.startsWith(scope)) continue
    const edit = read(localStorage.getItem(key), key)
    if (!edit || alreadyPublished(edit, page)) {
      localStorage.removeItem(key)
      continue
    }
    items.push(edit)
  }
  return items.sort((a, b) => b.updated - a.updated)
}

// A tab restores its own values even if another tab changed or removed the shared entry.
export function activeEdit(scope: string, page: Page): LocalEdit | undefined {
  const saved = sessionStorage.getItem(scope)
  // Older open tabs stored only the local key.
  const edit = saved?.startsWith(scope) ? read(localStorage.getItem(saved), saved) : read(saved)
  if (edit?.key.startsWith(scope) && !alreadyPublished(edit, page)) return edit
  sessionStorage.removeItem(scope)
  return undefined
}

function newId() {
  return crypto.getRandomValues(new Uint32Array(4)).join('-')
}

export function editBackup(scope?: string, restored?: LocalEdit) {
  let last = restored
  let owner: string | undefined
  function ownsCopy(edit: LocalEdit) {
    const stored = read(localStorage.getItem(edit.key), edit.key)
    return (
      stored?.updated === edit.updated &&
      stored.owner === edit.owner &&
      stored.rev === edit.rev &&
      stored.title === edit.title &&
      stored.body === edit.body
    )
  }
  function clear() {
    try {
      if (last && owner && last.owner === owner && ownsCopy(last)) localStorage.removeItem(last.key)
      if (scope) sessionStorage.removeItem(scope)
      last = undefined
      return true
    } catch {
      return false
    }
  }
  function write(changes: Changes) {
    if (!scope) return false
    try {
      owner ??= newId()
      const shared = last && ownsCopy(last) ? last : undefined
      // Claim the existing copy. Any other live editor keeps its session snapshot
      // and moves to its own key when it observes the ownership change.
      const sameContent =
        last &&
        last.rev === changes.rev &&
        last.title === changes.title &&
        last.body === changes.body
          ? last
          : undefined
      if (!sameContent || shared?.owner !== owner) {
        const key = shared?.key ?? scope + newId()
        const updated = sameContent
          ? sameContent.updated
          : Math.max(Date.now(), (last?.updated ?? 0) + 1)
        const next = { ...changes, key, updated, owner }
        localStorage.setItem(key, JSON.stringify(next))
        last = next
      }
      sessionStorage.setItem(scope, JSON.stringify(last))
      return true
    } catch {
      return false
    }
  }
  function pause() {
    if (!scope || !last) return
    if (!ownsCopy(last) && !write(last)) throw new Error('Local edit could not be saved')
    localStorage.setItem(last.key, JSON.stringify({ ...last, owner: undefined }))
    sessionStorage.removeItem(scope)
  }
  function protect(onFailure: () => void) {
    const onStorage = (event: StorageEvent) => {
      if (!last || event.key !== last.key) return
      if (!write(last)) onFailure()
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }
  return { write, clear, pause, protect }
}
