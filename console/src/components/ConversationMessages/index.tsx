import Bubble from '@ant-design/x/es/bubble'
import ThoughtChain from '@ant-design/x/es/thought-chain'
import type { GetProp } from 'antd'
import type { ReactNode } from 'react'
import Markdown from '@/components/Markdown'
import './style.css'

export type Bubbles = GetProp<typeof Bubble.List, 'items'>
type ToolSteps = GetProp<typeof ThoughtChain, 'items'>

export function userBubble(key: string, content: ReactNode, header?: ReactNode): Bubbles[number] {
  return { key, role: 'user', placement: 'end', content, header }
}

export function assistantText(key: string, body: string, header?: ReactNode): Bubbles[number] {
  return { key, role: 'ai', content: <Markdown body={body} title="" linkMemory />, header }
}

export function toolBubble(key: string, items: ToolSteps, header?: ReactNode): Bubbles[number] {
  return {
    key,
    role: 'ai',
    variant: 'borderless',
    content: <ThoughtChain items={items} />,
    header
  }
}

export const ToolResult: React.FC<{ result: string }> = ({ result }) => (
  <pre className="chat-tool-result">{result}</pre>
)

const ConversationMessages: React.FC<React.ComponentProps<typeof Bubble.List>> = ({
  className,
  ...props
}) => (
  <Bubble.List
    className={['conversation-messages', className].filter(Boolean).join(' ')}
    {...props}
  />
)

export default ConversationMessages
