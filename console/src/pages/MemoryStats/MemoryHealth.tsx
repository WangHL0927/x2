import { useIntl } from '@umijs/max'
import { Typography } from 'antd'
import type { Status } from '@/api/types'
import { points } from '@/pages/Observe/TimeTrend'
import type { TimeRange } from '@/utils/datetime-range'
import { axisRow, Summary, TrendRow } from './Rows'

const MemoryHealth: React.FC<{
  health: NonNullable<Status<'health'>['sections']['health']>
  selected?: TimeRange
  onBrush: (range: [number, number]) => void
  /** Shown between the summary and the charts. */
  children?: React.ReactNode
}> = ({ health, selected, onBrush, children }) => {
  const { formatMessage, formatNumber } = useIntl()
  const noData = formatMessage({ id: 'status.noData' })
  const value = (count: number | null | undefined) =>
    count === null || count === undefined ? noData : formatNumber(count)
  const latest = (pick: (row: (typeof health.series)[number]) => number | null) =>
    health.series.map(pick).findLast((count) => count !== null)
  const total = (pick: (row: (typeof health.series)[number]) => number | null) => {
    const counts = health.series.map(pick).filter((count): count is number => count !== null)
    return counts.length ? counts.reduce((sum, count) => sum + count, 0) : null
  }
  const latestActive = latest((row) => row.active_pages)
  const latestFragments = latest((row) => row.fragment_ratio)
  const added = total((row) => row.new_pages)
  const absorbed = total((row) => row.absorbed_pages)
  const qualityFeedback = total((row) => row.quality_feedback)
  const shared = { rows: health.series, bucket: health.bucket, selected, onBrush }
  const data = {
    active: points(health.series, [
      [formatMessage({ id: 'status.activePages' }), (row) => row.active_pages, 'stats.primary']
    ]),
    flow: points(health.series, [
      [formatMessage({ id: 'status.newPages' }), (row) => row.new_pages, 'stats.new'],
      [formatMessage({ id: 'status.absorbedPages' }), (row) => row.absorbed_pages, 'stats.absorbed']
    ]),
    quality: points(health.series, [
      [
        formatMessage({ id: 'status.qualityFeedback' }),
        (row) => row.quality_feedback,
        'stats.quality'
      ]
    ]),
    fragments: points(health.series, [
      [formatMessage({ id: 'status.fragmentRatio' }), (row) => row.fragment_ratio, 'stats.primary']
    ])
  }
  const axis = axisRow(
    [data.active, data.flow, data.quality, data.fragments].map((d) => ({ data: d }))
  )

  return (
    <>
      <h3 className="app-section-title">{formatMessage({ id: 'status.current' })}</h3>
      <Summary
        items={[
          {
            key: 'needs-review',
            title: formatMessage({ id: 'status.needsReviewPages' }),
            value: value(health.counts.needs_review),
            to: '/memory?review=1'
          },
          {
            key: 'topics',
            title: formatMessage({ id: 'status.topics' }),
            value: value(health.counts.pending_topics),
            to: '/tasks'
          },
          {
            key: 'cold-pages',
            title: formatMessage({ id: 'status.coldPages' }),
            value: value(health.counts.cold_pages),
            to: '/memory?cold=1'
          },
          ...(health.counts.untagged_pages > 0
            ? [
                {
                  key: 'tags',
                  title: formatMessage({ id: 'status.untagged' }),
                  value: value(health.counts.untagged_pages),
                  to: '/memory?untagged=1'
                }
              ]
            : [])
        ]}
      />
      <Typography.Text type="secondary">{formatMessage({ id: 'status.coldHint' })}</Typography.Text>
      {children}
      <TrendRow
        {...shared}
        line
        axisLabels={axis === 0}
        title={formatMessage({ id: 'status.activePages' })}
        hint={formatMessage({ id: 'status.latestActive' })}
        values={
          latestActive == null ? [] : [{ text: value(latestActive), meaning: 'stats.primary' }]
        }
        data={data.active}
      />
      <TrendRow
        {...shared}
        axisLabels={axis === 1}
        title={formatMessage({ id: 'status.newAndAbsorbed' })}
        values={
          added === null && absorbed === null
            ? []
            : [
                { text: added === null ? noData : `+${formatNumber(added)}`, meaning: 'stats.new' },
                {
                  text: absorbed === null ? noData : `−${formatNumber(absorbed)}`,
                  meaning: 'stats.absorbed'
                }
              ]
        }
        data={data.flow}
      />
      <TrendRow
        {...shared}
        axisLabels={axis === 2}
        title={formatMessage({ id: 'status.qualityFeedback' })}
        values={
          qualityFeedback === null
            ? []
            : [{ text: value(qualityFeedback), meaning: 'stats.quality' }]
        }
        data={data.quality}
      />
      <TrendRow
        {...shared}
        percent
        openMax
        axisLabels={axis === 3}
        title={formatMessage({ id: 'status.fragmentRatio' })}
        hint={formatMessage({ id: 'status.fragmentRatioHint' })}
        values={
          latestFragments == null
            ? []
            : [
                {
                  text: formatNumber(latestFragments, {
                    style: 'percent',
                    maximumFractionDigits: 1
                  }),
                  meaning: 'stats.primary'
                }
              ]
        }
        data={data.fragments}
      />
    </>
  )
}

export default MemoryHealth
