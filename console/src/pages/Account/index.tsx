import { ProForm, ProFormText } from '@ant-design/pro-components'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useIntl } from '@umijs/max'
import { App, Button, Card, Descriptions, Form, Popconfirm, Table, Tag } from 'antd'
import { useSyncExternalStore } from 'react'
import { ApiError, post } from '@/api/client'
import { getSession, subscribeToSession } from '@/api/session'
import type { Agent } from '@/api/types'
import ConsolePage from '@/components/ConsolePage'
import QueryError from '@/components/QueryError'
import { formatRequestError } from '@/labels'
import { semanticLabels } from '@/semantics'

type UserKey = Agent['keys'][number]

type PasswordFields = {
  current_password: string
  new_password: string
  confirm_password: string
}

const Account: React.FC = () => {
  const { formatMessage } = useIntl()
  const { message } = App.useApp()
  const user = useSyncExternalStore(subscribeToSession, getSession)
  const client = useQueryClient()
  const keys = useQuery({
    queryKey: ['user-keys'],
    queryFn: ({ signal }) =>
      post<{ items: UserKey[] }>('/auth/key-list', {}, signal).then(({ result }) => result.items)
  })
  const revokeKey = useMutation({
    mutationFn: (id: string) => post<null>('/auth/key-revoke', { id }),
    onSuccess: () => client.invalidateQueries({ queryKey: ['user-keys'] }),
    onError: (error) => {
      void message.error(formatRequestError(error, formatMessage))
    }
  })
  const keyStates = semanticLabels(formatMessage).key_state
  const [form] = Form.useForm<PasswordFields>()
  const required = { required: true, message: formatMessage({ id: 'common.required' }) }

  async function changePassword({ current_password, new_password }: PasswordFields) {
    try {
      await post<null>('/auth/password', { current_password, new_password })
      form.resetFields()
      void message.success(formatMessage({ id: 'account.passwordChanged' }))
    } catch (error) {
      const details = error instanceof ApiError ? error.details : undefined
      if (details?.reason === 'wrong_password') {
        form.setFields([
          {
            name: 'current_password',
            errors: [formatMessage({ id: 'account.wrongPassword' })]
          }
        ])
      } else if (details?.retry_after_seconds) {
        void message.error(
          formatMessage({ id: 'session.retryAfter' }, { seconds: details.retry_after_seconds })
        )
      } else {
        void message.error(formatRequestError(error, formatMessage, ''))
      }
    }
  }

  return (
    <ConsolePage title={formatMessage({ id: 'menu.settings.account' })}>
      <Card variant="borderless">
        <Descriptions
          items={[{ label: formatMessage({ id: 'account.username' }), children: user?.username }]}
        />
      </Card>
      <Card variant="borderless" title={formatMessage({ id: 'account.changePassword' })}>
        <ProForm<PasswordFields>
          form={form}
          onFinish={changePassword}
          submitter={{
            resetButtonProps: false,
            searchConfig: { submitText: formatMessage({ id: 'common.save' }) }
          }}
        >
          <ProFormText.Password
            width="md"
            name="current_password"
            label={formatMessage({ id: 'account.currentPassword' })}
            fieldProps={{ autoComplete: 'current-password' }}
            rules={[required]}
          />
          <ProFormText.Password
            width="md"
            name="new_password"
            label={formatMessage({ id: 'account.newPassword' })}
            fieldProps={{ autoComplete: 'new-password' }}
            rules={[
              required,
              {
                async validator(_, value?: string) {
                  if (!value) return
                  if (Array.from(value).length < 12)
                    throw new Error(formatMessage({ id: 'account.passwordMinLength' }))
                  if (new TextEncoder().encode(value).length > 72)
                    throw new Error(formatMessage({ id: 'account.passwordMaxBytes' }))
                }
              }
            ]}
          />
          <ProFormText.Password
            width="md"
            name="confirm_password"
            label={formatMessage({ id: 'account.confirmPassword' })}
            fieldProps={{ autoComplete: 'new-password' }}
            dependencies={['new_password']}
            rules={[
              required,
              {
                async validator(_, value?: string) {
                  if (value && value !== form.getFieldValue('new_password'))
                    throw new Error(formatMessage({ id: 'account.passwordMismatch' }))
                }
              }
            ]}
          />
        </ProForm>
      </Card>
      <Card variant="borderless" title={formatMessage({ id: 'agent.keys' })}>
        {keys.error && <QueryError error={keys.error} retry={() => void keys.refetch()} />}
        <Table<UserKey>
          rowKey="id"
          dataSource={keys.data}
          loading={keys.isPending}
          pagination={false}
          columns={[
            {
              title: formatMessage({ id: 'agent.keyName' }),
              dataIndex: 'name'
            },
            {
              title: formatMessage({ id: 'agent.status' }),
              render: (_, key) => {
                const { color, label } = keyStates[key.revoked_at ? 'revoked' : 'active']
                return <Tag color={color}>{label}</Tag>
              }
            },
            {
              title: formatMessage({ id: 'common.actions' }),
              render: (_, key) =>
                !key.revoked_at && (
                  <Popconfirm
                    title={formatMessage({ id: 'agent.keyRevokeConfirm' }, { name: key.name })}
                    description={formatMessage({ id: 'agent.keyRevokeDescription' })}
                    onConfirm={() => revokeKey.mutate(key.id)}
                  >
                    <Button type="link" danger disabled={revokeKey.isPending}>
                      {formatMessage({ id: 'agent.keyRevoke' })}
                    </Button>
                  </Popconfirm>
                )
            }
          ]}
        />
      </Card>
    </ConsolePage>
  )
}

export default Account
