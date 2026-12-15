import { Link, useIntl } from '@umijs/max'
import { Alert, Flex } from 'antd'
import { ApiError } from '@/api/client'
import type { Correction, TaskKind } from '@/api/types'
import { formatRequestError, taskReasonLabels } from '@/labels'

export function TaskError({ error }: { error: unknown }) {
  const { formatMessage } = useIntl()
  const details = error instanceof ApiError ? error.details : undefined
  const reason = details?.reason
  return (
    <Alert
      type="error"
      showIcon
      title={formatRequestError(
        error,
        formatMessage,
        reason ? taskReasonLabels(formatMessage)[reason] : undefined
      )}
    />
  )
}

export function CorrectionLink({ correction }: { correction: Correction }) {
  const { formatMessage } = useIntl()
  return (
    <Link to={`/tasks?id=${correction.id}`}>
      {correction.outcome === 'failed'
        ? formatMessage({ id: 'review.failed' })
        : formatMessage({ id: 'review.unchanged' })}
    </Link>
  )
}

export function TaskCreated({ kind, id }: { kind: TaskKind; id?: string }) {
  const { formatMessage } = useIntl()
  return (
    <Alert
      type="success"
      role="status"
      showIcon
      title={
        <Flex align="center" wrap="wrap" justify="space-between" gap="small">
          <span>{formatMessage({ id: 'task.created' })}</span>
          {id ? (
            <Link to={`/tasks?id=${id}`}>{formatMessage({ id: 'task.view' })}</Link>
          ) : (
            <Link to={`/tasks?kind=${kind}`}>{formatMessage({ id: 'task.open' })}</Link>
          )}
        </Flex>
      }
    />
  )
}
