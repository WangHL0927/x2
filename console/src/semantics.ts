import type { GlobalToken } from 'antd'

export const chartColorTokens = {
  review: 'purple6',
  index: 'blue6',
  task: 'cyan6',
  metrics: 'gold6',
  submitted: 'blue6',
  approved: 'green6',
  rejected: 'colorTextTertiary',
  merged: 'geekblue6',
  failed: 'colorError',
  'storage.memory': 'blue6',
  'storage.drafts': 'purple6',
  'storage.conversations': 'cyan6',
  'storage.logs': 'gold6',
  'storage.metrics': 'green6',
  'storage.other': 'colorTextTertiary',
  'stats.primary': 'colorPrimary',
  'stats.new': 'cyan6',
  'stats.absorbed': 'gold6',
  'stats.quality': 'purple6',
  'stats.degraded': 'gold6',
  'stats.p50': 'cyan6',
  'stats.p95': 'purple6'
} as const satisfies Record<string, keyof GlobalToken>

type FormatMessage = (descriptor: { id: string }) => string

export function semanticLabels(formatMessage: FormatMessage) {
  return {
    negativeFeedback: {
      color: 'warning' as const,
      label: formatMessage({ id: 'feedback.negative' })
    },
    status: {
      active: { color: 'success', label: formatMessage({ id: 'status.active' }) },
      archived: { color: 'default', label: formatMessage({ id: 'status.archived' }) },
      deleted: { color: 'error', label: formatMessage({ id: 'status.deleted' }) }
    },
    draft_state: {
      pending: { color: 'warning', label: formatMessage({ id: 'draft.pending' }) },
      queued_human: { color: 'processing', label: formatMessage({ id: 'draft.queued_human' }) },
      approved: { color: 'success', label: formatMessage({ id: 'draft.approved' }) },
      merged: { color: 'success', label: formatMessage({ id: 'draft.merged' }) },
      rejected: { color: 'default', label: formatMessage({ id: 'draft.rejected' }) }
    },
    task_state: {
      queued: { color: 'default', label: formatMessage({ id: 'task.queued' }) },
      running: { color: 'processing', label: formatMessage({ id: 'task.running' }) },
      failed: { color: 'error', label: formatMessage({ id: 'task.failed' }) },
      done: { color: 'success', label: formatMessage({ id: 'task.done' }) },
      dismissed: { color: 'default', label: formatMessage({ id: 'task.dismissed' }) }
    },
    organize_state: {
      published: { color: 'success', label: formatMessage({ id: 'organize.published' }) },
      reviewing: { color: 'warning', label: formatMessage({ id: 'organize.reviewing' }) },
      no_change: { color: 'default', label: formatMessage({ id: 'organize.noChange' }) }
    },
    replay_outcome: {
      pending: { color: 'warning', label: formatMessage({ id: 'replay.returned' }) },
      queued_human: { color: 'warning', label: formatMessage({ id: 'draft.queued_human' }) },
      approve: { color: 'success', label: formatMessage({ id: 'replay.approve' }) },
      reject: { color: 'default', label: formatMessage({ id: 'replay.reject' }) },
      merge: { color: 'success', label: formatMessage({ id: 'replay.merge' }) },
      revise: { color: 'success', label: formatMessage({ id: 'replay.revise' }) },
      no_change: { color: 'default', label: formatMessage({ id: 'replay.noChange' }) },
      retire: { color: 'warning', label: formatMessage({ id: 'replay.retire' }) },
      uncertain: { color: 'warning', label: formatMessage({ id: 'draft.aiUncertain' }) }
    },
    agent_state: {
      active: { color: 'success', label: formatMessage({ id: 'agent.active' }) },
      disabled: { color: 'default', label: formatMessage({ id: 'agent.disabled' }) }
    },
    key_state: {
      active: { color: 'success', label: formatMessage({ id: 'agent.keyActive' }) },
      revoked: { color: 'default', label: formatMessage({ id: 'agent.keyRevoked' }) }
    },
    space_access: {
      read: { color: 'default', label: formatMessage({ id: 'agent.read' }) },
      write: { color: 'processing', label: formatMessage({ id: 'agent.write' }) }
    },
    reviewer: {
      rule: formatMessage({ id: 'reviewer.rule' })
    },
    kind: {
      rule: { color: 'red', label: formatMessage({ id: 'kind.rule' }) },
      knowledge: { color: 'default', label: formatMessage({ id: 'kind.knowledge' }) },
      fragment: { color: 'orange', label: formatMessage({ id: 'kind.fragment' }) }
    }
  }
}

type Semantics = ReturnType<typeof semanticLabels>
export type PageStatus = keyof Semantics['status']
export type DraftState = keyof Semantics['draft_state']
export type Kind = keyof Semantics['kind']
