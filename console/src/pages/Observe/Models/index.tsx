import { useIntl } from '@umijs/max'
import { Empty, Flex, Segmented } from 'antd'
import { useState } from 'react'
import type { StatusSections, TokenCounts } from '@/api/types'
import Dashboard from '../Dashboard'
import Section from '../Section'
import Trend, { groupedPoints } from '../TimeTrend'
import '../style.css'

type UsageDimension = 'by_model' | 'by_provider'

const UsageSection: React.FC<{ usage: StatusSections['usage'] }> = ({ usage }) => {
  const { formatMessage, formatNumber } = useIntl()
  const [tokenField, setTokenField] = useState<keyof TokenCounts>('input_tokens')
  const [dimension, setDimension] = useState<UsageDimension>('by_provider')
  const unknownCalls = usage.series.reduce((total, row) => total + (row.unknown_calls ?? 0), 0)
  const unknownNotice =
    unknownCalls > 0 &&
    formatMessage({ id: 'status.unknownCalls' }, { count: formatNumber(unknownCalls) })
  const hasData = usage.series.some(
    (row) =>
      Object.values(row.by_provider ?? {}).some((counts) =>
        Object.values(counts).some((value) => value !== null)
      ) ||
      Object.values(row.by_model ?? {}).some((counts) =>
        Object.values(counts).some((value) => value !== null)
      )
  )

  if (!hasData) {
    return (
      <Section title={formatMessage({ id: 'status.usage' })}>
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={formatMessage({ id: 'status.noModelUsage' })}
        />
        {unknownNotice}
      </Section>
    )
  }

  return (
    <Section title={formatMessage({ id: 'status.usage' })}>
      <Flex wrap="wrap" gap="small">
        <Segmented
          className="app-status-token-toggle"
          value={tokenField}
          onChange={setTokenField}
          options={[
            { value: 'input_tokens', label: formatMessage({ id: 'metrics.inputTokens' }) },
            { value: 'cached_input_tokens', label: formatMessage({ id: 'metrics.cachedTokens' }) },
            { value: 'output_tokens', label: formatMessage({ id: 'metrics.outputTokens' }) }
          ]}
        />
        <Segmented
          className="app-status-token-toggle"
          value={dimension}
          onChange={setDimension}
          options={[
            { value: 'by_model', label: formatMessage({ id: 'status.byModel' }) },
            { value: 'by_provider', label: formatMessage({ id: 'status.byProvider' }) }
          ]}
        />
      </Flex>
      <Trend
        stack
        bucket={usage.bucket}
        data={groupedPoints(usage.series, (row) => row[dimension], [[tokenField]])}
      />
      {unknownNotice}
      <Trend
        stack
        title={formatMessage({ id: 'status.modelCalls' })}
        bucket={usage.bucket}
        data={groupedPoints(usage.series, (row) => row[dimension], [
          ['succeeded', formatMessage({ id: 'status.succeededCalls' })],
          ['failed', formatMessage({ id: 'status.failedCalls' })]
        ])}
      />
      <Trend
        line
        title={formatMessage({ id: 'status.durationP95' })}
        bucket={usage.bucket}
        data={groupedPoints(usage.series, (row) => row[dimension], [['duration_p95_ms']])}
      />
    </Section>
  )
}

const Models: React.FC = () => {
  const { formatMessage } = useIntl()

  return (
    <Dashboard
      title={formatMessage({ id: 'menu.observe.models' })}
      sections={['usage']}
      logs="stream=job&type=model_call"
    >
      {({ usage }) => <UsageSection usage={usage} />}
    </Dashboard>
  )
}

export default Models
