import {
  ArrowLeftOutlined,
  ArrowRightOutlined,
  ExpandOutlined,
  MessageOutlined
} from '@ant-design/icons'
import { useQuery } from '@tanstack/react-query'
import { Link, useIntl } from '@umijs/max'
import { Button, Empty, Flex, Skeleton, Tag, Typography } from 'antd'
import { getPage } from '@/api/pages'
import type { Hit } from '@/api/types'
import KindTag from '@/components/KindTag'
import Markdown from '@/components/Markdown'
import QueryError from '@/components/QueryError'
import { formatSpace } from '@/labels'
import { formatDateTime } from '@/utils/datetime'

type Props = {
  hit: Hit
  detail: string
  index: number
  count: number
  select: (index: number) => void
}

export function Contents({ hit }: { hit: Hit }) {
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

export default function ReadingPane({ hit, detail, index, count, select }: Props) {
  const { formatMessage: t } = useIntl()
  return (
    <section className="memory-reader" aria-label={t({ id: 'memory.preview' })}>
      <Flex className="memory-pane-tools" align="center" justify="space-between" wrap gap="small">
        <Flex gap="small" align="center">
          <Button
            type="text"
            aria-label={t({ id: 'memory.previous' })}
            title={t({ id: 'memory.previous' })}
            disabled={!index}
            icon={<ArrowLeftOutlined />}
            onClick={() => select(index - 1)}
          />
          <Typography.Text type="secondary">
            {index + 1} / {count}
          </Typography.Text>
          <Button
            type="text"
            aria-label={t({ id: 'memory.next' })}
            title={t({ id: 'memory.next' })}
            disabled={index === count - 1}
            icon={<ArrowRightOutlined />}
            onClick={() => select(index + 1)}
          />
        </Flex>
        <Flex align="center" gap="middle">
          <Link to="/chat" state={{ memory: { pageId: hit.id, title: hit.title } }}>
            <MessageOutlined aria-hidden /> {t({ id: 'memory.askPage' })}
          </Link>
          <Link to={detail}>
            <ExpandOutlined aria-hidden /> {t({ id: 'memory.openPage' })}
          </Link>
        </Flex>
      </Flex>
      <section
        key={hit.id}
        className="memory-reader-body"
        // biome-ignore lint/a11y/noNoninteractiveTabindex: keyboard users scroll long documents within this pane.
        tabIndex={0}
        aria-label={hit.title}
      >
        <Contents hit={hit} />
      </section>
    </section>
  )
}
