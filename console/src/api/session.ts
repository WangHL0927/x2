export type SessionUser = { id?: string; username: string }

export const loginPath = '/login'
const homePath = '/memory'

/** Resolves the target against this origin and falls back to the home page unless it stays on it. */
export function safeRedirect(target: string | null | undefined, origin = window.location.origin) {
  if (!target) return homePath
  let url: URL
  try {
    url = new URL(target, origin)
  } catch {
    return homePath
  }
  if (url.origin !== origin || url.pathname === loginPath) return homePath
  return url.pathname + url.search + url.hash
}

let user: SessionUser | null | undefined
let revision = 0
const listeners = new Set<() => void>()

export function getSession() {
  return user
}

export function sessionRevision() {
  return revision
}

export function setSession(next: SessionUser | null | undefined) {
  if (user === next) return
  user = next
  revision += 1
  for (const listener of listeners) listener()
}

export function subscribeToSession(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
