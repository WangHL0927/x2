import { PlusOutlined } from '@ant-design/icons'
import { ProTable } from '@ant-design/pro-components'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Link, useIntl } from '@umijs/max'
import { App, Button, Card, Flex, Grid, Popconfirm, Skeleton, Typography } from 'antd'
import { useState } from 'react'
import { useAgents } from '@/api/agent'
import { post } from '@/api/client'
import { type Provider, useEmbeddingConfig, useProviders } from '@/api/models'
import ConsolePage from '@/components/ConsolePage'
import ModelConfigForm from '@/components/ModelConfigForm'
import QueryError from '@/components/QueryError'
import { builtinAgentLabel, formatRequestError } from '@/labels'
import ProviderForm from './ProviderForm'

const ModelProviders: React.FC = () => {
  const { formatMessage } = useIntl()
  const { message } = App.useApp()
  const client = useQueryClient()
  const providers = useProviders()
  const embeddingConfig = useEmbeddingConfig()
  const agents = useAgents()
  const embedding = embeddingConfig.data
  const [editing, setEditing] = useState<Provider | null>()
  const loading = providers.isPending || embeddingConfig.isPending

  const compact = Grid.useBreakpoint().md === false
  const reviewer = agents.data?.find((row) => row.builtin && row.name === 'reviewer')
  const noProviders = providers.data?.length === 0
  const createButton = (
    <Button
      key="create"
      type="primary"
      icon={<PlusOutlined aria-hidden />}
      onClick={() => setEditing(null)}
    >
      {formatMessage({ id: 'provider.create' })}
    </Button>
  )
  function references(id: string) {
    const names =
      agents.data
        ?.filter(({ profile }) => profile?.provider_id === id)
        .map(({ name }) => builtinAgentLabel(name, formatMessage)) ?? []
    if (embedding?.provider_id === id) names.push(formatMessage({ id: 'provider.embedding' }))
    return names
  }

  const refreshProviders = () => client.invalidateQueries({ queryKey: ['providers'] })
  const remove = useMutation({
    mutationFn: (id: string) => post('/provider/delete', { id }),
    onSuccess: async () => {
      void message.success(formatMessage({ id: 'common.saved' }))
      await refreshProviders()
    },
    onError: (error) => {
      void message.error(formatRequestError(error, formatMessage))
    }
  })

  const actions = (item: Provider) => [
    <Button key="edit" type="link" onClick={() => setEditing(item)}>
      {formatMessage({ id: 'provider.edit' })}
    </Button>,
    <Popconfirm
      key="delete"
      title={formatMessage({ id: 'provider.deleteConfirm' }, { name: item.name })}
      okText={formatMessage({ id: 'op.delete' })}
      okButtonProps={{ danger: true }}
      onConfirm={() => remove.mutateAsync(item.id)}
    >
      <Button
        type="link"
        danger
        disabled={
          remove.isPending ||
          embedding === undefined ||
          !agents.data ||
          references(item.id).length > 0
        }
      >
        {formatMessage({ id: 'op.delete' })}
      </Button>
    </Popconfirm>
  ]
  return (
    <ConsolePage title={formatMessage({ id: 'menu.settings.providers' })}>
      {providers.error && (
        <QueryError error={providers.error} retry={() => void providers.refetch()} />
      )}
      {agents.error && <QueryError error={agents.error} retry={() => void agents.refetch()} />}
      {noProviders ? (
        <Card variant="borderless">
          <Flex vertical align="start" gap="middle">
            <Typography.Text strong>{formatMessage({ id: 'setup.provider' })}</Typography.Text>
            <Typography.Text>{formatMessage({ id: 'setup.providerHelp' })}</Typography.Text>
            {createButton}
          </Flex>
        </Card>
      ) : (
        <ProTable<Provider>
          headerTitle={formatMessage({ id: 'provider.section' })}
          rowKey="id"
          search={false}
          options={false}
          scroll={compact ? undefined : { x: 'max-content' }}
          tableLayout={compact ? 'fixed' : undefined}
          loading={providers.isFetching}
          dataSource={providers.data}
          pagination={{ pageSize: 20, hideOnSinglePage: true }}
          toolBarRender={() => [createButton]}
          columns={
            compact
              ? [
                  {
                    title: formatMessage({ id: 'provider.name' }),
                    key: 'provider',
                    render: (_, item) => (
                      <Flex vertical className="wrap-anywhere" gap="small">
                        <Typography.Text strong>{item.name}</Typography.Text>
                        <span>{item.base_url}</span>
                        <Typography.Text type="secondary">
                          {formatMessage({ id: 'provider.keyHint' })} · {item.api_key_hint || '—'}
                        </Typography.Text>
                        <span>
                          {formatMessage({ id: 'provider.references' })} ·{' '}
                          {references(item.id).join(
                            formatMessage({ id: 'common.listSeparator' })
                          ) || '—'}
                        </span>
                        <Flex wrap>{actions(item)}</Flex>
                      </Flex>
                    )
                  }
                ]
              : [
                  { dataIndex: 'name', title: formatMessage({ id: 'provider.name' }) },
                  { dataIndex: 'base_url', title: formatMessage({ id: 'provider.baseUrl' }) },
                  {
                    dataIndex: 'api_key_hint',
                    title: formatMessage({ id: 'provider.keyHint' }),
                    render: (_, { api_key_hint }) => api_key_hint || '—'
                  },
                  {
                    key: 'references',
                    title: formatMessage({ id: 'provider.references' }),
                    render: (_, { id }) =>
                      references(id).join(formatMessage({ id: 'common.listSeparator' })) || '—'
                  },
                  {
                    key: 'actions',
                    title: formatMessage({ id: 'common.actions' }),
                    valueType: 'option',
                    render: (_, item) => actions(item)
                  }
                ]
          }
        />
      )}
      {!noProviders && (
        <Card variant="borderless" title={formatMessage({ id: 'provider.embedding' })}>
          {embeddingConfig.error && (
            <QueryError
              error={embeddingConfig.error}
              retry={() => void embeddingConfig.refetch()}
            />
          )}
          {loading && <Skeleton active />}
          {embedding === null && (
            <Typography.Paragraph>{formatMessage({ id: 'setup.vector' })}</Typography.Paragraph>
          )}
          {providers.data && embedding !== undefined && (
            <ModelConfigForm
              key={JSON.stringify(embedding)}
              config={embedding ?? undefined}
              providers={providers.data}
            />
          )}
        </Card>
      )}
      {!!providers.data?.length && reviewer && !reviewer.profile?.model && (
        <Card variant="borderless">
          <Flex vertical gap="small">
            <Link to={`/agents/${reviewer.id}`}>{formatMessage({ id: 'setup.reviewer' })}</Link>
            <Typography.Text>{formatMessage({ id: 'setup.reviewHelp' })}</Typography.Text>
          </Flex>
        </Card>
      )}
      {editing !== undefined && (
        <ProviderForm
          provider={editing}
          close={() => setEditing(undefined)}
          onSave={async () => {
            void message.success(formatMessage({ id: 'common.saved' }))
            await refreshProviders()
          }}
        />
      )}
    </ConsolePage>
  )
}

export default ModelProviders
