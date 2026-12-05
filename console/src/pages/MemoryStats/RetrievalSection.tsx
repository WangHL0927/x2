import { QuestionCircleOutlined } from '@ant-design/icons'
import { useIntl } from '@umijs/max'
import { Descriptions, Flex, Tooltip } from 'antd'
import type { Status } from '@/api/types'
import Section from '@/pages/Observe/Section'
import Trend, { points } from '@/pages/Observe/TimeTrend'

const RetrievalSection: React.FC<{
  retrieval: NonNullable<Status<'retrieval'>['sections']['retrieval']>
}> = ({ retrieval }) => {
  const { formatMessage, formatNumber } = useIntl()
  const { useful_feedback: useful, irrelevant_feedback: irrelevant } = retrieval.counts
  const total = useful + irrelevant
  const hint = formatMessage({ id: 'status.retrievalUsefulnessHint' })
  return (
    <Section title={formatMessage({ id: 'status.retrieval' })}>
      <Descriptions
        size="small"
        column={1}
        items={[
          {
            key: 'usefulness',
            label: (
              <Flex align="center" gap="small">
                {formatMessage({ id: 'status.retrievalUsefulness' })}
                <Tooltip title={hint}>
                  <QuestionCircleOutlined aria-label={hint} />
                </Tooltip>
              </Flex>
            ),
            children:
              total === 0
                ? formatMessage({ id: 'status.noData' })
                : formatMessage(
                    { id: 'status.retrievalUsefulnessValue' },
                    {
                      rate: formatNumber(useful / total, {
                        style: 'percent',
                        maximumFractionDigits: 1
                      }),
                      useful: formatNumber(useful),
                      irrelevant: formatNumber(irrelevant)
                    }
                  )
          }
        ]}
      />
      <Trend
        bucket={retrieval.bucket}
        title={formatMessage({ id: 'status.queryActivity' })}
        zeroText={formatMessage({ id: 'status.noQueryActivity' })}
        data={points(retrieval.series, [
          [formatMessage({ id: 'status.queries' }), (row) => row.queries],
          [formatMessage({ id: 'feedback.helpful' }), (row) => row.helpful],
          [formatMessage({ id: 'feedback.irrelevant' }), (row) => row.irrelevant]
        ])}
      />
      <Trend
        bucket={retrieval.bucket}
        percent
        title={formatMessage({ id: 'status.queryRates' })}
        data={points(retrieval.series, [
          [formatMessage({ id: 'status.zeroHitRate' }), (row) => row.zero_hit_rate],
          [formatMessage({ id: 'status.degradedRate' }), (row) => row.degraded_rate]
        ])}
      />
      <Trend
        bucket={retrieval.bucket}
        line
        title={formatMessage({ id: 'status.queryLatency' })}
        data={points(retrieval.series, [
          [formatMessage({ id: 'status.latencyP50' }), (row) => row.latency_p50_ms],
          [formatMessage({ id: 'status.latencyP95' }), (row) => row.latency_p95_ms]
        ])}
      />
    </Section>
  )
}

export default RetrievalSection
