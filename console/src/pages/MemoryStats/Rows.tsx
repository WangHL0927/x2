import { QuestionCircleOutlined } from '@ant-design/icons'
import { Link } from '@umijs/max'
import { Badge, Flex, Tooltip, Typography, theme } from 'antd'
import Trend, { plotted } from '@/pages/Observe/TimeTrend'
import { chartColorTokens } from '@/semantics'
import type { TimeRange } from '@/utils/datetime-range'
import { rowChart } from './timeline'

export type SummaryItem = {
  key: string
  title: string
  hint?: string
  value: string
  to?: string
}

/** Headline metrics above the trend rows. */
export const Summary: React.FC<{ items: SummaryItem[] }> = ({ items }) => (
  <div className="app-stats-summary">
    {items.map(({ key, title, hint, value, to }) => {
      const content = (
        <Flex key={key} vertical justify="space-between" className="h-full" gap={2}>
          <Flex align="center" gap="small">
            <Typography.Text type="secondary">{title}</Typography.Text>
            {hint && (
              <Tooltip title={hint}>
                <QuestionCircleOutlined aria-label={hint} />
              </Tooltip>
            )}
          </Flex>
          <span className="app-stats-number">{value}</span>
        </Flex>
      )
      return to ? (
        <Link key={key} to={to}>
          {content}
        </Link>
      ) : (
        <div key={key}>{content}</div>
      )
    })}
  </div>
)

export type RowValue = { text: string; meaning: keyof typeof chartColorTokens }

/** The bottom row that draws a chart carries the time axis labels for its tab. */
export const axisRow = (rows: { data: { value: number | null }[]; zeroText?: string }[]) =>
  rows.findLastIndex(({ data, zeroText }) => plotted(data, zeroText))

type TrendProps = React.ComponentProps<typeof Trend>

/** One chart row on the shared time axis of its tab: its name and figure on the left. */
export const TrendRow: React.FC<
  Omit<TrendProps, 'title' | 'hint' | 'configure' | 'group' | 'onBrush'> & {
    title: string
    hint?: string
    values: RowValue[]
    /** The values name the series instead of measuring them. */
    legend?: boolean
    rows: { t: string }[]
    selected?: TimeRange
    onBrush: (range: [number, number]) => void
    axisLabels?: boolean
    openMax?: boolean
  }
> = ({ title, hint, values, legend, rows, selected, onBrush, axisLabels, openMax, ...trend }) => {
  const { token } = theme.useToken()
  const color = (meaning: RowValue['meaning']) => token[chartColorTokens[meaning]]
  return (
    <section className="app-stats-row">
      <div>
        <Flex align="center" gap="small">
          <h3 className="app-section-title">{title}</h3>
          {hint && (
            <Tooltip title={hint}>
              <QuestionCircleOutlined aria-label={hint} />
            </Tooltip>
          )}
        </Flex>
        {values.length === 1 && !legend ? (
          <div className="app-stats-number" style={{ color: color(values[0].meaning) }}>
            {values[0].text}
          </div>
        ) : (
          values.length > 0 && (
            <Flex wrap="wrap" gap="small" style={{ columnGap: token.margin }}>
              {values.map(({ text, meaning }) => (
                <Badge
                  key={meaning}
                  color={color(meaning)}
                  text={legend ? text : <span className="app-stats-number-sm">{text}</span>}
                />
              ))}
            </Flex>
          )
        )}
      </div>
      <Trend
        {...trend}
        group="memory-stats"
        onBrush={onBrush}
        configure={(option) =>
          rowChart(option, {
            series: rows,
            bucket: trend.bucket,
            selected,
            color: token.colorPrimaryBg,
            axisLabels,
            openMax
          })
        }
      />
    </section>
  )
}
