import { useIntl } from '@umijs/max'
import { Empty, Flex, Progress, Table, Tag, Typography } from 'antd'
import dayjs from 'dayjs'
import { useStatus } from '@/api/status'
import type { Status } from '@/api/types'
import QueryError from '@/components/QueryError'
import type { TimeRange } from '@/utils/datetime-range'

type Retrieval = NonNullable<Status<'retrieval'>['sections']['retrieval']>

const ZeroHitTable: React.FC<{ retrieval?: Retrieval; loading?: boolean }> = ({
  retrieval,
  loading
}) => {
  const { formatMessage } = useIntl()
  const queries = retrieval?.lists.zero_hit_queries ?? []
  const most = Math.max(1, ...queries.map(({ count }) => count))

  return (
    <section>
      <Flex justify="space-between" align="center" gap="small" wrap="wrap">
        <h3 className="app-section-title">{formatMessage({ id: 'status.zeroHitQueries' })}</h3>
        {retrieval && (
          <Typography.Text type="secondary">
            {formatMessage(
              { id: 'status.zeroHitQueryTotal' },
              { count: retrieval.counts.zero_hit_queries }
            )}
          </Typography.Text>
        )}
      </Flex>
      {loading || queries.length ? (
        <Table
          size="small"
          rowKey="query"
          loading={loading}
          dataSource={queries}
          // Below this width the table scrolls inside the card; long queries still wrap.
          scroll={{ x: 640 }}
          pagination={{ pageSize: 10, showSizeChanger: false }}
          columns={[
            {
              title: formatMessage({ id: 'status.zeroHitQuery' }),
              dataIndex: 'query',
              className: 'whitespace-pre-wrap wrap-anywhere'
            },
            {
              title: formatMessage({ id: 'status.zeroHitQueryCount' }),
              dataIndex: 'count',
              width: '24%',
              render: (_, { count }) => (
                <Flex align="center" gap="small">
                  {/* The bar repeats the number beside it for comparison at a glance. */}
                  <div className="flex-1" aria-hidden>
                    <Progress
                      percent={(count / most) * 100}
                      status="normal"
                      showInfo={false}
                      size="small"
                    />
                  </div>
                  {count}
                </Flex>
              )
            },
            {
              title: formatMessage({ id: 'status.zeroHitQueryLastAt' }),
              dataIndex: 'last_at',
              render: (_, { last_at }) => dayjs(last_at).format('YYYY-MM-DD HH:mm:ss')
            },
            {
              title: formatMessage({ id: 'page.source' }),
              dataIndex: 'sources',
              render: (_, { sources }) => sources.map((source) => <Tag key={source}>{source}</Tag>)
            }
          ]}
        />
      ) : (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={formatMessage({ id: 'status.noZeroHitQueries' })}
        />
      )}
    </section>
  )
}

/** Zero-hit queries for a chosen part of the page range, asked from the server for that period. */
const SelectedZeroHits: React.FC<{ range: TimeRange }> = ({ range }) => {
  const { data, error, isPending, refetch } = useStatus(range, ['retrieval'])
  if (error) return <QueryError error={error} retry={() => void refetch()} />
  return <ZeroHitTable retrieval={data?.sections.retrieval} loading={isPending} />
}

const ZeroHitQueries: React.FC<{ retrieval: Retrieval; selected?: TimeRange }> = ({
  retrieval,
  selected
}) => (selected ? <SelectedZeroHits range={selected} /> : <ZeroHitTable retrieval={retrieval} />)

export default ZeroHitQueries
