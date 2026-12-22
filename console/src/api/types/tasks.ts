import type { DraftState } from '@/semantics'

export const taskKinds = ['consolidate', 'correct', 'refresh_tags', 'organize'] as const
export const taskStates = ['queued', 'running', 'failed', 'done', 'dismissed'] as const
export type TaskKind = (typeof taskKinds)[number]
export type CreatableTaskKind = Exclude<TaskKind, 'organize'>
export type OrganizeMode = 'group' | 'split' | 'refresh'
export type TaskState = (typeof taskStates)[number]
export type Task = {
  id: string
  state: TaskState
  space: string
  pages: { id: string; title: string }[]
  attempts: number
  draft_count: number
  can_dismiss: boolean
  can_retry: boolean
  result:
    | { no_change: true; reason: string }
    | { error: string }
    | { tags: string[] }
    | { duplicates: number }
    | null
  conversation_id: string | null
  draft: {
    id: string
    state: DraftState
    reason?: string
    page?: { id: string; title: string }
  } | null
  created_at: string
} & (
  | { kind: 'organize'; input: { mode: OrganizeMode; instruction?: string } }
  | { kind: CreatableTaskKind; input: { instruction?: string } }
)
