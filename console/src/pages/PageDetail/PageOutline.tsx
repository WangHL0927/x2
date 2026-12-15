import { useIntl, useLocation, useNavigate } from '@umijs/max'
import { Card } from 'antd'
import { type RefObject, useEffect, useState } from 'react'

type Props = { article: RefObject<HTMLDivElement | null>; compact?: boolean }
type Heading = { id: string; text: string; level: number }

export default function PageOutline({ article, compact }: Props) {
  const { formatMessage } = useIntl()
  const navigate = useNavigate()
  const { pathname, search, hash, state } = useLocation()
  const [headings, setHeadings] = useState<Heading[]>([])
  useEffect(() => {
    const nodes = article.current?.querySelectorAll<HTMLElement>('[data-outline]') ?? []
    setHeadings(
      Array.from(nodes, (node) => ({
        id: node.id,
        text: node.dataset.outline ?? '',
        level: Number(node.tagName.slice(1))
      }))
    )
    const target = Array.from(nodes).find((node) => `#${node.id}` === hash)
    target?.scrollIntoView?.({ block: 'start' })
  }, [article, hash])
  if (headings.length < 2) return null
  const title = formatMessage({ id: 'edit.outline' })
  const level = Math.min(...headings.map((h) => h.level))
  const links = (
    <nav aria-label={title} className="memory-outline">
      {headings.map((item) => (
        <a
          key={item.id}
          href={`#${item.id}`}
          className={item.level > level ? 'memory-subheading' : undefined}
          aria-current={hash === `#${item.id}` ? 'location' : undefined}
          onClick={(event) => {
            if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
            event.preventDefault()
            const target = document.getElementById(item.id)
            target?.focus({ preventScroll: true })
            target?.scrollIntoView?.({ block: 'start' })
            navigate({ pathname, search, hash: `#${item.id}` }, { replace: true, state })
          }}
        >
          {item.text}
        </a>
      ))}
    </nav>
  )
  return compact ? (
    <details className="memory-compact-outline">
      <summary>{title}</summary>
      {links}
    </details>
  ) : (
    <Card variant="borderless" size="small" title={title}>
      {links}
    </Card>
  )
}
