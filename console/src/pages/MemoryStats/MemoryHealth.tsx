import { Link, useIntl } from '@umijs/max'
import { Descriptions } from 'antd'
import type { Status } from '@/api/types'
import Section from '@/pages/Observe/Section'
import Trend, { points } from '@/pages/Observe/TimeTrend'

const MemoryHealth: React.FC<{ health: NonNullable<Status<'health'>['sections']['health']> }> = ({
  health
}) => {
  const { formatMessage, formatNumber } = useIntl()
  const value = (count: number | null) =>
    count === null ? formatMessage({ id: 'status.noData' }) : formatNumber(count)
  const activePages = formatMessage({ id: 'status.activePages' })

  return (
    <Section title={formatMessage({ id: 'status.health' })}>
      <Descriptions
        size="small"
        column={{ xs: 1, sm: 3 }}
        items={[
          ...(health.counts.untagged_pages > 0
            ? [
                {
                  key: 'tags',
                  label: formatMessage({ id: 'status.untagged' }),
                  children: value(health.counts.untagged_pages)
                }
              ]
            : []),
          {
            key: 'topics',
            label: formatMessage({ id: 'status.topics' }),
            children: <Link to="/tasks">{value(health.counts.pending_topics)}</Link>
          },
          {
            key: 'needs-review',
            children: (
              <Link to="/memory?review=1">
                {formatMessage(
                  { id: 'status.needsReview' },
                  { count: value(health.counts.needs_review) }
                )}
              </Link>
            )
          },
          {
            key: 'cold-pages',
            label: formatMessage({ id: 'status.coldPages' }),
            children: value(health.counts.cold_pages)
          }
        ]}
      />
      <Trend
        bucket={health.bucket}
        title={formatMessage({ id: 'status.pageHealth' })}
        data={points(health.series, [
          [activePages, (row) => row.active_pages],
          [formatMessage({ id: 'status.newPages' }), (row) => row.new_pages],
          [formatMessage({ id: 'status.qualityFeedback' }), (row) => row.quality_feedback],
          [formatMessage({ id: 'status.absorbedPages' }), (row) => row.absorbed_pages]
        ])}
        configure={(option) => ({
          ...option,
          yAxis: [option.yAxis, { ...option.yAxis, position: 'right', splitLine: { show: false } }],
          series: option.series.map((series) =>
            series.name === activePages
              ? {
                  name: series.name,
                  data: series.data,
                  itemStyle: series.itemStyle,
                  type: 'line',
                  yAxisIndex: 1,
                  connectNulls: false,
                  symbolSize: 5
                }
              : series
          )
        })}
      />
      <Trend
        bucket={health.bucket}
        percent
        title={formatMessage({ id: 'status.fragmentRatio' })}
        hint={formatMessage({ id: 'status.fragmentRatioHint' })}
        configure={(option) => ({ ...option, yAxis: { ...option.yAxis, max: undefined } })}
        data={points(health.series, [
          [formatMessage({ id: 'status.fragmentRatio' }), (row) => row.fragment_ratio]
        ])}
      />
    </Section>
  )
}

export default MemoryHealth
