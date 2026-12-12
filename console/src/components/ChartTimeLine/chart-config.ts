import type { GlobalToken } from 'antd'
import type { StatusBucket } from '@/api/types'
import { chartColorTokens } from '@/semantics'
import { browserTimezone } from '@/utils/timezone'
import type { ChartOption } from '../EChart'
import { chartPalette } from '../EChart/theme'

export type ChartSeries = {
  name: string
  data: [string, number | null][]
  meaning?: string
  stack?: string
}

export const timelineLegend = {
  type: 'plain',
  top: 4,
  left: 0,
  right: 0,
  padding: 5,
  itemGap: 8,
  itemWidth: 25,
  itemHeight: 14
} as const

type TimeLineOptions = {
  series: ChartSeries[]
  token: GlobalToken
  bucket: StatusBucket
  locale: string
  timeZone?: string
  percent?: boolean
  stack?: boolean
  line?: boolean
  formatValue: (value: number) => string
}

// Pick, not Omit: ChartOption has an index signature, so Omit would turn every kept key into unknown.
type TimelineChartOption = Pick<ChartOption, 'animation' | 'grid' | 'legend' | 'tooltip'> & {
  xAxis: Exclude<NonNullable<ChartOption['xAxis']>, unknown[]> & { type: 'time' }
  yAxis: Exclude<NonNullable<ChartOption['yAxis']>, unknown[]> & { type: 'value' }
  series: (Pick<ChartSeries, 'name' | 'data'> & { itemStyle: { color: string } } & (
      | { type: 'line'; connectNulls: false; symbolSize: number }
      | { type: 'bar'; stack?: string }
    ))[]
}

export function getChartConfig({
  series,
  token,
  bucket,
  locale,
  timeZone = browserTimezone(),
  percent,
  stack,
  line,
  formatValue
}: TimeLineOptions): TimelineChartOption {
  const daily = bucket === 'day'
  const zone = daily ? 'UTC' : timeZone
  const axisDate = new Intl.DateTimeFormat(locale, {
    timeZone: zone,
    month: 'numeric',
    day: 'numeric',
    ...(daily ? {} : { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
  })
  // sv-SE writes YYYY-MM-DD HH:mm:ss.
  const tooltipDate = new Intl.DateTimeFormat('sv-SE', {
    timeZone: zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23'
  })
  const palette = chartPalette(token)
  let nextColor = 0

  return {
    animation: false,
    grid: { top: 48, left: 8, right: 12, bottom: 4, outerBoundsMode: 'same' },
    legend: timelineLegend,
    tooltip: {
      trigger: 'axis',
      renderMode: 'richText',
      confine: true,
      axisPointer: {
        type: percent || line ? 'line' : 'shadow',
        label: {
          formatter: ({ value }: { value: unknown }) =>
            tooltipDate.format(new Date(value as string | number))
        }
      },
      valueFormatter: (value: unknown) =>
        typeof value === 'number' && Number.isFinite(value) ? formatValue(value) : '–'
    },
    xAxis: {
      type: 'time',
      axisLabel: { hideOverlap: true, formatter: (value: number) => axisDate.format(value) }
    },
    yAxis: {
      type: 'value',
      min: 0,
      ...(percent ? { max: 1 } : { minInterval: 1 }),
      axisLabel: { formatter: (value: number) => formatValue(value) }
    },
    series: series.map(({ name, data, meaning, stack: seriesStack }) => {
      const color =
        meaning && Object.hasOwn(chartColorTokens, meaning)
          ? token[chartColorTokens[meaning as keyof typeof chartColorTokens]]
          : palette[nextColor++ % palette.length]
      const common = { name, data, itemStyle: { color } }
      const barStack = seriesStack ?? (stack ? 'total' : undefined)
      return percent || line
        ? { ...common, type: 'line', connectNulls: false, symbolSize: 5 }
        : { ...common, type: 'bar', ...(barStack && { stack: barStack }) }
    })
  }
}
