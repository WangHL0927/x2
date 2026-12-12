import type { StatusBucket } from '@/api/types'
import type { getChartConfig } from '@/components/ChartTimeLine/chart-config'
import type { ChartOption } from '@/components/EChart'
import type { TimeRange } from '@/utils/datetime-range'

const bucketMs: Record<StatusBucket, number> = { hour: 3_600_000, day: 86_400_000 }

/** A drag on a bucketed chart, widened to whole buckets and kept inside the page range. */
export function pickBuckets(
  series: { t: string }[],
  bucket: StatusBucket,
  [start, end]: [number, number],
  range: TimeRange
): TimeRange | undefined {
  const size = bucketMs[bucket]
  // Each bar is drawn centred on its bucket start.
  const picked = series
    .map(({ t }) => Date.parse(t))
    .filter((t) => t + size / 2 > Math.min(start, end) && t - size / 2 < Math.max(start, end))
  if (!picked.length) return undefined
  const from = Math.max(Math.min(...picked), range.from.getTime())
  const to = Math.min(Math.max(...picked) + size, range.to.getTime())
  return from < to ? { from: new Date(from), to: new Date(to) } : undefined
}

type Row = {
  series: { t: string }[]
  bucket: StatusBucket
  selected?: TimeRange
  color: string
  /** Only the bottom row that draws a chart labels the shared time axis. */
  axisLabels?: boolean
  /** Lets a small share fill the chart instead of stopping the axis at 100 %. */
  openMax?: boolean
}

/**
 * Stacked rows share one plot width and one time extent, so the same instant sits
 * at the same x in every row and the tooltips can follow each other.
 */
export function rowChart(
  option: ReturnType<typeof getChartConfig>,
  { series, bucket, selected, color, axisLabels, openMax }: Row
): ChartOption {
  const size = bucketMs[bucket]
  const times = series.map(({ t }) => Date.parse(t))
  const [first, ...rest] = option.series
  const { xAxis } = option
  // The request is clipped to the page range, but the mark covers every bucket it touches.
  const touched = selected
    ? times.filter((t) => t + size > selected.from.getTime() && t < selected.to.getTime())
    : []
  // Always set, so clearing the selection also removes the mark from the chart.
  const markArea = {
    silent: true,
    itemStyle: { color },
    data: (touched.length
      ? [[{ xAxis: Math.min(...touched) - size / 2 }, { xAxis: Math.max(...touched) + size / 2 }]]
      : []) as [{ xAxis: number }, { xAxis: number }][]
  }
  return {
    ...option,
    legend: undefined,
    grid: { left: 56, right: 16, top: 8, bottom: axisLabels ? 24 : 4, outerBoundsMode: 'none' },
    xAxis: {
      ...xAxis,
      min: Math.min(...times) - size / 2,
      max: Math.max(...times) + size / 2,
      // Bars centre on their bucket inside the half-bucket padding above; ECharts' own
      // padding for bars would widen this axis and shift it against the line rows.
      containShape: false,
      axisLabel: { ...xAxis.axisLabel, show: Boolean(axisLabels) }
    },
    yAxis: openMax ? { ...option.yAxis, max: undefined } : option.yAxis,
    series: first ? [{ ...first, markArea }, ...rest] : []
  }
}
