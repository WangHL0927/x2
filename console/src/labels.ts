import { ApiError, NetworkError, ResponseFormatError } from '@/api/client'
import { PageChangedWhileReadingError } from '@/api/pages'

type FormatMessage = (descriptor: { id: string }) => string

function budgetErrorLabels(formatMessage: FormatMessage) {
  return {
    ai_context_exceeded: formatMessage({ id: 'model.contextExceeded' }),
    context_budget: formatMessage({ id: 'model.contextBudget' }),
    ai_output_truncated: formatMessage({ id: 'model.outputTruncated' }),
    run_request_quota: formatMessage({ id: 'model.runRequestQuota' }),
    run_deadline: formatMessage({ id: 'model.runDeadline' }),
    run_stage_budget: formatMessage({ id: 'model.runStageBudget' })
  }
}

export function requestErrorType(
  error: unknown,
  formatMessage: (descriptor: { id: string }, values?: { status: number }) => string
) {
  if (error instanceof NetworkError) return formatMessage({ id: 'common.networkError' })
  if (error instanceof ResponseFormatError)
    return formatMessage({ id: 'common.responseFormatError' })
  if (error instanceof ApiError && error.status >= 300)
    return formatMessage({ id: 'common.httpError' }, { status: error.status })
  return undefined
}

export function formatRequestError(
  error: unknown,
  formatMessage: (descriptor: { id: string }, values?: { status: number }) => string,
  detail = error instanceof ApiError ? error.message : ''
) {
  const type = requestErrorType(error, formatMessage)
  const description =
    error instanceof PageChangedWhileReadingError
      ? formatMessage({ id: 'page.changedWhileReading' })
      : detail
  if (type && description) return `${type} · ${description}`
  return type || description || formatMessage({ id: 'common.unknownError' })
}

export function builtinAgentLabel(name: string, formatMessage: FormatMessage) {
  if (name === 'reviewer') return formatMessage({ id: 'agent.builtin.reviewer' })
  if (name === 'curator') return formatMessage({ id: 'agent.builtin.curator' })
  if (name === 'assistant') return formatMessage({ id: 'agent.builtin.assistant' })
  return name
}

export function operationLabels(formatMessage: FormatMessage) {
  return {
    create: formatMessage({ id: 'op.create' }),
    update: formatMessage({ id: 'op.update' }),
    delete: formatMessage({ id: 'op.delete' }),
    consolidate: formatMessage({ id: 'task.consolidate' }),
    organize: formatMessage({ id: 'task.organize' })
  }
}

export function organizeModeLabels(formatMessage: FormatMessage) {
  return {
    group: formatMessage({ id: 'organize.group' }),
    split: formatMessage({ id: 'organize.split' }),
    refresh: formatMessage({ id: 'organize.refresh' })
  }
}

export function formatSpace(
  space: string,
  formatMessage: (descriptor: { id: string }, values?: { name: string }) => string
) {
  if (space === 'global') return formatMessage({ id: 'space.global' })

  const separator = space.indexOf(':')
  if (separator < 0) return space
  const kind = space.slice(0, separator)
  const name = space.slice(separator + 1)
  if (kind === 'user') return formatMessage({ id: 'space.user' }, { name })
  if (kind === 'agent') return formatMessage({ id: 'space.agent' }, { name })
  if (kind === 'team') return formatMessage({ id: 'space.team' }, { name })
  return space
}

export function modelOutcomeLabels(formatMessage: FormatMessage) {
  return {
    approve: formatMessage({ id: 'draft.aiApprove' }),
    reject: formatMessage({ id: 'draft.aiReject' }),
    uncertain: formatMessage({ id: 'draft.aiUncertain' }),
    revise: formatMessage({ id: 'draft.aiRevise' }),
    merge: formatMessage({ id: 'draft.aiMerge' }),
    supersede: formatMessage({ id: 'draft.aiSupersede' })
  }
}

export function reviewReasonLabels(formatMessage: FormatMessage): Record<string, string> {
  return {
    ...budgetErrorLabels(formatMessage),
    conflict: formatMessage({ id: 'draft.conflict' }),
    obsolete_after_slim: formatMessage({ id: 'draft.obsoleteAfterSlim' }),
    review_context_not_visible: formatMessage({ id: 'draft.reviewContextNotVisible' }),
    delete_coverage_stale: formatMessage({ id: 'draft.deleteCoverageStale' }),
    scope_not_found: formatMessage({ id: 'draft.spaceNotFound' }),
    target_not_active: formatMessage({ id: 'task.pageNotActive' }),
    target_not_found: formatMessage({ id: 'draft.targetNotFound' }),
    proposed_op_mismatch: formatMessage({ id: 'draft.opMismatch' }),
    explicit_user_request: formatMessage({ id: 'draft.explicitUser' }),
    explicit_requires_user_quote_and_evidence: formatMessage({ id: 'draft.explicitIncomplete' }),
    submitter_disabled: formatMessage({ id: 'draft.submitterDisabled' }),
    ai_failed: formatMessage({ id: 'draft.aiFailed' }),
    ai_not_configured: formatMessage({ id: 'draft.aiNotConfigured' }),
    ai_invalid_endpoint: formatMessage({ id: 'draft.aiInvalidEndpoint' }),
    ai_prompt_unavailable: formatMessage({ id: 'draft.aiPromptUnavailable' }),
    ai_call_failed: formatMessage({ id: 'draft.aiCallFailed' }),
    ai_rate_limited: formatMessage({ id: 'draft.aiRateLimited' }),
    ai_provider_error: formatMessage({ id: 'draft.aiProviderError' }),
    ai_http_error: formatMessage({ id: 'draft.aiHttpError' }),
    embedding_not_configured: formatMessage({ id: 'draft.embeddingNotConfigured' }),
    embedding_auth_failed: formatMessage({ id: 'draft.embeddingAuthFailed' }),
    embedding_failed: formatMessage({ id: 'draft.embeddingFailed' }),
    ai_auth_failed: formatMessage({ id: 'draft.aiAuthFailed' }),
    ai_timeout: formatMessage({ id: 'draft.aiTimeout' }),
    ai_invalid_json: formatMessage({ id: 'draft.aiInvalidJson' }),
    ai_invalid_response: formatMessage({ id: 'draft.aiInvalidResponse' }),
    ai_invalid_references: formatMessage({ id: 'draft.aiInvalidReferences' }),
    unknown: formatMessage({ id: 'draft.aiUnknownFailure' })
  }
}

export function taskReasonLabels(formatMessage: FormatMessage): Record<string, string> {
  return {
    ...reviewReasonLabels(formatMessage),
    lease_expired: formatMessage({ id: 'task.leaseExpired' }),
    principal_unauthorized: formatMessage({ id: 'task.principalUnauthorized' }),
    stale: formatMessage({ id: 'task.stale' }),
    tags_conflict: formatMessage({ id: 'task.tagsConflict' }),
    space_read_only: formatMessage({ id: 'memory.readOnly' }),
    task_overlap: formatMessage({ id: 'task.overlap' }),
    task_state_invalid: formatMessage({ id: 'task.stateInvalid' }),
    page_not_active: formatMessage({ id: 'task.pageNotActive' }),
    mixed_space: formatMessage({ id: 'task.mixedGroup' }),
    page_pinned: formatMessage({ id: 'task.mixedGroup' }),
    invalid_page_count: formatMessage({ id: 'task.invalidCount' }),
    scan_failed: formatMessage({ id: 'task.scanFailed' })
  }
}

export function chatErrorLabels(formatMessage: FormatMessage): Record<string, string> {
  return {
    ...budgetErrorLabels(formatMessage),
    agent_timeout: formatMessage({ id: 'chat.agentTimeout' }),
    agent_max_steps: formatMessage({ id: 'chat.agentMaxSteps' }),
    tool_failed: formatMessage({ id: 'chat.toolFailed' }),
    interrupted: formatMessage({ id: 'chat.interrupted' }),
    run_in_progress: formatMessage({ id: 'chat.runInProgress' }),
    conversation_access_revoked: formatMessage({ id: 'chat.accessRevoked' }),
    conversation_archived: formatMessage({ id: 'chat.archived' }),
    ai_not_configured: formatMessage({ id: 'chat.modelNotConfigured' }),
    ai_invalid_endpoint: formatMessage({ id: 'chat.modelInvalidEndpoint' }),
    ai_auth_failed: formatMessage({ id: 'chat.modelAuthFailed' }),
    ai_rate_limited: formatMessage({ id: 'chat.modelRateLimited' }),
    ai_timeout: formatMessage({ id: 'chat.modelTimeout' }),
    ai_provider_error: formatMessage({ id: 'chat.modelProviderError' }),
    ai_http_error: formatMessage({ id: 'chat.modelHttpError' }),
    ai_call_failed: formatMessage({ id: 'chat.modelCallFailed' }),
    internal_error: formatMessage({ id: 'common.unknownError' })
  }
}
