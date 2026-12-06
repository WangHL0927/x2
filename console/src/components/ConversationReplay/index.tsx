import { ToolOutlined } from '@ant-design/icons'
import { useQuery } from '@tanstack/react-query'
import { Link, useIntl } from '@umijs/max'
import { Alert, Card, Col, Collapse, Divider, Flex, Row, Skeleton, Tag, Typography } from 'antd'
import type { ReactNode } from 'react'
import { getBuiltinConversation } from '@/api/agent'
import ConversationMessages, {
  assistantText,
  type Bubbles,
  ToolResult,
  toolBubble,
  userBubble
} from '@/components/ConversationMessages'
import Markdown from '@/components/Markdown'
import QueryError from '@/components/QueryError'
import { builtinAgentLabel, chatErrorLabels, reviewReasonLabels } from '@/labels'
import { semanticLabels } from '@/semantics'
import { formatDateTime } from '@/utils/datetime'
import type { ReplayCall, ReplayInput, replayRuns } from './messages'

type Run = ReturnType<typeof replayRuns>[number]
type FormatMessage = ReturnType<typeof useIntl>['formatMessage']

export function useConversationReplay(id: string | undefined) {
  return useQuery({
    queryKey: ['agent-conversation', id],
    queryFn: ({ signal }) => getBuiltinConversation(id ?? '', signal),
    enabled: Boolean(id)
  })
}

const PageLinks: React.FC<{ pages: { id: string; title: string }[] }> = ({ pages }) => (
  <Flex vertical gap="small">
    {pages.map(({ id, title }) => (
      <Link key={id} to={`/memory/${id}`}>
        {title}
      </Link>
    ))}
  </Flex>
)

const ReplayInputContent: React.FC<{
  input: ReplayInput
  run: Run
  title: string
}> = ({ input, run, title }) => {
  const { formatMessage } = useIntl()
  const draft = input.draft?.proposed ?? input.draft
  const target = typeof input.target === 'object' ? input.target : undefined
  const targetId =
    input.target_page_id ?? (typeof input.target === 'string' ? input.target : target?.id)
  const targetTitle = target?.title ?? (targetId ? run.titles.get(targetId) : undefined)
  const pages = input.pages ?? (input.page ? [input.page] : [])
  const documents = draft
    ? [
        {
          title: draft.title ?? targetTitle ?? title,
          body: draft.body ?? run.draftBody ?? target?.body
        }
      ]
    : pages
        .map((page) => ({
          title: page.title,
          body: page.body ?? run.readBodies.get(`${page.id}/${page.rev ?? ''}`)
        }))
        .filter(({ body }) => body)
  const originalPages = input.original_pages ?? pages
  const tags = [
    ...new Set(
      [...(input.tag_vocabulary ?? []), ...Object.values(input.tag_vocabularies ?? {}).flat()].map(
        ({ tag }) => tag
      )
    )
  ]
  const details = [
    ...(input.related_pages?.length
      ? [
          {
            key: 'related',
            label: formatMessage({ id: 'replay.relatedPages' }),
            children: <PageLinks pages={input.related_pages} />
          }
        ]
      : []),
    ...(originalPages.length
      ? [
          {
            key: 'original',
            label: formatMessage({ id: 'replay.originalPages' }),
            children: <PageLinks pages={originalPages} />
          }
        ]
      : []),
    ...(tags.length
      ? [
          {
            key: 'tags',
            label: formatMessage({ id: 'replay.tagVocabulary' }),
            children: tags.join(formatMessage({ id: 'common.listSeparator' }))
          }
        ]
      : [])
  ]
  return (
    <Flex vertical gap="middle">
      {!draft && title && !documents.some((document) => document.title === title) && (
        <Typography.Text strong>{input.page?.title ?? title}</Typography.Text>
      )}
      {documents.map(({ title, body }, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: Input documents are immutable and titles can repeat.
        <div key={index}>
          {title && <Typography.Text strong>{title}</Typography.Text>}
          {body && <Markdown body={body} title={title ?? ''} linkMemory />}
        </div>
      ))}
      {input.instruction && <Markdown body={input.instruction} title="" linkMemory />}
      {(targetTitle || targetId) && (
        <Flex gap="small" wrap="wrap">
          <Typography.Text type="secondary">
            {formatMessage({ id: 'draft.target' })}
          </Typography.Text>
          {targetId ? (
            <Link to={`/memory/${targetId}`}>{targetTitle ?? targetId}</Link>
          ) : (
            targetTitle
          )}
        </Flex>
      )}
      {details.length > 0 && <Collapse size="small" items={details} />}
    </Flex>
  )
}

const ReplayConclusion: React.FC<{
  conclusion: NonNullable<Run['conclusion']>
  titles: Run['titles']
}> = ({ conclusion, titles }) => {
  const { formatMessage } = useIntl()
  const outcomes = semanticLabels(formatMessage).replay_outcome
  const outcome = conclusion.outcome && outcomes[conclusion.outcome]
  const modelOutcome = conclusion.modelOutcome && outcomes[conclusion.modelOutcome]
  const reason =
    conclusion.outcome === 'pending'
      ? conclusion.reason
      : conclusion.reason &&
        (reviewReasonLabels(formatMessage)[conclusion.reason] ?? conclusion.reason)
  return (
    <Flex vertical gap="small" align="start">
      {outcome && <Tag color={outcome.color}>{outcome.label}</Tag>}
      {reason && <Typography.Text className="whitespace-pre-wrap">{reason}</Typography.Text>}
      {modelOutcome && (
        <Typography.Text type="secondary">
          {formatMessage({ id: 'replay.modelOutcome' }, { outcome: modelOutcome.label })}
        </Typography.Text>
      )}
      <PageLinks pages={conclusion.references.map((id) => ({ id, title: titles.get(id) ?? id }))} />
    </Flex>
  )
}

function replayToolStep(
  call: ReplayCall,
  titles: Run['titles'],
  subject: string,
  errors: Record<string, string>,
  formatMessage: FormatMessage
) {
  const { id, name, args, result, rawResult, analysis } = call
  const pageId = result?.id ?? args?.id
  const title = result?.title ?? (pageId ? titles.get(pageId) : undefined)
  const path =
    args?.path ??
    result?.path ??
    args?.prefix ??
    args?.sections?.join(formatMessage({ id: 'common.listSeparator' }))
  const target =
    name === 'query' ? args?.q : name === 'read_draft' ? subject : (path ?? title ?? pageId)
  const error = result?.error
  const body = result?.body ?? (name === 'read_file' ? result?.content : undefined)
  const content = error ? (
    <Typography.Text type="danger">{errors[error.reason] ?? error.message}</Typography.Text>
  ) : name === 'query' && result?.hits?.length ? (
    <PageLinks pages={result.hits} />
  ) : body ? (
    <Markdown body={body} title={title ?? ''} linkMemory />
  ) : rawResult != null ? (
    <ToolResult result={rawResult} />
  ) : undefined
  const description =
    pageId && name === 'read' ? (
      <Link to={`/memory/${pageId}`}>{target}</Link>
    ) : (
      <code>{target ?? call.arguments}</code>
    )
  return {
    key: id,
    icon: <ToolOutlined />,
    title: name,
    description: analysis ? (
      <Flex vertical>
        {description}
        <Typography.Text type="secondary">
          {formatMessage(
            { id: 'replay.analysisUsage' },
            {
              requests: analysis.requests,
              tokens: analysis.tokens ?? '—',
              status: formatMessage({ id: `replay.analysis.${analysis.status}` })
            }
          )}
        </Typography.Text>
      </Flex>
    ) : (
      description
    ),
    collapsible: content !== undefined,
    content
  }
}

type Roles = { input: ReactNode; agent: ReactNode }

function replayBubbles(
  run: Run,
  subject: string,
  errors: Record<string, string>,
  roles: Roles,
  formatMessage: FormatMessage
): Bubbles {
  const items: Bubbles = []
  // Name the agent once per reply, like a chat transcript.
  let agentHeader: ReactNode = roles.agent
  const nextAgentHeader = () => {
    const header = agentHeader
    agentHeader = undefined
    return header
  }
  for (const entry of run.entries) {
    if ('input' in entry) {
      agentHeader = roles.agent
      items.push(
        userBubble(
          entry.key,
          typeof entry.input === 'string' ? (
            <Markdown body={entry.input} title="" linkMemory />
          ) : (
            <ReplayInputContent
              input={entry.input}
              run={run}
              title={entry.initial ? subject : ''}
            />
          ),
          roles.input
        )
      )
    } else {
      if (entry.text) items.push(assistantText(entry.key, entry.text, nextAgentHeader()))
      if (entry.calls.length) {
        items.push(
          toolBubble(
            `${entry.key}-tools`,
            entry.calls.map((call) =>
              replayToolStep(call, run.titles, subject, errors, formatMessage)
            ),
            nextAgentHeader()
          )
        )
      }
    }
  }
  if (run.conclusion) {
    items.push({
      key: `${run.id}-conclusion`,
      role: 'ai',
      header: nextAgentHeader(),
      content: <ReplayConclusion conclusion={run.conclusion} titles={run.titles} />
    })
  }
  return items
}

const ConversationReplay: React.FC<{
  query: ReturnType<typeof useConversationReplay>
  runs: Run[]
  showDecision?: boolean
  fallback?: ReactNode
  retryAt?: string | null
  side?: ReactNode
}> = ({ query, runs, showDecision, fallback, retryAt, side }) => {
  const { formatMessage } = useIntl()
  const errors = { ...chatErrorLabels(formatMessage), ...reviewReasonLabels(formatMessage) }
  const last = runs.at(-1)
  const hasConclusion = last?.status === 'succeeded' && last.conclusion?.outcome
  const subject = query.data?.title ?? ''
  const files = query.data?.files ?? []
  const roles: Roles = {
    input: formatMessage({ id: 'replay.roleInput' }),
    agent: query.data ? builtinAgentLabel(query.data.agent_name, formatMessage) : undefined
  }
  if (query.isPending)
    return (
      <Card variant="borderless">
        <Skeleton active />
      </Card>
    )
  const directory = files.length > 0 && (
    <Card variant="borderless" title={formatMessage({ id: 'replay.workingDirectory' })}>
      <Collapse
        size="small"
        items={files.map(({ path, content }) => ({
          key: path,
          label: path,
          children: <Markdown body={content} title="" linkMemory />
        }))}
      />
    </Card>
  )
  const hasSide = Boolean(side) || files.length > 0
  const conversation = runs.map((run, index) => {
    const next = runs[index + 1]?.started_at ?? retryAt
    const reason = run.error || 'internal_error'
    const items = replayBubbles(run, subject, errors, roles, formatMessage)
    return (
      <Flex key={run.id} vertical gap="middle">
        {index > 0 && <Divider className="m-0" />}
        {run.status === 'failed' && (
          <Alert
            type="error"
            showIcon
            title={formatMessage(
              { id: 'replay.failedAttempt' },
              {
                attempt: run.attempt,
                reason: errors[reason] ?? reason
              }
            )}
            description={
              next &&
              formatMessage(
                { id: runs[index + 1] ? 'replay.retriedAt' : 'replay.retryAt' },
                { time: formatDateTime(next) }
              )
            }
          />
        )}
        {items.length > 0 && (
          <Card variant="borderless">
            <ConversationMessages items={items} autoScroll={false} />
          </Card>
        )}
      </Flex>
    )
  })
  return (
    <>
      {query.error && <QueryError error={query.error} retry={() => void query.refetch()} />}
      {(showDecision || !hasConclusion) && fallback}
      {hasSide ? (
        <Row gutter={[16, 16]} align="top">
          <Col xs={24} lg={16}>
            <Flex vertical gap="middle">
              {conversation}
            </Flex>
          </Col>
          <Col xs={24} lg={8} className="conversation-replay-side">
            <Flex vertical gap="middle">
              {side}
              {directory}
            </Flex>
          </Col>
        </Row>
      ) : (
        conversation
      )}
    </>
  )
}

export default ConversationReplay
