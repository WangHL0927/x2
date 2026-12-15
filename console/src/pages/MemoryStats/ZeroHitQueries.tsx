import { Link, useIntl } from '@umijs/max'
import { Empty, Flex, Grid, Progress, Table, Tag, Typography } from 'antd'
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
  const compact = Grid.useBreakpoint().md === false
  const queries = retrieval?.lists.zero_hit_queries ?? []
  const most = Math.max(1, ...queries.map(({ count }) => count))

  const term = (query: string) => (
    <Flex vertical align="start" gap={4} className="wrap-anywhere">
      <span className="whitespace-pre-wrap">{query}</span>
      <Link to={`/memory?${new URLSearchParams({ q: query })}`}>
        {formatMessage({ id: 'status.searchAgain' })}
      </Link>
    </Flex>
  )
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
      <Typography.Paragraph type="secondary">
        {formatMessage({ id: 'status.zeroScope' })}
      </Typography.Paragraph>
      {loading || queries.length ? (
        <Table
          size="small"
          rowKey="query"
          loading={loading}
          dataSource={queries}
          scroll={compact ? undefined : { x: 640 }}
          tableLayout="fixed"
          showHeader={!compact}
          pagination={{
            pageSize: 10,
            showSizeChanger: false,
            hideOnSinglePage: true,
            simple: compact
          }}
          columns={
            compact
              ? [
                  {
                    key: 'record',
                    render: (_, { query, count, last_at, sources }) => (
                      <Flex vertical gap="small" className="wrap-anywhere">
                        {term(query)}
                        <Typography.Text type="secondary">
                          {formatMessage(
                            { id: 'status.zeroMobile' },
                            { count, time: dayjs(last_at).format('YYYY-MM-DD HH:mm:ss') }
                          )}
                        </Typography.Text>
                        <span>{sources.join(' · ')}</span>
                      </Flex>
                    )
                  }
                ]
              : [
                  {
                    title: formatMessage({ id: 'status.zeroHitQuery' }),
                    dataIndex: 'query',
                    width: '36%',
                    render: (_, { query }) => term(query)
                  },
                  {
                    title: formatMessage({ id: 'status.zeroHitQueryCount' }),
                    dataIndex: 'count',
                    width: '16%',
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
                    render: (_, { sources }) => (
                      <Flex wrap gap={4}>
                        {sources.map((source) => (
                          <Tag
                            key={source}
                            style={{
                              maxWidth: '100%',
                              whiteSpace: 'normal',
                              overflowWrap: 'anywhere'
                            }}
                          >
                            {source}
                          </Tag>
                        ))}
                      </Flex>
                    )
                  }
                ]
          }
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
