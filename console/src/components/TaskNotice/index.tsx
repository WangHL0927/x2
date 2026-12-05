import { Link, useIntl } from '@umijs/max'
import { Alert } from 'antd'
import { ApiError } from '@/api/client'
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

export function TaskCreated() {
  const { formatMessage } = useIntl()
  return (
    <Alert
      type="success"
      showIcon
      title={formatMessage({ id: 'task.created' })}
      action={<Link to="/tasks">{formatMessage({ id: 'task.open' })}</Link>}
    />
  )
}
