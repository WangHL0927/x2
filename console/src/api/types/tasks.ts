import type { DraftState } from '@/semantics'

export const taskKinds = ['consolidate', 'correct', 'refresh_tags'] as const
export const taskStates = ['queued', 'running', 'failed', 'done', 'dismissed'] as const
export type TaskKind = (typeof taskKinds)[number]
export type TaskState = (typeof taskStates)[number]
export type Task = {
  id: string
  kind: TaskKind
  state: TaskState
  space: string
  pages: { id: string; title: string }[]
  input: { instruction?: string }
  attempts: number
  draft_count: number
  can_dismiss: boolean
  can_retry: boolean
  result: { no_change: true; reason: string } | { error: string } | { tags: string[] } | null
  conversation_id: string | null
  draft: {
    id: string
    state: DraftState
    reason?: string
    page?: { id: string; title: string }
  } | null
  created_at: string
}
