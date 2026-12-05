import { Link } from '@umijs/max'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'

type Node = {
  type: string
  tagName?: string
  value?: string
  properties?: { alt?: unknown; id?: string; href?: string }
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

    const toc: Node[] = []
    for (const node of tree.children) {
      if (!/^h[1-6]$/.test(node.tagName ?? '') || !node.position) continue
      const text = headingText(node).trim()
      if (!text) continue
      const id = `heading-${node.position.start.line}`
      node.properties = { ...node.properties, id }
      toc.push({
        type: 'element',
        tagName: 'li',
        properties: {},
        children: [
          {
            type: 'element',
            tagName: 'a',
            properties: { href: `#${id}` },
            children: [{ type: 'text', value: text }]
          }
        ]
      })
    }
    if (toc.length) {
      tree.children.unshift({
        type: 'element',
        tagName: 'nav',
        properties: {},
        children: [{ type: 'element', tagName: 'ul', properties: {}, children: toc }]
      })
    }
  }
}

const Markdown: React.FC<{
  body: string
  title: string
  withToc?: boolean
  linkMemory?: boolean
}> = ({ body, title, withToc, linkMemory }) => (
  <article className="app-markdown">
    <ReactMarkdown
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
        linkMemory
          ? {
              a: ({ node: _node, href, ...props }) =>
                href?.startsWith('/memory/') ? (
                  <Link to={href} {...props} />
                ) : (
                  <a href={href} {...props} />
                )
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
