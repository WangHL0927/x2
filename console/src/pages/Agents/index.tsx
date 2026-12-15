import { PlusOutlined, QuestionCircleOutlined } from '@ant-design/icons'
import { ModalForm, ProFormText, ProTable } from '@ant-design/pro-components'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Link, useIntl } from '@umijs/max'
import {
  Alert,
  App,
  Button,
  Card,
  Drawer,
  Flex,
  Form,
  Grid,
  Input,
  Modal,
  Popconfirm,
  Result,
  Select,
  Table,
  Tag,
  Tooltip,
  Typography
} from 'antd'
import { useState } from 'react'
import { useAgents } from '@/api/agent'
import { useSpaces } from '@/api/catalog'
import { ApiError, post } from '@/api/client'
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
  const lastActivity = (
    <Tooltip trigger="click" title={formatMessage({ id: 'agent.activityHint' })}>
      <Button type="text" size="small">
        {formatMessage({ id: 'agent.lastUsed' })} <QuestionCircleOutlined aria-hidden="true" />
      </Button>
    </Tooltip>
  )
  const compact = Grid.useBreakpoint().md === false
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
      const { result } = await post<{ key: string } | null>(`/agent/${path}`, body)
      if (path === 'key-create' && result?.key) setNewKey(result.key)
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
  const fixedAccess = (space: string) => space === 'global' || space === `agent:${agent?.name}`
  const grantOptions = spaces.data
    ?.filter(({ access, space }) => access === 'write' && !fixedAccess(space))
    .map(({ id, space }) => ({ value: id, label: formatSpace(space, formatMessage) }))
  const defaultOptions = agent
    ? [
        ...(spaces.data
          ?.filter(({ space }) => fixedAccess(space))
          .map(({ id, space }) => ({ value: id, label: formatSpace(space, formatMessage) })) ?? []),
        ...agent.grants
          .filter(({ access, space }) => access === 'write' && !fixedAccess(space))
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

  function keyStatus(row: Agent) {
    const count = row.keys.filter((key) => !key.revoked_at).length
    return count
      ? formatMessage({ id: 'setup.keyCount' }, { count })
      : formatMessage({ id: 'setup.noKey' })
  }
  function spaceLabel(row: Agent) {
    const space = spaces.data?.find(({ id }) => id === row.default_space_id)?.space
    return space
      ? formatSpace(space, formatMessage)
      : formatMessage({ id: row.default_space_id ? 'common.unset' : 'agent.useOwnSpace' })
  }
  function statusTag(row: Agent) {
    const status = labels.agent_state[row.disabled_at ? 'disabled' : 'active']
    return <Tag color={status.color}>{status.label}</Tag>
  }
  function manageButton(row: Agent) {
    return (
      <Button
        key="manage"
        type="link"
        aria-label={formatMessage({ id: 'agent.manageFor' }, { name: row.name })}
        onClick={() => manage(row.id)}
      >
        {formatMessage({ id: 'agent.manage' })}
      </Button>
    )
  }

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

  function grantTag(grant: Agent['grants'][number]) {
    const fixed = fixedAccess(grant.space)
    const state = labels.space_access[fixed ? 'write' : grant.access]
    return (
      <Tag color={state.color}>
        {fixed ? formatMessage({ id: 'agent.fixedWrite' }) : state.label}
      </Tag>
    )
  }
  function revokeGrant(agentId: string, grant: Agent['grants'][number]) {
    const fixed = fixedAccess(grant.space)
    const action = fixed
      ? formatMessage({ id: 'agent.clearGrant' })
      : formatMessage({ id: 'agent.revokeGrant' })
    return (
      <Popconfirm
        title={formatMessage(
          { id: fixed ? 'agent.clearConfirm' : 'agent.revokeGrantConfirm' },
          { space: formatSpace(grant.space, formatMessage) }
        )}
        okText={action}
        okButtonProps={{ danger: true }}
        onConfirm={() =>
          save.mutateAsync({
            path: 'revoke-grant',
            body: { id: agentId, space_id: grant.space_id }
          })
        }
      >
        <Button type="link" danger disabled={save.isPending}>
          {action}
        </Button>
      </Popconfirm>
    )
  }
  function revokeKey(agentId: string, key: Agent['keys'][number]) {
    return (
      !key.revoked_at &&
      confirmAction({
        title: formatMessage({ id: 'agent.keyRevokeConfirm' }, { name: key.name }),
        description: formatMessage({ id: 'agent.keyRevokeDescription' }),
        label: formatMessage({ id: 'agent.keyRevoke' }),
        action: {
          path: 'key-revoke',
          body: { id: agentId, key_id: key.id }
        }
      })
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
              <Flex
                align="center"
                justify="space-between"
                gap="small"
                wrap
                className="wrap-anywhere"
              >
                <Flex vertical={compact} gap={compact ? 2 : 'middle'} wrap>
                  <Link to={`/agents/${row.id}`}>{builtinAgentLabel(row.name, formatMessage)}</Link>
                  <Typography.Text type="secondary">
                    {row.profile?.model ?? formatMessage({ id: 'setup.noModel' })}
                  </Typography.Text>
                </Flex>
                {row.name !== 'assistant' && (
                  <Link
                    aria-label={formatMessage(
                      { id: 'agent.historyFor' },
                      { name: builtinAgentLabel(row.name, formatMessage) }
                    )}
                    to={`/agents/${row.id}?tab=history`}
                  >
                    {formatMessage({ id: 'chat.conversations' })}
                  </Link>
                )}
              </Flex>
            )
          }
        ]}
      />
      <ProTable<Agent>
        headerTitle={formatMessage({ id: 'agent.external' })}
        rowKey="id"
        search={false}
        scroll={compact ? undefined : { x: 'max-content' }}
        tableLayout={compact ? 'fixed' : undefined}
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
        columns={
          compact
            ? [
                {
                  title: formatMessage({ id: 'agent.name' }),
                  key: 'record',
                  render: (_, row) => (
                    <Flex vertical gap="small" className="wrap-anywhere">
                      <Flex wrap justify="space-between" align="center">
                        <Typography.Text strong>{row.name}</Typography.Text>
                        {manageButton(row)}
                      </Flex>
                      <Flex wrap align="center">
                        {statusTag(row)}
                        {keyStatus(row)}
                      </Flex>
                      <span>
                        {formatMessage({ id: 'agent.default' })} · {spaceLabel(row)}
                      </span>
                      <Typography.Text type="secondary">
                        {lastActivity} ·{' '}
                        {row.last_used_at
                          ? formatDateTime(row.last_used_at)
                          : formatMessage({ id: 'agent.noActivity' })}
                      </Typography.Text>
                    </Flex>
                  )
                }
              ]
            : [
                { dataIndex: 'name', title: formatMessage({ id: 'agent.name' }), ellipsis: true },
                {
                  key: 'status',
                  title: formatMessage({ id: 'agent.status' }),
                  render: (_, row) => statusTag(row)
                },
                {
                  key: 'default',
                  title: formatMessage({ id: 'agent.default' }),
                  render: (_, row) => spaceLabel(row)
                },
                {
                  key: 'keys',
                  title: formatMessage({ id: 'agent.keys' }),
                  render: (_, row) => keyStatus(row)
                },
                {
                  key: 'last_used_at',
                  title: lastActivity,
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
                  render: (_, row) => [manageButton(row)]
                }
              ]
        }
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
            // Creation returns null. Match the unique external name after the list refresh.
            const name = body.name.trim().toLowerCase()
            const created = client
              .getQueryData<Agent[]>(['agents'])
              ?.find((row) => !row.builtin && row.name === name)
            if (created) manage(created.id)
            return true
          } catch {
            return false
          }
        }}
      >
        {creating &&
          save.error &&
          (save.error instanceof ApiError && save.error.details?.reason === 'agent_exists' ? (
            <Alert showIcon type="error" title={formatMessage({ id: 'setup.duplicate' })} />
          ) : (
            <QueryError error={save.error} />
          ))}
        <ProFormText
          label={formatMessage({ id: 'agent.name' })}
          name="name"
          extra={formatMessage({ id: 'setup.nameHint' })}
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
            <Card size="small" title={formatMessage({ id: 'agent.grants' })}>
              <Typography.Paragraph type="secondary">
                {formatMessage({ id: 'setup.grant' })}
              </Typography.Paragraph>
              <Form<Grant>
                name="grant_agent_space"
                form={grantForm}
                layout="vertical"
                initialValues={{ access: 'read' }}
                onFinish={(body) => save.mutate({ path: 'grant', body: { id: agent.id, ...body } })}
              >
                <Flex
                  vertical={compact}
                  align={compact ? 'stretch' : 'end'}
                  gap="small"
                  wrap="wrap"
                >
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
              {agent.grants.length > 0 && (
                <Table
                  rowKey="space_id"
                  size="small"
                  pagination={false}
                  scroll={compact ? undefined : { x: 'max-content' }}
                  tableLayout={compact ? 'fixed' : undefined}
                  showHeader={!compact}
                  dataSource={agent.grants}
                  columns={
                    compact
                      ? [
                          {
                            key: 'record',
                            render: (_, grant) => {
                              return (
                                <Flex vertical gap="small" className="wrap-anywhere">
                                  <span>{formatSpace(grant.space, formatMessage)}</span>
                                  <Flex wrap align="center" justify="space-between">
                                    {grantTag(grant)}
                                    {revokeGrant(agent.id, grant)}
                                  </Flex>
                                </Flex>
                              )
                            }
                          }
                        ]
                      : [
                          {
                            key: 'space',
                            title: formatMessage({ id: 'memory.space' }),
                            render: (_, grant) => (
                              <span className="wrap-anywhere">
                                {formatSpace(grant.space, formatMessage)}
                              </span>
                            )
                          },
                          {
                            key: 'access',
                            title: formatMessage({ id: 'agent.access' }),
                            render: (_, grant) => grantTag(grant)
                          },
                          {
                            key: 'revoke',
                            align: 'end',
                            render: (_, grant) => revokeGrant(agent.id, grant)
                          }
                        ]
                  }
                />
              )}
            </Card>
            <Card size="small" title={formatMessage({ id: 'agent.default' })}>
              <Select<string>
                aria-label={formatMessage({ id: 'agent.default' })}
                placeholder={formatMessage({ id: 'agent.useOwnSpace' })}
                value={agent.default_space_id ?? undefined}
                options={defaultOptions}
                style={{ width: '100%' }}
                allowClear
                disabled={save.isPending || Boolean(agent.disabled_at)}
                onChange={(default_space_id) =>
                  save.mutate({
                    path: 'update',
                    body: { id: agent.id, default_space_id: default_space_id ?? null }
                  })
                }
              />
            </Card>
            <Card size="small" title={formatMessage({ id: 'agent.keys' })}>
              <Typography.Paragraph type="secondary">
                {formatMessage({ id: 'setup.saveKey' })}
              </Typography.Paragraph>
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
                <Flex
                  vertical={compact}
                  align={compact ? 'stretch' : 'end'}
                  gap="small"
                  wrap="wrap"
                >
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
              {agent.keys.length > 0 && (
                <Table
                  rowKey="id"
                  size="small"
                  pagination={false}
                  scroll={compact ? undefined : { x: 'max-content' }}
                  tableLayout={compact ? 'fixed' : undefined}
                  showHeader={!compact}
                  dataSource={agent.keys}
                  columns={
                    compact
                      ? [
                          {
                            key: 'record',
                            render: (_, key) => {
                              const state = labels.key_state[key.revoked_at ? 'revoked' : 'active']
                              return (
                                <Flex vertical gap="small" className="wrap-anywhere">
                                  <span>{key.name}</span>
                                  <Flex wrap align="center" justify="space-between">
                                    <Tag color={state.color}>{state.label}</Tag>
                                    {revokeKey(agent.id, key)}
                                  </Flex>
                                </Flex>
                              )
                            }
                          }
                        ]
                      : [
                          {
                            dataIndex: 'name',
                            title: formatMessage({ id: 'agent.keyName' }),
                            ellipsis: true,
                            render: (_, key) => <span className="wrap-anywhere">{key.name}</span>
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
                            render: (_, key) => revokeKey(agent.id, key)
                          }
                        ]
                  }
                />
              )}
            </Card>
            <Card size="small" title={formatMessage({ id: 'setup.recall' })}>
              <Typography.Paragraph>{formatMessage({ id: 'setup.verify' })}</Typography.Paragraph>
              <Typography.Paragraph>{formatMessage({ id: 'setup.readHelp' })}</Typography.Paragraph>
              <Typography.Link
                href="https://github.com/WangHL0927/x2/blob/HEAD/clients/AGENT_SETUP.md"
                target="_blank"
                rel="noreferrer"
              >
                {formatMessage({ id: 'setup.guide' })}
              </Typography.Link>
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
