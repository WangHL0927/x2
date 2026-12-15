import { EyeOutlined, LeftOutlined, RightOutlined } from '@ant-design/icons'
import { useQuery } from '@tanstack/react-query'
import { Link, useIntl } from '@umijs/max'
import { Button, Card, Drawer, Flex, Typography } from 'antd'
import { useState } from 'react'
import { post } from '@/api/client'
import type { Page, RelatedPage } from '@/api/types'
import PagePreview from '@/components/PagePreview'
import QueryError from '@/components/QueryError'

const pageId = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i

// Keep the original list query separate from the bounded path between pages.
export function readingPath(id: string, params: URLSearchParams) {
  const steps = Array.from(
    new Set(params.getAll('via').filter((value) => pageId.test(value) && value !== id))
  )
  const trail = steps.length > 8 ? [steps[0], ...steps.slice(-7)] : steps
  function link(target: string) {
    const index = target === id ? trail.length : trail.indexOf(target)
    const before = index < 0 ? [...trail, id] : trail.slice(0, index)
    const search = new URLSearchParams(params)
    search.delete('via')
    if (before.length > 8) before.splice(1, before.length - 8)
    for (const step of before) search.append('via', step)
    return `/memory/${target}${search.size ? `?${search}` : ''}`
  }
  const previous = trail.at(-1)
  return {
    link,
    previous: previous && link(previous),
    start: trail.length > 1 ? link(trail[0]) : undefined
  }
}

type Props = { page: Page; link: (id: string) => string; desktop: boolean }

export default function RelatedMemories({ page, link, desktop }: Props) {
  const { formatMessage: t } = useIntl()
  const [selected, select] = useState<string>()
  const { id, rev } = page
  const query = useQuery({
    queryKey: ['page-related', id, rev],
    queryFn: ({ signal }) =>
      post<{ items: RelatedPage[] }>('/page/related', { id, include_reason: true }, signal).then(
        ({ result }) => result.items
      )
  })
  const items = query.data ?? []
  if (!query.error && !items.length) return null
  const index = items.findIndex((item) => item.id === selected)
  const active = items[index]
  const title = t({ id: 'page.related' })
  function why(item: RelatedPage) {
    switch (item.reason) {
      case 'reference':
        return t({ id: 'page.reference' })
      case 'tag':
        return t({ id: 'page.sharedTags' }, { count: item.shared_tag_count })
      case 'project':
        return t({ id: 'page.sameProject' })
      default:
        return null
    }
  }
  return (
    <Card size="small" variant="borderless" title={title}>
      {query.error ? (
        <QueryError error={query.error} retry={() => void query.refetch()} />
      ) : (
        <ul className="memory-related">
          {items.map((item) => (
            <li key={item.id}>
              <Link to={link(item.id)}>{item.title}</Link>
              {item.reason && <Typography.Text type="secondary">{why(item)}</Typography.Text>}
              {desktop && (
                <Button
                  type="text"
                  size="small"
                  aria-label={t({ id: 'page.previewRelated' }, { title: item.title })}
                  title={t({ id: 'memory.preview' })}
                  icon={<EyeOutlined />}
                  onClick={() => select(item.id)}
                />
              )}
            </li>
          ))}
        </ul>
      )}
      {desktop && !query.error && active && (
        <Drawer
          open
          onClose={() => select(undefined)}
          size="min(42rem, 55vw)"
          title={
            <Flex wrap gap="small" align="center">
              {title}
              <Button
                size="small"
                aria-label={t({ id: 'memory.previous' })}
                disabled={!index}
                icon={<LeftOutlined />}
                onClick={() => select(items[index - 1].id)}
              />
              <Typography.Text type="secondary">
                {index + 1} / {items.length}
              </Typography.Text>
              <Button
                size="small"
                aria-label={t({ id: 'memory.next' })}
                disabled={index === items.length - 1}
                icon={<RightOutlined />}
                onClick={() => select(items[index + 1].id)}
              />
            </Flex>
          }
          extra={<Link to={link(active.id)}>{t({ id: 'memory.openPage' })}</Link>}
          styles={{ body: { padding: 0, display: 'flex' } }}
        >
          <section
            className="memory-reader-body"
            key={active.id}
            aria-live="polite"
            aria-label={active.title}
          >
            <PagePreview hit={active} />
          </section>
        </Drawer>
      )}
    </Card>
  )
}
