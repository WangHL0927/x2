import { Alert } from 'antd'
import type { Conversation } from '@/api/types/agent'
import {
  assistantText,
  type Bubbles,
  ToolResult,
  toolBubble,
  userBubble
} from '@/components/ConversationMessages'

export function conversationBubbles(
  conversation: Pick<Conversation, 'messages' | 'runs'> | undefined,
  errors: Record<string, string>
) {
  const items: Bubbles = []
  const messages = conversation?.messages ?? []
  const failed = new Map(
    conversation?.runs
      .filter((run) => run.status === 'failed')
      .map((run) => [run.id, run.error || 'internal_error'])
  )
  const results = new Map(
    messages
      .filter((message) => message.role === 'tool')
      .map((message) => [`${message.run_id}/${message.tool_call_id}`, message.content])
  )
  for (const [index, message] of messages.entries()) {
    if (message.role === 'user') {
      items.push(
        userBubble(message.id, <span className="chat-user-message">{message.content}</span>)
      )
    }
    if (message.role === 'assistant') {
      if (message.content) items.push(assistantText(message.id, message.content))
      if (message.tool_calls?.length) {
        items.push(
          toolBubble(
            `${message.id}-tools`,
            message.tool_calls.map((call) => {
              const result = results.get(`${message.run_id}/${call.id}`)
              return {
                key: call.id,
                title: call.name,
                description: <code>{call.arguments}</code>,
                collapsible: result != null,
                content: result != null ? <ToolResult result={result} /> : undefined
              }
            })
          )
        )
      }
    }
    if (message.run_id !== messages[index + 1]?.run_id) {
      const error = failed.get(message.run_id)
      if (error) {
        items.push({
          key: message.run_id,
          role: 'ai',
          variant: 'borderless',
          content: <Alert type="error" showIcon title={errors[error] ?? error} />
        })
      }
    }
  }
  return items
}
