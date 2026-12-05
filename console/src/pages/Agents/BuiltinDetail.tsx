import { ProTable } from '@ant-design/pro-components'
import { useQuery } from '@tanstack/react-query'
import { Link, useIntl, useParams } from '@umijs/max'
import { Card, Descriptions, Skeleton, Tag } from 'antd'
import { useState } from 'react'
import { listBuiltinConversations, useAgents } from '@/api/agent'
import { useProviders } from '@/api/models'
import type { BuiltinConversationItem } from '@/api/types/agent'
import ConsolePage from '@/components/ConsolePage'
import ModelConfigForm from '@/components/ModelConfigForm'
import QueryError from '@/components/QueryError'
import { builtinAgentLabel } from '@/labels'
import { semanticLabels } from '@/semantics'

const BuiltinDetail: React.FC = () => {
  const { id } = useParams()
  const { formatMessage, formatNumber } = useIntl()
  const labels = semanticLabels(formatMessage)
  const [pagination, setPagination] = useState({ page: 1, rows: 20 })
  const agents = useAgents()
  const agent = agents.data?.find((row) => row.id === id && row.builtin)
  const historyAgent = agent?.name === 'assistant' ? undefined : agent
  const conversations = useQuery({
    queryKey: ['agent-conversations', id, pagination],
    queryFn: ({ signal }) =>
      listBuiltinConversations(id ?? '', pagination.page, pagination.rows, signal),
    enabled: Boolean(historyAgent)
  })
  const fallback = formatMessage({ id: 'agent.defaultProfile' })
  const agentTitle = formatMessage({ id: 'menu.agents' })
  const profile = agent?.profile
  const providers = useProviders(Boolean(profile))
  const name = agent && builtinAgentLabel(agent.name, formatMessage)
  return (
    <ConsolePage
      title={name ?? agentTitle}
      breadcrumb={{
        items: [{ title: <Link to="/agents">{agentTitle}</Link> }, { title: name }]
      }}
    >
      {agents.error && <QueryError error={agents.error} retry={() => void agents.refetch()} />}
      {agents.isPending && <Skeleton active />}
      {agent && profile && (
        <Card variant="borderless" title={formatMessage({ id: 'agent.profile' })}>
          {providers.error && (
            <QueryError error={providers.error} retry={() => void providers.refetch()} />
          )}
          {providers.isPending && <Skeleton active />}
          {providers.data && (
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
      {historyAgent && conversations.error && (
        <QueryError error={conversations.error} retry={() => void conversations.refetch()} />
      )}
      {historyAgent && (
        <ProTable<BuiltinConversationItem>
          rowKey="id"
          search={false}
          options={false}
          scroll={{ x: 'max-content' }}
          headerTitle={formatMessage({ id: 'chat.conversations' })}
          dataSource={conversations.data?.items}
          loading={conversations.isFetching}
          pagination={{
            current: pagination.page,
            pageSize: pagination.rows,
            total: conversations.data?.total,
            onChange: (page, rows) => setPagination({ page, rows })
          }}
          columns={[
            {
              dataIndex: 'title',
              title: formatMessage({
                id: historyAgent.name === 'curator' ? 'menu.task' : 'menu.memory.draft'
              }),
              render: (_, row) => (
                <Link to={`/agents/conversations/${row.id}`}>
                  {'task_id' in row
                    ? `${formatMessage({ id: `task.${row.kind}` })} · ${formatMessage(
                        { id: 'agent.pageCount' },
                        { count: row.page_count }
                      )}`
                    : row.title}
                </Link>
              )
            },
            {
              dataIndex: 'state',
              title: formatMessage({ id: 'agent.result' }),
              render: (_, row) => {
                const { color, label } =
                  'task_id' in row ? labels.task_state[row.state] : labels.draft_state[row.state]
                return <Tag color={color}>{label}</Tag>
              }
            },
            { dataIndex: 'duration_ms', title: formatMessage({ id: 'agent.duration' }) },
            { dataIndex: 'steps', title: formatMessage({ id: 'agent.steps' }) },
            {
              dataIndex: 'tokens',
              title: formatMessage({ id: 'agent.tokens' }),
              render: (_, row) => (row.tokens == null ? '—' : formatNumber(row.tokens))
            }
          ]}
        />
      )}
    </ConsolePage>
  )
}

export default BuiltinDetail
