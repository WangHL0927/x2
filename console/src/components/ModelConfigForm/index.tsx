import { useQueryClient } from '@tanstack/react-query'
import { useIntl } from '@umijs/max'
import { Alert, App, Button, Flex, Form, Grid, Input, InputNumber, Select } from 'antd'
import { useState } from 'react'
import { post } from '@/api/client'
import type { ModelTestResult, Provider } from '@/api/models'
import type { EmbeddingConfig, ModelConfig } from '@/api/types'
import { formatRequestError } from '@/labels'

type FormConfig = ModelConfig & {
  min_similarity?: EmbeddingConfig['min_similarity']
  context_window?: number
  max_output_tokens?: number
}

type Props = {
  agentId?: string
  config?: { [K in keyof FormConfig]: FormConfig[K] | null }
  providers: Provider[]
}

const ModelConfigForm: React.FC<Props> = ({ agentId, config, providers }) => {
  const { formatMessage } = useIntl()
  const { message } = App.useApp()
  const client = useQueryClient()
  const [form] = Form.useForm<FormConfig>()
  const [busy, setBusy] = useState<'save' | 'test'>()
  const model = Form.useWatch('model', form)?.trim()
  const providerId = Form.useWatch('provider_id', form)
  const endpoint = providers.find(({ id }) => id === providerId)?.base_url
  const savedEndpoint = providers.find(({ id }) => id === config?.provider_id)?.base_url
  const reindex = !agentId && model && (model !== config?.model || endpoint !== savedEndpoint)
  const required = formatMessage({ id: 'common.required' })
  const narrow = Grid.useBreakpoint().sm === false
  const options = providers.map(({ id, name }) => ({ value: id, label: name }))

  async function run(
    action: 'save' | 'test',
    {
      provider_id,
      model,
      timeout_ms,
      context_window,
      max_output_tokens,
      min_similarity
    }: FormConfig
  ) {
    setBusy(action)
    try {
      const body = { provider_id, model: model.trim(), timeout_ms }
      if (action === 'test') {
        const { result } = await post<ModelTestResult>(
          agentId ? '/agent/model/test' : '/embedding/test',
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
        else await post('/embedding/save', { ...body, min_similarity: min_similarity ?? null })
        void message.success(formatMessage({ id: 'common.saved' }))
        await Promise.all(
          [agentId ? 'agents' : 'embedding-config', 'status'].map((key) =>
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

  return (
    <Form<FormConfig>
      form={form}
      name="model_configuration"
      layout="vertical"
      initialValues={config}
      onFinish={(values) => void run('save', values)}
    >
      <Flex vertical={narrow} wrap="wrap" gap="small" align={narrow ? 'stretch' : 'end'}>
        <Form.Item
          name="provider_id"
          label={formatMessage({ id: 'provider.section' })}
          rules={[{ required: true, message: required }]}
        >
          <Select
            options={options}
            className={narrow ? undefined : 'app-select-wide'}
            disabled={Boolean(busy)}
          />
        </Form.Item>
        <Form.Item
          name="model"
          label={formatMessage({ id: 'agent.model' })}
          rules={[{ required: true, whitespace: true, message: required }]}
        >
          <Input
            maxLength={255}
            className={narrow ? undefined : 'app-select-wide'}
            disabled={Boolean(busy)}
          />
        </Form.Item>
        <Form.Item
          name="timeout_ms"
          label={formatMessage({ id: 'provider.timeout' })}
          rules={[{ required: true, message: required }]}
        >
          <InputNumber min={1} max={2_147_483_647} precision={0} disabled={Boolean(busy)} />
        </Form.Item>
        {!agentId && (
          <Form.Item
            name="min_similarity"
            label={formatMessage({ id: 'provider.minSimilarity' })}
            tooltip={formatMessage({ id: 'provider.minSimilarityHelp' })}
          >
            <InputNumber min={0} max={0.99} step={0.01} disabled={Boolean(busy)} />
          </Form.Item>
        )}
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
              disabled={busy === 'save'}
            >
              {formatMessage({ id: 'provider.test' })}
            </Button>
            <Button
              type="primary"
              htmlType="submit"
              loading={busy === 'save'}
              disabled={busy === 'test'}
            >
              {formatMessage({ id: 'common.save' })}
            </Button>
          </Flex>
        </Form.Item>
      </Flex>
      {reindex && (
        <Alert type="warning" showIcon title={formatMessage({ id: 'provider.reindex' })} />
      )}
    </Form>
  )
}

export default ModelConfigForm
