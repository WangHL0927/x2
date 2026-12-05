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

function flattenSnippet() {
  return (tree: { children: Node[] }) => {
    const value = tree.children.map(text).join('').replace(/\s+/g, ' ').trim()
    tree.children = [{ type: 'text', value }]
  }
}

const MarkdownSnippet: React.FC<{ markdown: string }> = ({ markdown }) => (
  <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={[flattenSnippet]} skipHtml>
    {markdown}
  </ReactMarkdown>
)

export default MarkdownSnippet
