import type { DraftState, Kind } from '@/semantics'
import type { Content } from './memory'
import type { Channel, PrincipalRef } from './shared'
import type { OrganizeMode, TaskKind } from './tasks'

export type DraftOp = 'create' | 'update' | 'delete' | 'consolidate' | 'organize'
export type Reviewer = 'rule' | 'ai' | 'human'
type ReviewFailure = { category: string }
export type Decision = {
  run_id?: string
  reason: string
  reviewer: PrincipalRef | null
  reviewer_type?: Reviewer
  model_outcome?: 'approve' | 'reject' | 'uncertain' | 'revise' | 'merge' | 'supersede'
  prompt_version?: string
  target_page_id?: string
  revision?: { body: string; target_space: string }
  basis?: 'covered' | 'obsolete' | 'other' | null
  result_id?: string | null
  duplicate_of?: string | null
  conflicts_with?: string[]
  failure?: ReviewFailure
  prior_review?: Decision
}

export type Draft = {
  id: string
  space: string
  projects: string[]
  op: DraftOp
  state: DraftState
  evidence: { locator: string; snippet?: string; observed_at?: string }[]
  submitter: PrincipalRef
  channel: Channel | null
  task?: { id: string; kind: TaskKind } | null
  followup_draft: { id: string; title: string | null } | null
  consolidate_pages?: { id: string; base_rev?: number; title?: string; body?: string }[]
  organize?: {
    mode: OrganizeMode
    intro?: string
    entries: {
      page_id?: string
      rev?: number
      title?: string
      entry: string
      before?: string | null
      body?: string
    }[]
  }
  target_page_id: string | null
  page_id: string | null
  target_title: string | null
  base_rev: number | null
  review_attempts: number
  review_retry_at: string | null
  review_judgment_failures: number
  review_judgment_limit: number
  review_error: string | null
  proposed: Partial<Omit<Content, 'kind'> & { kind: Exclude<Kind, 'fragment'> }> & {
    reason?: string
    tags?: string[]
  }
  created_at: string
  decision: Decision | null
  page_titles: Record<string, string>
  decided_at: string | null
  kind?: Kind | null
  can_review?: boolean
}

export type DraftSummary = Pick<
  Draft,
  'id' | 'op' | 'state' | 'created_at' | 'decided_at' | 'submitter' | 'channel' | 'review_error'
> & {
  title: string | null
  proposed: { kind: NonNullable<Draft['proposed']['kind']> | null }
  target: { kind: Kind } | null
  merge_target_id: string | null
  merge_target_title: string | null
}

export type Review = { state: DraftState; decision: Decision; page_id: string | null }
