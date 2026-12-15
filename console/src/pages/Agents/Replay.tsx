import { Link, useIntl, useParams, useSearchParams } from '@umijs/max'
import { Card, Descriptions, Result, Tag } from 'antd'
import { ApiError } from '@/api/client'
import ConsolePage from '@/components/ConsolePage'
import ConversationReplay, { useConversationReplay } from '@/components/ConversationReplay'
import { replayRuns } from '@/components/ConversationReplay/messages'
import { builtinAgentLabel } from '@/labels'
import { semanticLabels } from '@/semantics'
import { historyPaginationParams, readHistoryPagination } from './historyPagination'

const Replay: React.FC = () => {
  const { id } = useParams()
  const [params] = useSearchParams()
  const { formatMessage, formatNumber } = useIntl()
  const query = useConversationReplay(id)
  const data = query.data
  const missing = !data && query.error instanceof ApiError && query.error.status === 404
  const runs = data ? replayRuns(data) : []
  const latest = runs.at(-1)
  const labels = semanticLabels(formatMessage)
  const outcome = latest?.status === 'succeeded' && latest.conclusion?.outcome
  const result = outcome
    ? labels.replay_outcome[outcome]
    : latest?.status === 'failed'
      ? labels.task_state.failed
      : latest?.status === 'running'
        ? labels.task_state.running
        : undefined
  const duration = data?.duration_ms
  const seconds = duration == null ? null : Math.round(duration / 1000)
  const durationText =
    seconds == null
      ? '—'
      : seconds < 60
        ? formatMessage({ id: 'replay.durationSeconds' }, { s: seconds })
        : seconds < 3600
          ? formatMessage(
              { id: 'replay.durationMinutes' },
              { m: Math.floor(seconds / 60), s: seconds % 60 }
            )
          : formatMessage(
              { id: 'replay.durationHours' },
              { h: Math.floor(seconds / 3600), m: Math.floor((seconds % 3600) / 60) }
            )
  const info = data && (
    <Card variant="borderless" title={formatMessage({ id: 'replay.info' })}>
      <Descriptions
        column={1}
        size="small"
        items={[
          {
            key: 'subject',
            label: formatMessage({ id: 'replay.subject' }),
            children: (
              <Link
                to={'task_id' in data ? `/tasks?id=${data.task_id}` : `/drafts/${data.draft_id}`}
              >
                {data.title}
              </Link>
            )
          },
          {
            key: 'result',
            label: formatMessage({ id: 'agent.result' }),
            children: result ? <Tag color={result.color}>{result.label}</Tag> : '—'
          },
          {
            key: 'attempts',
            label: formatMessage({ id: 'replay.attempts' }),
            children: latest?.attempt ?? 0
          },
          {
            key: 'duration',
            label: formatMessage({ id: 'replay.duration' }),
            children: durationText
          },
          {
            key: 'steps',
            label: formatMessage({ id: 'agent.steps' }),
            children: data.steps
          },
          {
            key: 'tokens',
            label: formatMessage({ id: 'agent.tokens' }),
            children: data.tokens == null ? '—' : formatNumber(data.tokens)
          }
        ]}
      />
    </Card>
  )
  const name = data
    ? builtinAgentLabel(data.agent_name, formatMessage)
    : formatMessage({ id: 'agent.replay' })
  const agentTitle = formatMessage({ id: 'menu.agents' })
  const { page, rows } = readHistoryPagination(params)
  const historySearch =
    data && params.get('agent_id') === data.agent_id
      ? historyPaginationParams(page, rows).toString()
      : ''
  return (
    <ConsolePage
      title={name}
      breadcrumb={{
        items: [
          { title: <Link to="/agents">{agentTitle}</Link> },
          ...(data
            ? [
                {
                  title: (
                    <Link to={{ pathname: `/agents/${data.agent_id}`, search: historySearch }}>
                      {name}
                    </Link>
                  )
                }
              ]
            : []),
          { title: formatMessage({ id: 'agent.replay' }) }
        ]
      }}
    >
      {missing ? (
        <Result
          status="404"
          title={formatMessage({ id: 'common.notFound' })}
          extra={<Link to="/agents">{agentTitle}</Link>}
        />
      ) : (
        <ConversationReplay query={query} runs={runs} side={info} />
      )}
    </ConsolePage>
  )
}

export default Replay
