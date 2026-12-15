import { ProTable } from '@ant-design/pro-components'
import { useQuery } from '@tanstack/react-query'
import { Link, useIntl, useParams, useSearchParams } from '@umijs/max'
import { Card, Descriptions, Flex, Grid, Result, Skeleton, Tabs, Tag, Typography } from 'antd'
import { listBuiltinConversations, useAgents } from '@/api/agent'
import { useProviders } from '@/api/models'
import type { BuiltinConversationItem } from '@/api/types/agent'
import ConsolePage from '@/components/ConsolePage'
import ModelConfigForm from '@/components/ModelConfigForm'
import QueryError from '@/components/QueryError'
import { builtinAgentLabel } from '@/labels'
import { semanticLabels } from '@/semantics'

import {
  historyPaginationParams,
  pageSizeOptions,
  readHistoryPagination
} from './historyPagination'

const BuiltinDetail: React.FC = () => {
  const { id } = useParams()
  const { formatMessage, formatNumber } = useIntl()
  const labels = semanticLabels(formatMessage)
  const [params, setParams] = useSearchParams()
  const { page, rows } = readHistoryPagination(params)
  const agents = useAgents()
  const agent = agents.data?.find((row) => row.id === id && row.builtin)
  const historyAgent = agent?.name === 'assistant' ? undefined : agent
  const compact = Grid.useBreakpoint().md === false
  const historyVisible = Boolean(
    historyAgent &&
      (!agent?.profile ||
        params.get('tab') === 'history' ||
        (params.get('tab') !== 'profile' && (page > 1 || rows !== 20)))
  )
  const conversations = useQuery({
    queryKey: ['agent-conversations', id, page, rows],
    queryFn: ({ signal }) => listBuiltinConversations(id ?? '', page, rows, signal),
    enabled: historyVisible
  })
  const fallback = formatMessage({ id: 'agent.defaultProfile' })
  const agentTitle = formatMessage({ id: 'menu.agents' })
  const profile = agent?.profile
  const providers = useProviders(Boolean(profile) && !historyVisible)
  const name = agent && builtinAgentLabel(agent.name, formatMessage)
  const replayParams = historyPaginationParams(page, rows)
  if (historyAgent) replayParams.set('agent_id', historyAgent.id)
  function stateTag(row: BuiltinConversationItem) {
    const state = 'task_id' in row ? labels.task_state[row.state] : labels.draft_state[row.state]
    return <Tag color={state.color}>{state.label}</Tag>
  }
  const settings = (
    <>
      {agent && profile && (
        <Card
          variant="borderless"
          title={historyAgent ? undefined : formatMessage({ id: 'agent.profile' })}
        >
          {providers.error && (
            <QueryError error={providers.error} retry={() => void providers.refetch()} />
          )}
          {providers.isPending && <Skeleton active />}
          {providers.data?.length === 0 && (
            <Link to="/settings/providers">{formatMessage({ id: 'setup.provider' })}</Link>
          )}
          {providers.data && providers.data.length > 0 && (
            <ModelConfigForm
              key={`${agent.id}:${profile.rev}`}
              agentId={agent.id}
              providers={providers.data}
              config={profile}
            />
          )}
          <Descriptions
            column={1}
            items={[
              {
                key: 'prompt',
                label: formatMessage({ id: 'agent.prompt' }),
                children: profile.prompt?.trim() ? (
                  <p className="chat-user-message">{profile.prompt}</p>
                ) : (
                  fallback
                )
              },
              {
                key: 'rev',
                label: formatMessage({ id: 'agent.profileRev' }),
                children: profile.rev
              }
            ]}
          />
        </Card>
      )}
    </>
  )
  const history = (
    <>
      {historyAgent && conversations.error && (
        <QueryError error={conversations.error} retry={() => void conversations.refetch()} />
      )}
      {historyAgent && (
        <ProTable<BuiltinConversationItem>
          rowKey="id"
          search={false}
          options={false}
          scroll={compact ? undefined : { x: 'max-content' }}
          tableLayout={compact ? 'fixed' : undefined}
          showHeader={!compact}
          headerTitle={profile ? undefined : formatMessage({ id: 'chat.conversations' })}
          dataSource={conversations.data?.items}
          loading={conversations.isFetching}
          pagination={{
            current: page,
            pageSize: rows,
            pageSizeOptions,
            total: conversations.data?.total,
            onChange: (nextPage, nextRows) =>
              setParams(historyPaginationParams(nextRows === rows ? nextPage : 1, nextRows))
          }}
          columns={[
            {
              dataIndex: 'title',
              title: formatMessage({
                id: historyAgent.name === 'curator' ? 'menu.task' : 'menu.memory.draft'
              }),
              render: (_, row) => (
                <Flex vertical gap={4} className="wrap-anywhere">
                  <Link
                    to={{
                      pathname: `/agents/conversations/${row.id}`,
                      search: replayParams.toString()
                    }}
                  >
                    {'task_id' in row
                      ? `${formatMessage({ id: `task.${row.kind}` })} · ${formatMessage(
                          { id: 'agent.pageCount' },
                          { count: row.page_count }
                        )}`
                      : row.title}
                  </Link>
                  {compact && (
                    <Flex wrap gap={4} align="center">
                      {stateTag(row)}
                      <Typography.Text type="secondary">
                        {[
                          row.duration_ms != null && `${formatNumber(row.duration_ms)} ms`,
                          `${formatMessage({ id: 'agent.steps' })} ${row.steps}`,
                          row.tokens != null &&
                            `${formatMessage({ id: 'agent.tokens' })} ${formatNumber(row.tokens)}`
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </Typography.Text>
                    </Flex>
                  )}
                </Flex>
              )
            },
            {
              hideInTable: compact,
              dataIndex: 'state',
              title: formatMessage({ id: 'agent.result' }),
              render: (_, row) => stateTag(row)
            },
            {
              hideInTable: compact,
              dataIndex: 'duration_ms',
              title: formatMessage({ id: 'agent.duration' })
            },
            {
              hideInTable: compact,
              dataIndex: 'steps',
              title: formatMessage({ id: 'agent.steps' })
            },
            {
              hideInTable: compact,
              dataIndex: 'tokens',
              title: formatMessage({ id: 'agent.tokens' }),
              render: (_, row) => (row.tokens == null ? '—' : formatNumber(row.tokens))
            }
          ]}
        />
      )}
    </>
  )
  return (
    <ConsolePage
      title={name ?? agentTitle}
      breadcrumb={{
        items: [
          { title: <Link to="/agents">{agentTitle}</Link> },
          ...(name ? [{ title: name }] : [])
        ]
      }}
    >
      {agents.error && <QueryError error={agents.error} retry={() => void agents.refetch()} />}
      {agents.isPending && <Skeleton active />}
      {agents.isSuccess && !agent && (
        <Result
          status="404"
          title={formatMessage({ id: 'common.notFound' })}
          extra={<Link to="/agents">{agentTitle}</Link>}
        />
      )}
      {historyAgent && profile ? (
        <Tabs
          activeKey={historyVisible ? 'history' : 'profile'}
          onChange={(tab) => {
            const next = historyPaginationParams(page, rows)
            if (tab === 'profile') {
              if (next.has('tab')) next.delete('tab')
              else next.set('tab', 'profile')
            }
            setParams(next)
          }}
          items={[
            { key: 'profile', label: formatMessage({ id: 'agent.profile' }), children: settings },
            {
              key: 'history',
              label: formatMessage({ id: 'chat.conversations' }),
              children: history
            }
          ]}
        />
      ) : (
        <>
          {settings}
          {history}
        </>
      )}
    </ConsolePage>
  )
}

export default BuiltinDetail
