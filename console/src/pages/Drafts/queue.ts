import type { QueryClient } from '@tanstack/react-query'
import { post } from '@/api/client'
import type { Draft, DraftSummary, List, Review } from '@/api/types'
import type { DraftState, Kind } from '@/semantics'

export type ReviewAction = 'approve' | 'reject'
export const openStates: DraftState[] = ['pending', 'queued_human']
export const isOpen = (draft: Draft) => openStates.includes(draft.state)
export const draftTitle = (draft: Draft, fallback: string) =>
  draft.proposed.title || draft.target_title || fallback

export const draftPageSize = 20

export function listDrafts(
  page: number,
  filters: {
    state?: DraftState[]
    attention?: boolean
    kind?: Kind[]
    project?: string[]
    q?: string
    submitter?: string[]
  },
  signal: AbortSignal
) {
  return post<List<DraftSummary>>(
    '/draft/list',
    {
      page,
      rows: draftPageSize,
      sort: filters.state?.some((state) => !openStates.includes(state))
        ? 'decided_at'
        : 'created_at',
      filters
    },
    signal
  ).then(({ result }) => result)
}

export async function reviewDraft(id: string, action: ReviewAction | 'overrule', reason: string) {
  const { result, message } = await post<Review>(`/draft/${action}`, { id, reason })
  return { ...result, message }
}

export async function requeueDrafts(ids: string[]) {
  const { result } = await post<{ requeued: string[]; skipped: string[] }>('/draft/requeue', {
    ids
  })
  return result
}

export function refreshReviewQueries(client: QueryClient, ids: string[]) {
  for (const id of ids) void client.invalidateQueries({ queryKey: ['draft', id] })
  for (const key of ['drafts', 'memory', 'spaces', 'page', 'page-related', 'tasks', 'status']) {
    void client.invalidateQueries({ queryKey: [key] })
  }
}
