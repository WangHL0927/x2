import type { RunBudgetReason } from './run-budget.ts';

export type ReviewError =
  | 'ai_invalid_json'
  | 'ai_invalid_response'
  | 'ai_invalid_references'
  | 'ai_timeout'
  | 'ai_call_failed'
  | 'ai_rate_limited'
  | 'ai_provider_error'
  | 'ai_http_error'
  | 'ai_context_exceeded'
  | 'ai_output_truncated'
  | 'context_budget'
  | 'ai_auth_failed'
  | 'ai_not_configured'
  | 'ai_invalid_endpoint'
  | 'ai_prompt_unavailable'
  | 'embedding_not_configured'
  | 'embedding_auth_failed'
  | 'embedding_failed'
  | 'interrupted'
  | 'delete_coverage_stale'
  | RunBudgetReason
  | 'return { category, summary';

export const configurationReviewErrors = [
  'ai_not_configured', 'ai_invalid_endpoint', 'ai_prompt_unavailable', 'ai_auth_failed',
  'embedding_not_configured', 'embedding_auth_failed'
] as const satisfies readonly ReviewError[];
