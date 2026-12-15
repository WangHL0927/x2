import { useEffect, useState } from 'react'
import { post } from '@/api/client'
import { getSession } from '@/api/session'
import type { Page } from '@/api/types'
import { activeEdit, editScope, type LocalEdit, localEdits } from '@/utils/localEdits'

type Editor = {
  userId: string
  initial: Page
  scope?: string
  restored?: LocalEdit
}

export function usePageEdits(page: Page | undefined, writable: boolean) {
  const [editor, setEditor] = useState<Editor>()
  const [userId, setUserId] = useState<string>()
  const [scope, setScope] = useState<string | null>()
  const [copies, setCopies] = useState<LocalEdit[]>([])
  const id = page?.id
  const space = page?.space
  useEffect(() => {
    if (!writable || !id || !space) return
    const controller = new AbortController()
    const { signal } = controller
    post<{ id: string; username: string }>('/auth/me', {}, signal)
      .then(({ result }) => {
        if (signal.aborted) return
        const session = getSession()
        const verified =
          result.id &&
          (!session ||
            (session.username === result.username && (!session.id || session.id === result.id)))
        setUserId(verified ? result.id : undefined)
        setScope(verified ? editScope(result.id, { id, space }) : null)
      })
      .catch(() => {
        if (!signal.aborted) {
          setUserId(undefined)
          setScope(null)
        }
      })
    return () => controller.abort()
  }, [writable, id, space])

  useEffect(() => {
    if (!writable || !scope || !userId || !page || editor) return
    const refresh = (event?: StorageEvent) => {
      if (event?.key && !event.key.startsWith(scope)) return
      try {
        const items = localEdits(scope, page)
        setCopies(items)
        const restored = activeEdit(scope, page)
        if (restored) setEditor({ userId, initial: page, scope, restored })
      } catch {
        setScope(null)
        setCopies([])
      }
    }
    refresh()
    window.addEventListener('storage', refresh)
    return () => window.removeEventListener('storage', refresh)
  }, [editor, page, scope, userId, writable])

  return {
    editor,
    copies,
    checking: !userId,
    unidentified: !userId && scope === null,
    open: (restored?: LocalEdit) => {
      if (userId && page && writable)
        setEditor({ userId, initial: page, scope: scope ?? undefined, restored })
    },
    close: () => setEditor(undefined)
  }
}
