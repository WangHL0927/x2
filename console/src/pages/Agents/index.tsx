import { PlusOutlined } from '@ant-design/icons'
import { ModalForm, ProFormText, ProTable } from '@ant-design/pro-components'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Link, useIntl } from '@umijs/max'
import {
  App,
  Button,
  Card,
  Descriptions,
  Drawer,
  Flex,
  Form,
  Input,
  Modal,
  Popconfirm,
  Result,
  Select,
  Table,
  Tag,
  Typography
} from 'antd'
import { useState } from 'react'
import { useAgents } from '@/api/agent'
import { useSpaces } from '@/api/catalog'
import { post } from '@/api/client'
import type { Agent, Space as MemorySpace } from '@/api/types'
import ConsolePage from '@/components/ConsolePage'
import QueryError from '@/components/QueryError'
import { builtinAgentLabel, formatSpace } from '@/labels'
import { semanticLabels } from '@/semantics'
import { dialogWidth } from '@/theme'
import { formatDateTime } from '@/utils/datetime'

type Name = { name: string }
type Grant = { space_id: string; access: MemorySpace['access'] }
type Action = {
  path: 'create' | 'update' | 'grant' | 'revoke-grant' | 'key-create' | 'key-revoke'
  body: object
}
type Confirmation = {
  label: string
  title: string
  description: string
  action: Action
}

const Agents: React.FC = () => {
  const { formatMessage } = useIntl()
  const labels = semanticLabels(formatMessage)
  const client = useQueryClient()
  const { message } = App.useApp()
  const spaces = useSpaces()
  const agents = useAgents()
  const [openId, setOpenId] = useState<string>()
  const [newKey, setNewKey] = useState<string>()
  const [creating, setCreating] = useState(false)
  const [keyForm] = Form.useForm<Name>()
  const [grantForm] = Form.useForm<Grant>()
  const agent = agents.data?.find(({ id }) => id === openId)
  const save = useMutation({
    mutationFn: async ({ path, body }: Action) => {
      const { result } = await post<{ key?: string }>(`/agent/${path}`, body)
      if (path === 'key-create' && result.key) setNewKey(result.key)
    },
    onSuccess: async (_, { path }) => {
      if (path !== 'key-create') void message.success(formatMessage({ id: 'common.saved' }))
      if (path === 'grant') grantForm.resetFields()
      if (path === 'key-create') keyForm.resetFields()
      await Promise.all(
        ['agents', 'spaces'].map((key) => client.invalidateQueries({ queryKey: [key] }))
      )
    }
  })
  const grantOptions = spaces.data
    ?.filter(({ access }) => access === 'write')
    .map(({ id, space }) => ({ value: id, label: formatSpace(space, formatMessage) }))
  const defaultOptions = agent
    ? [
        ...(spaces.data
          ?.filter(({ space }) => space === 'global' || space === `agent:${agent.name}`)
          .map(({ id, space }) => ({ value: id, label: formatSpace(space, formatMessage) })) ?? []),
        ...agent.grants
          .filter(
            ({ access, space }) =>
              access === 'write' && space !== 'global' && space !== `agent:${agent.name}`
          )
          .map(({ space_id, space }) => ({
            value: space_id,
            label: formatSpace(space, formatMessage)
          }))
      ]
    : []
  const required = [{ required: true, message: formatMessage({ id: 'common.required' }) }]
  const accessOptions = (['read', 'write'] as const).map((value) => ({
    value,
    label: labels.space_access[value].label
  }))

  function manage(id: string) {
    save.reset()
    keyForm.resetFields()
    grantForm.resetFields()
    setOpenId(id)
  }

  function confirmAction({ title, description, label, action }: Confirmation) {
    return (
      <Popconfirm
        title={title}
        description={description}
        okText={label}
        okButtonProps={{ danger: true }}
        onConfirm={() => save.mutateAsync(action)}
      >
        <Button danger disabled={save.isPending}>
          {label}
        </Button>
      </Popconfirm>
    )
  }

  return (
    <ConsolePage title={formatMessage({ id: 'menu.agents' })}>
      {save.error && !agent && !creating && <QueryError error={save.error} />}
      {spaces.error && <QueryError error={spaces.error} retry={() => void spaces.refetch()} />}
      {agents.error && <QueryError error={agents.error} retry={() => void agents.refetch()} />}
      <ProTable<Agent>
        headerTitle={formatMessage({ id: 'agent.builtin' })}
        rowKey="id"
        search={false}
        options={false}
        loading={agents.isFetching}
        pagination={false}
        dataSource={agents.data?.filter(({ builtin }) => builtin)}
        columns={[
          {
            dataIndex: 'name',
            title: formatMessage({ id: 'agent.name' }),
            render: (_, row) => (
              <Link to={`/agents/${row.id}`}>{builtinAgentLabel(row.name, formatMessage)}</Link>
            )
          }
        ]}
      />
      <ProTable<Agent>
        headerTitle={formatMessage({ id: 'agent.external' })}
        rowKey="id"
        search={false}
        scroll={{ x: 'max-content' }}
        loading={agents.isFetching}
        locale={{ emptyText: agents.error ? false : formatMessage({ id: 'agent.empty' }) }}
        dataSource={agents.data?.filter(({ builtin }) => !builtin)}
        options={{ reload: () => void agents.refetch(), density: false, setting: false }}
        pagination={{ pageSize: 20, hideOnSinglePage: true }}
        toolBarRender={() => [
          <Button
            key="create"
            type="primary"
            icon={<PlusOutlined aria-hidden="true" />}
            onClick={() => {
              save.reset()
              setCreating(true)
            }}
          >
            {formatMessage({ id: 'agent.create' })}
          </Button>
        ]}
        columns={[
          { dataIndex: 'name', title: formatMessage({ id: 'agent.name' }), ellipsis: true },
          {
            key: 'status',
            title: formatMessage({ id: 'agent.status' }),
            render: (_, row) => {
              const status = labels.agent_state[row.disabled_at ? 'disabled' : 'active']
              return <Tag color={status.color}>{status.label}</Tag>
            }
          },
          {
            key: 'default',
            title: formatMessage({ id: 'agent.default' }),
            render: (_, row) => {
              const space = spaces.data?.find(({ id }) => id === row.default_space_id)?.space
              return space
                ? formatSpace(space, formatMessage)
                : formatMessage({ id: 'agent.useOwnSpace' })
            }
          },
          {
            key: 'last_used_at',
            title: formatMessage({ id: 'agent.lastUsed' }),
            render: (_, { last_used_at }) =>
              last_used_at ? (
                <time dateTime={last_used_at}>{formatDateTime(last_used_at)}</time>
              ) : (
                formatMessage({ id: 'agent.noActivity' })
              )
          },
          {
            key: 'manage',
            title: formatMessage({ id: 'common.actions' }),
            valueType: 'option',
            render: (_, row) => [
              <Button
                key="manage"
                type="link"
                aria-label={formatMessage({ id: 'agent.manageFor' }, { name: row.name })}
                onClick={() => manage(row.id)}
              >
                {formatMessage({ id: 'agent.manage' })}
              </Button>
            ]
          }
        ]}
      />
      <ModalForm<Name>
        name="create_agent"
        width={dialogWidth.form}
        title={formatMessage({ id: 'agent.create' })}
        open={creating}
        onOpenChange={setCreating}
        modalProps={{ destroyOnHidden: true }}
        submitter={{ searchConfig: { submitText: formatMessage({ id: 'common.save' }) } }}
        onFinish={async (body) => {
          try {
            await save.mutateAsync({ path: 'create', body })
            return true
          } catch {
            return false
          }
        }}
      >
        {creating && save.error && <QueryError error={save.error} />}
        <ProFormText
          label={formatMessage({ id: 'agent.name' })}
          name="name"
          rules={[
            { required: true, whitespace: true, message: formatMessage({ id: 'common.required' }) }
          ]}
          fieldProps={{ maxLength: 255, showCount: true }}
        />
      </ModalForm>
      <Drawer
        open={Boolean(agent)}
        title={agent?.name}
        size="large"
        classNames={{ title: 'app-agent-drawer-title' }}
        onClose={() => setOpenId(undefined)}
        extra={
          agent &&
          (agent.disabled_at ? (
            <Button
              disabled={save.isPending}
              onClick={() =>
                save.mutate({ path: 'update', body: { id: agent.id, disabled: false } })
              }
            >
              {formatMessage({ id: 'agent.enable' })}
            </Button>
          ) : (
            confirmAction({
              title: formatMessage({ id: 'agent.disableConfirm' }, { name: agent.name }),
              description: formatMessage({ id: 'agent.disableDescription' }),
              label: formatMessage({ id: 'agent.disable' }),
              action: { path: 'update', body: { id: agent.id, disabled: true } }
            })
          ))
        }
      >
        {agent && (
          <Flex vertical gap="middle">
            {save.error && <QueryError error={save.error} />}
            <Descriptions
              column={1}
              items={[
                {
                  key: 'default',
                  label: formatMessage({ id: 'agent.default' }),
                  children: (
                    <Select<string>
                      aria-label={formatMessage({ id: 'agent.default' })}
                      placeholder={formatMessage({ id: 'agent.useOwnSpace' })}
                      value={agent.default_space_id ?? undefined}
                      options={defaultOptions}
                      className="app-select-wide"
                      allowClear
                      disabled={save.isPending || Boolean(agent.disabled_at)}
                      onChange={(default_space_id) =>
                        save.mutate({
                          path: 'update',
                          body: { id: agent.id, default_space_id: default_space_id ?? null }
                        })
                      }
                    />
                  )
                }
              ]}
            />
            <Card size="small" title={formatMessage({ id: 'agent.grants' })}>
              <Form<Grant>
                name="grant_agent_space"
                form={grantForm}
                layout="vertical"
                initialValues={{ access: 'read' }}
                onFinish={(body) => save.mutate({ path: 'grant', body: { id: agent.id, ...body } })}
              >
                <Flex align="end" gap="small" wrap="wrap">
                  <Form.Item
                    label={formatMessage({ id: 'memory.space' })}
                    name="space_id"
                    rules={required}
                  >
                    <Select options={grantOptions} className="app-select" />
                  </Form.Item>
                  <Form.Item name="access" label={formatMessage({ id: 'agent.access' })}>
                    <Select options={accessOptions} />
                  </Form.Item>
                  <Form.Item>
                    <Button htmlType="submit" disabled={save.isPending}>
                      {formatMessage({ id: 'agent.grant' })}
                    </Button>
                  </Form.Item>
                </Flex>
              </Form>
              <Table
                rowKey="space_id"
                size="small"
                pagination={false}
                scroll={{ x: 'max-content' }}
                dataSource={agent.grants}
                columns={[
                  {
                    key: 'space',
                    title: formatMessage({ id: 'memory.space' }),
                    render: (_, grant) => formatSpace(grant.space, formatMessage)
                  },
                  {
                    key: 'access',
                    title: formatMessage({ id: 'agent.access' }),
                    render: (_, grant) => (
                      <Tag color={labels.space_access[grant.access].color}>
                        {labels.space_access[grant.access].label}
                      </Tag>
                    )
                  },
                  {
                    key: 'revoke',
                    align: 'end',
                    render: (_, grant) => (
                      <Popconfirm
                        title={formatMessage(
                          { id: 'agent.revokeGrantConfirm' },
                          { space: formatSpace(grant.space, formatMessage) }
                        )}
                        okText={formatMessage({ id: 'agent.revokeGrant' })}
                        okButtonProps={{ danger: true }}
                        onConfirm={() =>
                          save.mutateAsync({
                            path: 'revoke-grant',
                            body: { id: agent.id, space_id: grant.space_id }
                          })
                        }
                      >
                        <Button type="link" danger disabled={save.isPending}>
                          {formatMessage({ id: 'agent.revokeGrant' })}
                        </Button>
                      </Popconfirm>
                    )
                  }
                ]}
              />
            </Card>
            <Card size="small" title={formatMessage({ id: 'agent.keys' })}>
              <Form<Name>
                name="create_agent_key"
                form={keyForm}
                layout="vertical"
                onFinish={(body) =>
                  save.mutate({
                    path: 'key-create',
                    body: { id: agent.id, ...body }
                  })
                }
              >
                <Flex align="end" gap="small" wrap="wrap">
                  <Form.Item
                    label={formatMessage({ id: 'agent.keyName' })}
                    name="name"
                    rules={required}
                  >
                    <Input maxLength={255} />
                  </Form.Item>
                  <Form.Item>
                    <Button htmlType="submit" disabled={save.isPending}>
                      {formatMessage({ id: 'agent.keyCreate' })}
                    </Button>
                  </Form.Item>
                </Flex>
              </Form>
              <Table
                rowKey="id"
                size="small"
                pagination={false}
                scroll={{ x: 'max-content' }}
                dataSource={agent.keys}
                columns={[
                  {
                    dataIndex: 'name',
                    title: formatMessage({ id: 'agent.keyName' }),
                    ellipsis: true
                  },
                  {
                    key: 'state',
                    title: formatMessage({ id: 'agent.status' }),
                    render: (_, key) => {
                      const state = labels.key_state[key.revoked_at ? 'revoked' : 'active']
                      return <Tag color={state.color}>{state.label}</Tag>
                    }
                  },
                  {
                    key: 'revoke',
                    align: 'end',
                    render: (_, key) =>
                      !key.revoked_at &&
                      confirmAction({
                        title: formatMessage({ id: 'agent.keyRevokeConfirm' }, { name: key.name }),
                        description: formatMessage({ id: 'agent.keyRevokeDescription' }),
                        label: formatMessage({ id: 'agent.keyRevoke' }),
                        action: {
                          path: 'key-revoke',
                          body: { id: agent.id, key_id: key.id }
                        }
                      })
                  }
                ]}
              />
            </Card>
          </Flex>
        )}
      </Drawer>
      {newKey && (
        <Modal
          open
          title={formatMessage({ id: 'agent.keyCreate' })}
          width={dialogWidth.form}
          footer={null}
          onCancel={() => setNewKey(undefined)}
        >
          <Result
            status="success"
            title={formatMessage({ id: 'agent.created' })}
            subTitle={formatMessage({ id: 'agent.keyOnce' })}
            extra={
              <Typography.Paragraph
                className="app-secret"
                copyable={{
                  text: newKey,
                  tooltips: [formatMessage({ id: 'agent.copyKey' }), undefined]
                }}
              >
                <code>{newKey}</code>
              </Typography.Paragraph>
            }
          />
        </Modal>
      )}
    </ConsolePage>
  )
}

export default Agents
