import { BellOutlined, ReloadOutlined, RightOutlined } from '@ant-design/icons'
import { Link, useIntl } from '@umijs/max'
import { Badge, Button, Divider, Drawer, Empty, Spin, Typography } from 'antd'
import { useId, useState } from 'react'
import { useStatusSummary } from '@/api/status'
import QueryError from '@/components/QueryError'

type Entry = { to: string; title: string; note?: string; detail?: string }

const StatusNotices: React.FC = () => {
  const { formatMessage, formatNumber } = useIntl()
  const { data, error, refetch, isFetching } = useStatusSummary()
  const [open, setOpen] = useState(false)
  const titleId = useId()
  const label = formatMessage({ id: 'notice.center' })
  const memory: Entry[] = []
  const system: Entry[] = []
  const counts = data?.sections.drafts.counts
  const paused = data?.notices.find((n) => n.type === 'drafts_configuration_paused')
  if (counts) {
    if (counts.queued_human)
      memory.push({
        to: '/drafts?state=queued_human',
        title: formatMessage({ id: 'notice.drafts_queued_human' }, { count: counts.queued_human })
      })
    // Attention is the disjoint union of the human queue and pending drafts with errors.
    const errors = counts.attention - counts.queued_human
    if (errors > 0)
      memory.push({
        to: '/drafts?state=errors',
        title: formatMessage({ id: 'notice.draftErrors' }, { count: errors }),
        note:
          paused && 'count' in paused
            ? formatMessage({ id: 'notice.paused' }, { count: paused.count })
            : undefined
      })
  }
  for (const notice of data?.notices ?? []) {
    switch (notice.type) {
      case 'pages_needs_review':
        memory.push({
          to: '/memory?review=1',
          title: formatMessage({ id: 'notice.pages_needs_review' }, { count: notice.count })
        })
        break
      case 'tasks_failed':
        memory.push({
          to: '/tasks?state=failed',
          title: formatMessage({ id: 'notice.tasks_failed' }, { count: notice.count })
        })
        break
      case 'pages_index_failed':
        system.push({
          to: '/observe/workers',
          title: formatMessage({ id: 'notice.pages_index_failed' }, { count: notice.count })
        })
        break
      case 'model_secret_key_missing':
        system.push({
          to: '/settings/providers',
          title: formatMessage({ id: 'notice.secret' }),
          detail: formatMessage({ id: 'notice.model_secret_key_missing' })
        })
        break
      case 'automation_user_missing':
        system.push({
          to: '/observe/workers',
          title: formatMessage({ id: 'notice.automation' }),
          detail: formatMessage({ id: 'notice.automation_user_missing' })
        })
        break
      case 'embedding_not_configured':
        system.push({
          to: '/settings/providers',
          title: formatMessage({ id: 'notice.embedding_not_configured' })
        })
        break
      case 'worker_failing':
      case 'worker_stalled':
        system.push({
          to: `/observe/logs?stream=job&type=job_finished&worker=${encodeURIComponent(notice.worker)}`,
          title:
            notice.type === 'worker_failing'
              ? formatMessage(
                  { id: 'notice.worker_failing' },
                  { worker: notice.worker, failures: formatNumber(notice.failures) }
                )
              : formatMessage({ id: 'notice.worker_stalled' }, { worker: notice.worker }),
          detail: notice.type === 'worker_failing' ? (notice.error ?? undefined) : undefined
        })
        break
    }
  }
  const total = memory.length + system.length
  function group(title: string, entries: Entry[]) {
    return (
      entries.length > 0 && (
        <section aria-label={title}>
          <h3 className="app-section-title">{title}</h3>
          {entries.map(({ title: action, to, note, detail }) => (
            <div key={action} className="wrap-anywhere">
              <Link
                to={to}
                onClick={() => setOpen(false)}
                className="flex items-center justify-between gap-3 py-3"
              >
                <span>
                  {action}
                  {note && (
                    <Typography.Text className="block" type="secondary">
                      {note}
                    </Typography.Text>
                  )}
                </span>
                <RightOutlined aria-hidden />
              </Link>
              {detail && (
                <details>
                  <summary className="cursor-pointer">
                    {formatMessage({ id: 'notice.details' })}
                  </summary>
                  <Typography.Paragraph type="secondary">{detail}</Typography.Paragraph>
                </details>
              )}
            </div>
          ))}
        </section>
      )
    )
  }
  return (
    <>
      <Button
        type="text"
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(true)}
        icon={
          <Badge count={error ? '!' : total} size="small">
            <BellOutlined />
          </Badge>
        }
      />
      <Drawer
        title={<span id={titleId}>{label}</span>}
        aria-labelledby={titleId}
        open={open}
        onClose={() => setOpen(false)}
        size={420}
        extra={
          <Button
            type="text"
            icon={<ReloadOutlined />}
            aria-label={formatMessage({ id: 'datetime.refresh' })}
            loading={isFetching}
            onClick={() => void refetch()}
          />
        }
      >
        {error ? (
          <QueryError error={error} retry={() => void refetch()} />
        ) : !data ? (
          <Spin />
        ) : total ? (
          <>
            {group(formatMessage({ id: 'notice.memory' }), memory)}
            {memory.length > 0 && system.length > 0 && <Divider />}
            {group(formatMessage({ id: 'notice.system' }), system)}
          </>
        ) : (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={formatMessage({ id: 'notice.empty' })}
          />
        )}
      </Drawer>
    </>
  )
}
export default StatusNotices
