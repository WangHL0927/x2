import {
  ArrowLeftOutlined,
  ArrowRightOutlined,
  ExpandOutlined,
  MessageOutlined
} from '@ant-design/icons'
import { Link, useIntl } from '@umijs/max'
import { Button, Flex, Typography } from 'antd'
import type { Hit } from '@/api/types'
import PagePreview from '@/components/PagePreview'

type Props = {
  hit: Hit
  detail: string
  index: number
  count: number
  select: (index: number) => void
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
        <PagePreview hit={hit} />
      </section>
    </section>
  )
}
