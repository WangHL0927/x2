import { useQuery } from '@tanstack/react-query'
import { useIntl } from '@umijs/max'
import { Empty, Flex, Skeleton, Tag, Typography } from 'antd'
import { getPage } from '@/api/pages'
import type { Hit } from '@/api/types'
import KindTag from '@/components/KindTag'
import Markdown from '@/components/Markdown'
import QueryError from '@/components/QueryError'
import { formatSpace } from '@/labels'
import { formatDateTime } from '@/utils/datetime'

import './PagePreview.css'

export default function PagePreview({ hit }: { hit: Pick<Hit, 'id'> & { rev?: number } }) {
  const { formatMessage: t } = useIntl()
  const query = useQuery({
    queryKey: ['page', hit.id],
    queryFn: ({ signal }) => getPage(hit.id, signal),
    retry: false
  })
  if (query.error) return <QueryError error={query.error} retry={() => void query.refetch()} />
  const page = query.data
  if (!page || (query.isFetching && page.rev !== hit.rev))
    return <Skeleton active paragraph={{ rows: 6 }} />
  return (
    <Flex vertical gap="middle">
      <div>
        <h2 className="memory-reader-title">{page.title}</h2>
        <Flex gap="small" wrap align="center">
          <KindTag kind={page.kind} />
          <Typography.Text type="secondary">{formatSpace(page.space, t)}</Typography.Text>
          <Typography.Text type="secondary">
            {t({ id: 'memory.revision' }, { rev: page.rev })}
          </Typography.Text>
          <Typography.Text type="secondary">{formatDateTime(page.updated_at)}</Typography.Text>
        </Flex>
      </div>
      {page.tags.length > 0 && (
        <Flex gap={4} wrap>
          {page.tags.map((tag) => (
            <Tag key={tag} className="memory-reader-tag">
              {tag}
            </Tag>
          ))}
        </Flex>
      )}
      {page.body.trim() ? (
        <Markdown title={page.title} body={page.body} preview />
      ) : (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t({ id: 'memory.noBody' })} />
      )}
    </Flex>
  )
}
