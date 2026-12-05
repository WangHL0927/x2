import { BellOutlined } from '@ant-design/icons'
import { Link, useIntl } from '@umijs/max'
import { Badge, Button, Empty, Flex, Popover, Spin } from 'antd'
import { useState } from 'react'
import { useStatusSummary } from '@/api/status'
import type { StatusNotice } from '@/api/types'
import QueryError from '@/components/QueryError'

const links: Record<StatusNotice['type'], string> = {
  embedding_not_configured: '/settings/providers',
  model_secret_key_missing: '/settings/providers',
  automation_user_missing: '/observe/workers',
  pages_index_failed: '/observe/workers',
  worker_failing: '/observe/logs?stream=job&type=job_finished',
  worker_stalled: '/observe/logs?stream=job&type=job_finished',
  drafts_configuration_paused: '/drafts?state=pending',
  drafts_queued_human: '/drafts?state=queued_human',
  tasks_failed: '/tasks',
  pages_needs_review: '/memory?review=1'
}

const StatusNotices: React.FC = () => {
  const { formatMessage, formatNumber } = useIntl()
  const { data, error, refetch } = useStatusSummary()
  const [open, setOpen] = useState(false)
  const label = formatMessage({ id: 'notice.center' })
  const text = (notice: StatusNotice) => {
    const values =
      'count' in notice
        ? { count: formatNumber(notice.count) }
        : 'worker' in notice
          ? {
              worker: notice.worker,
              failures: 'failures' in notice ? formatNumber(notice.failures) : '',
              error: 'error' in notice ? (notice.error ?? '') : ''
            }
          : {}
    return formatMessage({ id: `notice.${notice.type}` }, values)
  }

  const content = !data ? (
    error ? (
      <QueryError error={error} retry={() => void refetch()} />
    ) : (
      <Spin />
    )
  ) : data.notices.length ? (
    <Flex vertical gap="small">
      {data.notices.map((notice) => (
        <Flex key={notice.type + ('worker' in notice ? notice.worker : '')} gap="small" wrap>
          <span>{text(notice)}</span>
          <Link to={links[notice.type]} onClick={() => setOpen(false)}>
            {formatMessage({ id: 'notice.handle' })}
          </Link>
        </Flex>
      ))}
    </Flex>
  ) : (
    <Empty
      image={Empty.PRESENTED_IMAGE_SIMPLE}
      description={formatMessage({ id: 'notice.empty' })}
    />
  )

  return (
    <Popover
      placement="bottomRight"
      trigger="click"
      open={open}
      onOpenChange={setOpen}
      content={content}
    >
      <Button
        type="text"
        aria-label={label}
        aria-expanded={open}
        icon={
          <Badge count={data?.notices.length ?? 0} size="small">
            <BellOutlined />
          </Badge>
        }
      />
    </Popover>
  )
}

export default StatusNotices
