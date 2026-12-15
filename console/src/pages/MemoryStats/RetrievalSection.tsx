import { useIntl } from '@umijs/max'
import { Typography } from 'antd'
import type { Status } from '@/api/types'
import { points } from '@/pages/Observe/TimeTrend'
import type { TimeRange } from '@/utils/datetime-range'
import { axisRow, Summary, TrendRow } from './Rows'

type Retrieval = NonNullable<Status<'retrieval'>['sections']['retrieval']>

const RetrievalSection: React.FC<{
  retrieval: Retrieval
  selected?: TimeRange
  onBrush: (range: [number, number]) => void
  /** Shown between the summary and the charts. */
  children?: React.ReactNode
}> = ({ retrieval, selected, onBrush, children }) => {
  const { formatMessage, formatNumber } = useIntl()
  const { useful_feedback: useful, irrelevant_feedback: irrelevant } = retrieval.counts
  const feedback = useful + irrelevant
  const covered = retrieval.series.filter((row) => row.queries !== null)
  const noData = formatMessage({ id: 'status.noData' })
  const percent = (share: number) =>
    formatNumber(share, { style: 'percent', maximumFractionDigits: 1 })
  const queries = covered.length
    ? formatNumber(covered.reduce((total, row) => total + (row.queries ?? 0), 0))
    : noData
  const shared = { rows: retrieval.series, bucket: retrieval.bucket, selected, onBrush }
  const zeroText = formatMessage({ id: 'status.noQueryActivity' })
  const data = {
    queries: points(retrieval.series, [
      [formatMessage({ id: 'status.queries' }), (row) => row.queries, 'stats.primary']
    ]),
    rates: points(retrieval.series, [
      [formatMessage({ id: 'status.zeroHitRate' }), (row) => row.zero_hit_rate, 'stats.primary'],
      [formatMessage({ id: 'status.degradedRate' }), (row) => row.degraded_rate, 'stats.degraded']
    ]),
    latency: points(retrieval.series, [
      [formatMessage({ id: 'status.latencyP50' }), (row) => row.latency_p50_ms, 'stats.p50'],
      [formatMessage({ id: 'status.latencyP95' }), (row) => row.latency_p95_ms, 'stats.p95']
    ])
  }
  const axis = axisRow([
    { data: data.queries, zeroText },
    { data: data.rates },
    { data: data.latency }
  ])

  return (
    <>
      <Summary
        items={[
          { key: 'queries', title: formatMessage({ id: 'status.queries' }), value: queries },
          {
            key: 'helpful',
            title: formatMessage({ id: 'status.ratingSample' }),
            value: feedback ? `${formatNumber(useful)}/${formatNumber(feedback)}` : '—'
          },
          {
            key: 'irrelevant',
            title: formatMessage({ id: 'feedback.irrelevant' }),
            value: formatNumber(irrelevant)
          },
          {
            key: 'usefulness',
            title: formatMessage({ id: 'status.retrievalUsefulness' }),
            hint: formatMessage({ id: 'status.retrievalUsefulnessHint' }),
            value:
              feedback === 0
                ? formatMessage({ id: 'status.noRatings' })
                : percent(useful / feedback)
          }
        ]}
      />
      <Typography.Text type="secondary">
        {formatMessage({ id: 'status.searchScope' })}
      </Typography.Text>
      {children}
      <TrendRow
        {...shared}
        axisLabels={axis === 0}
        title={formatMessage({ id: 'status.queries' })}
        values={[]}
        zeroText={zeroText}
        data={data.queries}
      />
      <TrendRow
        {...shared}
        percent
        openMax
        legend
        axisLabels={axis === 1}
        title={formatMessage({ id: 'status.queryRates' })}
        values={[
          { text: formatMessage({ id: 'status.zeroHitRate' }), meaning: 'stats.primary' },
          { text: formatMessage({ id: 'status.degradedRate' }), meaning: 'stats.degraded' }
        ]}
        data={data.rates}
      />
      <TrendRow
        {...shared}
        line
        legend
        axisLabels={axis === 2}
        title={formatMessage({ id: 'status.queryLatency' })}
        values={[
          { text: formatMessage({ id: 'status.latencyP50' }), meaning: 'stats.p50' },
          { text: formatMessage({ id: 'status.latencyP95' }), meaning: 'stats.p95' }
        ]}
        data={data.latency}
      />
    </>
  )
}

export default RetrievalSection
