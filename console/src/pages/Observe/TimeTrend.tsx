import { QuestionCircleOutlined } from '@ant-design/icons'
import { useIntl } from '@umijs/max'
import { Flex, Tooltip, Typography } from 'antd'
import type { StatusBucket } from '@/api/types'
import { type ChartSeries, getChartConfig } from '@/components/ChartTimeLine/chart-config'
import EChart, { type ChartOption } from '@/components/EChart'
import { chartTokens } from '@/components/EChart/theme'
import { useTheme } from '@/theme'
import { browserTimezone } from '@/utils/timezone'

type Point = { t: string; label: string; value: number | null; meaning?: string; stack?: string }
type Props = {
  title?: string
  hint?: string
  data: Point[]
  bucket: StatusBucket
  percent?: boolean
  stack?: boolean
  line?: boolean
  zeroText?: string
  configure?: (option: ReturnType<typeof getChartConfig>) => ChartOption
  group?: string
  onBrush?: (range: [number, number]) => void
}

export function points<T extends { t: string }>(
  rows: T[],
  series: [string, (row: T) => number | null, string?, string?][]
) {
  return rows.flatMap((row) =>
    series.map(([label, value, meaning, stack]) => ({
      t: row.t,
      label,
      value: value(row),
      meaning,
      stack
    }))
  )
}

export function groupedPoints<
  T extends { t: string },
  Counts extends Record<string, number | null>
>(
  rows: T[],
  group: (row: T) => Record<string, Counts> | null,
  fields: [keyof Counts, string?, ((counts: Counts) => number | null)?][],
  {
    label = (name) => name,
    meaningByGroup = false,
    stackByGroup = false
  }: { label?: (name: string) => string; meaningByGroup?: boolean; stackByGroup?: boolean } = {}
) {
  const keys = [...new Set(rows.flatMap((row) => Object.keys(group(row) ?? {})))].sort()
  return points(
    rows,
    keys.flatMap((key) =>
      fields.map(([field, suffix, pick]) => [
        suffix ? `${label(key)} · ${suffix}` : label(key),
        (row) => {
          const counts = group(row)?.[key]
          return counts ? (pick ? pick(counts) : counts[field]) : null
        },
        field === 'failed' ? 'failed' : meaningByGroup ? key : undefined,
        stackByGroup ? key : undefined
      ])
    )
  )
}

/** Whether a trend draws its chart; otherwise it shows a no-data or zero-activity note. */
export const plotted = (data: { value: number | null }[], zeroText?: string) =>
  data.some(({ value }) => value !== null) &&
  !(zeroText && data.every(({ value }) => value === null || value === 0))

const TimeTrend: React.FC<Props> = ({
  title,
  hint,
  data,
  bucket,
  percent,
  stack,
  line,
  zeroText,
  configure,
  group,
  onBrush
}) => {
  const { formatMessage, formatNumber, locale } = useIntl()
  const { mode } = useTheme()
  const missing = formatMessage({ id: 'status.noData' })
  const formatValue = (value: number) =>
    formatNumber(value, percent ? { style: 'percent', maximumFractionDigits: 1 } : undefined)
  const timeZone = browserTimezone()
  const series: ChartSeries[] = Array.from(
    Map.groupBy(data, ({ label }) => label),
    ([name, points]) => ({
      name,
      meaning: points[0].meaning,
      stack: points[0].stack,
      data: points.map(({ t, value }) => [t, value])
    })
  )
  const unknown = series
    .filter(({ data }) => data.every(([, value]) => value === null))
    .map(({ name }) => name)
  const hasData = series.length > unknown.length
  const emptyText = !hasData ? missing : plotted(data, zeroText) ? undefined : zeroText
  const option = getChartConfig({
    series,
    token: chartTokens[mode],
    bucket,
    locale,
    timeZone,
    percent,
    stack,
    line,
    formatValue
  })

  return (
    <figure className="app-status-figure">
      {title && (
        <figcaption>
          <Flex align="center" gap="small">
            <h3 className="app-section-title">{title}</h3>
            {hint && (
              <Tooltip title={hint}>
                <QuestionCircleOutlined aria-label={hint} />
              </Tooltip>
            )}
          </Flex>
        </figcaption>
      )}
      {emptyText ? (
        <Typography.Text type="secondary">{emptyText}</Typography.Text>
      ) : (
        <>
          <EChart option={configure ? configure(option) : option} group={group} onBrush={onBrush} />
          {unknown.length > 0 && (
            <Typography.Text type="secondary">
              {formatMessage(
                { id: 'status.seriesMissing' },
                { names: unknown.join(formatMessage({ id: 'common.listSeparator' })) }
              )}
            </Typography.Text>
          )}
        </>
      )}
    </figure>
  )
}

export default TimeTrend
