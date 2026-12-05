import dayjs from 'dayjs'
import customParseFormat from 'dayjs/plugin/customParseFormat'

dayjs.extend(customParseFormat)

export type TimeRange = { from: Date; to: Date }
// The status API caps a range at 366 days, so presets stop at one year.
const quickStarts = {
  '5m': [5, 'minute'],
  '15m': [15, 'minute'],
  '30m': [30, 'minute'],
  '1h': [1, 'hour'],
  '3h': [3, 'hour'],
  '6h': [6, 'hour'],
  '12h': [12, 'hour'],
  '24h': [24, 'hour'],
  '2d': [2, 'day'],
  '7d': [7, 'day'],
  '30d': [30, 'day'],
  '60d': [60, 'day'],
  '90d': [90, 'day'],
  '6M': [6, 'month'],
  '1y': [1, 'year'],
  today: [0, 'day']
} as const satisfies Record<string, readonly [number, dayjs.ManipulateType]>

export type QuickRange = keyof typeof quickStarts
export type DateTimeRangeSelection = { range: TimeRange; preset: QuickRange | null }

export const QUICK_RANGES = Object.keys(quickStarts) as QuickRange[]
export const DEFAULT_QUICK_RANGE: QuickRange = '2d'
export const MAX_RANGE_SPAN = 366 * 24 * 3_600_000

function quickStart(preset: QuickRange, now: Date): Date {
  if (preset === 'today') return dayjs(now).startOf('day').toDate()
  const [amount, unit] = quickStarts[preset]
  // Minute to day presets are elapsed time; months and years follow the calendar.
  if (unit === 'month' || unit === 'year') return dayjs(now).subtract(amount, unit).toDate()
  const ms = { minute: 60_000, hour: 3_600_000, day: 86_400_000 }[unit]
  return new Date(now.getTime() - amount * ms)
}
export const ABSOLUTE_TIME_FORMAT = 'YYYY-MM-DD HH:mm:ss'

export function isQuickRange(value: string | null): value is QuickRange {
  return value !== null && Object.hasOwn(quickStarts, value)
}

export function buildDateTimeRangeSelection(
  preset: QuickRange,
  now = new Date()
): DateTimeRangeSelection {
  return { preset, range: { from: quickStart(preset, now), to: now } }
}

export function parseAbsoluteTime(input: string): Date | null {
  const time = dayjs(input.trim(), ABSOLUTE_TIME_FORMAT, true)
  return time.isValid() ? time.toDate() : null
}

export function formatTimeRange(date: Date): string {
  return dayjs(date).format(ABSOLUTE_TIME_FORMAT)
}

export function rangeSpan({ from, to }: TimeRange): number {
  return to.getTime() - from.getTime()
}

export function readRangeSelection(
  search: string,
  defaultPreset = DEFAULT_QUICK_RANGE
): DateTimeRangeSelection {
  const params = new URLSearchParams(search)
  const from = params.get('from')
  const to = params.get('to')
  const quick = params.get('range')
  const preset = isQuickRange(quick) ? quick : null
  // Dashboard links use ISO timestamps with a zone, even though the fields show local time.
  if (from && to && /(?:Z|[+-]\d{2}:\d{2})$/.test(from) && /(?:Z|[+-]\d{2}:\d{2})$/.test(to)) {
    const range = { from: new Date(from), to: new Date(to) }
    const span = rangeSpan(range)
    if (span > 0 && span <= MAX_RANGE_SPAN) {
      const matchesPreset =
        preset && quickStart(preset, range.to).getTime() === range.from.getTime()
      return { range, preset: matchesPreset ? preset : null }
    }
  }
  return buildDateTimeRangeSelection(preset ?? defaultPreset)
}

export function writeRangeSelection(
  search: string,
  { range, preset }: DateTimeRangeSelection
): string {
  const params = new URLSearchParams(search)
  params.set('from', range.from.toISOString())
  params.set('to', range.to.toISOString())
  if (preset) params.set('range', preset)
  else params.delete('range')
  return `?${params}`
}
