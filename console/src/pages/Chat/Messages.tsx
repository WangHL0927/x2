import { FileTextOutlined, SearchOutlined } from '@ant-design/icons'
import { Link, useIntl } from '@umijs/max'
import { Alert, Button, Drawer, Flex, Typography } from 'antd'
import { useState } from 'react'
import ReactMarkdown from 'react-markdown'
import type { Conversation } from '@/api/types/agent'
import {
  assistantText,
  type Bubbles,
  ToolResult,
  userBubble
} from '@/components/ConversationMessages'
import { type ChatSource, conversationRetrieval, type Step } from './sources'

function Retrieval({
  pages,
  steps,
  conversationId
}: {
  pages: ChatSource[]
  steps: Step[]
  conversationId: string
}) {
  const { formatMessage } = useIntl()
  const [selected, setSelected] = useState<string>()
  const page = pages.find((item) => item.id === selected)
  const [expanded, setExpanded] = useState(false)
  const [trace, setTrace] = useState(false)
  const read = pages.filter((item) => item.kind === 'read')
  const matches = pages.slice(read.length)
  function group(rows: ChatSource[], label: string) {
    if (!rows.length) return null
    return (
      <Flex gap="small" wrap align="center">
        <Typography.Text type="secondary">{label}</Typography.Text>
        {rows.map((item) => (
          <Button
            className="chat-source"
            key={item.id}
            onClick={() => setSelected(item.id)}
            icon={
              item.kind === 'read' ? (
                <FileTextOutlined aria-hidden />
              ) : (
                <SearchOutlined aria-hidden />
              )
            }
          >
            <span className="truncate">{item.title}</span>
          </Button>
        ))}
      </Flex>
    )
  }
  return (
    <Flex vertical gap="small" className="chat-retrieval">
      {group(read, formatMessage({ id: 'chat.read' }))}
      {group(expanded ? matches : matches.slice(0, 3), formatMessage({ id: 'chat.matches' }))}
      {matches.length > 3 && (
        <Button
          type="link"
          size="small"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded
            ? formatMessage({ id: 'chat.less' })
            : formatMessage({ id: 'chat.moreMatches' }, { count: matches.length - 3 })}
        </Button>
      )}
      <details onToggle={(event) => setTrace(event.currentTarget.open)}>
        <summary>
          {formatMessage({ id: 'chat.trace' })} · {steps.length}
        </summary>
        {trace &&
          steps.map((step) => (
            <details key={step.key}>
              <summary>
                {step.name} <code>{step.args}</code>
              </summary>
              {step.result != null && <ToolResult result={step.result} />}
            </details>
          ))}
      </details>
      {page && (
        <Drawer open title={page.title} onClose={() => setSelected(undefined)}>
          <Flex vertical gap="middle">
            <Typography.Text type="secondary">
              {page.space} · v{page.rev}
            </Typography.Text>
            <Typography.Text strong>
              {page.kind === 'read'
                ? formatMessage({ id: 'chat.readExcerpt' })
                : formatMessage({ id: 'chat.matchExcerpt' })}
            </Typography.Text>
            {page.excerpt && (
              <div className="chat-excerpt">
                {page.kind === 'read' ? (
                  <ReactMarkdown
                    skipHtml
                    unwrapDisallowed
                    allowedElements={[
                      'p',
                      'strong',
                      'em',
                      'code',
                      'pre',
                      'ul',
                      'ol',
                      'li',
                      'br',
                      'blockquote',
                      'h1',
                      'h2',
                      'h3',
                      'h4',
                      'h5',
                      'h6'
                    ]}
                  >
                    {page.excerpt}
                  </ReactMarkdown>
                ) : (
                  page.excerpt
                )}
              </div>
            )}
            <Typography.Text type="secondary">
              {formatMessage({ id: 'chat.snapshot' })}
            </Typography.Text>
            <Link to={`/memory/${page.id}`} state={{ conversationId }}>
              {formatMessage({ id: 'chat.openPage' })}
            </Link>
          </Flex>
        </Drawer>
      )}
    </Flex>
  )
}

export function conversationBubbles(
  conversation: Conversation | undefined,
  errors: Record<string, string>,
  cancelled: string
) {
  const items: Bubbles = []
  const messages = conversation?.messages ?? []
  const { steps, sources } = conversationRetrieval(messages)
  const runs = new Map(conversation?.runs.map((run) => [run.id, run]))
  for (const [index, message] of messages.entries()) {
    if (message.role === 'user') {
      items.push(
        userBubble(message.id, <span className="chat-user-message">{message.content}</span>)
      )
    }
    if (message.role === 'assistant' && message.content)
      items.push(assistantText(message.id, message.content))
    const runId = message.run_id
    if (runId === messages[index + 1]?.run_id) continue
    const calls = steps.get(runId)
    if (calls?.length)
      items.push({
        key: `${runId}-retrieval`,
        role: 'ai',
        variant: 'borderless',
        content: (
          <Retrieval
            pages={sources.get(runId) ?? []}
            steps={calls}
            conversationId={message.conversation_id}
          />
        )
      })
    const run = runs.get(runId)
    if (run?.status === 'failed' || run?.status === 'cancelled') {
      const error = run.error || 'internal_error'
      const stopped = run.status === 'cancelled'
      items.push({
        key: runId,
        role: 'ai',
        variant: 'borderless',
        content: (
          <Alert
            type={stopped ? 'info' : 'error'}
            showIcon
            title={stopped ? cancelled : (errors[error] ?? error)}
          />
        )
      })
    }
  }
  return items
}
