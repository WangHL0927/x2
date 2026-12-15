import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'

type Node = {
  type: string
  tagName?: string
  value?: string
  properties?: { alt?: unknown }
  children?: Node[]
}

const blockTags = new Set([
  'blockquote',
  'br',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'hr',
  'li',
  'p',
  'pre',
  'td',
  'th'
])

function text(node: Node): string {
  if (node.type === 'text') return node.value ?? ''
  if (node.tagName === 'img' && typeof node.properties?.alt === 'string') {
    return node.properties.alt
  }
  const content = node.children?.map(text).join('') ?? ''
  return node.tagName && blockTags.has(node.tagName) ? `${content} ` : content
}

// Only mark literal matches. A semantic hit need not contain the search text.
function parts(text: string, query: string) {
  if (!query) return [text]
  const literal = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return text.split(new RegExp(`(${literal})`, 'iu'))
}

export function highlight(text: string, query: string) {
  return parts(text, query).map((part, i) =>
    i % 2 ? (
      <mark key={i.toString()} className="memory-match">
        {part}
      </mark>
    ) : (
      part
    )
  )
}

function flattenSnippet(query: string) {
  return (tree: { children: Node[] }) => {
    const value = tree.children.map(text).join('').replace(/\s+/g, ' ').trim()
    tree.children = parts(value, query).map((part, i) => {
      const child = { type: 'text', value: part }
      return i % 2 ? { type: 'element', tagName: 'mark', properties: {}, children: [child] } : child
    })
  }
}

const MarkdownSnippet: React.FC<{ markdown: string; query?: string }> = ({
  markdown,
  query = ''
}) => (
  <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={[[flattenSnippet, query]]} skipHtml>
    {markdown}
  </ReactMarkdown>
)

export default MarkdownSnippet
