import { useQueryClient } from '@tanstack/react-query'
import { useIntl } from '@umijs/max'
import { Alert, App, Button, Flex, Form, Input, InputNumber, Select } from 'antd'
import { useState } from 'react'
import { post } from '@/api/client'
import type { ModelConfig, ModelTestResult, Provider } from '@/api/models'
import { formatRequestError } from '@/labels'

type FormConfig = ModelConfig & { context_window?: number; max_output_tokens?: number }

type Props = {
  agentId?: string
  rerank?: boolean
  config?: { [K in keyof FormConfig]: FormConfig[K] | null }
  providers: Provider[]
}

const ModelConfigForm: React.FC<Props> = ({ agentId, rerank, config, providers }) => {
  const { formatMessage } = useIntl()
  const { message } = App.useApp()
  const client = useQueryClient()
  const [form] = Form.useForm<FormConfig>()
  const [busy, setBusy] = useState<'save' | 'test' | 'clear'>()
  const model = Form.useWatch('model', form)?.trim()
  const providerId = Form.useWatch('provider_id', form)
  const endpoint = providers.find(({ id }) => id === providerId)?.base_url
  const savedEndpoint = providers.find(({ id }) => id === config?.provider_id)?.base_url
  const reindex =
    !agentId && !rerank && model && (model !== config?.model || endpoint !== savedEndpoint)
  const required = formatMessage({ id: 'common.required' })
  const options = providers.map(({ id, name }) => ({ value: id, label: name }))
  const base = rerank ? '/rerank' : '/embedding'
  const configKey = rerank ? 'rerank-config' : 'embedding-config'

  async function run(
    action: 'save' | 'test',
    { provider_id, model, timeout_ms, context_window, max_output_tokens }: FormConfig
  ) {
    setBusy(action)
    try {
      const body = { provider_id, model: model.trim(), timeout_ms }
      if (action === 'test') {
        const { result } = await post<ModelTestResult>(
          agentId ? '/agent/model/test' : `${base}/test`,
          agentId ? { ...body, id: agentId } : body
        )
        if (result.ok) void message.success(formatMessage({ id: 'provider.testSucceeded' }))
        else void message.error(result.message)
      } else {
        if (agentId)
          await post('/agent/model/save', {
            ...body,
            id: agentId,
            context_window,
            max_output_tokens
          })
        else await post(`${base}/save`, body)
        void message.success(formatMessage({ id: 'common.saved' }))
        await Promise.all(
          [agentId ? 'agents' : configKey, 'status'].map((key) =>
            client.invalidateQueries({ queryKey: [key] })
          )
        )
      }
    } catch (error) {
      void message.error(formatRequestError(error, formatMessage))
    } finally {
      setBusy(undefined)
    }
  }

  async function test() {
    const values = await form
      .validateFields(['provider_id', 'model', 'timeout_ms'])
      .catch(() => null)
    if (values) await run('test', values)
  }

  async function clear() {
    setBusy('clear')
    try {
      await post('/rerank/clear', {})
      void message.success(formatMessage({ id: 'common.saved' }))
      await client.invalidateQueries({ queryKey: ['rerank-config'] })
    } catch (error) {
      void message.error(formatRequestError(error, formatMessage))
    } finally {
      setBusy(undefined)
    }
  }

  return (
    <Form<FormConfig>
      form={form}
      name={rerank ? 'rerank_configuration' : 'model_configuration'}
      layout="vertical"
      initialValues={config}
      onFinish={(values) => void run('save', values)}
    >
      <Flex wrap="wrap" gap="small" align="end">
        <Form.Item
          name="provider_id"
          label={formatMessage({ id: 'provider.section' })}
          rules={[{ required: true, message: required }]}
        >
          <Select options={options} className="app-select-wide" disabled={Boolean(busy)} />
        </Form.Item>
        <Form.Item
          name="model"
          label={formatMessage({ id: 'agent.model' })}
          rules={[{ required: true, whitespace: true, message: required }]}
        >
          <Input maxLength={255} className="app-select-wide" disabled={Boolean(busy)} />
        </Form.Item>
        <Form.Item
          name="timeout_ms"
          label={formatMessage({ id: 'provider.timeout' })}
          rules={[{ required: true, message: required }]}
        >
          <InputNumber min={1} max={2_147_483_647} precision={0} disabled={Boolean(busy)} />
        </Form.Item>
        {agentId && (
          <>
            <Form.Item
              name="context_window"
              label={formatMessage({ id: 'agent.contextWindow' })}
              rules={[
                { required: true, message: required },
                {
                  type: 'integer',
                  min: 1,
                  max: 2_147_483_647,
                  message: formatMessage({ id: 'agent.tokenInteger' })
                }
              ]}
            >
              <InputNumber min={1} max={2_147_483_647} precision={0} disabled={Boolean(busy)} />
            </Form.Item>
            <Form.Item
              name="max_output_tokens"
              label={formatMessage({ id: 'agent.maxOutputTokens' })}
              dependencies={['context_window']}
              rules={[
                { required: true, message: required },
                {
                  type: 'integer',
                  min: 1,
                  max: 2_147_483_647,
                  message: formatMessage({ id: 'agent.tokenInteger' })
                },
                ({ getFieldValue }) => ({
                  validator(_, output: number | null) {
                    const window = getFieldValue('context_window')
                    return window && output && window - Math.ceil(window / 5) - output <= 0
                      ? Promise.reject(new Error(formatMessage({ id: 'agent.inputBudget' })))
                      : Promise.resolve()
                  }
                })
              ]}
            >
              <InputNumber min={1} max={2_147_483_647} precision={0} disabled={Boolean(busy)} />
            </Form.Item>
          </>
        )}
        <Form.Item>
          <Flex gap="small">
            <Button
              onClick={() => void test()}
              loading={busy === 'test'}
              disabled={busy === 'save' || busy === 'clear'}
            >
              {formatMessage({ id: 'provider.test' })}
            </Button>
            <Button
              type="primary"
              htmlType="submit"
              loading={busy === 'save'}
              disabled={busy === 'test' || busy === 'clear'}
            >
              {formatMessage({ id: 'common.save' })}
            </Button>
            {rerank && config && (
              <Button
                onClick={() => void clear()}
                loading={busy === 'clear'}
                disabled={busy === 'test' || busy === 'save'}
              >
                {formatMessage({ id: 'provider.rerankDisable' })}
              </Button>
            )}
          </Flex>
        </Form.Item>
      </Flex>
      {reindex && (
        <Alert type="warning" showIcon title={formatMessage({ id: 'provider.reindex' })} />
      )}
      {rerank && formatMessage({ id: 'provider.rerankBase' })}
    </Form>
  )
}

export default ModelConfigForm
