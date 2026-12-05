import { useIntl } from '@umijs/max'
import { Alert, Button } from 'antd'
import { ApiError } from '@/api/client'
import { formatRequestError } from '@/labels'

type Props = { error: Error; retry?: () => void }

const QueryError: React.FC<Props> = ({ error, retry }) => {
  const { formatMessage } = useIntl()
  const status = error instanceof ApiError ? error.status : null
  let description = ''
  if (status === 403) description = formatMessage({ id: 'common.forbidden' })
  if (status === 404) description = formatMessage({ id: 'common.notFound' })
  if (status === 503) description = formatMessage({ id: 'common.unavailable' })

  return (
    <Alert
      type="error"
      showIcon
      title={formatMessage({ id: 'common.loadError' })}
      description={formatRequestError(error, formatMessage, description)}
      action={retry && <Button onClick={retry}>{formatMessage({ id: 'common.retry' })}</Button>}
    />
  )
}

export default QueryError
