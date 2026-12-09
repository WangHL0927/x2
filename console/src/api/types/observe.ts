export type StatusBucket = 'hour' | 'day'
type Point = { t: string }
type Metric = number | null
export type TokenCounts = {
  input_tokens: Metric
  cached_input_tokens: Metric
  output_tokens: Metric
}

type UsageCounts = TokenCounts & {
  succeeded: Metric
  failed: Metric
  duration_p95_ms: Metric
}

export type StatusSections = {
  drafts: {
    bucket: StatusBucket
    counts: {
      pending: number
      processing: number
      queued_human: number
      attention: number
      oldest_wait_minutes: Metric
    }
    series: (Point & {
      submitted: Metric
      approved: Metric
      rejected: Metric
      merged: Metric
    })[]
  }
  workers: {
    bucket: StatusBucket
    counts: {
      pending_reviews: number
      pending_vectors: number
      index_failed_pages: number
      ready_tasks: number
    }
    lists: {
      index_failed_pages: { id: string; title: string }[]
    }
    series: (Point & {
      by_worker: Record<string, { failed: number }> | null
    })[]
    workers: {
      name: string
      last_started_at: string | null
      last_finished_at: string | null
      last_error: string | null
      consecutive_failures: number
      healthy: boolean
    }[]
  }
  usage: {
    bucket: StatusBucket
    series: (Point & {
      by_model: Record<string, UsageCounts> | null
      by_provider: Record<string, UsageCounts> | null
      unknown_calls: Metric
    })[]
  }
  health: {
    bucket: StatusBucket
    counts: {
      untagged_pages: number
      pending_topics: number
      needs_review: number
      cold_pages: number
    }
    series: (Point & {
      active_pages: Metric
      fragment_ratio: Metric
      new_pages: Metric
      quality_feedback: Metric
      absorbed_pages: Metric
    })[]
  }
  retrieval: {
    bucket: StatusBucket
    counts: {
      zero_hit_queries: number
      useful_feedback: number
      irrelevant_feedback: number
    }
    series: (Point & {
      queries: Metric
      zero_hit_rate: Metric
      helpful: Metric
      irrelevant: Metric
      degraded_rate: Metric
      latency_p50_ms: Metric
      latency_p95_ms: Metric
    })[]
    lists: {
      zero_hit_queries: { query: string; count: number; last_at: string; sources: string[] }[]
    }
  }
  storage?: {
    database_bytes: number
    groups: {
      key: 'memory' | 'drafts' | 'conversations' | 'logs' | 'metrics' | 'other'
      bytes: number
      rows?: number
      tables: { name: string; bytes: number; rows: number }[]
    }[]
  }
}

export type StatusNotice =
  | { type: 'embedding_not_configured' | 'automation_user_missing' | 'model_secret_key_missing' }
  | { type: 'worker_failing'; worker: string; failures: number; error: string | null }
  | { type: 'worker_stalled'; worker: string }
  | {
      type:
        | 'drafts_configuration_paused'
        | 'drafts_queued_human'
        | 'tasks_failed'
        | 'pages_index_failed'
        | 'pages_needs_review'
      count: number
    }

export type StatusSection = keyof StatusSections
export type Status<Section extends StatusSection = StatusSection> = {
  notices: StatusNotice[]
  sections: Pick<StatusSections, Section>
}
