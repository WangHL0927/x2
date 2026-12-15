import { QuestionCircleOutlined } from '@ant-design/icons'
import { Link, useIntl } from '@umijs/max'
import { Badge, Card, Col, Flex, Row, Tooltip, Typography } from 'antd'
import type { StatusSections } from '@/api/types'
import { taskReasonLabels } from '@/labels'
import { formatRelativeTime } from '@/utils/datetime'
import { type DateTimeRangeSelection, writeRangeSelection } from '@/utils/datetime-range'
import Dashboard from '../Dashboard'
import Section from '../Section'
import Trend, { points } from '../TimeTrend'
import Storage from './Storage'

const workerNames = ['review', 'index', 'task', 'metrics'] as const
const workerFailureLimit = 3

const WorkerSection: React.FC<{
  workers: StatusSections['workers']
  range: DateTimeRangeSelection
}> = ({ workers, range }) => {
  const { formatMessage, formatNumber, locale } = useIntl()
  const reasons = taskReasonLabels(formatMessage)
  const labels = new Map<string, string>(
    workerNames.map((name) => [name, formatMessage({ id: `status.worker.${name}` })])
  )
  const backlog = {
    review: workers.counts.pending_reviews,
    index: workers.counts.pending_vectors,
    task: workers.counts.ready_tasks
  }
  const indexFailures = workers.counts.index_failed_pages

  return (
    <Section title={formatMessage({ id: 'status.workers' })}>
      <Row gutter={[16, 16]}>
        {workerNames.map((name) => {
          const worker = workers.workers.find((entry) => entry.name === name)
          const failures = worker?.consecutive_failures ?? 0
          const failing = failures >= workerFailureLimit
          const hint = formatMessage({ id: `status.worker.${name}.hint` })
          const error = worker?.last_error
          return (
            <Col key={name} xs={24} sm={12} xl={6}>
              <Card
                size="small"
                title={
                  <Flex align="center" gap="small">
                    <Link
                      aria-label={formatMessage(
                        { id: 'log.workerLogs' },
                        { worker: labels.get(name) }
                      )}
                      to={`/observe/logs${writeRangeSelection(`stream=job&type=job_finished&worker=${name}`, range)}`}
                    >
                      {labels.get(name)}
                    </Link>
                    <Tooltip title={hint}>
                      <QuestionCircleOutlined aria-label={hint} />
                    </Tooltip>
                  </Flex>
                }
              >
                <Flex vertical gap="small">
                  {failing ? (
                    <Badge
                      status="error"
                      text={formatMessage(
                        { id: 'status.workerFailing' },
                        { count: formatNumber(failures) }
                      )}
                    />
                  ) : !worker ? (
                    <Badge status="default" text={formatMessage({ id: 'status.workerDisabled' })} />
                  ) : worker.healthy ? (
                    <Badge status="success" text={formatMessage({ id: 'status.workerHealthy' })} />
                  ) : (
                    <Badge status="warning" text={formatMessage({ id: 'status.workerStalled' })} />
                  )}
                  {failing && error && (
                    <Typography.Text type="danger">{reasons[error] ?? error}</Typography.Text>
                  )}
                  <Typography.Text type="secondary">
                    {worker?.last_finished_at
                      ? formatMessage(
                          { id: 'status.workerLastRun' },
                          { time: formatRelativeTime(worker.last_finished_at, locale) }
                        )
                      : formatMessage({ id: 'status.workerNeverRun' })}
                  </Typography.Text>
                  {name !== 'metrics' &&
                    formatMessage(
                      { id: `status.worker.${name}.backlog` },
                      { count: formatNumber(backlog[name]) }
                    )}
                  {name === 'index' && indexFailures > 0 && (
                    <div>
                      {formatMessage(
                        { id: 'status.indexFailedPages' },
                        { count: formatNumber(indexFailures) }
                      )}
                      {workers.lists.index_failed_pages.length > 0 && (
                        <ul>
                          {workers.lists.index_failed_pages.map(({ id, title }) => (
                            <li key={id}>
                              <Link to={`/memory/${id}`}>{title}</Link>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  )}
                </Flex>
              </Card>
            </Col>
          )
        })}
      </Row>
      <Trend
        title={formatMessage({ id: 'status.workerFailures' })}
        zeroText={formatMessage({ id: 'status.noWorkerFailures' })}
        bucket={workers.bucket}
        data={points(
          workers.series,
          workerNames.map((name) => [
            labels.get(name) ?? name,
            (row) => (row.by_worker ? (row.by_worker[name]?.failed ?? 0) : null),
            name
          ])
        )}
      />
    </Section>
  )
}

const Workers: React.FC = () => {
  const { formatMessage } = useIntl()

  return (
    <Dashboard
      title={formatMessage({ id: 'menu.observe.workers' })}
      sections={['workers', 'storage']}
      logs="stream=job&type=job_finished"
    >
      {({ workers, storage }, range) => (
        <>
          <WorkerSection workers={workers} range={range} />
          {storage && <Storage storage={storage} />}
        </>
      )}
    </Dashboard>
  )
}

export default Workers
