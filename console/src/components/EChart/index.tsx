import { theme } from 'antd'
import { BarChart, type BarSeriesOption, LineChart, type LineSeriesOption } from 'echarts/charts'
import {
  BrushComponent,
  type BrushComponentOption,
  GridComponent,
  type GridComponentOption,
  LegendComponent,
  type LegendComponentOption,
  MarkAreaComponent,
  type MarkAreaComponentOption,
  TooltipComponent,
  type TooltipComponentOption
} from 'echarts/components'
import { type ComposeOption, connect, type ECharts, graphic, init, use } from 'echarts/core'
import { CanvasRenderer } from 'echarts/renderers'
import { useEffect, useRef, useState } from 'react'
import { timelineLegend } from '@/components/ChartTimeLine/chart-config'
import { useTheme } from '@/theme'
import { chartTheme } from './theme'
import './style.css'

use([
  BarChart,
  LineChart,
  BrushComponent,
  GridComponent,
  LegendComponent,
  MarkAreaComponent,
  TooltipComponent,
  CanvasRenderer
])

export type ChartOption = ComposeOption<
  | BarSeriesOption
  | LineSeriesOption
  | BrushComponentOption
  | GridComponentOption
  | LegendComponentOption
  | MarkAreaComponentOption
  | TooltipComponentOption
>

type Props = {
  option: ChartOption
  /** Charts in the same group show their tooltips together. */
  group?: string
  /** Lets the user drag across the x axis and reports the chosen axis values. */
  onBrush?: (range: [number, number]) => void
}

const brushCursor = {
  type: 'takeGlobalCursor',
  key: 'brush',
  brushOption: { brushType: 'lineX', brushMode: 'single' }
}

// connect() hands one drag's brushEnd to every chart in the group within the same task,
// so only the first chart to hear of a range reports it.
const reported = new Set<string>()

const EChart: React.FC<Props> = ({ option, group, onBrush }) => {
  const element = useRef<HTMLDivElement>(null)
  const chart = useRef<ECharts>(null)
  const [width, setWidth] = useState(0)
  const { token } = theme.useToken()
  const { mode } = useTheme()
  const initialTheme = useRef(chartTheme(mode))
  const activeTheme = useRef(initialTheme.current)
  const brushed = useRef(onBrush)
  const brushable = Boolean(onBrush)

  useEffect(() => {
    brushed.current = onBrush
  }, [onBrush])

  useEffect(() => {
    if (!element.current) return
    const instance = init(element.current, initialTheme.current, { locale: 'ZH' })
    chart.current = instance
    activeTheme.current = initialTheme.current
    instance.on('brushEnd', (event: unknown) => {
      const range = (event as { areas?: { coordRange?: unknown }[] }).areas?.[0]?.coordRange
      if (Array.isArray(range) && typeof range[0] === 'number' && typeof range[1] === 'number') {
        const key = `${instance.group}:${range[0]}:${range[1]}`
        if (!reported.has(key)) {
          reported.add(key)
          queueMicrotask(() => reported.delete(key))
          brushed.current?.([range[0], range[1]])
        }
      }
      // The page marks the chosen range itself, so the drag cover is removed.
      instance.dispatchAction({ type: 'brush', areas: [] })
    })
    const observer = new ResizeObserver(() => {
      instance.resize()
      setWidth(instance.getWidth())
    })
    observer.observe(element.current)
    return () => {
      observer.disconnect()
      instance.dispose()
      chart.current = null
    }
  }, [])

  useEffect(() => {
    const instance = chart.current
    if (!instance || !group) return
    instance.group = group
    connect(group)
  }, [group])

  useEffect(() => {
    const instance = chart.current
    if (!instance) return
    const full: ChartOption = brushable
      ? {
          ...option,
          brush: {
            xAxisIndex: 0,
            brushType: 'lineX',
            brushMode: 'single',
            transformable: false,
            outOfBrush: { colorAlpha: 0.3 }
          }
        }
      : option
    const { grid, series } = full
    if (full.legend && grid && !Array.isArray(grid) && Array.isArray(series)) {
      const { top, padding, itemWidth, itemHeight, itemGap } = timelineLegend
      const available = (width || instance.getWidth()) - 2 * padding
      const font = `${token.fontSize}px ${token.fontFamily}`
      let used = 0
      let height = 0
      let rowHeight = 0
      const names = new Set(series.map(({ name }) => String(name)))
      for (const name of names) {
        const label = new graphic.Text({ style: { text: name, font } }).getBoundingRect()
        // ECharts' plain legend places its text 5 px after the marker.
        const item = itemWidth + 5 + label.width
        if (used && used + itemGap + item > available) {
          height += rowHeight + itemGap
          used = 0
          rowHeight = 0
        }
        used += (used ? itemGap : 0) + item
        rowHeight = Math.max(rowHeight, itemHeight, label.height)
      }
      const legendBottom = top + 2 * padding + height + rowHeight
      instance.setOption(
        { ...full, grid: { ...grid, top: Math.max(Number(grid.top), legendBottom + itemGap) } },
        { replaceMerge: ['series'] }
      )
    } else {
      instance.setOption(full, { replaceMerge: ['series'] })
    }
    if (brushable) instance.dispatchAction(brushCursor)
  }, [option, brushable, token.fontFamily, token.fontSize, width])

  useEffect(() => {
    const next = chartTheme(mode)
    if (next === activeTheme.current) return
    chart.current?.setTheme(next)
    activeTheme.current = next
  }, [mode])

  return <div ref={element} className="app-echart" />
}

export default EChart
