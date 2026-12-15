import { LeftOutlined, RightOutlined } from '@ant-design/icons'
import { useQuery } from '@tanstack/react-query'
import { Link, useIntl } from '@umijs/max'
import { Flex, Typography } from 'antd'
import { semanticLabels } from '@/semantics'
import { draftListOptions } from './filters'

export default function QueueLinks({ id, from }: { id: string; from: string }) {
  const { formatMessage: t } = useIntl()
  const { options } = draftListOptions(new URLSearchParams(from), semanticLabels(t))
  const list = useQuery({ ...options, refetchInterval: 30_000 })
  if (!list.isFetchedAfterMount || list.error || !list.data?.items.length) return null
  const items = list.data.items
  const index = items.findIndex((item) => item.id === id)
  const link = (i: number, label: React.ReactNode) => {
    const item = items[i]
    return (
      item && (
        <Link
          title={item.title ?? undefined}
          to={`/drafts/${item.id}?${new URLSearchParams({ from })}`}
        >
          {label}
        </Link>
      )
    )
  }
  if (index === -1) return link(0, t({ id: 'draft.resume' }))
  return (
    <Flex align="center" gap="middle">
      {link(
        index - 1,
        <>
          <LeftOutlined aria-hidden /> {t({ id: 'draft.previous' })}
        </>
      )}
      <Typography.Text type="secondary">
        {index + 1} / {items.length}
      </Typography.Text>
      {link(
        index + 1,
        <>
          {t({ id: 'draft.next' })} <RightOutlined aria-hidden />
        </>
      )}
    </Flex>
  )
}
