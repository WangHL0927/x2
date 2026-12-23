import { Link, useLocation } from '@umijs/max'
import ReactMarkdown, { defaultUrlTransform } from 'react-markdown'
import remarkGfm from 'remark-gfm'

type Node = {
  type: string
  tagName?: string
  value?: string
  properties?: { alt?: unknown; id?: string; tabIndex?: number; 'data-outline'?: string }
  position?: { start: { line: number } }
  children?: Node[]
}

function headingText(node: Node): string {
  if (node.type === 'text') return node.value ?? ''
  if (node.tagName === 'img' && typeof node.properties?.alt === 'string') return node.properties.alt
  return node.children?.map(headingText).join('') ?? ''
}

const normalize = (text: string) => text.trim().replace(/\s+/g, ' ')

function prepareDocument({
  title,
  firstLine,
  withToc
}: {
  title: string
  firstLine: number
  withToc?: boolean
}) {
  return (tree: { children: Node[] }) => {
    const index = tree.children.findIndex((node) => node.position?.start.line === firstLine)
    const heading = tree.children[index]
    if (heading?.tagName === 'h1' && normalize(headingText(heading)) === normalize(title)) {
      tree.children.splice(index, 1)
    }
    if (!withToc) return

    for (const node of tree.children) {
      if (!/^h[1-6]$/.test(node.tagName ?? '') || !node.position) continue
      const text = headingText(node).trim()
      if (!text) continue
      const id = `heading-${node.position.start.line}`
      node.properties = { ...node.properties, id, tabIndex: -1, 'data-outline': text }
    }
  }
}

const MemoryLink: React.FC<React.ComponentProps<typeof Link>> = (props) => {
  const { pathname } = useLocation()
  const conversationId = /^\/chat\/([a-f0-9-]{36})$/i.exec(pathname)?.[1]
  return <Link {...props} state={conversationId ? { conversationId } : undefined} />
}

const Markdown: React.FC<{
  body: string
  title: string
  withToc?: boolean
  preview?: boolean
  linkMemory?: boolean | ((id: string) => string)
}> = ({ body, title, withToc, linkMemory, preview }) => (
  <article className="app-markdown">
    <ReactMarkdown
      urlTransform={(url, key) => {
        const pageId =
          key === 'href' && /^page:([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})$/i.exec(url)?.[1]
        return pageId ? `/memory/${pageId}` : defaultUrlTransform(url)
      }}
      remarkPlugins={[remarkGfm]}
      rehypePlugins={[
        [
          prepareDocument,
          {
            title,
            withToc,
            firstLine: body.split(/\r\n|\n|\r/).findIndex((line) => line.trim()) + 1
          }
        ]
      ]}
      components={
        preview
          ? { a: ({ children }) => <span>{children}</span>, img: ({ alt }) => <span>{alt}</span> }
          : linkMemory
            ? {
                a: ({ node: _node, href, ...props }) => {
                  if (typeof linkMemory === 'function') {
                    const target =
                      /^\/memory\/([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})$/i.exec(
                        href ?? ''
                      )?.[1]
                    if (target) return <Link to={linkMemory(target)} {...props} />
                  } else if (href?.startsWith('/memory/')) {
                    return <MemoryLink to={href} {...props} />
                  }
                  return <a href={href} {...props} />
                }
              }
            : undefined
      }
      skipHtml
    >
      {body}
    </ReactMarkdown>
  </article>
)

export default Markdown
