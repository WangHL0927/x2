import { ModalForm, ProFormText } from '@ant-design/pro-components'
import { useIntl } from '@umijs/max'
import { App, Button, Form } from 'antd'
import { useState } from 'react'
import { post } from '@/api/client'
import type { ModelTestResult, Provider } from '@/api/models'
import { formatRequestError } from '@/labels'
import { dialogWidth } from '@/theme'

type Values = Pick<Provider, 'name' | 'base_url'> & { api_key?: string }
type Props = { provider: Provider | null; close: () => void; onSave: () => Promise<void> }

const ProviderForm: React.FC<Props> = ({ provider, close, onSave }) => {
  const { formatMessage } = useIntl()
  const { message } = App.useApp()
  const [form] = Form.useForm<Values>()
  const [busy, setBusy] = useState<'save' | 'test'>()
  const baseUrl = Form.useWatch('base_url', form)
  const keyRequired = !provider || (baseUrl ?? provider.base_url).trim() !== provider.base_url
  const required = formatMessage({ id: 'common.required' })

  async function testConnection() {
    const values = await form.validateFields(['base_url', 'api_key']).catch(() => null)
    if (!values) return
    const { base_url, api_key } = values
    setBusy('test')
    try {
      const { result } = await post<ModelTestResult>('/provider/test', {
        id: provider?.id,
        base_url: base_url.trim(),
        api_key: api_key?.trim() || undefined
      })
      if (result.ok) void message.success(formatMessage({ id: 'provider.testSucceeded' }))
      else void message.error(result.message)
    } catch (error) {
      void message.error(formatRequestError(error, formatMessage))
    } finally {
      setBusy(undefined)
    }
  }

  async function save({ name, base_url, api_key }: Values) {
    setBusy('save')
    try {
      await post('/provider/save', {
        id: provider?.id,
        name: name.trim(),
        base_url: base_url.trim(),
        api_key: api_key?.trim() || undefined
      })
      await onSave()
      return true
    } catch (error) {
      void message.error(formatRequestError(error, formatMessage))
      return false
    } finally {
      setBusy(undefined)
    }
  }

  return (
    <ModalForm<Values>
      name="save_provider"
      width={dialogWidth.form}
      form={form}
      open
      title={formatMessage({ id: provider ? 'provider.edit' : 'provider.create' })}
      initialValues={{ name: provider?.name, base_url: provider?.base_url }}
      onOpenChange={(open) => {
        if (!open) close()
      }}
      submitter={{
        searchConfig: { submitText: formatMessage({ id: 'common.save' }) },
        submitButtonProps: { disabled: busy === 'test' },
        render: (_, buttons) => [
          <Button
            key="test"
            loading={busy === 'test'}
            disabled={busy === 'save'}
            onClick={() => void testConnection()}
          >
            {formatMessage({ id: 'provider.testConnection' })}
          </Button>,
          ...buttons
        ]
      }}
      onFinish={save}
    >
      <ProFormText
        label={formatMessage({ id: 'provider.name' })}
        name="name"
        rules={[{ required: true, whitespace: true, message: required }]}
      />
      <ProFormText
        label={formatMessage({ id: 'provider.baseUrl' })}
        name="base_url"
        rules={[{ required: true, whitespace: true, message: required }]}
      />
      <ProFormText.Password
        label={formatMessage({ id: 'provider.apiKey' })}
        name="api_key"
        rules={[{ required: keyRequired, whitespace: keyRequired, message: required }]}
        placeholder={keyRequired ? undefined : formatMessage({ id: 'provider.keepKey' })}
        fieldProps={{ autoComplete: 'new-password' }}
      />
    </ModalForm>
  )
}

export default ProviderForm
