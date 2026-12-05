import { useIntl } from '@umijs/max'
import { Empty, Table, Tag } from 'antd'
import dayjs from 'dayjs'
import type { Status } from '@/api/types'
import Section from '@/pages/Observe/Section'

const ZeroHitQueries: React.FC<{
  retrieval: NonNullable<Status<'retrieval'>['sections']['retrieval']>
}> = ({ retrieval }) => {
  const { formatMessage } = useIntl()
  const queries = retrieval.lists.zero_hit_queries

  return (
    <Section
      title={formatMessage({ id: 'status.zeroHitQueries' })}
      extra={formatMessage(
        { id: 'status.zeroHitQueryTotal' },
        { count: retrieval.counts.zero_hit_queries }
      )}
    >
      {queries.length ? (
        <Table
          size="small"
          rowKey="query"
          dataSource={queries}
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
              align: 'right'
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
    </Section>
  )
}

export default ZeroHitQueries
