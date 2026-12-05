import { Link, useIntl } from '@umijs/max'
import { Descriptions } from 'antd'
import type { StatusSections } from '@/api/types'
import Trend, { points } from '@/pages/Observe/TimeTrend'

const DraftStats: React.FC<{ drafts: StatusSections['drafts'] }> = ({ drafts }) => {
  const { formatMessage, formatNumber, locale } = useIntl()
  const value = (count: number | null) =>
    count === null ? formatMessage({ id: 'status.noData' }) : formatNumber(count)
  const sum = (pick: (row: (typeof drafts.series)[number]) => number | null) =>
    drafts.series.reduce((total, row) => total + (pick(row) ?? 0), 0)
  const rejected = sum((row) => row.rejected)
  const decided = rejected + sum((row) => row.approved) + sum((row) => row.merged)
  const oldest = drafts.counts.oldest_wait_minutes
  const duration =
    oldest === null
      ? formatMessage({ id: 'status.noData' })
      : new Intl.DurationFormat(locale, {
          style: 'long',
          minutesDisplay: oldest === 0 ? 'always' : 'auto'
        }).format({
          days: Math.floor(oldest / 1440),
          hours: Math.floor((oldest % 1440) / 60),
          minutes: oldest % 60
        })

  return (
    <>
      <Descriptions
        size="small"
        column={{ xs: 1, sm: 2, lg: 5 }}
        items={[
          {
            key: 'backlog',
            label: formatMessage({ id: 'status.backlog' }),
            children: value(drafts.counts.pending)
          },
          {
            key: 'queued',
            label: formatMessage({ id: 'draft.queued_human' }),
            children:
              drafts.counts.queued_human > 0 ? (
                <Link to="/drafts?state=queued_human">{value(drafts.counts.queued_human)}</Link>
              ) : (
                value(drafts.counts.queued_human)
              )
          },
          {
            key: 'oldest',
            label: formatMessage({ id: 'status.oldestWait' }),
            children: duration
          },
          {
            key: 'rejectRate',
            label: formatMessage({ id: 'status.rejectRate' }),
            children:
              decided === 0
                ? formatMessage({ id: 'status.noData' })
                : formatNumber(rejected / decided, { style: 'percent', maximumFractionDigits: 1 })
          }
        ]}
      />
      <Trend
        bucket={drafts.bucket}
        title={formatMessage({ id: 'status.draftFlow' })}
        zeroText={formatMessage({ id: 'status.noDraftFlow' })}
        data={points(drafts.series, [
          [formatMessage({ id: 'status.submitted' }), (row) => row.submitted, 'submitted'],
          [formatMessage({ id: 'draft.approved' }), (row) => row.approved, 'approved'],
          [formatMessage({ id: 'draft.rejected' }), (row) => row.rejected, 'rejected'],
          [formatMessage({ id: 'draft.merged' }), (row) => row.merged, 'merged']
        ])}
      />
    </>
  )
}

export default DraftStats
