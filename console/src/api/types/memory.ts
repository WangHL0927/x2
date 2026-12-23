import type { Kind, PageStatus } from '@/semantics'

import type { PrincipalRef } from './shared'

export type Origin =
  | { kind: 'draft'; draft_id: string; submitter?: PrincipalRef }
  | { kind: 'hidden' }
  | { kind: 'system' }

export type Correction = { id: string; outcome: 'failed' | 'no_change' }

export type ReviewSnapshot = {
  rev: number
  feedback_total: number
  correction_id: string | null
  correction_generation: number | null
}

export type PageReview = {
  needs_review: boolean
  snapshot: ReviewSnapshot
  confirmed_by: string | null
  confirmed_at: string | null
}

export type Hit = {
  needs_review?: boolean
  latest_correction?: Correction | null
  id: string
  rev: number
  space: string
  projects: string[]
  title: string
  kind: Kind
  snippet: string
  snippet_heading?: string
  tags: string[]
  updated_at: string
  change: 'created' | 'updated'
  absorbed_count: number
  has_negative_feedback: boolean
}

export type SearchResults = {
  pinned: Hit[]
  hits: Hit[]
  total: number
  degraded?: true
}

export type Content = { kind: Kind; title: string; body: string }
export type QualityFeedbackType = 'wrong' | 'stale' | 'conflict' | 'superseded'

export type TagState = { tags: string[]; tags_locked: boolean }

export type Page = Content &
  TagState & {
    id: string
    space: string
    projects: string[]
    rev: number
    status: PageStatus
    review?: PageReview
    latest_correction?: Correction | null
    overview?: Pick<Hit, 'id' | 'title'>
    stale_details?: Pick<Hit, 'id' | 'title'>[]
    superseded_by?: { id: string; status: PageStatus; title?: string }
    updated_at: string
    recalls_30d: number
    origin: Origin
    evidence_snippet?: string | null
    feedback: Partial<Record<QualityFeedbackType, number>>
    noted_quality_feedback: number
    next_offset: number | null
  }

export type RelatedPage = Pick<Hit, 'id' | 'title'> & {
  reason?: 'reference' | 'tag' | 'project'
  shared_tag_count?: number
}
