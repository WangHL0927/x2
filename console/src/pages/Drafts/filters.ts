import type { DraftState, Kind, semanticLabels } from '@/semantics'
import { listDrafts } from './queue'

export type StateFilter =
  | 'errors'
  | 'attention'
  | 'queued_human'
  | 'pending'
  | 'admitted'
  | 'rejected'
  | 'all'
export type Filters = {
  state: StateFilter
  q?: string
  kind?: Kind[]
  project?: string[]
  submitter?: string[]
}
export const defaultFilter = 'attention'
const statesByFilter: Record<StateFilter, DraftState[] | undefined> = {
  attention: undefined,
  errors: ['pending'],
  queued_human: ['queued_human'],
  pending: ['pending'],
  admitted: ['approved', 'merged'],
  rejected: ['rejected'],
  all: ['pending', 'queued_human', 'approved', 'merged', 'rejected']
}

function filtersFromSearch(
  params: URLSearchParams,
  semantics: ReturnType<typeof semanticLabels>
): Filters {
  const state = params.get('state')
  return {
    state: state && Object.hasOwn(statesByFilter, state) ? (state as StateFilter) : defaultFilter,
    q: params.get('q')?.trim().slice(0, 512),
    kind: (Object.keys(semantics.kind) as Kind[]).filter((kind) =>
      params.getAll('kind').includes(kind)
    ),
    project: params.getAll('project'),
    submitter: params.getAll('submitter')
  }
}

export function draftListOptions(
  params: URLSearchParams,
  semantics: ReturnType<typeof semanticLabels>
) {
  const filters = filtersFromSearch(params, semantics)
  const { state: stateFilter, q, kind, project, submitter } = filters
  const requestedPage = Number(params.get('page'))
  const page =
    Number.isInteger(requestedPage) && requestedPage > 0 && requestedPage <= 2147483647
      ? requestedPage
      : 1
  const listFilters = {
    attention: stateFilter === 'attention' || stateFilter === 'errors' ? true : undefined,
    state: statesByFilter[stateFilter],
    kind: kind?.length ? kind : undefined,
    project: project?.length ? project : undefined,
    q: q || undefined,
    submitter: submitter?.length ? submitter : undefined
  }
  const listKey = ['drafts', page, listFilters]

  return {
    page,
    filters,
    options: {
      queryKey: listKey,
      queryFn: ({ signal }: { signal: AbortSignal }) => listDrafts(page, listFilters, signal)
    }
  }
}
